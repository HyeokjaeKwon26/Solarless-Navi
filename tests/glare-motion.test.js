const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
global.SolarPhysics=require('../js/solar-physics');
global.RoutePresentation=require('../js/route-presentation');
global.fflate=require('fflate');
global.SceneShadow=require('../js/scene-shadow');
const G=require('../js/grade-tiles'),M=require('../js/glare-motion'),L=require('../js/road-light');
const Evidence=require('../js/field-evidence');
const {windows}=require('../tools/replay-glare-motion.cjs');
const road=(h=50)=>({heading:h,glareRisk:.17,sunAltitude:9,sunAzimuth:0,
    irradiance:{dni:500,model:'OPEN_METEO_FORECAST'},occlusionRatio:0,segmentDurationSec:5});
const fix=(heading,at=1000)=>({at,speed:21,accuracy:4,heading,snap:3,progress:at/200,route:1});
test('turn crossing north uses signed motion on consecutive trusted fixes only',()=>{
    const engine=M.create(),s=road(),initial=structuredClone(s);
    assert.equal(engine.evaluate(s,fix(36)).warningRisk,0);
    const result=engine.evaluate(s,fix(16,2000));
    assert.ok(result.warningRisk>.45&&result.motion.raised);
    assert.deepEqual(s,initial);
    engine.reset();
    assert.equal(engine.evaluate(s,fix(16,3000)).warningRisk,0);
    for(const bad of [{speed:0},{accuracy:25},{snap:30},{at:4000},{at:1000},{route:2},{progress:-20},{heading:NaN},{heading:290}]){
        engine.reset();engine.evaluate(s,fix(36));
        assert.equal(engine.evaluate(s,{...fix(16,2000),...bad}).warningRisk,0);
    }
    for(const patch of [{shadeBoundary:true},{occlusionRatio:null},{occlusionRatio:1},{shadeSource:'tunnel'},
        {sunAltitude:-1},{irradiance:{dni:600,model:'NREL_BIRD_R2'}}]){
        engine.reset();engine.evaluate(s,fix(36));
        const out=engine.evaluate({...s,...patch},fix(16,2000));
        assert.equal(out.warningRisk,0);assert.equal(out.cue,null);
    }
});
test('turn preview is directional and bounded, no cue across a tunnel or wrong arc',()=>{
    const edges=[road(),road(310)];
    assert.deepEqual(M.ahead(edges,0,.3,28),{turn:'left',seconds:4});
    assert.equal(M.ahead(edges,0,.3,0),null);
    assert.equal(M.ahead(edges,0,1,12),null);
    assert.equal(M.ahead([road(310),road()],0,0,12).turn,'right');
    assert.equal(M.crossing(road(),road(80)),0);
    assert.equal(M.crossing(road(),road(230)),0);
    assert.equal(M.crossing(road(),{...road(310),occlusionRatio:1}),0);
    assert.equal(M.ahead([{...road(),segmentDurationSec:20},road(310)],0,.1,12),null);
    const cost=M.turns(Array.from({length:40},(_,i)=>road(i%2?50:310)));
    assert.ok(cost.turnCount>0&&cost.turnCost>0&&cost.turnCost<=12);
});
test('low side sun needs persistence, cannot speak or survive a shade transition',()=>{
    const e=M.create(),s=road(42);
    assert.equal(e.evaluate(s,fix(42)).cue,null);
    const x=e.evaluate(s,fix(42,2000));
    assert.equal(x.cue,'side-left');assert.equal(x.warningRisk,0);
    assert.equal(e.evaluate(s,fix(47,3000)).cue,'linger');
    assert.equal(e.evaluate({...s,occlusionRatio:1},fix(42,4000)).cue,null);
    assert.equal(e.evaluate(s,fix(42,5000)).cue,null);
    assert.equal(e.evaluate(s,fix(42,6000)).cue,'side-left');
    assert.equal(e.evaluate(s,fix(42,11000)).cue,null);
});
test('elevation reader spans tile corners, handles nodata and separates slope from ground height',()=>{
    const N=902*902,raw=new Uint8Array(N*2);
    for(let j=0;j<N;j++)raw[j]=j%902===0?100:1;
    const grid=G.reader({'0-0':global.fflate.zlibSync(raw)});
    assert.ok(Math.abs(grid(-72+10/10800,43-10/10800)-27.625)<.0001);
    assert.equal(grid(0,0),null);
    assert.equal(grid(-71.8,42.5),null);
    assert.equal(G.reader({'0-0':Uint8Array.of(0)})(-71.99,42.99),null);
    const pos=x=>[x/111195,0],rise=x=>x*111195*.04;
    const hit=L.profile(pos,150,300,[],rise,null);
    assert.equal(hit.source,'3dep10');assert.ok(hit.pitch>2&&hit.pitch<3);
    assert.equal(L.profile(pos,150,300,[[140,165]],rise,null).source,'structure');
    assert.equal(L.profile(pos,5,300,[],rise,null).pitch,null);
    assert.equal(L.profile(pos,150,300,[],x=>-rise(x),null).pitch,-hit.pitch);
    assert.equal(L.profile(pos,150,300,[],()=>null,null),null);
    assert.equal(L.profile(pos,150,300,[],x=>rise(x)*8,null).pitch,null);
});
test('coarse DEM requires spatial support and remains diagnostic',()=>{
    const origin={lat:0,lng:0},rows=[];
    for(const x of [-50,50])for(const y of [-50,50])rows.push({x,y,elevation:x>0?15:10});
    const read=L.groundReader({origin,terrainGrid:SceneShadow.buildTerrainGrid(rows),terrainSamples:rows});
    assert.equal(read(0,0),12.5);assert.equal(read(4,4),null);
    const base={...road(),surface:{source:'scene100',pitch:-2,z:12.5},roadPitch:0};
    const p=Evidence.prediction(base);
    assert.equal(p.pitch,0);assert.equal(p.gradeDeg,-2);assert.equal(p.groundM,12.5);
    const s=L.current({...base,lightSpan:{length:60,parts:[{from:0,to:60,ratio:0,source:'scene-clear',surface:base.surface,pitch:0}]}},.5);
    assert.equal(s.surface.z,12.5);
});
test('offline 15 second evidence windows do not fabricate negatives or include another route',()=>{
    const rows=Array.from({length:60},(_,seq)=>({...fix(12),at:seq*1000,seq,valid:true,route:seq<40?1:2,
        live:{sunAltitude:10,sunAzimuth:5,heading:12,occlusion:0,risk:.9,evidence:true,dni:500,weather:'OPEN_METEO_FORECAST'}}));
    const [event,unlinked]=windows(rows,[{at:30000,seq:30},{at:0,seq:null}]);
    assert.equal(event.window.samples,25);assert.equal(event.judgement,null);assert.equal(unlinked.linked,false);
});
test('terrain network uses pinned bytes with a four cell cap and respects data saver',async()=>{
    const bytes=Uint8Array.of(1,2,3);
    const entry=[3,require('crypto').createHash('sha256').update(bytes).digest('hex')];
    assert.equal(await G.verify(bytes,entry),true);assert.equal(await G.verify(Uint8Array.of(1,3,2),entry),false);
    const calls=[],line=Array.from({length:8},(_,i)=>[-71.99+i/12,42.98]);
    const context=vm.createContext({crypto:global.crypto,AbortController,setTimeout,clearTimeout,Capacitor:{isNativePlatform:()=>true},
        navigator:{connection:{saveData:true}},GradeIndex:{tag:'test',entries:Object.fromEntries(line.map(p=>[G.position(...p).key,entry]))},
        fetch:async url=>{calls.push(url);return {ok:true,arrayBuffer:async()=>bytes.buffer};}});
    vm.runInContext(fs.readFileSync('js/grade-tiles.js','utf8'),context);
    context.GradeTiles.preload([line]);assert.equal(calls.length,0);
    context.navigator.connection.saveData=false;
    const tiles=context.GradeTiles.preload([line]);
    context.GradeTiles.preload([line]);
    for(let i=0;i<80&&Object.keys(tiles).length<4;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(Object.keys(tiles).length,4);assert.equal(calls.length,4);
    assert.ok(calls.every(url=>url.endsWith('.bin')&&!url.includes('?')));
});

test('guide metrics count only visible, supported warning decisions, not side notices',()=>{
    const point={valid:true,glare:true,live:{risk:.1,evidence:true,groundM:100,gradeDeg:-2},warningRisk:.7,
        motion:{visual:true},sensor:{}};
    const result=Evidence.summary([point,{...point,warningRisk:0,motion:{visual:true,cue:'side-left'}},
        {...point,motion:{visual:false}},{...point,warningRisk:null}]);
    assert.equal(result.live.miss,4);
    assert.deepEqual(result.guidance,{hit:1,miss:1,falseAlarm:0,correctNegative:0,excluded:2});
    assert.equal(result.gradeSamples,4);
});
test('worker consumes only supplied verified terrain and passes the grade to a live road slice',()=>{
    let result;
    const c=vm.createContext({atob,console,postMessage:m=>{result=m.result;}});
    const load=(...files)=>files.forEach(f=>vm.runInContext(fs.readFileSync('www/js/'+f,'utf8'),c,{filename:f}));
    c.self=c;c.importScripts=load;
    load('solar-worker.js');
    const n=902*902,raw=new Uint8Array(n*2);
    for(let i=0;i<n;i++)raw[i]=i%902?1:100;
    const data={raw:[[-71.99,42.98],[-71.987,42.98]],axis:[0,244],times:[0,30],anchors:[0,120,244],
        elevationTiles:{'0-0':global.fflate.zlibSync(raw)}};
    const scene={origin:{lat:42.98,lng:-71.99},coverage:{buildings:true,terrain:true},buildings:[],terrainSamples:[]};
    c.onmessage({data:{id:1,coordinates:data.raw,startTimestamp:Date.parse('2026-12-06T20:01:00Z'),
        durationSec:30,scene,lightInput:data}});
    assert.ok(result.lightAxis);
    const s=L.current({lightSpan:L.slices(result.lightAxis.distances,result.segments,0,244)},.5);
    assert.equal(s.surface.source,'3dep10');assert.ok(s.roadPitch>1&&s.roadPitch<3);
    assert.ok(Number.isFinite(Evidence.prediction(s).groundM));
});
