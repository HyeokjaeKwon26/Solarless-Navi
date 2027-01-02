'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {retention,create,monitorGain}=require('../js/live-alternatives');
test('small fluctuations do not withdraw a suggestion, stale or vanished benefit does',()=>{
    const hold=retention(60);
    for(let i=0;i<20;i++)assert(hold(i%2?59:61,i,i*1000));
    assert.equal(hold(30,21,21000),false);
    const steady=retention(60);
    assert(steady(40,1,0));assert(steady(40,1,1000));assert(steady(40,2,2000));
    assert(!steady(40,3,3000));
    const stale=retention(60);assert(stale(31,1,0));assert(!stale(31,1,5000));
    assert.equal(hold(NaN,3,5000),false);
});
test('use a new already available solar forecast once per change, never amplify stale benefits',()=>{
    let work=0;
    const s={progress:0,fixAt:0,route:{}};
    const check=monitorGain({reason:'glare',glare:80,route:{analyzed:{strongSeconds:20}}},s,x=>{work++;return x;});
    assert.equal(check(s,0).gain,80);
    s.route.remainingForecast={at:1000,progressMeters:1,analyzed:{strongSeconds:65}};
    assert.equal(check({...s,fixAt:1000},1000).actionable,false);
    assert.equal(check({...s,fixAt:2000},2000).gain,45);
    assert.equal(check({...s,fixAt:3000},3000),null);
    assert.equal(work,2);
});
test('falling queue estimate updates text without repeating speech, network search, or committing a weak switch',async()=>{
    const s={live:true,realtime:true,mode:'fastest',budget:1,route:{},session:1,start:{},end:{lat:1,lng:2},
        meters:3000,turn:800,progress:100,accuracy:7,snapped:true,fixAt:0,delay:100};
    let shown=null,offers=0,searches=0,updates=0;
    const candidate={durationSec:790,analyzed:{}};
    const ctrl=create({now:()=>s.fixAt,state:()=>s,aligned:()=>true,metrics:()=>({}),key:()=>1,remaining:()=>({duration:900}),
        search:async()=>{searches++;return {baseline:{durationSec:900,analyzed:{}},data:{routes:{fastest:candidate,all:[candidate]}}};},
        display:v=>{shown=v;if(v)offers++;},refresh:()=>updates++,commit:()=>assert.fail('unexpected change')});
    await ctrl.tick();s.fixAt=60000;await ctrl.tick();assert.equal(shown.minimum,75);assert.equal(shown.saved,110);
    s.delay=60;s.fixAt+=1000;await ctrl.tick();assert.equal(shown.saved,70);assert(shown.rechecking);
    assert.equal(ctrl.listen(),null);assert.equal(updates,1);
    s.delay=90;s.fixAt+=1000;await ctrl.tick();assert(!shown.rechecking);
    s.delay=0;s.fixAt+=1000;await ctrl.tick();assert.equal(shown,null);
    assert.equal(searches,1);assert.equal(offers,1);
});
