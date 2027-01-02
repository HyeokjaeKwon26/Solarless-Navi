'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const J=require('../js/journey-upgrades'),N=require('../js/navigation-guidance');
const E=require('../js/eta-progress'),A=require('../js/auto-roads'),R=require('../js/road-controls');
const step=(type,distance,name='A',props={})=>({name,distance,maneuver:{type,...props}});
const route=(distanceMeters,durationSec)=>({distanceMeters,durationSec,isNight:true,
    analyzed:{coordinates:[[0,0],[0,.001]]},routeSteps:[step('depart',distanceMeters),step('arrive',0)]});
test('night near-tie keeps a selectable fastest route and respects time, safety and solar choices',()=>{
    const fastest=route(29271.5,1951),short=route(19835,1972),routes={fastest,all:[fastest,short]};
    assert.equal(J.preference(routes,'fastest',5),short);
    assert.equal(J.preference(routes,'glareFree',5),short);
    assert.equal(routes.fastest,fastest);
    assert.equal(J.preference(routes,'fastest',0),fastest);
    for(const change of [{isNight:false},{traffic:{blocked:true}},{traffic:{coverage:.2}},{durationSec:2012},
        {routeSteps:[]},{routeSteps:[step('turn',150,'A',{modifier:'uturn'})]},{distanceMeters:28500},{offline:true}]){
        assert.equal(J.preference({fastest,all:[fastest,{...short,...change}]},'fastest',5),fastest);
    }
    const solar=route(21000,2040);
    assert.equal(J.preference({...routes,shade:solar},'shade',5),solar);
});
test('through option only wins for a verified short return and never fabricates a road',()=>{
    const fastest=route(6000,600),straight=route(6050,610);
    fastest.routeSteps=[step('depart',2800),step('off ramp',50,'',{bearing_before:347}),
        step('fork',60,''),step('continue',3090,'A',{bearing_after:2})];
    assert.equal(J.connectorCount(fastest),1);
    assert.equal(J.preference({fastest,all:[fastest]},'fastest',2),fastest);
    assert.equal(J.preference({fastest,all:[fastest,straight]},'fastest',2),straight);
    fastest.routeSteps[3].name='B';
    assert.equal(J.connectorCount(fastest),0);
    fastest.routeSteps[3].name='A';fastest.routeSteps[2].distance=300;
    assert.equal(J.connectorCount(fastest),0);
});
const light=at=>({at,kind:'signal'});
test('late signals exclude priced, duplicate, paid and passed approaches and expire at arrival',()=>{
    const r={routeSteps:[{distance:5000,duration:410}],controls:[light(2000)]};
    const ctrl=[light(1990),light(3000),light(3050),{...light(4000),seconds:5}];
    assert.equal(E.lateSignals(r,ctrl,0,500,0),0);
    assert.equal(E.lateSignals(r,ctrl,1500,500,0),10);
    assert.equal(E.lateSignals(r,ctrl,1500,500,10),0);
    assert.equal(E.lateSignals(r,ctrl,1500,30,0),0);
    assert.equal(E.lateSignals(r,ctrl,3010,500,0),0);
    assert.equal(E.lateSignals({...r,traffic:{coverage:.2}},ctrl,1500,500,0),0);
    assert.equal(E.lateSignals({...r,staticTiming:false},ctrl,1500,500,0),0);
    assert.equal(E.approachPlan(r,ctrl),E.approachPlan(r,ctrl));
    assert.equal(E.approachPlan(r,ctrl.concat(light(4300))).charges.length,2);
});
test('urban approaches after a fast road enter the estimate gradually without charging highway crossings',()=>{
    const r={routeSteps:[{distance:15000,duration:550},{distance:5000,duration:400}],controls:[]};
    const ctrl=[light(14600),light(16100),light(17900)];
    assert.equal(E.approachPlan(r,ctrl).charges.length,2);
    const at=p=>E.lateSignals(r,ctrl,p,900,0);
    assert.equal(at(3000),0);assert.ok(at(7000)>0&&at(7000)<at(11000));assert.equal(at(18000),0);
});
test('rejoin retires only a passed connector with confirming course, keeping a separate next turn',()=>{
    const point=m=>[0,m/111195];
    const r={analyzed:{coordinates:[point(0),point(120),point(300)]},
        maneuvers:[{location:point(32),type:'off ramp'},{location:point(119),type:'continue'},{location:point(134),type:'turn'}]};
    const previous={snap:{timestamp:1000,progressMeters:35},result:{reason:'unmatched'}};
    const snap={timestamp:5000,progressMeters:120,distMeters:6.9,isSnapped:true,heading:337,remainingMeters:180};
    const fix={timestamp:5000,speedKmh:60,accuracy:3.8,heading:337};
    const check=(changes={},overrides={})=>N.confirmMatch({...snap,...overrides},{...fix,...changes},previous,r).result;
    assert.equal(N.next(r,snap).type,'continue');
    assert.equal(N.next(r,check()).type,'turn');
    assert.equal(check().progressMeters,120);
    assert.ok(!check({heading:45}).throughRejoin);
    assert.ok(!check({accuracy:18}).throughRejoin);
    assert.ok(!check({},{progressMeters:118}).throughRejoin);
    assert.ok(!check({},{isSnapped:false}).isSnapped);
});
test('close cue stays inside three seconds and a 60 m ceiling',()=>{
    assert.ok(N.closeCue(36.097,52.1));assert.ok(!N.closeCue(52,52.1));
    assert.ok(!N.closeCue(60.1,110));assert.ok(!N.closeCue(25,8));
});
test('reroute preserves the named first instruction at the boundary of the short cue',()=>{
    assert.equal(N.closeCue(25,36,true),false);
    assert.equal(N.closeCue(25,36,false),true);
});
test('one short retry covers the route ahead with overlap before the next window',()=>{
    const line=Array.from({length:21},(_,i)=>[-71,42+i*.009]);
    const a=A.windowAt(line),b=A.windowAt(line,0,true,true);
    assert.ok(b.part.at(-1)[1]<a.part.at(-1)[1]);assert.equal(b.next,2200);
    assert.ok(A.windowAt(line,b.next).part[0][1]<b.part.at(-1)[1]);
    assert.equal(A.plan(line,0,[],Date.now(),true,true).next,b.next);
});
test('validation distinguishes a loaded empty tile from unknown controls',()=>{
    const r={analyzed:{coordinates:[[1,1],[1.1,1.1]]}};
    assert.equal(R.coverage(r).loaded,0);R.register('2_2',[]);
    assert.deepEqual(R.coverage(r),{cells:1,available:1,loaded:1,pending:0});
});
