'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const E=require('../js/eta-progress'),T=require('../js/transit-trial');
const audit=require('../tools/evaluate-navigation.cjs'),P=require('../tools/compare-passage.cjs');
const H=require('../tools/replay-glare-motion.cjs'),M=require('../js/glare-motion');
const F=require('../js/field-evidence'),Timing=require('../js/road-timing')({});
const signal=at=>({kind:'signal',at,seconds:20});
const route={durationSec:600,distanceMeters:3000,controls:[signal(200),signal(1250)],
    routeSteps:[{distance:1000,duration:200,waits:[{at:200,seconds:20}]},{distance:2000,duration:400}]};
test('queue redistributes the same clock only over remaining local crossings',()=>{
    const original=structuredClone(route);
    const p=E.passage(route,{seconds:720,signalSec:0,queueSec:120});
    assert.equal(p.durationSec,720);assert.equal(p.steps[0].duration,260);
    assert.equal(p.steps[1].waits[0].at,250);
    assert.equal(p.steps.reduce((s,r)=>s+r.duration,0),720);
    assert.equal(P.crossing(p,1250)-P.crossing(p,1249.99)>59,true);
    assert.deepEqual(route,original);
    const shifted=E.queueClock(route.routeSteps,route.controls,500,720,120);
    assert.equal(shifted[0].waits.at(-1).at,750);
    assert.equal(E.passage({...route,traffic:{coverage:1}},{seconds:720,queueSec:120}).durationSec,600);
});
test('the observed part of a road can hold all lights, or none',()=>{
    const steps=[{duration:100,distance:1000},{duration:100,distance:1000}];
    const t={steps:[{...steps[0],waits:[{at:20,seconds:20}]},steps[1]],controls:[signal(20)],
        breakdown:{queueSec:8,uncertaintySec:20}};
    const mix=r=>Timing.overlay(t,{steps,coverage:.5,observedRanges:[r]});
    assert.equal(mix([0,1000]).breakdown.queueSec,0);
    assert.equal(mix([1000,2000]).breakdown.queueSec,8);
});
test('repeated queue uses independent crossings, bounded distance, expiry and flow recovery',()=>{
    const p={eligible:true,controls:[signal(500),signal(650),signal(780)],at:200000,progress:350,base:450,meters:1600};
    const a={at:120,end:90000,wait:25,expected:16},b={at:310,end:195000,wait:95,expected:20};
    const run=(list,x={},speed=0)=>E.linkQueue({...p,...x},list,null,40,speed);
    assert.equal(run([b]),0);assert.equal(run([a,b]),135);
    assert.equal(run([a,b],{},25),0);assert.equal(run([a,b],{at:400000}),0);
    assert.equal(run([a,b],{progress:1350}),0);assert.equal(run([a,b],{eligible:false}),0);
    assert.equal(run([a,{...b,at:125}]),0);
});
test('validation keeps priced ranges and waits without retaining provider payloads',()=>{
    const model={...route,timeBreakdown:{signals:2},staticTiming:true,offline:true,analyzed:{segments:[{geometryIndex:0}],coordinates:[[0,0],[.001,0]]},
        traffic:{coverage:.2,observedRanges:[[0,200]],sensitive:'omit-me'}};
    const saved=F.plan(model,17,'fastest',10);
    const restored=P.restored(saved);
    assert.equal(restored.offline,true);assert.equal(restored.staticTiming,true);
    assert.deepEqual(restored.traffic.observedRanges,[[0,200]]);
    assert.deepEqual(restored.routeSteps[0].waits,route.routeSteps[0].waits);
    assert(!JSON.stringify(saved).includes('omit-me'));
});
test('same input runs through both the live estimator and the export replay and resets on a bad snap',()=>{
    const state={recent:E.tracker(),queue:E.corridor(),pressure:E.signalPressure(),traffic:E.congestion()};
    const replay=P.predictor(E);
    for(let i=0;i<50;i++){
        const inputs={at:1000*i,wall:1000*i+15,base:600-i,progress:i*3,speed:10.8,accuracy:4,snap:i===24?20:3,nearControl:false};
        const meters=3000-i*3,model={...inputs,route,sourceRoute:route,steps:route.routeSteps,controls:route.controls,meters,eligible:true};
        const y=E.estimateFix(state,model);
        assert.equal(replay(route,{eta:{inputs,baseSec:inputs.base,paceEligible:true,remainingM:meters}}),Math.round(y.seconds));
        if(i===24)assert.deepEqual(state.traffic.state(),{});
    }
});
test('personal holds and reroute requests are distinct from queue measurements',()=>{
    const trip=events=>audit.cohort({session:{guidance:{events}}});
    assert.equal(trip([{kind:'temporary-stop',held:true}]).group,'personal');
    assert.equal(trip(Array(4).fill({kind:'reroute-start',reason:'connection-recovery'})).deviations,0);
    assert.equal(trip(Array(3).fill({kind:'reroute-start',reason:'off-route'})).group,'repeated-reroute');
});
const edge=(heading=45)=>({heading,glareRisk:.15,segmentDurationSec:1.5,occlusionRatio:0,sunAltitude:9,sunAzimuth:0,
    irradiance:{model:'OPEN_METEO_FORECAST',dni:600}});
const fix=(heading,t)=>({heading,at:t*1000,speed:26,progress:t*7,accuracy:4,snap:2,route:1});
test('upcoming bend preview needs timing agreement and contiguous verified daylight',()=>{
    const group=[45,35,24,10].map(edge);
    assert.deepEqual(M.preview(group,0,0,30,45),{turn:'left',sweep:true,seconds:4.5});
    for(const patch of [{shadeFresh:false},{shadeBoundary:true},{occlusionRatio:1},{irradiance:{...edge().irradiance,weather:{volatile:true}}}]){
        const copy=structuredClone(group);Object.assign(copy[1],patch);assert.equal(M.preview(copy,0,0,30,45),null);
    }
    assert.equal(M.preview(group,0,0,0,45),null);
});
test('smooth inward turn stays visual, has a replayable input, never borrows a future fix',()=>{
    const tracker=M.create(),s=edge(40);
    const a=[24,21,18].map((h,i)=>tracker.evaluate(s,fix(h,i+1)));
    assert.equal(a[2].motion.smooth,true);assert.equal(a[2].cue,'turn-left');assert.equal(a[2].warningRisk,0);
    const rows=a.map((r,i)=>({valid:true,route:1,at:(i+1)*1000,progress:i*7,live:{heading:45,risk:.15,sunAltitude:9,sunAzimuth:0},
        motion:{input:M.inputs({...s,p1:[42,23]},fix(24-i*3,i+1),null)}}));
    assert(!JSON.stringify(rows[0].motion.input).includes('p1'));
    assert.equal(H.replay(rows).at(-1).cue,'turn-left');
    rows[2].resumed=true;assert.equal(H.replay(rows).at(-1),null);
});
test('side dose is bounded, cancelled by a cloud, cabin obstruction or route revision',()=>{
    const e=M.create(),s=edge(40);let v;
    for(let i=0;i<35;i++)v=e.evaluate(s,fix(40,i+1));
    assert(v.motion.dose>2&&v.motion.dose<=8);assert.equal(v.cue,'side-left');
    const cloudy=e.evaluate({...s,irradiance:{...s.irradiance,weather:{volatile:true}}},fix(40,36));
    assert.equal(cloudy.cue,null);assert.equal(cloudy.motion.dose,0);
    assert.equal(e.evaluate(s,{...fix(40,37),route:2}).cue,null);
    const vehicle={on:true,seat:'left',vehicle:'sedan',left:43,width:6};
    const masked=e.evaluate(s,{...fix(40,38),route:2,vehicle});
    assert.equal(masked.motion.cabin.edge,true);assert.equal(masked.cue,null);
});
const now=1800000000000,point=[-71.1,42.34];
const graph={nearby:()=>[{edge:{way:7,heading:90},distance:3}]};
function vehicle(id,at,x){
    return {id,attributes:{current_status:'IN_TRANSIT_TO',longitude:x,latitude:point[1],bearing:90,
        current_stop_sequence:4,updated_at:new Date(at).toISOString()},relationships:{trip:{data:{id}},stop:{data:{id:'alpha'}}}};
}
test('bus comparison requires independent trips, same stop, direction and shared lane',()=>{
    const data=[1,2].map(id=>vehicle(id,now,point[0]));
    const first=T.observe(new Map(),{data},now,graph,point);
    const later=[1,2].map(id=>vehicle(id,now+75000,point[0]+.003));
    const trial=(rows,g=graph)=>T.observe(first.next,{data:rows},now+75000,g,point).estimates;
    assert.equal(trial(later).length,1);
    assert.equal(trial([later[0]]).length,0);
    assert.equal(trial(later,{nearby:()=>[{edge:{way:7,heading:90,transitLane:true},distance:1}]}).length,0);
    for(const patch of [{current_status:'STOPPED_AT'},{current_stop_sequence:5},{bearing:270},{updated_at:new Date(now).toISOString()}]){
        const bad=structuredClone(later);Object.assign(bad[0].attributes,patch);assert.equal(trial(bad).length,0);
    }
});
test('no background or out-of-region request, fixed URL and no automatic retry on 429',async()=>{
    let calls=0;
    const client=T.create(async(url,opts)=>{calls++;assert.equal(url,T.url);assert.equal(opts.credentials,'omit');return {ok:false,status:429};});
    client.sample(point,90,30,graph,false,now);client.sample([0,0],90,30,graph,true,now);assert.equal(calls,0);
    client.sample(point,90,30,graph,true,now);await new Promise(resolve=>setImmediate(resolve));
    client.sample(point,90,30,graph,true,now+90000);assert.equal(calls,1);assert(client.failed);
});
