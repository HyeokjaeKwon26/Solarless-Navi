'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network'),D=require('../js/device-routing');
const B=require('../js/branch-preparation'),S=require('../js/branch-schedule');
const p=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y=0)=>({type:'node',id,lon:p(x)[0],lat:p(0,y)[1]});
const road=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{name:'R'+id,oneway:'yes',highway:'residential',...tags}});
const graph=elements=>G.build({version:1,bounds:[-.01,-.01,.01,.01],savedAt:Date.now(),elements},Date.now(),{device:true});
const track=x=>[-2,-1,0].map(i=>({lng:p(x+10*i)[0],lat:0,at:Date.now()+1000*i,accuracy:3,speed:36,heading:90}));
const line=[p(130),p(230,30),p(330),p(420)];
const via={type:'relation',id:99,tags:{type:'restriction',restriction:'no_left_turn'},
    members:[{type:'way',role:'from',ref:10},{type:'node',role:'via',ref:2},{type:'way',role:'to',ref:30}]};
function testPlan(options={},tags={},extra=[]){
    const g=graph([node(1,0),node(2,130),node(3,230),node(4,330),node(5,450),node(6,230,30),
        road(10,[1,2]),road(20,[2,3,4]),road(30,[2,6,4],tags),road(40,[4,5]),...extra]);
    const fixes=track(30);
    return D.plan(g,p(30),p(420),{heading:90,recovery:true,expandedSearch:true,minLead:fixes[2],track:fixes,
        rejoinLine:line,solarDeadline:Date.now()+1000,...options});
}
test('only the untravelled leg ahead of the vehicle may supply join nodes, even on long journeys',()=>{
    const coords=Array.from({length:900},(_,i)=>p(i*10));
    const early=S.remainder(coords,0);
    assert.equal(early.length,512);
    assert.equal(early.at(-1),coords.at(-1));
    assert.equal(S.remainder(coords,7800)[0],coords[782]);
    assert.equal(S.remainder(coords,8985),undefined);
    assert.equal(S.remainder(coords,null),undefined);
    assert.equal(S.remainder([p(10),null,...coords],10),undefined);
});
test('the active leg can supply a separately certified return route without replacing the optimum',t=>{
    // This test compares geometry. A scheduler pause can consume the optional
    // 5 ms rejoin scan even on this six-node fixture. Keep the production budget.
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const baseline=testPlan({rejoinLine:undefined}),joined=testPlan();
    assert.equal(joined.search.rejoinResult,'candidate');
    assert.equal(joined.search.rejoinEdges,3);
    assert.deepEqual(joined.routes[0].geometry,baseline.routes[0].geometry);
    assert.equal(joined.routes[0].duration,baseline.routes[0].duration);
    assert.equal(joined.routes.length,2);
    const alt=joined.routes[1];
    assert(alt.duration>baseline.routes[0].duration&&alt.duration<baseline.routes[0].duration*1.25);
    assert.deepEqual(alt.geometry.coordinates.slice(1,-1),line.slice(0,-1));
    assert(G.distance(alt.geometry.coordinates[0],p(30))<.01);
    assert(G.distance(alt.geometry.coordinates.at(-1),p(420))<.01);
    assert(alt.legs[0].steps.find(x=>x.name==='R30'));
    assert.equal(testPlan({rejoinLine:[p(130),p(230),p(330),p(420)]}).search.rejoinResult,'same');
});
test('hints cannot bypass cap, turn, access, motion, geometry or goal checks',t=>{
    // Exercise the legality checks instead of passing on a wall-clock timeout.
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    for(const args of [[{maxExtraSec:0}],[{track:undefined}],[{observation:true}],[{rejoinLine:line.slice().reverse()}],
        [{rejoinLine:[...line.slice(0,-1),p(410)]}],[{rejoinLine:[p(130),p(230,38),p(330),p(420)]}],
        [{tollFree:true},{toll:'yes'}],[{},{access:'private'}],[{},{highway:'service'}],[{}, {},[via]]]){
        const result=testPlan(...args);
        assert.equal(result?.routes.length,1,JSON.stringify(args));
        assert(!result.search.rejoinResult);
    }
});
test('a tiny shape segment on a missed turn can be crossed only when the same road has one legal continuation',()=>{
    function prepare(extra=[]){
        const g=graph([node(1,-100),node(2,0),node(3,4),node(4,150),node(5,0,160),node(6,150,160),
            road(10,[1,2]),road(20,[2,5,6]),road(30,[2,3,4]),road(40,[4,6]),...extra]);
        return B.prepare(g,{start:p(-40),end:p(150,130),heading:90,speed:36,accuracy:3,track:track(-40),
            line:[p(-75),p(0),p(0,160),p(150,160)],deadline:Date.now()+1000});
    }
    const result=prepare();
    assert.equal(result.candidates[0].way,30);
    assert.equal(result.attempts,1);
    assert.equal(prepare([via]).attempts,0);
    assert.equal(prepare([node(7,4,-100),road(55,[3,7])]).attempts,0);
});
test('a drift can cross a shape node, never an observed junction or a competing parallel road',()=>{
    function drift(extra=[]){
        const g=graph([node(1,-100),node(2,0),node(3,25),node(4,150),node(5,0,160),node(6,150,160),
            road(10,[1,2]),road(20,[2,5,6]),road(30,[2,3,4]),road(40,[4,6]),...extra]);
        return B.prepare(g,{start:p(35),end:p(150,130),heading:90,speed:36,accuracy:3,track:track(35),
            line:[p(-75),p(0),p(0,160),p(150,160)],deadline:Date.now()+1000});
    }
    const result=drift();
    assert.equal(result.candidates[0].kind,'drift');
    assert.notEqual(result.candidates[0].approachId,null);
    assert.equal(drift([node(7,25,-100),road(55,[3,7])]).attempts,0);
    assert.equal(drift([node(7,0,2),node(8,24,2),road(55,[7,8])]).attempts,0);
});
test('two preparation slots cover distinct directions rather than adjacent near-parallel departures',()=>{
    const g=graph([node(1,-160),node(2,0),node(3,130),node(4,130,-40),node(5,130,-132),
        node(6,300),node(7,0,250),node(8,300,250),
        road(10,[1,2]),road(20,[2,7,8]),road(30,[2,3,6]),road(40,[2,4,6]),
        road(50,[2,5,6]),road(60,[6,8])]);
    const result=B.prepare(g,{start:p(-40),end:p(300,210),heading:90,speed:36,accuracy:3,track:track(-40),
        line:[p(-75),p(0),p(0,250),p(300,250)],deadline:Date.now()+1000});
    assert.deepEqual(result.candidates.map(h=>h.way),[30,50]);
    assert.equal(result.attempts,2);
});
