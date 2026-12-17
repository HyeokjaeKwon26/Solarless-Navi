'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const S=require('../js/shade-exposure'),D=require('../js/driver-profile'),z=require('fflate');
const left=D.normalize({on:true,seat:'left'}),right=D.normalize({on:true,seat:'right'});
const sun={altitude:30,azimuth:90};
const index={regions:[{west:0,south:0,w:80,h:80}],side:16,dx:1,dy:1,step:6};
const surface=(tree,roof=0)=>()=>({z:12,tree,roof,measured:true});
test('cabin projects the sun through the correct window and rotates over a grade',()=>{
    const a=S.cabin(left,0,sun),b=S.cabin(right,0,sun);
    assert.equal(a.pane,'right');assert.equal(b.pane,'right');
    assert.ok(a.blocked>b.blocked);
    assert.equal(a.blocked,S.cabin(right,180,sun).blocked);
    assert.ok(S.cabin(left,90,sun).blocked>S.cabin(left,90,sun,12).blocked);
    assert.equal(S.cabin(left,270,sun).blocked,0);
    for(const p of [D.normalize(),D.normalize({on:true}),{...left,on:false}])assert.equal(S.cabin(p,0,sun),null);
    assert.equal(S.cabin(left,0,sun,NaN),null);
    assert.equal(S.cabin(left,0,{...sun,altitude:-10}),null);
    assert.equal(S.cabin({...left,header:60},90,sun).blocked,0);
    assert.ok(S.cabin({...left,header:60,visor:20},90,sun).blocked>0);
    assert.ok(S.cabin({...left,right:30},60,{...sun,altitude:5}).blocked>0);
});
test('height, season, multiple cells and both lateral rays must support a canopy estimate',()=>{
    const temperate={...index,regions:[{...index.regions[0],south:30}]};
    const shoot=(read,month=7,eye=1.5)=>S.ray(read,temperate,12,42,90,sun,eye,'left',month);
    assert.equal(shoot(surface(0,20)).kind,'roof');
    assert.equal(shoot(surface(0,0)).kind,'none');
    assert.equal(shoot(surface(15)).kind,'tree');
    assert.ok(shoot(surface(15)).blocked>shoot(surface(15),1).blocked);
    assert.equal(shoot(()=>null),null);
    assert.equal(shoot(()=>({z:0,tree:15,measured:false})),null);
    assert.equal(shoot((id,x,y)=>surface(y<12?0:15)()).kind,'none');
    assert.equal(shoot((id,x)=>surface(x===14?15:0)()).kind,'none');
    assert.equal(shoot(surface(11),7,1.2).kind,'tree');
    assert.equal(shoot(surface(11),7,1.9).kind,'none');
});
test('tiles decode only complete cells, distinguish holes and cross tile boundaries',()=>{
    global.fflate=z;
    const raw=new Uint8Array(544);raw[0]=12;raw[256]=145;raw[512]=1;
    const read=S.reader({'0-1-0':z.zlibSync(raw),'0-0-0':z.zlibSync(raw.slice(0,100))},index);
    assert.deepEqual(read(0,16,0),{z:12,tree:0,roof:17,measured:true});
    assert.equal(read(0,0,0),null);assert.equal(read(0,17,0),null);assert.equal(read(0,32,0),null);
    delete global.fflate;
});
test('independent weighted duration cannot double-count a roof, modify glare or invent sunlight',()=>{
    const s={segmentDurationSec:8,sunAltitude:30,sunAzimuth:90,heading:0,p1:[1,2],p2:[1,2.001],
        glareRisk:.95,irradiance:{dni:500},occlusionRatio:0,passTime:Date.now()};
    const a=S.summarize([s,{...s,occlusionRatio:1},{...s,irradiance:{dni:100}},{...s,sunAltitude:0}],{profile:left});
    assert.equal(a.outdoor,8);assert.equal(a.weighted,2);assert.equal(s.glareRisk,.95);assert.equal(s.occlusionRatio,0);
    assert.equal(S.summarize([s],{}),undefined);
    const b={...a,coverage:.6,seat:null,profile:''};
    const row=shadeEstimate=>({analyzed:{shadeEstimate}});
    assert.equal(S.comparable([row(b),row({...b,coverage:1})]),null);
    assert.equal(S.comparable([row(a),row(b)]),null);
    assert.equal(S.comparable([row(a),row({...a,coverage:1})])(row(a)),2);
});
test('OSM tree size, season and height-tagged barriers inform exploration only',()=>{
    const build=(tags)=>require('../js/sun-paths').obstacles({pack:{elements:[{type:'node',lon:0,lat:42.0001,tags:{natural:'tree',...tags}}]}},new Date('2026-01-01'));
    const winter={altitude:17,azimuth:0};
    assert.equal(build({})([0,42],winter),0);
    assert.ok(build({leaf_cycle:'evergreen',diameter_crown:'12'})([.00005,42],winter)>0);
    const wall=require('../js/sun-paths').obstacles({nodes:new Map([[1,[-.0001,.0001]],[2,[.0001,.0001]]]),
        pack:{elements:[{type:'way',nodes:[1,2],tags:{barrier:'wall',height:'9'}}]}},new Date());
    assert.ok(wall([0,0],winter)>0);
    assert.equal(wall([0,0],{...winter,azimuth:180}),0);
});
function runtime(){
    const ctx=vm.createContext({console,atob,setTimeout,clearTimeout});
    ctx.self=ctx.window=ctx;
    ctx.importScripts=(...files)=>files.forEach(name=>vm.runInContext(fs.readFileSync('www/js/'+name,'utf8'),ctx,{filename:name}));
    return ctx;
}
test('solar worker and fallback agree with a vehicle preset enabled',async()=>{
    const ctx=runtime(),main=runtime();
    let result;
    ctx.postMessage=m=>{result=m.result;};
    ctx.importScripts('solar-worker.js');
    main.importScripts('nrel-spa.js','solar-physics.js','suncalc.js','shadow-router.js','shade-exposure.js');
    const coordinates=[[-71.13,42.34],[-71.129,42.34]],startTimestamp=Date.parse('2026-06-12T16:00Z');
    const shadeContext={profile:left};
    ctx.onmessage({data:{id:1,coordinates,startTimestamp,timeLookup:[0,25],durationSec:25,shadeContext}});
    const alt=await main.ShadowRouter.analyzeRouteSegmentsAsync(coordinates,new Date(startTimestamp),25,null,null,null,{shadeContext});
    assert.equal(result.shadeEstimate.seat,'left');
    assert.equal(result.shadeEstimate.weighted,alt.shadeEstimate.weighted);
    assert.equal(result.sunlitTimeSeconds,alt.sunlitTimeSeconds);
    assert.equal(result.segments[0].glareRisk,alt.segments[0].glareRisk);
});
test('only a comparable, material shade benefit can change the choice within the time cap',()=>{
    const ctx=runtime();
    ctx.importScripts('shade-exposure.js','shadow-router.js');
    const row=(id,time,weighted)=>({id,durationSec:time,analyzed:{sunlitTimeSeconds:300,segments:[],
        directSolarEnergyWhM2:30,avgGlareRisk:0,shadeEstimate:{outdoor:300,weighted,coverage:.9,profile:''}}});
    const a=row('a',400,260),b=row('b',430,180);
    const select=cap=>ctx.ShadowRouter.selectRouteRoles([a,b],cap);
    assert.equal(select(60).shade,b);assert.equal(select(15).shade,a);
    assert.equal(select(60).glareFree,a);assert.equal(select(60).fastest,a);
    b.analyzed.shadeEstimate.coverage=.4;
    assert.equal(select(60).shade,a);
});
test('native tile prefetch is bounded and honours abort and Data Saver',async()=>{
    const ctx=runtime();
    ctx.importScripts('shade-exposure.js');
    const loaded=[];
    ctx.GradeTiles={load:async k=>{loaded.push(k);return new Uint8Array([1]);}};
    ctx.crypto={subtle:{}};ctx.Capacitor={isNativePlatform:()=>true};ctx.navigator={connection:{saveData:true}};
    const path=[[1,1],[2,1],[17,1],[33,1],[49,1]];
    ctx.ShadeIndex={...index,entries:Object.fromEntries([0,1,2,3].map(i=>['0-'+i+'-0',[500000]]))};
    ctx.ShadeExposure.preload([path]);assert.equal(loaded.length,0);
    ctx.navigator.connection.saveData=false;
    ctx.ShadeExposure.preload([path],{aborted:true});assert.equal(loaded.length,0);
    const t=ctx.ShadeExposure.preload([path]);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(Object.keys(t).length,2);assert.equal(loaded.length,2);
});
