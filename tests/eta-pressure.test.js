'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/eta-progress');
const steps=[{distance:2000,priorWaits:[{at:1500,seconds:12}]},{distance:3000,priorWaits:[{at:500,seconds:14}]}];
const controls=Array.from({length:12},(_,i)=>({kind:'signal',at:1800+i*120}));
const sample=(t,opts={})=>({route:'A',eligible:true,at:t*1000,accuracy:4,base:900,progress:0,speed:0,delay:0,steps,controls,...opts});
test('residual allowance only uses remaining signal evidence and is bounded',()=>{
    assert.equal(E.remainingCycles(steps),26);
    assert.equal(E.remainingCycles(steps,1500),14);assert.equal(E.remainingCycles(steps,2500),0);
    assert.equal(E.allowance(900,160),90);assert.equal(E.allowance(350,26),0);
    assert.equal(E.allowance(900,0),0);assert.equal(E.allowance(900,NaN),0);
});
test('live delay, personalization, inaccurate fixes and missing priors cannot double charge',()=>{
    const a=E.signalPressure();
    assert.equal(a.observe(sample(1)),26);
    assert.equal(a.observe(sample(2,{delay:15})),11);
    for(const v of [{delay:40},{eligible:false},{delay:-10},{accuracy:35},{steps:[]}])
        assert.equal(a.observe(sample(3,v)),0);
});
test('single long stop suppresses the extra allowance during the clearing interval',()=>{
    const a=E.signalPressure();
    for(let t=0;t<=65;t++)a.observe(sample(t));
    assert.equal(a.state().signalBlocked,true);
    for(let t=66;t<=135;t++)assert.equal(a.observe(sample(t,{progress:(t-65)*8,speed:30})),0);
    assert.equal(a.observe(sample(136,{eligible:false})),0);
    assert.equal(a.state().signalClusters,0);
});
test('separate queues build a short lived reserve and reset after a GPS gap',()=>{
    const a=E.signalPressure();let sec=0,progress=0;
    for(let t=0;t<=170;t++){
        const speed=t<20||t>=70&&t<95?0:30;
        progress+=speed?8:0;
        const result=a.observe(sample(t,{progress,speed,base:900-progress/12}));
        if(t===101)assert.equal(result,26);
        if(t===110)sec=result;
        if(t===170)assert.equal(result,26);
    }
    assert.equal(a.state().signalClusters,2);assert.ok(sec>26&&sec<=120);
    a.observe(sample(199));assert.equal(a.state().signalClusters,0);
});
