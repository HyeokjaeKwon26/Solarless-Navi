const test=require('node:test');
const assert=require('node:assert/strict');
const factory=require('../js/road-timing');
const peak=new Date('2026-12-15T22:15:00Z'),night=new Date('2026-12-16T08:00:00Z');
const thru={distance:1200,duration:108,highway:'primary'};
const light=at=>({kind:'signal',at,bearing:0,major:true,seconds:4});
const busy={aadt:18500,lanes:2,kFactor:.11,limitKmh:48,roadClass:4,coverage:1,volumeCoverage:.8};
const groups={4:{n:100,p50:6000,p75:8000}};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
function model({steps=[thru],items=[light(200),light(600),light(980)],rows=[busy],historical=[],group=groups}={}){
    const calls={road:0,hour:0};
    const engine=factory({
        RoadControls:{plan:()=>({controls:structuredClone(items),steps,extra:0})},
        RoadDemand:{groups:group,describe(){calls.road++;return rows;}},
        TypicalTraffic:{describe(){calls.hour++;return historical;}}
    });
    return {calls,engine,plan:(date=peak,allow=true)=>engine.plan([],steps,steps.reduce((d,s)=>d+s.duration,0),date,allow)};
}
test('a weekday urban bottleneck uses two-way demand, not a single regional factor',()=>{
    const {plan,calls}=model();
    const busyRoute=plan(),s=busyRoute.steps[0],t=busyRoute.breakdown;
    assert.deepEqual(calls,{road:1,hour:1});
    assert.ok(t.priorSec>t.cycleSec&&t.cycleSec>0);
    assert.ok(t.priorSec>model({rows:[{...busy,lanes:4}]}).plan().breakdown.priorSec);
    assert.ok(t.priorSec>model({rows:[{...busy,volumeCoverage:.6}]}).plan().breakdown.priorSec);
    assert.equal(plan(night).breakdown.priorSec,0);
    assert.equal(t.volumeCoverage,.8);
    assert.equal(t.demandCoverage,1);
    assert.equal(t.pooledCoverage,0);
    assert.equal(t.typicalCoverage,0);
    assert.ok(t.uncertaintySec>0&&t.uncertaintySec<=Math.ceil(s.duration*.3));
    close(s.priorWaits.reduce((n,w)=>n+w.seconds,0),t.cycleSec);
    close(s.priorDelta,t.priorSec);
    close(s.controlDelta,s.waits.reduce((n,w)=>n+w.seconds,0));
    close(t.controlSec,busyRoute.controls.reduce((n,h)=>n+h.seconds,0));
    close(s.duration,thru.duration+busyRoute.extra);
    close(busyRoute.extra,t.controlSec+t.roadSec+t.turnSec);
    assert.equal(thru.duration,108);
});
test('low confidence and regional substitution are distinct from direct measurements',()=>{
    const rows=[{...busy,aadt:null}];
    const pooled=model({rows}).plan().breakdown;
    assert.equal(pooled.pooledCoverage,1);
    assert.equal(pooled.volumeCoverage,0);
    assert.ok(pooled.priorSec>0&&pooled.priorSec<model().plan().breakdown.priorSec);
    assert.equal(model({rows,group:{4:{...groups[4],n:3}}}).plan().breakdown.priorSec,0);
    for(const row of [null,{...busy,coverage:.1},{...busy,lanes:0},{...busy,roadClass:1},{...busy,roadClass:7}])
        assert.equal(model({rows:[row]}).plan().breakdown.priorSec,0);
    for(const highway of ['motorway','residential','motorway_link'])
        assert.equal(model({steps:[{...thru,highway}]}).plan().breakdown.priorSec,0);
    assert.equal(model({items:[{...light(240),samples:4}]}).plan().breakdown.priorSec,0);
});
test('matched time replaces the need for any queue top-up, never stacks with live or learned delay',()=>{
    const base=model({rows:[]}).plan().steps[0].duration;
    const historical=[{coverage:.75,seconds:base*.75+12}];
    const {plan,calls}=model({historical});
    assert.equal(plan(peak,false).extra,0);
    assert.deepEqual(calls,{road:0,hour:0});
    const {steps,breakdown:t}=plan();
    close(steps[0].duration,base+12);
    close(t.typicalSec,12);
    assert.equal(t.typicalCoverage,.75);
    assert.equal(t.priorSec,0);
    assert.equal(model({historical,items:[{...light(200),samples:5}]}).plan().breakdown.typicalSec,0);
    const invalid=model({historical:[{coverage:1,seconds:Infinity}]}).plan();
    assert.equal(invalid.breakdown.typicalCoverage,0);
    assert.ok(invalid.breakdown.priorSec>0);
});
test('lane evidence beyond a region requires a signal at that same junction',()=>{
    const date=new Date(2026,11,15,17,15);
    const inter={location:[1,2],bearings:[0,90,180,270],lanes:[{valid:false},{valid:false},{valid:true}]};
    const steps=[{...thru,intersections:[inter]}];
    const signal={...light(300),lon:1,lat:2};
    const route=items=>model({rows:[],steps,items}).plan(date).breakdown;
    assert.ok(route([signal]).cycleSec>0);
    assert.equal(route([{...signal,lat:2.01}]).cycleSec,0);
    assert.equal(route([]).cycleSec,0);
    assert.equal(route([signal,{...signal,at:330}]).cycleSec,route([signal]).cycleSec);
});
test('saved clocks can be repriced without rewriting the ZIP, inflating waits or using later routes',()=>{
    const {plan,engine}=model({steps:[thru,thru],rows:[busy,busy],items:[light(300),light(1420)]});
    const before=model({steps:[thru,thru],rows:[],items:[light(300),light(1420)]}).plan();
    const timing=before.steps.map(s=>Object.freeze({group:s.timingGroup,meters:s.distance,sec:s.duration,
        roadSec:s.roadDelta,controlSec:s.controlDelta,turnSec:s.turnDelta}));
    const replay=engine.reprice([],timing,before.controls.map(Object.freeze),peak),now=plan();
    close(replay.extra,now.extra-before.extra);
    close(replay.breakdown.priorSec,now.breakdown.priorSec);
    close(replay.steps[1].priorWaits[0].at,220);
    assert.equal(engine.reprice([],null,[],peak).extra,0);
});
test('corrupt optional sources do not break baseline timing',()=>{
    const failing={describe(){throw new RangeError('optional metadata')}};
    const plan=factory({RoadControls:{plan:()=>({controls:[]})},RoadDemand:failing,TypicalTraffic:failing});
    assert.equal(plan.plan([],[thru],thru.duration,peak).extra,0);
});
