'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network'),D=require('../js/device-routing'),B=require('../js/branch-preparation');
const point=(x,y=0)=>[x/111195,y/111195];
function graph(fork=false){
    const elements=[[-180,0],[0,0],[50,0],[110,0],[80,-70],[140,-70],[215,250],
        [0,-120],[215,-120],[0,250],[120,-130],[180,-100],[215,0]]
        .map(([x,y],i)=>({id:i+1,type:'node',lon:point(x)[0],lat:point(y)[0]}));
    const add=(id,nodes)=>elements.push({type:'way',id,nodes,
        tags:{highway:'residential',name:'R'+id,oneway:'yes'}});
    add(10,[1,2]);add(20,[2,10,7]);add(30,fork?[2,3,4,13]:[2,3,4]);
    add(40,[2,5,6]);add(41,[6,7]);add(50,[2,8,9,13,7]);
    if(fork){add(60,[6,11]);add(70,[6,12]);}
    elements.push({type:'relation',id:100,tags:{type:'restriction',restriction:'no_left_turn'},
        members:[{type:'way',role:'from',ref:40},{type:'node',role:'via',ref:6},{type:'way',role:'to',ref:41}]});
    return G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements},Date.now(),{device:true});
}
function request(at,x=-50){
    const track=[-2,-1,0].map(i=>({lng:point(x+10*i)[0],lat:0,at:at+i*1000,speed:36,accuracy:4,heading:90}));
    return {track,start:point(x),end:point(215,180),heading:90,speed:36,accuracy:4,mode:'fastest',
        line:[point(-170),point(0),point(0,250),point(215,250)],endpointExact:true,
        branchKey:'test',deadline:Date.now()+1000,dateMs:at};
}
test('a dead end and a turn-prohibited exit leave the viable third arm available before the junction',()=>{
    const g=graph(),at=Date.now(),r=request(at),slots=B.createSlots();
    const result=slots.probe(g,r,at);
    assert.equal(result.attempts,1);
    assert.deepEqual(result.candidates.map(c=>c.way),[50]);
    const track=r.track.map((f,i)=>({...f,at:at+(i+5)*1000,lng:0,lat:point(0,-20-i*10)[1],heading:180}));
    const cachedBranches=slots.take(g,{...r,recovery:true,track},at+7000);
    const now=Date.now(),start=point(0,-40);
    const live={heading:180,recovery:true,expandedSearch:true,endpointAccess:true,
        minLead:{speed:36,accuracy:4,at:now},track:track.map(f=>({...f,at:now+f.at-at-7000}))};
    const plain=D.plan(g,start,r.end,live),cached=D.plan(g,start,r.end,{...live,cachedBranches});
    assert(cached.search.branchHit);
    assert.deepEqual(cached.routes[0],plain.routes[0]);
    assert.equal(slots.take(g,{...r,recovery:true,track},at+7000),undefined);
});
test('a reused first direction leaves one more search for a different viable arm, without refreshing its age',()=>{
    const g=graph(true),at=Date.now(),slots=B.createSlots();
    const first=slots.probe(g,request(at),at);
    assert.equal(first.attempts,2);
    assert.deepEqual(first.candidates.map(c=>c.way),[30]);
    const next=slots.probe(g,request(at+3000,-20),at+3000);
    assert.equal(next.reused,1);
    assert.equal(next.attempts,2);
    assert.deepEqual(next.candidates.map(c=>c.way),[50]);
    assert.equal(slots.expire(at+20000),at+23000);
    const r={...request(at+20000),recovery:true};
    assert.deepEqual(slots.peek(g,r,at+20000).map(c=>c.way),[50]);
    assert.equal(slots.peek(g,{...r,tollFree:true},at+20000),undefined);
});
test('a road ending at the destination is retained and a spent budget never starts a search',()=>{
    const g=graph(),at=Date.now(),r={...request(at),end:point(100)};
    assert.equal(B.prepare(g,r).candidates[0].way,30);
    assert.equal(B.prepare(g,{...r,deadline:at-1}).attempts,0);
});
