'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),vm=require('node:vm'),fs=require('node:fs');
const {create}=require('../js/recovery-window');
const start={lat:0,lng:0},end={lat:0,lng:.01};
function route(device=false){
    const geometry={coordinates:[[device ? .0001 : 0,0],[.01,0]]};
    return {duration:100,distance:1100,geometry,device,legs:[{steps:[
        {maneuver:{type:'depart'},distance:1100,name:'East',duration:100,geometry},
        {maneuver:{type:'arrive'},distance:0,duration:0,geometry:{coordinates:[[.01,0]]}}
    ]}]};
}
const waypoints=[{location:[0,0]},{location:[.01,0]}];
const motion={check:()=>({allowed:true,risk:0}),probe:()=>null,ready(){}};
function router({blocked=false,reason='short-lead',offline=false}={}){
    let finish,calls=0,adopted=0,checks=0;
    const sandbox={console:{warn(){},log(){},error(){}},AbortController,setTimeout,clearTimeout,URLSearchParams,
        navigator:{onLine:!offline},
        RoadPack:{devicePlan:async(s,e,o)=>{
            const result=typeof reason==='function'?reason():reason;
            o.onDecision(result,{stage:'origin',detail:result});return null;
        }},
        PublicTraffic:{load:async()=>[],snapshot:()=>({feeds:[]}),evaluate:r=>({blocked:blocked&&r.device})},
        fetch:url=>{
            if(!url.includes('route/v1/driving'))throw Error('Unexpected remote call');
            calls++;return new Promise(resolve=>{finish=()=>resolve({ok:true,status:200,
                json:async()=>({routes:[route()],waypoints})});});
        }};
    sandbox.window=sandbox;sandbox.self=sandbox;vm.createContext(sandbox);
    for(const name of ['nrel-spa','solar-physics','weather-radiation','suncalc','route-state','shadow-router'])
        vm.runInContext(fs.readFileSync(require.resolve('../js/'+name+'.js'),'utf8'),sandbox);
    const fresh={...motion,origin:{...start,lng:.0001,at:2000,accuracy:4,heading:90,speed:23}};
    const follow=create({now:()=>2050,initialAt:1000,observe:()=>fresh,allowed:()=>true,valid:()=>true,
        attempt:async()=>{checks++;return {routes:[route(true)],waypoints};}});
    const run=(extra={})=>sandbox.ShadowRouter.fetchAndAnalyzeRoutes(start,end,new Date(0),false,{
        recovery:true,moving:motion,viaRequestBudget:0,follow,adoptFix:f=>{assert.equal(f,fresh);adopted++;},
        onProgress:async p=>{throw Object.assign(Error('preview'),{shown:p});},...extra
    }).catch(e=>e.shown||e);
    return {run,follow,finish:()=>finish(),stats:()=>[calls,adopted,checks]};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
test('a certified later fix may win while the original request is pending',async()=>{
    const r=router(),job=r.run();await turn();assert(r.follow.active);await r.follow.tick();
    const p=await job;r.finish();assert.equal(p.search?.source,'device',p.stack);
    assert.deepEqual(r.stats(),[1,1,1]);
});
test('a closure on the second local plan cannot discard the pending online result',async()=>{
    const r=router({blocked:true}),job=r.run();await turn();await r.follow.tick();await turn();r.finish();
    const p=await job;assert.equal(p.search?.source,'osrm',p.stack);assert.deepEqual(r.stats(),[1,0,1]);
});
test('a response before the next fix prevents a late local request',async()=>{
    const r=router(),job=r.run();await turn();r.finish();const p=await job;
    assert.equal(p.search?.source,'osrm',p.stack);await r.follow.tick();assert.deepEqual(r.stats(),[1,0,0]);
});
test('an identified restricted driveway holds recovery even when stationary',async()=>{
    const r=router({reason:'await-public-exit'}),p=await r.run({moving:null});
    assert.ok(p.movingHold&&p.awaitExit);assert.deepEqual(r.stats(),[0,0,0]);
});
test('a parallel jump holds only the disputed live request and cannot bypass the check online',async()=>{
    let reason='await-road-course';
    const r=router({reason:()=>reason}),held=await r.run();
    assert.ok(held.movingHold&&!held.awaitExit);assert.deepEqual(r.stats(),[0,0,0]);
    reason='no-coverage';
    const next=r.run();await turn();r.finish();
    assert.equal((await next).search.source,'osrm');
    assert.deepEqual(r.stats(),[1,0,0]);
});
test('explicit routing can still use a remote path without movement evidence',async()=>{
    const r=router({reason:'await-road-course'}),job=r.run({recovery:false,moving:null,follow:null});
    await turn();r.finish();
    const p=await job;assert.equal(p.search?.source,'osrm',p.stack);
    assert.deepEqual(r.stats(),[1,0,0]);
});
test('a deferred device plan retains its offline and arrival metadata',async()=>{
    const r=router({offline:true}),p=await r.run({candidates:[route(true)],localWaypoints:waypoints});
    assert.equal(p.search?.source,'device',p.stack);assert.deepEqual(r.stats(),[0,0,0]);
    assert.equal(p.routes.fastest.raw.offline,true);assert.equal(p.routes.fastest.raw.roadDestination.lng,.01);
});
