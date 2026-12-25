'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/eta-progress');
const {restored}=require('../tools/compare-passage.cjs');
const {review}=require('../tools/compare-eta119.cjs');

function signalStreet(){
    return {durationSec:900,distanceMeters:4000,
        controls:Array.from({length:10},(_,i)=>({at:200+i*400,kind:'signal',seconds:20})),
        routeSteps:Array.from({length:10},()=>({distance:400,duration:90,timingGroup:'arterial',
            priorWaits:[{at:200,seconds:1}]})),
        timeBreakdown:{controlSec:200,signals:10,cycleSec:10,priorSec:12,queueSec:65,demandCoverage:.85}};
}
test('mapped cycle cost is debited once, running time is separate and quote equals passage clock',()=>{
    const r=signalStreet(),saved=structuredClone(r);
    const estimate=E.departureReserve(r);
    // Ten close approaches, 50% excess loading and ten priced seconds.
    assert.equal(estimate,22.5*10*.5-10);
    const travel=E.passage(r);
    assert.equal(travel.durationSec,Math.round(900+estimate));
    assert.equal(Math.round(travel.steps.reduce((n,s)=>n+s.duration,0)),travel.durationSec);
    assert.deepEqual(r,saved);
    r.timeBreakdown.priorSec+=1;
    assert.equal(E.departureReserve(r),estimate);
    r.timeBreakdown.controlSec=350;
    assert.ok(E.departureReserve(r)<estimate);
    r.timeBreakdown.controlSec=360;
    assert.equal(E.arterialPlan(r),null);
});
test('scarce coverage interpolates and departure does not reprice measured, local or quiet roads',()=>{
    const r=signalStreet(),b=r.timeBreakdown;
    const full=E.departureReserve(r);
    b.demandCoverage=0;
    const none=E.departureReserve(r);
    b.demandCoverage=.25;
    assert.equal(E.departureReserve(r),(full+none)/2);
    for(const change of [
        r=>r.controls.forEach(h=>{h.measured=true;}),
        r=>r.controls.forEach(h=>{h.typical=true;}),
        r=>r.controls.forEach(h=>{h.samples=4;}),
        r=>r.routeSteps.forEach(s=>{s.timingGroup='local';}),
        r=>{r.timeBreakdown.queueSec=40;},
        r=>{r.traffic={coverage:1};}
    ]){
        const candidate=signalStreet();change(candidate);
        assert.equal(E.arterialPlan(candidate),null);
    }
});
test('a steady low-speed recovery retires repeated delay on a long block without a new crossing',()=>{
    const route={},controls=[200,400,1200,1400,1700,2100].map(at=>({kind:'signal',at,seconds:15}));
    function queues(){
        const q=E.congestion();
        let at=0;
        const tick=(progress,speed)=>q.observe({route,eligible:true,base:700,meters:5000-progress,
            progress,speed,controls,accuracy:5,at:at+=1000,delay:90,reserve:0});
        for(const light of [200,400]){
            for(let i=0;i<80;i++)tick(light-25,0);
            for(let i=1;i<=20;i++)tick(light-25+10*i,36);
        }
        tick(576,5);
        return {q,tick};
    }
    const {q,tick}=queues();
    assert.equal(q.state().signalCount,2);
    const first=q.state().spillback;
    let final;
    for(let i=1;i<=50;i++){
        final=tick(576+5*i,18);
        if(i===20)assert.equal(q.state().spillback,first);
        if(i===30)assert(q.state().spillback>0&&q.state().spillback<first);
    }
    assert.equal(q.state().spillback,0);
    assert.equal(q.state().signalCount,0);
    assert(final>=0&&final<10);
    tick(827,0);
    assert.equal(q.state().spillback,0);
    const spike=queues();
    for(let i=1;i<=50;i++)spike.tick(576,30);
    assert.equal(spike.q.state().signalCount,2);
    const crawl=queues();
    let progress=576;
    for(let cycle=0;cycle<4;cycle++){
        for(let i=0;i<8;i++)crawl.tick(progress+=5,18);
        for(let i=0;i<10;i++)crawl.tick(progress,0);
        assert.equal(crawl.q.state().signalCount,2);
        assert.equal(crawl.q.state().spillback,first);
    }
});
test('missing per-step cycle arrays in a mixed export do not charge a rolling-only step',()=>{
    const timing=[{sec:200,meters:1000,priorSec:10},{sec:300,meters:1500,
        priorSec:20,priorWaits:[{at:400,seconds:15}]}];
    const r=restored({initialSec:500,timing,timeBreakdown:{cycleSec:15},controls:[]});
    assert.equal(E.remainingCycles(r.routeSteps),15);
    assert.equal(E.remainingCycles(r.routeSteps,1400),0);
});
test('manual stops are excluded and an older HUD without a route clock is not a paired prediction',()=>{
    const first={session:{reason:'arrived',started:1,ended:105001},routes:[],
        rows:[{valid:true,route:0,at:5001,eta:{hudSec:80}}]};
    const stopped={...first,session:{...first.session,reason:'stopped'}};
    const study=review([first,stopped],E);
    assert.equal(study.observedFirstHud.n,1);
    assert.equal(study.observedFirstHud.mae,20);
    assert.equal(study.all.departure.reference,null);
    assert.equal(study.all.departure.candidate,null);
});
