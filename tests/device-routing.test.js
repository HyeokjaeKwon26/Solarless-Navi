'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const G=require('../js/road-network');
const D=require('../js/device-routing');

const node=(id,lon,lat,tags)=>({type:'node',id,lon,lat,tags});
const way=(id,nodes,tags)=>({type:'way',id,nodes,tags:{name:'Road '+id,highway:'residential',...tags}});
const rule=(kind,via,extra={},to=20)=>({type:'relation',id:55,tags:{type:'restriction',restriction:kind,...extra},
    members:[{role:'from',type:'way',ref:10},...via.map(ref=>({role:'via',type:ref<10?'node':'way',ref})),
        {role:'to',type:'way',ref:to}]});
const graph=(extra=[],pack={})=>G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],
    elements:[node(1,0,0),node(2,.001,0),node(3,.002,0),node(4,.001,.001),
        way(10,[1,2]),way(20,[2,4]),way(30,[2,3]),...extra],...pack},Date.now(),{device:true});
const start=[.0003,0],end=[.001,.0008],east=[.0018,0];
const base=(g,s=start,t=end,opts={})=>D.plan(g,s,t,opts)?.routes[0];

test('device steps partition the exact route, with turn cost, names and directed maneuvers',()=>{
    const g=graph(),r=base(g);
    assert.ok(r.device&&!r.offline);
    const steps=r.legs[0].steps;
    assert.deepEqual(steps.map(s=>s.maneuver.type),['depart','turn','arrive']);
    assert.equal(steps[1].maneuver.modifier,'left');
    assert.equal(steps[1].maneuver.bearing_after,0);
    assert.deepEqual(steps[1].maneuver.location,g.nodes.get(2));
    assert.deepEqual(steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),r.geometry.coordinates);
    assert.ok(Math.abs(r.duration-r.distance*3.6/25-3)<.001);
    assert.equal(steps.reduce((n,s)=>n+s.duration,0),r.duration);
    assert.equal(base(g,[.0001,0],[.0009,0]).legs[0].steps.length,2);
    assert.equal(base(g,start,end,{heading:270}),undefined);
    assert.equal(base(g,start,end,{heading:NaN}),undefined);
    assert.equal(base(g,start,[.0013,.0008]),undefined);
    assert.equal(base(g,[.0003,.00013],end),undefined);
});

test('unbranched bends do not invent turns; ambiguous parallels and equal exits defer',()=>{
    const nodes=[node(1,0,0),node(2,.001,0),node(3,.001,.001)];
    const elements=[...nodes,way(10,[1,2],{name:'Broadway'}),way(11,[2,3],{name:'Broadway'})];
    const r=base(graph([],{elements}));
    assert.deepEqual(r.legs[0].steps.map(s=>s.maneuver.type),['depart','arrive']);
    const ambiguous=graph([node(5,0,.00005),node(6,.001,.00005),way(90,[5,6])]);
    assert.equal(base(ambiguous,[.0003,.00002],end),undefined);
    const split=graph([node(5,.002,.00014),way(90,[2,5])]);
    assert.equal(base(split,start,east),undefined);
});

test('node-only and node-no restrictions never become a device turn, including timed ones',()=>{
    assert.equal(base(graph([rule('no_left_turn',[2])])),undefined);
    const only=graph([rule('only_left_turn',[2])]);
    assert.equal(base(only,start,east),undefined);
    assert.ok(base(only));
    const timed=graph([rule(undefined,[2],{'restriction:conditional':'no_left_turn @ (Mo-Fr 07:00-09:00; PH off)'})]);
    assert.equal(base(timed),undefined);
    assert.ok(base(timed,start,east));
    const timedOnly=graph([rule(undefined,[2],{'restriction:conditional':'only_left_turn @ (Mo-Fr 07:00-09:00)'})]);
    assert.equal(base(timedOnly,start,east),undefined);
    assert.equal(base(timedOnly),undefined);
    const mixed=graph([rule(undefined,[2],{'restriction:conditional':'no_left_turn @ (Mo); only_right_turn @ (Tu)'})]);
    assert.equal(base(mixed,start,east),undefined);
    assert.equal(base(graph([rule('no_left_turn',[2],{},99)]),start,east),undefined);
    assert.equal(base(graph([rule('no_left_turn',[6])])),undefined);
});

test('restricted via-way chains block the entry, leaving independent through movements intact',()=>{
    const elements=[node(1,0,0),node(2,.001,0),node(3,.002,0),node(4,.002,.001),node(5,.001,-.001),
        node(6,.0015,0),way(10,[1,2]),way(20,[3,4]),way(30,[2,6]),way(31,[6,3]),way(40,[2,5])];
    const before=graph([],{elements});
    const after=graph([],{elements:[...elements,rule('no_left_turn',[30,31])]});
    assert.ok(base(before,start,[.002,.0008]));
    assert.equal(base(after,start,[.002,.0008]),undefined);
    assert.ok(base(after,start,[.001,-.0008]));
    assert.equal(base(graph([],{elements:[...elements,rule('only_left_turn',[30,31])]}),start,[.001,-.0008]),undefined);
    assert.equal(base(graph([],{elements:[...elements,rule('no_left_turn',[30,80])]}),start,[.001,-.0008]),undefined);
    const road=[node(1,0,0),node(2,.001,0),node(3,.002,0),way(10,[1,2,3]),rule('no_u_turn',[2],{},10)];
    const straight=graph([],{elements:road});
    assert.ok(base(straight,start,east));
    assert.equal(straight.permitted(straight.edges[0],straight.edges[1]),false);
});

test('unverified access, one-way, node, toll, ramp and coverage conditions fail closed',()=>{
    const build=(tags={},at={})=>graph([],{elements:[node(1,0,0),node(2,.001,0,at),node(3,.002,0),
        way(10,[1,2,3],tags)]});
    for(const tags of [{oneway:'-1'},{highway:'service'},{'motorcar:forward':'no'},
        {junction:'roundabout'},{highway:'trunk_link'},{'maxheight':'2.0'},{highway:'motorway'}]) {
        assert.equal(base(build(tags),start,east),undefined,JSON.stringify(tags));
    }
    for(const tags of [{motor_vehicle:'private'},{vehicle:'destination'},{'motorcar:conditional':'yes @ (Sa-Su)'}]) {
        assert.equal(base(build({},tags),start,east),undefined);
    }
    for (const g of [build({toll:'yes'}),build({'toll:motorcar':'yes'}),build({}, {barrier:'toll_booth'})]) {
        assert.ok(base(g,start,east));
        assert.equal(base(g,start,east,{tollFree:true}),undefined);
    }
    const clipped=graph([],{bounds:[-.01,-.01,.01,.002]});
    assert.equal(base(clipped,start,east),undefined);
    const boxes=[[-.006,-.01,.006,.00088],[-.006,.00119,.006,.01]];
    assert.equal(base(graph([],{boxes}),start,east),undefined);
    assert.equal(base(graph([],{boxes,elements:[node(1,0,0),node(3,.002,0),way(10,[1,3])]}),start,east),undefined);
});

test('same-name split with a tiny straight way near an endpoint still attaches to the correct link',()=>{
    const g=graph([],{elements:[node(1,0,0),node(2,.001,0),node(3,.002,0),
        way(10,[1,2],{name:'Broadway'}),way(20,[2,3],{name:'Broadway'})]});
    assert.ok(base(g,[.00099,0],east));
});

test('device planner caps time, retires on abort or supersession, reuses a graph and never downloads a new area',async()=>{
    const workers=[],reasons=[];
    class Worker {
        constructor(){this.sent=[];workers.push(this);}
        postMessage(msg){this.sent.push(msg);}
        terminate(){this.closed=true;}
        answer(){const id=this.sent.at(-1).id;this.onmessage?.({data:{id,plan:null,reason:'turn-ambiguity'}});}
    }
    let downloads=0;
    const window={RoadGraph:G};
    vm.runInNewContext(readFileSync('js/road-pack.js','utf8'),{window,Worker,setTimeout,clearTimeout,
        AbortSignal,URLSearchParams,TextDecoder,TextEncoder,fetch:async()=>{
            downloads++;return new Response(JSON.stringify({elements:graph().pack.elements}));
        }});
    const r=window.RoadPack,a={lng:start[0],lat:0},b={lng:end[0],lat:end[1]};
    const options={onDecision:k=>reasons.push(k)};
    assert.equal(await r.devicePlan(a,b,options),null);
    assert.equal(downloads,0);
    await r.corridor([0,0],true);
    assert.ok(r.canPlanDevice(a,b));assert.equal(r.canPlanDevice({...a,accuracy:45},b),false);
    const first=r.devicePlan(a,b,options);
    workers[0].answer();assert.equal(await first,null);
    const second=r.devicePlan(a,b,options);
    assert.equal(workers.length,1);assert.ok(workers[0].sent[0].pack);assert.ok(!workers[0].sent[1].pack);
    const controller=new AbortController(),third=r.devicePlan(a,b,{...options,signal:controller.signal});
    assert.equal(await second,null);assert.equal(workers[0].closed,true);
    controller.abort();assert.equal(await third,null);assert.ok(workers[1].closed);
    assert.equal(await r.devicePlan(a,b,{...options,timeoutMs:1}),null);
    assert.ok(workers[2].closed);
    assert.deepEqual(reasons,['no-coverage','turn-ambiguity','superseded','cancelled','time-limit']);
    assert.equal(downloads,1);
});
