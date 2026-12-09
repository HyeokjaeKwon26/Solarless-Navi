const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
global.fflate=require('fflate');
global.SolarPhysics=require('../js/solar-physics');
require('../js/brookline-grid');
const L=require('../js/road-light');
const input={raw:[[0,0],[.0009,0]],axis:[0,100],times:[0,25],anchors:[0,50,100]};
const scene={origin:{lat:0,lng:0}};
const time=Date.parse('2026-12-06T20:01Z');
const sun=()=>({altitude:12,azimuth:230});
const hit=flag=>({occlusionRatio:+flag,shadeState:flag?'confirmed-shade':'confirmed-clear'});
function run(fn,options=input){
    global.SceneShadow={getSegmentOcclusion:fn};
    return L.prepare(options,scene,time,sun);
}
test('shadow edge refinement confines a transition to 2.5 m and conserves travel time',()=>{
    const copy=structuredClone(input);
    const r=run(([y,x])=>hit(x>.00047));
    assert.deepEqual(input,copy);
    assert.equal(r.meta.probes,9);
    const edge=r.meta.distances[r.hits.findIndex(h=>h.occlusionRatio===1)];
    assert.ok(Math.abs(edge-100*.00047/.0009)<=1.25);
    assert.equal(r.lookup.at(-1),25);
    assert.equal(r.hits.length+1,r.coordinates.length);
    assert.ok(r.lookup.every((v,i)=>i===0||v>r.lookup[i-1]));
    assert.equal(run(()=>hit(false)).meta.probes,6);
});
test('cross-road disagreement retracts shade, tunnels remain independent of lane offsets',()=>{
    const mismatch=run(([lat])=>hit(lat===0));
    assert.ok(mismatch.hits.every(h=>h.laneConflict&&h.occlusionRatio===null));
    const tunnel=run((p,q)=>{assert.deepEqual(p,q);return {...hit(true),tunnel:true};});
    assert.equal(tunnel.meta.sideRays,0);
    assert.ok(tunnel.hits.every(h=>h.occlusionRatio===1));
});
test('night, high sun, missing or partial scenes and overly long routes use ordinary analysis',()=>{
    global.SceneShadow={getSegmentOcclusion:()=>hit(false)};
    for(const altitude of [-10,50])assert.equal(L.prepare(input,scene,time,()=>({altitude})),null);
    assert.equal(L.prepare(input,{...scene,precisionReady:false},time,sun),null);
    assert.equal(L.prepare({...input,axis:[0,17000]},scene,time,sun),null);
    assert.equal(run(()=>null),null);
    assert.equal(run(()=>hit(false),{...input,raw:[[0,0],[0,0]]}),null);
    assert.ok(run(()=>hit(false),{...input,axis:[0,0,100],raw:[[0,0],...input.raw],times:[0,0,25]}));
});
test('worst-case alternating states and lateral checks stay within budgets',()=>{
    const n=L.boundaries(16000,m=>hit(Math.floor(m/20)%2===0));
    assert.equal(n.length,1200);
    const s=run(()=>hit(true),{...input,raw:[[0,0],[.144,0]],axis:[0,16000],anchors:[0,16000]});
    assert.equal(s.meta.sideRays,600);
    assert.equal(s.hits.at(-1).occlusionRatio,null);
});
test('current guidance uses fractional distance within one road edge and a 5 m margin',()=>{
    const segments=[1,0,1].map(occlusionRatio=>({occlusionRatio,passTime:time,shadeSource:'building'}));
    const s={lightSpan:L.slices([0,30,60,100],segments,10,90)};
    assert.equal(L.current(s,.1).occlusionRatio,1);
    assert.equal(L.current(s,.2).occlusionRatio,null);
    assert.equal(L.current(s,.45).occlusionRatio,0);
    assert.equal(L.current(s,1).occlusionRatio,1);
    assert.equal(L.current(s,1).occlusionAt,time);
});
test('grid digest, footprint and ground measurement flag survive app packaging',()=>{
    assert.equal(L.grid(0,0),null);
    const p=L.grid(-71.13,42.34);
    assert.ok(p.measured&&Math.abs(p.z-27.6)<.01);
    const b=fflate.unzlibSync(Buffer.from(BrooklineGrid.data,'base64'));
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'),'45bf898ffc87d113e1335d898cc88b74b5797eb34921a00ecad85d5870c4b1d8');
    assert.equal(L.obstruction({...p,measured:false},sun(),1.5,8),null);
});
test('unsupported and implausible grades are ignored and pitch cannot suppress a baseline warning',()=>{
    const p=z=>({measured:true,z});
    assert.ok(L.grade(p(10),p(12),p(14),40)>5);
    assert.equal(L.grade(p(10),p(11),p(20),40),0);
    assert.equal(L.grade(p(10),{z:11},p(12),40),0);
    const light={dni:740,dhi:100,ghi:300};
    for(const pitch of [-7,0,4,7])for(const ratio of [null,0,1]){
        const baseline=SolarPhysics.drivingGlare(232,sun(),light,ratio);
        const adjusted=L.glare(232,sun(),light,ratio,pitch);
        assert.ok(adjusted.glareRisk>=baseline.glareRisk);
        if(ratio===1||pitch<=0)assert.deepEqual(adjusted,baseline);
    }
});
test('bundled worker and main thread agree on the fine axis, LiDAR and timestamps',()=>{
    let result;
    const context=vm.createContext({atob,console,postMessage:m=>{result=m.result;}});
    const load=(...files)=>files.forEach(f=>vm.runInContext(fs.readFileSync('www/js/'+f,'utf8'),context,{filename:f}));
    context.self=context;context.importScripts=load;
    load('solar-worker.js');
    const data={...input,raw:[[-71.13,42.34],[-71.12878,42.34]],localGrid:true};
    const local={origin:{lat:42.34,lng:-71.13},coverage:{buildings:true,terrain:true},buildings:[],terrainSamples:[]};
    context.onmessage({data:{id:1,coordinates:data.raw,startTimestamp:time,durationSec:25,scene:local,lightInput:data}});
    assert.ok(result.lightAxis?.gridPoints>0);
    global.SceneShadow=context.SceneShadow;
    const prepared=L.prepare(data,local,time,(ms,y,x)=>context.SolarPhysics.spaPosition(new Date(ms),y,x));
    assert.deepEqual(JSON.parse(JSON.stringify(result.lightAxis)),prepared.meta);
    assert.deepEqual(Array.from(result.segments,s=>s.shadeState),prepared.hits.map(s=>s.shadeState));
    assert.ok(Math.abs(result.segments.reduce((a,s)=>a+s.segmentDurationSec,0)-25)<.01);
});

test('unrelated underground lines and an approaching tunnel do not shade a surface road',()=>{
    const S=require('../js/scene-shadow');
    const s={origin:{lat:0,lng:0},coverage:{tunnels:true},tunnels:[{line:[{x:0,y:0},{x:400,y:0}]}]};
    const coords=[[0,0],[.001,0],[.002,0],[.003,0]];
    const step={geometry:{coordinates:coords},intersections:coords.map((location,i)=>({location,classes:i===1?['tunnel']:[]}))};
    const scoped=S.withRouteTunnels(s,[step]);
    const source=(x,scene)=>S.getSegmentOcclusion([0,x],[0,.0015],sun(),scene,0).source;
    assert.notEqual(source(.0015,S.withRouteTunnels(s,[])),'tunnel');
    assert.notEqual(source(.0005,scoped),'tunnel');
    assert.equal(source(.0015,scoped),'tunnel');
    assert.notEqual(source(.0025,scoped),'tunnel');
    assert.notEqual(source(.0015,{...scoped,tunnels:[] }),'tunnel');
    assert.equal(s.tunnels.length,1);
});
