'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const E=require('../js/eta-progress'),S=require('../js/segment-eta'),L=require('../js/eta-learning');
const timing=require('../js/road-timing');
const {crossing,restored}=require('../tools/compare-passage.cjs');
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} vs ${b}`);
const lights=Array.from({length:9},(_,i)=>({kind:'signal',at:3400+i*220,seconds:18}));
const steps=[{distance:3000,duration:300},{distance:3000,duration:500,
    waits:lights.map(h=>({at:h.at-3000,seconds:h.seconds}))}];
const leg={durationSec:800,distanceMeters:6000,routeSteps:steps,controls:lights,
    timeBreakdown:{signals:9,uncertaintySec:140,queueTailSec:30}};

test('approach timing includes a later cluster once and localizes reserve after the quiet part',()=>{
    const before=structuredClone(leg);
    const reserve=E.departureReserve(leg);
    assert.ok(reserve>0&&reserve<100);
    assert.equal(E.departureReserve(leg,5600),0);
    const clock=E.passage(leg);
    assert.equal(clock.durationSec,Math.round(800+reserve));
    assert.equal(clock.spreadSec,140);
    assert.equal(clock.lateSec,170);
    assert.equal(clock.steps[0],steps[0]);
    assert.ok(clock.steps[1].waits.length>steps[1].waits.length);
    close(clock.steps[1].waits.reduce((n,w)=>n+w.seconds,0),162+clock.durationSec-800);
    close(crossing(clock,3000),300);close(crossing(clock,6000),clock.durationSec);
    assert.deepEqual(leg,before);
    assert.equal(E.departureReserve({...leg,controls:lights.map(h=>({...h,at:3700}))}),0);
    assert.equal(E.departureReserve({...leg,controls:lights.map(h=>({...h,samples:5}))}),0);
    assert.equal(E.departureReserve({...leg,controls:lights.map(h=>({...h,typical:true}))}),0);
    for(const extra of [{offline:true},{traffic:{coverage:.5}},{remainingForecast:{traffic:{coverage:1}}}]){
        const r={...leg,...extra};
        assert.equal(E.departureReserve(r),0);
        assert.equal(E.passage(r,{signalSec:90,seconds:890}).durationSec,800);
    }
});
test('cycle allowance and clustered signal reserve use the maximum and never inflate the learning clock',()=>{
    const r={...leg,routeSteps:[{...steps[0],priorWaits:[{at:1000,seconds:70}]},steps[1]]};
    const clock=E.passage(r);
    assert.equal(clock.durationSec,870);
    close(crossing(clock,999),99.9);
    close(crossing(clock,1000),170);
    close(crossing(clock,6000),870);
    assert.equal(r.routeSteps[0].duration,300);
    assert.equal(E.passage({...r,durationSec:0}),null);
    assert.equal(E.passage({...r,routeSteps:undefined}).steps,undefined);
});
test('a live refresh applies only the residual delay to the already adjusted untravelled segments',()=>{
    const path=[100,500,120].map(segmentDurationSec=>({segmentDurationSec}));
    close(E.passageScale(path,0,0,720),1);
    close(E.passageScale(path,1,.5,370),1);
    close(E.passageScale(path,1,.5,407),1.1);
    close(E.passageScale(path,2,0,90),.75);
    assert.equal(E.passageScale(path,2,.9,30),1);
    assert.equal(E.passageScale(path,1,0,null),1);
    assert.equal(E.passageScale([],0,0,90),1);
    assert.equal(E.passageScale(path,0,0,1e6),2);
});
test('typical speed already contains wait loss so a matched step does not receive extra missed cycles',()=>{
    const model=timing({
        RoadControls:{plan:()=>({controls:structuredClone(lights)})},
        TypicalTraffic:{describe:()=>[{coverage:.9,seconds:500}]}
    });
    const plan=model.plan([], [{distance:6000,duration:600}],600,new Date());
    assert.equal(plan.breakdown.typicalCoverage,.9);
    assert.ok(plan.controls.every(h=>h.typical));
    assert.equal(E.departureReserve({...leg,controls:plan.controls}),0);
});
test('two moderate, clear crossings release old spillback without requiring motorway speed',()=>{
    const q=E.congestion();
    const controls=Array.from({length:9},(_,i)=>({at:200+i*200,kind:'signal',seconds:15}));
    const p={eligible:true,base:900,meters:6000,delay:90,reserve:0,accuracy:6,route:{},controls};
    let t=0;
    const tick=(progress,speed)=>q.observe({...p,at:t+=1000,speed,progress});
    for(const m of [200,400]){
        for(let i=0;i<75;i++)tick(m-25,0);
        for(let i=1;i<=20;i++)tick(m-25+i*10,36);
    }
    assert.ok(q.state().spillback>0);
    for(let i=1;i<=12;i++)tick(575+i*6,21.6);
    assert.equal(q.state().discharged,false);
    for(let i=13;i<=82;i++)tick(575+i*6,21.6);
    assert.equal(q.state().discharged,true);
    assert.equal(q.state().spillback,0);
    assert.equal(q.state().signalCount,0);
    for(let i=0;i<15;i++)tick(1067,0);
    assert.equal(q.state().discharged,false);
    assert.equal(q.state().release,false);
});
test('opt-in shared route timing uses cumulative ETA for the next time slot',()=>{
    const raw=[[0,0],[.003,0],[.04,0]],now=new Date(2026,9,26,7,56).getTime();
    const r={durationSec:800,analyzed:{coordinates:raw},
        raw:{legs:[{steps:steps.map((s,i)=>({duration:s.duration,geometry:{coordinates:raw.slice(i,i+2)}}))}]},
        routeSteps:steps};
    const part=S.segments(r)[1],later=now+300000;
    const rows=Array.from({length:5},(_,i)=>({key:part.key,trip:i,
        at:later-(i+1)*604800000,slot:L.slot(later),base:500,actual:600}));
    const estimate=S.profile(rows,r,now);
    assert.equal(estimate.applied,true);
    assert.deepEqual(estimate.stepDurations,[300,600]);
    const clock=E.passage(r,{seconds:900,personal:true,low:850,high:1000,stepDurations:estimate.stepDurations});
    assert.equal(clock.spreadSec,50);
    assert.equal(clock.lateSec,100);
    assert.equal(clock.steps[0],steps[0]);
    close(crossing(clock,3000),300);
    close(crossing(clock,6000),900);
    assert.equal(steps[1].waits[0].seconds,18);
});
test('fuel stop, unclassified stop, signal and traffic histories remain separate',()=>{
    const r={...leg,analyzed:{coordinates:[[0,0],[.01,0]]},durationSec:200};
    for(const kind of ['temporary-stop','long','signal','live']){
        let at=Date.now();
        const learner=L.create({getItem:()=>null,setItem(){}},()=>at);
        learner.enable(true);learner.start(r,at);
        for(let i=0;i<=20;i++){
            learner.sample(kind==='live'?{...r,traffic:{coverage:1}}:r,
                {timestamp:at+=10000,isSnapped:true,progressMeters:kind==='signal'?3380:500,
                    speedKmh:i<13?0:28,reason:kind==='temporary-stop'&&i===1?'temporary-stop':undefined});
        }
        assert.equal(learner.finish(r,true),kind==='signal',kind);
    }
});
test('paired replay rejects truncated clocks and does not mutate historical exports',()=>{
    const archive={initialSec:800,timeBreakdown:{cycleSec:48},controls:lights,
        timing:[{sec:300,meters:3000},{sec:500,meters:3000,controlSec:162,priorSec:50}]};
    const original=structuredClone(archive);
    const replay=restored(archive);
    assert.equal(E.remainingCycles(replay.routeSteps),48);
    assert.equal(E.remainingCycles(restored(archive,'zero').routeSteps),0);
    assert.deepEqual(archive,original);
    assert.equal(restored({...archive,initialSec:1500}),null);
    assert.equal(restored({...archive,timeBreakdown:{learnedStops:2}}),null);
});
