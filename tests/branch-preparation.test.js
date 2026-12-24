'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const G=require('../js/road-network');
const D=require('../js/device-routing');
const B=require('../js/branch-preparation');

const pt=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y=0)=>({id,type:'node',lon:pt(x,y)[0],lat:pt(x,y)[1]});
const way=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{name:'Road '+id,highway:'residential',...tags}});
const rule=(kind,to=30,via=[2],tags={})=>({type:'relation',id:88,tags:{type:'restriction',restriction:kind,...tags},
    members:[{role:'from',type:'way',ref:10},...via.map(ref=>({role:'via',type:ref<10?'node':'way',ref})),
        {role:'to',type:'way',ref:to}]});
function graph(extra=[],tags={},patch={}){
    return G.build({version:1,bounds:[-.01,-.01,.01,.01],savedAt:Date.now(),elements:[
        node(1,-160),node(2,0),node(3,160),node(4,0,160),node(5,160,160),
        way(10,[1,2]),way(20,[2,4,5]),way(30,[2,3],tags),way(40,[3,5]),...extra],...patch},Date.now(),{device:true});
}
function request(x=-50){
    const now=Date.now();
    return {start:pt(x),end:pt(160,120),speed:36,heading:90,accuracy:4,endpointExact:true,
        track:[-2,-1,0].map(dt=>({lng:pt(x+10*dt)[0],lat:0,at:now+1000*dt,speed:36,accuracy:4,heading:90})),
        line:[pt(-65),pt(0),pt(0,160),pt(160,160)],deadline:now+1000,dateMs:now};
}

test('prepares the straight continuation before a missed left, without changing the active line',()=>{
    const g=graph(),r=request(),before=structuredClone(r);
    const result=B.prepare(g,r);
    assert.deepEqual(r,before);
    assert.equal(result.reason,'ready');
    assert.equal(result.attempts,1);
    const [c]=result.candidates;
    assert.equal(c.kind,'branch');
    assert.equal(c.way,30);
    assert.equal(c.turn,0);
    assert.equal(c.heading,90);
    assert.equal(c.packSavedAt,g.pack.savedAt);
    assert.ok(Math.abs(c.distanceToJunction-50)<.01);
    assert.deepEqual(c.junction,pt(0));
    assert.equal(g.edges[c.approachId].way,10);
    assert.equal(c.route.edgeIds[0],c.edgeId);
    assert.deepEqual(c.route.geometry.coordinates[0],c.anchor);
    assert.ok(G.distance(c.route.geometry.coordinates.at(-1),r.end)<.01);
    assert.ok(c.route.device&&c.route.duration>0);
    assert.equal(c.route.legs[0].steps[1].maneuver.modifier,'left');
});

test('limits speculative work to two directions, even at a multi-arm fork',()=>{
    const g=graph([node(6,0,-65),node(7,160,-65),node(8,90,-40),
        way(50,[2,6,7,3]),way(60,[2,8,3])]);
    const a=B.prepare(g,request());
    assert.equal(a.attempts,2);
    assert.equal(a.candidates.length,2);
    assert.equal(a.candidates[0].way,30);
    assert.notEqual(a.candidates[1].way,30);
    const r=request();
    assert.equal(B.prepare(g,{...r,deadline:Date.now()-1}).attempts,0);
    assert.equal(B.prepare(g,{...r,line:[pt(-65),pt(-10)]}).attempts,0);
});

test('drift needs repeated aligned travel away from the active route, never a lateral jump',()=>{
    const g=graph(),r=request(35);
    const a=B.prepare(g,r);
    assert.equal(a.candidates.length,1);
    assert.equal(a.candidates[0].kind,'drift');
    assert.equal(a.candidates[0].approachId,null);
    assert.equal(a.candidates[0].way,30);
    assert.equal(B.prepare(g,{...r,line:[pt(-65,12),pt(80,12)]}).attempts,0);
    assert.equal(B.prepare(g,{...r,heading:270}).attempts,0);
    assert.equal(B.prepare(g,{...r,track:r.track.slice(-2)}).attempts,0);
    assert.equal(B.prepare(g,{...r,accuracy:11}).attempts,0);
    assert.equal(B.prepare(g,{...r,speed:0}).attempts,0);
    r.track[1].lat=.001;
    assert.equal(B.prepare(g,r).attempts,0);
});

test('do not preplan banned entries or reset pending restrictions by starting after the junction',()=>{
    const blocked=[
        rule('no_straight_on'),
        rule('only_left_turn',20),
        rule(undefined,30,[2],{'restriction:conditional':'no_straight_on @ (Mo-Fr 07:00-09:00)'}),
        rule('no_u_turn',40,[30]),
        rule('no_left_turn',40,[30]),
        rule('no_u_turn',40,[])
    ];
    for(const ban of blocked){
        const g=graph([ban]);
        assert.equal(B.prepare(g,request()).attempts,0);
    }
    assert.equal(B.prepare(graph([blocked[0]]),request(35)).attempts,0);
    assert.equal(B.prepare(graph([blocked[3]]),request(35)).attempts,0);
});

test('unsupported, parallel, ambiguous or disconnected arms stay out of the candidate list',()=>{
    for(const tags of [{bridge:'yes'},{tunnel:'yes'},{layer:'1'},{maxheight:'1.5'},{access:'private'},
        {highway:'service'},{oneway:'-1'},{toll:'yes'},{'bus:lanes':'yes'}]){
        assert.equal(B.prepare(graph([],tags),{...request(),tollFree:true}).attempts,0);
    }
    const parallel=graph([node(6,-160,2),node(7,0,2),way(50,[6,7])]);
    const fork=graph([node(6,12,160),way(50,[2,6])]);
    const incomplete=graph([],{}, {boxes:[[-.01,-.01,.01,-.00001],[-.01,0,.01,.01]]});
    for(const g of [parallel,fork,incomplete])assert.equal(B.prepare(g,request()).attempts,0);
});

test('worker UMD uses existing modules only and matches the packaged source',()=>{
    const code=readFileSync('js/branch-preparation.js','utf8');
    assert.equal(code,readFileSync('www/js/branch-preparation.js','utf8'));
    const self={RoadGraph:G,DeviceRouting:D};
    vm.runInNewContext(code,{self});
    assert.equal(self.BranchPreparation.prepare(graph(),request()).reason,'ready');
});

test('drift may use the spare attempt for a distinct legal route past an imminent maneuver',()=>{
    // The quicker road turns at 90 m. A second, longer approach remains
    // possible at 260 m. Both must start at the same measured 35 m fix.
    const g=graph([],{}, {elements:[
        node(1,0),node(2,90),node(3,260),node(4,90,160),node(5,260,160),node(6,260,340),
        way(10,[1,2,3]),way(20,[2,4],{maxspeed:'30'}),way(30,[4,5],{maxspeed:'30'}),
        way(40,[3,5,6])
    ]});
    const r={...request(35),end:pt(260,300)};
    const result=B.prepare(g,r);
    assert.equal(result.attempts,2);
    assert.equal(result.candidates.length,2);
    const [near,far]=result.candidates;
    assert.deepEqual(near.anchor,far.anchor);
    assert.equal(near.edgeId,far.edgeId);
    assert.ok(G.distance(near.anchor,r.start)<.01);
    assert.equal(far.reserveM,120);
    assert.notDeepEqual(near.route.edgeIds,far.route.edgeIds);
    assert.ok(Math.abs(near.route.legs[0].steps[0].distance-55)<.01);
    assert.ok(Math.abs(far.route.legs[0].steps[0].distance-225)<.01);
    assert.ok(far.route.duration>near.route.duration);
    const live=request(70),opts={heading:live.heading,track:live.track,expandedSearch:true,recovery:true,
        minLead:{speed:live.speed,accuracy:live.accuracy,at:live.track.at(-1).at},cachedBranches:result.candidates};
    const next=D.plan(g,live.start,r.end,opts);
    assert.equal(next.search.branchHit,true);
    assert.ok(Math.abs(next.routes[0].legs[0].steps[0].distance-190)<.01);
    assert.ok(G.distance(next.routes[0].geometry.coordinates[0],live.start)<.01);
    assert.ok(next.corridorRetry.extraSec<=next.corridorRetry.limitSec);
    const before=request(24);
    const stale=D.plan(g,before.start,r.end,{...opts,track:before.track,
        minLead:{...opts.minLead,at:before.track.at(-1).at}});
    assert.ok(!stale?.search.branchHit);
    const capped=D.plan(g,live.start,r.end,{...opts,maxExtraSec:0});
    assert.ok(!capped?.search.branchHit);
});
