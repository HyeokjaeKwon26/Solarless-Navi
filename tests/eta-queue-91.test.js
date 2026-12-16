'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const ETA=require('../js/eta-progress');
const {remaining,inspect,adherence}=require('../tools/compare-eta-releases.cjs');
const learning=require('../js/eta-learning');
const controls=Array.from({length:15},(_,i)=>({at:50+i*100,kind:'signal'}));
const input={route:'main',accuracy:4,eligible:true,pace:0,controls,steps:[{meters:9000,group:'arterial'}]};
function prime(){
    const m=ETA.corridor();
    let last=0;
    for(let i=0;i<=250;i++){
        const progress=Math.floor(i/60)*100+Math.min(i%60,20)*5;
        last=m.observe({...input,at:1000*i,speed:i%60<20?18:0,progress,base:1000-progress/6,meters:9000-progress});
    }
    assert.ok(last>20);
    return m;
}
test('one long queue cannot keep increasing estimates downstream, a new approach releases the cap',()=>{
    const m=prime();
    const tick=(i,progress,speed)=>m.observe({...input,at:i*1000,speed,progress,base:925,meters:9000-progress});
    for(let i=251;i<310;i++)tick(i,450,0);
    const a=tick(310,450,0);
    assert.ok(m.state().limited);
    assert.ok(tick(311,450,0)<=a);
    for(let i=312;i<=321;i++)tick(i,450+(i-311)*8,29);
    assert.equal(m.state().limited,false);
    m.reset();
    assert.deepEqual(m.state(),{limited:false,clearing:false});
});
test('fast release requires consistent motion after a road change, never a single GPS spike',()=>{
    const m=prime();
    const tick=i=>m.observe({...input,route:'new',controls:[],at:1000*(251+i),speed:40,
        progress:11*i,base:900-i,meters:7000-11*i});
    tick(0);tick(1);assert.equal(m.state().clearing,false);
    for(let i=2;i<=5;i++)tick(i);
    const prior=tick(6);
    assert.ok(m.state().clearing);
    assert.ok(prior-tick(7)>5);
    assert.equal(m.observe({...input,accuracy:64,pace:0}),0);
    assert.equal(m.state().clearing,false);
});
test('scenario bounds narrow as progress accumulates, exclude live data and very short legs',()=>{
    const r={durationSec:1200,timeBreakdown:{signals:15,uncertaintySec:240}};
    assert.deepEqual(ETA.scenario(r,1200),{low:960,high:1440});
    assert.deepEqual(ETA.scenario(r,620,600),{low:500,high:740});
    assert.equal(ETA.scenario(r,150,150),null);
    assert.equal(ETA.scenario({...r,traffic:{coverage:.1}},1200),null);
    assert.equal(ETA.scenario({...r,offline:true},1200),null);
    assert.equal(ETA.scenario({...r,timeBreakdown:{uncertaintySec:240}},1200),null);
});
test('geometry, wait locations and model generation remain distinct from personal trip clocks',()=>{
    const r={durationSec:500,analyzed:{coordinates:[[0,0],[0,.01]]},timeBreakdown:{roadSec:40}};
    assert.notEqual(learning.routeKey(r),learning.routeKey({...r,timeBreakdown:{roadSec:40,priorSec:10}}));
    const steps=[{distance:100,priorDelta:25,priorWaits:[{at:25,seconds:15}],cycleDelta:15},{distance:100,typicalDelta:20}];
    assert.equal(remaining(steps,0),45);
    assert.equal(remaining(steps,50),25);
    assert.equal(remaining(steps,150),10);
    assert.equal(remaining(steps,200),0);
    const fixes=[{lng:0,lat:0,at:1},{lng:0,lat:.01,at:3000}];
    assert.equal(adherence(r.analyzed.coordinates,fixes).share,100);
    assert.equal(adherence(r.analyzed.coordinates,[fixes[0],{...fixes[1],at:30000}]).share,0);
});
test('manual stops and missing geometry never silently enter arrival MAE',()=>{
    const [leg]=inspect({session:{reason:'stopped',started:1,ended:1001},routes:[],rows:[]},ETA);
    assert.equal(leg.confirmed,false);assert.equal(leg.elapsed,null);
    assert.equal(leg.initialRepriced,null);assert.deepEqual(leg.rows,[]);
});
