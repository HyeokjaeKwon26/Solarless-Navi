'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const E=require('../js/eta-progress'),F=require('../js/field-evidence');
function leg(hour=16){
    return {durationSec:900,distanceMeters:5000,routeSteps:[{duration:900,distance:5000}],
        controls:Array.from({length:10},(_,i)=>({kind:'signal',at:240+i*450,seconds:21})),
        timeBreakdown:{departureHour:hour,signals:10,controlSec:210,queueSec:50,uncertaintySec:65}};
}
function state(){return {recent:E.tracker(),queue:E.corridor(),pressure:E.signalPressure(),traffic:E.congestion()}}
const fix=(route,extra={})=>({route,sourceRoute:route,controls:route.controls,steps:route.routeSteps,
    at:1000,wall:1000,progress:0,eligible:true,accuracy:5,speed:12,base:900,meters:5000,snap:2,...extra});

test('peak budget prices only the unpriced gap, with a 10%/180 s cap, and never mutates road time',()=>{
    const route=leg(),copy=structuredClone(route),plan=E.peakPlan(route);
    assert(plan.extra>0&&plan.extra<=90);
    assert.equal(E.departureReserve(route),plan.ordinary+plan.extra);
    assert.equal(E.departureReserve(route,2500),0);
    assert.equal(E.passage(route).durationSec,Math.round(route.durationSec+plan.ordinary+plan.extra));
    assert.deepEqual(route,copy);
    const high=leg();high.timeBreakdown.queueSec=80;
    assert.equal(E.peakPlan(high).extra,E.peakPlan(high).lower);
    assert(E.peakPlan(high).extra<=plan.extra);
    const paid=leg();paid.timeBreakdown.controlSec=320;
    assert.equal(E.peakPlan(paid).extra,0);
    const capped=leg();capped.timeBreakdown.controlSec=100;
    const cap=E.peakPlan(capped);
    assert.equal(cap.extra,Math.floor(.1*Math.round(900+cap.ordinary)));
    const long=leg();long.durationSec=2400;long.timeBreakdown.controlSec=60;
    assert.equal(E.peakPlan(long).extra,180);
    const band=E.scenario(route,900+plan.extra);
    assert(band.low<=900&&band.high>=900+plan.upper);
    assert.equal(E.scenario(route,120),null);
});
test('honours selected departure hour and refuses to count duplicate heads, observed, sparse or personal delays',()=>{
    for(const h of [7,9,14,18])assert(E.peakPlan(leg(h)));
    for(const h of [6,10,13,19,NaN,null])assert.equal(E.peakPlan(leg(h)),null);
    for(const patch of [{distanceMeters:12000},{offline:true},{traffic:{coverage:.1,observedRanges:[[20,40]]}},
        {remainingForecast:{traffic:{coverage:.2}}},{durationSec:300}])assert.equal(E.peakPlan({...leg(),...patch}),null);
    for(const patch of [{typicalCoverage:.2},{learnedStops:1},{queueSec:NaN},{controlSec:-1}]){
        const x=leg();Object.assign(x.timeBreakdown,patch);assert.equal(E.peakPlan(x),null);
    }
    for(const patch of [{at:241},{samples:1},{measured:true},{typical:true}]){
        const x=leg();Object.assign(x.controls[1],patch);assert.equal(E.peakPlan(x),null);
    }
    const x=leg();assert(E.peakPlan(x));x.traffic={coverage:1};assert.equal(E.peakPlan(x),null);
    assert.equal(E.passage(leg(),{seconds:780,personal:true}).durationSec,780);
});
test('first GPS quote follows the current leg, never duplicates measured delay or restores a cleared queue',()=>{
    const r=leg(),s=state(),x=E.estimateFix(s,fix(r));
    assert.equal(Math.round(x.seconds),Math.round(900+E.departureReserve(r)));
    assert.equal(x.observed+x.prior,x.delay);
    const next=leg(20);assert.equal(E.estimateFix(s,fix(next,{at:2000,wall:2000})).prior,0);
    for(const f of [{eligible:false},{snap:16},{interrupted:true},{accuracy:31},{meters:45}])
        assert.equal(E.estimateFix(state(),fix(r,f)).prior,0);
    for(const [known,release] of [[130,false],[-15,false],[0,true]]){
        const s=state();s.traffic={observe:()=>known,state:()=>({release})};
        const value=E.estimateFix(s,fix(r,{progress:200,meters:4800}));
        assert.equal(value.delay,known);assert.equal(value.prior,0);
    }
    const q=state();q.traffic={observe:()=>0,state:()=>({})};
    const half=E.estimateFix(q,fix(r,{progress:2500,meters:2500,base:450}));
    assert.equal(half.delay,E.peakPlan(r).extra/2);
});
test('observed personal stop accounting does not subtract GPS gaps, traffic, uncertain access, moving or resumed fixes',()=>{
    const session={started:1000,ended:101000,reason:'arrived'};
    const at=(s,p={})=>({at:s*1000,route:0,paused:true,pauseReason:'fuel',speed:0,accuracy:4,...p});
    const rows=[at(1),at(3),at(13),at(14,{resumed:true}),at(15,{speed:9}),at(16,{pauseReason:'access'}),
        at(17,{pauseReason:'access'}),at(18,{paused:false}),at(19,{paused:false}),at(20),at(21,{accuracy:27}),
        at(22),at(23,{pauseReason:'parking'}),at(26,{pauseReason:'parking'})];
    assert.deepEqual(F.etaAudit(session,rows),{elapsedSec:100,observedPersonalSec:5,excludingObservedSec:95});
    const sample={at:11000,valid:true,eta:{paceEligible:true,hudSec:92,beforePeakSec:80}};
    const audit=F.etaAudit(session,[sample,{...sample,at:12000}]);
    assert.deepEqual(audit.live,{samples:1,withPeakMae:2,withoutPeakMae:10});
    assert.equal(F.etaAudit({...session,reason:'stopped'},[sample]).live,undefined);
    assert.equal(F.etaAudit({...session,guidance:{events:[{kind:'reroute-start',reason:'destination-change'}]}},[sample]).live,undefined);
});
