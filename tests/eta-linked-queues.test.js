'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const eta=require('../js/eta-progress');
const lights=Array.from({length:10},(_,i)=>({kind:'signal',at:150+500*i,seconds:25}));
const route={durationSec:700,distanceMeters:5300,controls:lights,
    routeSteps:[{duration:120,distance:500},{duration:580,distance:4800}]};

test('additional reserve follows consecutive loaded signals and stays out of an earlier calm step',()=>{
    const reserve=eta.departureReserve(route);
    assert(reserve>0&&reserve<=84);
    const quote=eta.passage(route);
    assert.equal(quote.durationSec,Math.round(route.durationSec+reserve));
    assert.equal(quote.steps[0],route.routeSteps[0]);
    const charges=quote.steps[1].waits;
    assert.deepEqual(charges.map(c=>c.at),lights.slice(1).map(h=>h.at-500));
    assert(Math.abs(charges.reduce((s,c)=>s+c.seconds,0)-Math.round(reserve))<.001);
    for(const controls of [
        lights.map(c=>({...c,seconds:15})),
        lights.map((c,i)=>({...c,seconds:i%2?25:15})),
        lights.map(c=>({...c,typical:true})),
        lights.map(c=>({...c,samples:5})),
        lights.map((c,i)=>({...c,at:150+i*750}))
    ])assert.equal(eta.departureReserve({...route,controls}),0);
    for(const other of [{offline:true},{traffic:{coverage:.5}},{remainingForecast:{traffic:{coverage:.5}}}])
        assert.equal(eta.departureReserve({...route,...other}),0);
    assert.equal(eta.passage(route,{personal:true,seconds:690}).durationSec,690);
});
test('missed-cycle charges are matched by local step offset and excluded from the pressure link',()=>{
    const steps=route.routeSteps.map((s,i)=>({...s,priorWaits:lights.filter(h=>i?h.at>500:h.at<=500)
        .map(h=>({at:h.at-500*i,seconds:5}))}));
    assert.equal(eta.junctionReserve({base:700,meters:5300,controls:lights,steps}),0);
    assert.equal(eta.departureReserve({...route,routeSteps:steps}),eta.allowance(700,50));
});
test('clearing one signal and sustaining urban progress clears stale queues even on long blocks',()=>{
    const model=eta.congestion(),controls=[200,400,650,1250].map(at=>({at,kind:'signal',seconds:15}));
    const tick=(progress,speed)=>model.observe({route,eligible:true,base:700,meters:5300-progress,
        progress,speed,accuracy:5,at:t+=1000,controls,delay:80,reserve:0});
    let t=0;
    for(const m of [200,400]){
        for(let i=0;i<65;i++)tick(m-25,0);
        for(let i=1;i<=20;i++)tick(m-25+10*i,36);
    }
    assert(model.state().spillback>0);
    // Brief slow progress resets the speed clock. No crossing occurred yet.
    tick(576,5);
    for(let i=1;i<=44;i++)tick(576+5*i,18);
    assert.equal(model.state().discharged,false);
    tick(801,18);
    assert.equal(model.state().discharged,true);
    assert.equal(model.state().spillback,0);
    assert.equal(model.state().signalCount,0);
    t+=5000;tick(806,18);
    assert.equal(model.state().discharged,false);
    for(let i=1;i<=60;i++)tick(806,27);
    assert.equal(model.state().discharged,false);
});
