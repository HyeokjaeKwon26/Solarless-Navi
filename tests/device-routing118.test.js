'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network');
const D=require('../js/device-routing');

const point=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y=0)=>({type:'node',id,lon:point(x)[0],lat:point(x,y)[1]});
const way=(id,nodes,tags={})=>({type:'way',id,nodes,
    tags:{highway:'residential',name:'Street '+id,oneway:'yes',...tags}});
function graph(elements){
    const now=Date.now();
    return G.build({version:1,bounds:[-.03,-.03,.03,.03],elements,savedAt:now},now,{device:true});
}
function run(g,start,end,options={}){
    const log=[];
    const plan=D.plan(g,start,end,{expandedSearch:true,mode:'fastest',...options,
        onDecision:(reason,t)=>log.push({reason,...t})});
    assert.equal(log.length,1);
    const trace=log[0];
    assert.equal(trace.reason==='ready',!!plan);
    for(const field of ['expanded','chainHops','boundNodes','boundMs','leadPruned','tailEdges']){
        assert.ok(Number.isInteger(trace[field])&&trace[field]>=0);
        if(plan)assert.equal(plan.search[field],trace[field]);
    }
    return {plan,trace,route:plan?.routes[0]};
}

test('one goal per graph includes both directions and the full fractional endpoint',()=>{
    const road=(speed,oneway='no')=>graph([0,1,2,3,4].map(i=>node(i,100*i))
        .concat(way(10,[0,1,2,3,4],{oneway,maxspeed:speed})));
    const g=road('36'),a=point(20),b=point(380),end=point(175);
    const first=run(g,a,end),other=run(g,b,[...end]);
    assert.equal(first.trace.boundCache,'built');
    assert.equal(first.trace.boundNodes,g.nodes.size);
    assert.equal(other.trace.boundCache,'hit');
    assert.equal(other.trace.boundNodes,0);
    assert.ok(Math.abs(first.route.duration-15.5)<1e-6);
    assert.ok(Math.abs(other.route.duration-20.5)<1e-6);
    const shifted=run(g,a,point(175.01));
    assert.equal(shifted.trace.boundCache,'built');
    assert.ok(Math.abs(shifted.route.duration-15.501)<1e-6);
    assert.equal(run(g,a,end).trace.boundCache,'built');
    const slower=run(road('18'),a,end);
    assert.equal(slower.trace.boundCache,'built');
    assert.ok(Math.abs(slower.route.duration-31)<1e-6);
    const one=road('36','yes');
    assert.equal(run(one,b,end).trace.reason,'no-connected-path');
    assert.equal(run(one,a,end).trace.boundCache,'hit');
    // The partial goal is eligible even when the edge's far node is a sink.
    assert.ok(Math.abs(run(one,point(305),b).route.duration-7.5)<1e-6);
});

function branches(){
    const ids=Array.from({length:17},(_,k)=>k+1);
    const elements=ids.map(id=>node(id,100*id));
    elements.push(way(10,ids));
    for(let i=2;i<16;i++){
        // Fast, attractive dead ends. No reverse one-ways can be invented.
        const branch=[i];
        for(let j=1;j<=5;j++){
            const id=i*100+j;
            elements.push(node(id,i*100+40*j,45*j));
            branch.push(id);
        }
        elements.push(way(100+i,branch,{maxspeed:'90'}));
    }
    return graph(elements);
}

test('tight speculation falls back, warm bounds prune dead ends without changing guidance',t=>{
    const now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const g=branches(),start=point(125),end=point(1680);
    const tight={searchDeadline:now+20};
    const fallback=run(g,start,end,tight);
    assert.equal(fallback.trace.boundCache,'deferred');
    assert.equal(fallback.trace.boundNodes,0);
    const cold=run(g,start,end,{searchDeadline:now+65}),warm=run(g,start,end,tight);
    assert.equal(cold.trace.boundCache,'built');
    assert.equal(warm.trace.boundCache,'hit');
    assert.deepEqual(cold.route,fallback.route);
    assert.deepEqual(warm.route,fallback.route);
    assert.ok(cold.trace.expanded+cold.trace.chainHops<fallback.trace.expanded+fallback.trace.chainHops);
    assert.equal(run(g,start,end,{searchDeadline:now}).trace.attempts,0);
});

test('a Dijkstra timeout never installs partial bounds or spends an expired search budget',t=>{
    let now=Date.now(),delay=25;
    t.mock.method(Date,'now',()=>now);
    const pop=G.Heap.prototype.pop;
    t.mock.method(G.Heap.prototype,'pop',function(){
        now+=delay;
        delay=0;
        return pop.call(this);
    });
    const g=branches(),go=x=>run(g,point(125),point(x),{searchDeadline:now+65});
    const partial=go(1680);
    assert.equal(partial.trace.boundCache,'deferred');
    assert.ok(partial.trace.boundMs>=25);
    const rebuilt=go(1680);
    assert.equal(rebuilt.trace.boundCache,'built');
    assert.deepEqual(rebuilt.route,partial.route);
    delay=70;
    const expired=go(1660);
    assert.equal(expired.trace.reason,'time-limit');
    assert.equal(expired.trace.attempts,0);
    assert.equal(expired.trace.boundCache,'deferred');
    assert.equal(go(1660).trace.boundCache,'built');
});

test('the foreground recovery deadline covers the first search on a warm graph',t=>{
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const g=branches(),start=point(125),end=point(1680);
    assert.ok(run(g,start,end).route);
    const pop=G.Heap.prototype.pop;
    t.mock.method(G.Heap.prototype,'pop',function(){
        now+=215;
        return pop.call(this);
    });
    const {trace}=run(g,start,end,{recovery:true,solarDeadline:now+215});
    assert.equal(trace.reason,'time-limit');
    assert.equal(trace.boundCache,'hit');
    assert.equal(trace.attempts,1);
});

// The fastest turn is 12 m away. The next street rejoins the same directed
// road after an extra 80 m of approach. Both routes have equal total length.
function approach(extra=[],tags={}){
    return graph([node(1,-120),node(2,0),node(3,0,120),node(4,80,120),node(6,80),
        ...[7,8,9,10,11,12].map(i=>node(i,80+(i-6)*100,120)),
        way(10,[1,2]),way(11,[2,3,4],{maxspeed:'35'}),way(12,[2,6,4],tags),
        way(13,[4,7,8]),way(14,[8,9,10,11,12]),...extra]);
}
const recover=(g,opts={})=>run(g,point(-12),point(655,120),{heading:90,
    recovery:true,minLead:{at:Date.now(),speed:36,accuracy:4},...opts});

test('a short first turn keeps the actual fastest reference and reuses a certified tail',()=>{
    const g=approach();
    const reference=recover(g,{minLead:undefined}),safe=recover(g);
    assert.equal(reference.trace.attempts,1);
    assert.equal(safe.trace.attempts,2);
    assert.equal(safe.trace.leadEarly,true);
    assert.equal(safe.trace.leadPruned,1);
    assert.ok(safe.trace.tailEdges>=5);
    assert.ok(safe.trace.expanded>reference.trace.expanded);
    assert.ok(safe.trace.chainHops>reference.trace.chainHops);
    assert.ok(safe.trace.chainHops<reference.trace.chainHops*2);
    const retry=safe.plan.corridorRetry;
    assert.equal(retry.reason,'short-lead');
    assert.ok(Math.abs(retry.referenceSec-reference.route.duration)<1e-6);
    assert.ok(retry.extraSec>0&&retry.extraSec<=retry.limitSec);
    assert.ok(Math.abs(safe.route.duration-retry.referenceSec-retry.extraSec)<1e-6);
    assert.ok(safe.route.geometry.coordinates.some(p=>G.distance(p,point(80))<.001));
    assert.deepEqual(safe.route.legs[0].steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),
        safe.route.geometry.coordinates);
    const over=recover(g,{maxExtraSec:retry.extraSec-.01});
    assert.equal(over.trace.reason,'short-lead');
    assert.equal(over.trace.attempts,2);
    assert.ok(over.trace.expanded>reference.trace.expanded);
    assert.equal(recover(g,{detour:'0'}).trace.attempts,1);
    assert.equal(recover(g,{heading:270}).plan,null);
});

test('a shared directed edge cannot erase via-way history, a toll filter or a first-turn failure',()=>{
    const rule={type:'relation',id:200,tags:{type:'restriction',restriction:'no_u_turn'},
        members:[{role:'from',type:'way',ref:12},{role:'via',type:'way',ref:13},{role:'to',type:'way',ref:14}]};
    const blocked=recover(approach([rule]));
    assert.equal(blocked.trace.reason,'short-lead');
    assert.equal(blocked.trace.tailEdges,0);
    assert.ok(blocked.trace.leadPruned>0);
    const legal=recover(approach([rule,node(20,330,155),way(15,[8,20,9])]));
    assert.ok(legal.route.geometry.coordinates.some(p=>G.distance(p,point(330,155))<.001));
    const toll=approach([],{toll:'yes'});
    assert.ok(recover(toll).route);
    const denied=recover(toll,{tollFree:true});
    assert.equal(denied.trace.boundCache,'hit');
    assert.equal(denied.trace.reason,'short-lead');
    assert.equal(denied.trace.tailEdges,0);
});

function circuit(){
    // The fast loop would re-enter junction 2 from another direction,
    // bypassing the restriction on a direct through movement.
    const elements=[node(1,-110),node(2,0),node(3,120),node(4,60,-130),node(5,1300),
        way(10,[1,2]),way(11,[2,3,5]),way(12,[2,4,3],{maxspeed:'14'}),
        {type:'relation',id:200,tags:{type:'restriction',restriction:'no_straight_on'},
            members:[{role:'from',type:'way',ref:10},{role:'via',type:'node',ref:2},{role:'to',type:'way',ref:11}]}];
    const loop=[2];
    let x=0,y=0;
    for(const [dx,dy,len] of [[0,5,9],[5,0,10],[0,-5,18],[-5,0,10],[0,5,8]]){
        for(let i=0;i<len;i++){
            x+=dx;y+=dy;
            const id=loop.length+20;
            loop.push(id);
            elements.push(node(id,x,y));
        }
    }
    elements.push(way(13,[...loop,2],{maxspeed:'50'}));
    return graph(elements);
}

test('a densely sampled loop is removed before it can displace a valid, bounded bypass',()=>{
    const g=circuit(),go=opts=>run(g,point(-60),point(1220),{heading:90,recovery:true,...opts});
    const {route,plan,trace}=go();
    assert.equal(trace.detail,'route-loop');
    assert.equal(trace.attempts,2);
    assert.equal(route.geometry.coordinates.length,5);
    assert.ok(route.geometry.coordinates.some(p=>G.distance(p,point(60,-130))<.001));
    assert.ok(plan.corridorRetry.extraSec<=plan.corridorRetry.limitSec);
    assert.equal(go({maxExtraSec:10}).plan,null);
});

test('a matched hint reports its original slot without a search or raw location in the trace',()=>{
    const g=graph([node(1,0),node(2,300),node(3,600),way(10,[1,2,3])]);
    const anchor=point(25),end=point(550),start=point(70);
    const {route}=run(g,anchor,end,{retainEdges:true,heading:90});
    const hint={route,anchor,kind:'drift',edgeId:route.edgeIds[0],way:10,packSavedAt:g.pack.savedAt};
    const now=Date.now();
    const track=[-2,-1,0].map(dt=>({at:now+dt*1000,heading:90,lng:point(70+dt*10)[0],
        lat:0,speed:36,accuracy:4}));
    const {trace}=run(g,start,end,{heading:90,recovery:true,minLead:track.at(-1),track,
        cachedBranches:[{...hint,way:-1},hint]});
    assert.equal(trace.stage,'branch-hit');
    assert.equal(trace.branchKind,'drift');
    assert.equal(trace.branchIndex,1);
    assert.equal(trace.attempts+trace.expanded+trace.chainHops,0);
    assert.equal(trace.boundCache,'none');
    assert.ok(Object.values(trace).every(x=>['string','number','boolean'].includes(typeof x)));
});
