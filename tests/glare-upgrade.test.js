const test=require('node:test'),assert=require('node:assert/strict');
global.SolarPhysics=require('../js/solar-physics');
global.RoutePresentation=require('../js/route-presentation');
const M=require('../js/glare-motion'),R=require('../js/road-terrain');
const road={heading:50,glareRisk:.17,sunAltitude:9,sunAzimuth:0,
    irradiance:{dni:530,model:'OPEN_METEO_FORECAST'},occlusionRatio:0};
const fix=(heading,at,speed=21)=>({heading,at,speed,accuracy:4,snap:3,progress:at/250,route:1});
function seed(){
    const e=M.create();
    e.evaluate(road,fix(50,1000,30));e.evaluate(road,fix(50,2000,20));return e;
}
test('braking needs sustained exposure, retains visual side only and expires',()=>{
    const e=seed(),s={...road,occlusionRatio:null};
    for(const t of [4000,6000]){
        const r=e.evaluate(s,fix(50,t,t===4000?9:3));
        assert.equal(r.cue,'recent-left');assert.equal(r.warningRisk,0);
    }
    assert.equal(e.evaluate(s,fix(50,7200,0)).cue,null);
    for(const [change,f] of [[{occlusionRatio:1}],[{shadeBoundary:true}],[{shadeFresh:false}],
        [{shadeSource:'tunnel'}],[{irradiance:null}],[{heading:65}],...[{route:3},{progress:50},
        {at:5000},{accuracy:20},{heading:70},{speed:13}].map(b=>[{},b])]){
        assert.equal(seed().evaluate({...s,...change},{...fix(50,4000,8),...f}).cue,null);
    }
    const one=M.create();one.evaluate(road,fix(50,2000,12));
    assert.equal(one.evaluate(s,fix(50,4000,3)).cue,null);
});
test('turning toward the sun needs two compatible yaw rates and cannot issue extra audio',()=>{
    for(const sign of [1,-1]){
        const e=M.create(),s={...road,heading:(350+sign*50)%360,sunAzimuth:350};
        let v;
        for(const [i,h] of [53,43,33].entries())v=e.evaluate(s,fix((350+sign*h)%360,(i+1)*1000));
        assert.equal(v.motion.arc,true);assert.equal(v.cue,sign===1?'turn-left':'turn-right');assert.equal(v.warningRisk,0);
    }
    for(const f of [{route:2},{accuracy:25},{at:1000},{heading:50},{heading:25}]){
        const e=M.create();e.evaluate(road,fix(53,1000));e.evaluate(road,{...fix(43,2000),...f});
        assert.equal(e.evaluate(road,fix(33,3000)).motion.arc,false);
    }
});
test('a continuous 0.1 degree road grade survives the flat-road classification',()=>{
    const pos=d=>[0,d/111195],read=xy=>({flag:0,id:123,z:xy[1]*111195*Math.tan(.1*Math.PI/180)});
    const s=R.localGrade(read,pos,50,100,[],read(pos(50)));
    assert.ok(Math.abs(s.pitch-.1)<1e-6);
});
const L=require('../js/road-light'),D=require('../js/driver-profile'),E=require('../js/field-evidence');
test('a measured canopy has separate summer, transition and winter sensitivity bounds',()=>{
    const range=[7,10,1].map(m=>L.canopyEnvelope(m,3,13,28));
    assert.deepEqual(range.map(x=>x.season),['leaf','transition','bare']);
    for(const x of range)assert.ok(x.low>=0&&x.low<x.high&&x.high<=1&&x.firstM===28);
    assert.ok(range[0].high<range[1].high&&range[1].high<range[2].high);
    assert.equal(L.canopyEnvelope(1,0,0,0),null);
});
test('angular masks are seat-relative, opt-in and never used to silence a warning',()=>{
    const p=D.normalize({on:true,left:35,right:42,width:6,header:25,visor:20});
    const sun={azimuth:335,altitude:12};
    assert.equal(D.obstruction(10,sun,0),null);
    assert.equal(D.obstruction(10,sun,0,p).pillar,'left');
    assert.equal(D.obstruction(330,{...sun,azimuth:12},0,p).pillar,'right');
    assert.equal(D.obstruction(10,{azimuth:10,altitude:24},5,p).visor,false);
    assert.equal(D.obstruction(10,{azimuth:10,altitude:24},-5,p).header,true);
    assert.equal(D.obstruction(10,sun,NaN,p),null);
    assert.equal(D.obstruction(155,sun,0,p),null);
    assert.equal(D.normalize({on:true,left:90}).left,0);
});
test('an observed change across a 3.6m offset only modifies the trial, not the displayed ray',()=>{
    global.GradeTiles={reader:()=>()=>10};
    global.SceneShadow={getSegmentOcclusion:([y])=>({occlusionRatio:y*111195>3?1:0})};
    const input={shadowOnly:true,compareTerrain:true,raw:[[0,0],[.0009,0]],axis:[0,100],
        times:[0,20],anchors:[0,100],maLayout:{},maTiles:{sample:[1]}};
    const scene={origin:{lat:0,lng:0}},day=()=>({altitude:11,azimuth:200});
    const a=L.prepare(input,scene,0,day),b=L.prepare({...input,compareTerrain:false},scene,0,day);
    assert.deepEqual(a.coordinates,b.coordinates);
    assert.equal(a.hits[0].surface.source,'maState');
    assert.equal(a.hits[0].surface.lateral.left,3.6);
    assert.equal(a.hits[0].surface.trialRatio,null);
    assert.equal(a.hits[0].occlusionRatio,0);
    const sample=L.current({lightSpan:{length:50,parts:[{from:0,to:25,surface:{shadow:true,trialRatio:0}},
        {from:25,to:50,surface:{shadow:true,trialRatio:1}}]}},.4);
    assert.equal(sample.surface.boundaryM,5);
    assert.equal(E.prediction(sample).edgeM,5);
    delete global.GradeTiles;delete global.SceneShadow;
});
test('trial coverage is fixed per ray and drops out on missing data',()=>{
    const input={raw:[[0,0],[.0009,0]],axis:[0,100],times:[0,20],anchors:[0,100],regionalTiles:{}};
    global.SceneShadow={getSegmentOcclusion:()=>({occlusionRatio:0})};
    global.RegionalTerrain={source:()=> 'nz1',reader:(_,id)=>{assert.equal(id,'nz1');return (x,y)=>y>0?null:15;}};
    const get=()=>L.prepare(input,{origin:{lat:0,lng:0}},0,()=>({altitude:25,azimuth:0}));
    const s=get().hits[0].surface;
    assert.equal(s.source,'nz1');assert.equal(s.fullRay,false);
    global.RegionalTerrain.source=()=>null;
    assert.equal(get().hits[0].surface,null);
    delete global.RegionalTerrain;delete global.SceneShadow;
});
test('comparison reports label coverage and cannot count unknown samples as controls',()=>{
    const {score}=require('../tools/compare-glare.cjs');
    const rows=[{}, {glare:false}, {glare:true}, {glare:true}];
    const states=[{cue:'side-left'}, {}, {cue:'recent-left',motion:{holdMs:900}},null];
    const s=score(rows,states);
    assert.equal(s.hold,1);assert.equal(s.labels.negative,1);assert.equal(s.labels.negativeShown,0);
    assert.equal(s.labels.positiveShown,1);assert.equal(s.labels.unscored,1);
});
test('historical Brookline grid reports canopy sensitivity only at measured heights',()=>{
    require('../js/brookline-grid');global.fflate=require('fflate');
    const g=global.BrooklineGrid;
    let usable=0,tree=0;
    for(let x=4;x<g.w;x+=12)for(let y=4;y<g.h;y+=12){
        const p=L.grid(g.west+(x+.5)/g.dx,g.south+(y+.5)/g.dy);
        if(!p?.measured)continue;
        usable++;
        const a={},b={},sun={altitude:10,azimuth:270};
        L.obstruction(p,sun,1.5,7,a);L.obstruction(p,sun,1.5,1,b);
        if(!a.canopy)continue;
        tree++;assert.equal(a.canopy.heightM,b.canopy.heightM);
        assert.ok(a.canopy.low<b.canopy.low&&a.canopy.firstM>=8);
    }
    assert.ok(usable>400&&tree>150&&tree<usable);
    delete global.BrooklineGrid;
});
test('national grid requests honor cancellation, data saver, budgets and digest pinning',async()=>{
    const vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
    const calls=[],entries={},controller=new AbortController(),lines=[[]];
    const context={crypto:crypto.webcrypto,AbortController,clearTimeout,setTimeout,
        Capacitor:{isNativePlatform:()=>true},navigator:{connection:{saveData:true}},
        UsTerrainIndex:{tag:'sample',entries},fetch:async url=>{calls.push(url);return new Response('bad');}};
    vm.runInNewContext(fs.readFileSync('js/grade-tiles.js','utf8'),context);
    const api=context.GradeTiles;
    for(let i=0;i<6;i++){
        const p=[-100+i/10,42];
        entries[api.position(...p,api.usLayout).key]=[600000,'a'.repeat(64)];
        lines[0].push(p);
    }
    api.additional(lines);context.navigator.connection.saveData=false;
    controller.abort();api.additional(lines,controller.signal);assert.equal(calls.length,0);
    const result=api.additional(lines);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,3);
    assert.ok(calls.every(u=>/\/dem-u\d+-\d+\.bin$/.test(u)));
    assert.deepEqual(Object.keys(result.us),[]);
});
