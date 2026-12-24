'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const G=require('../js/road-network'),D=require('../js/device-routing');
const B=require('../js/branch-preparation'),S=require('../js/branch-schedule');

const p=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y)=>({id,type:'node',lon:p(x,y)[0],lat:p(x,y)[1]});
const way=(id,nodes)=>({id,type:'way',nodes,tags:{name:'Street '+id,highway:'residential'}});
const time=Date.now();
const pack={version:1,bounds:[-.01,-.01,.01,.01],savedAt:time,elements:[
    node(1,-220),node(2,0),node(3,185),node(4,0,185),node(5,185,185),node(6,0,-55),node(7,185,-55),
    way(10,[1,2]),way(20,[2,4,5]),way(30,[2,3]),way(40,[3,5]),way(50,[2,6,7,3])]};
const graph=()=>G.build(pack,time,{device:true});
const g=graph();
const request=(x,at,heading=90)=>{
    const along=d=>heading===0?p(0,x+d):p(x+(heading===90?d:-d));
    const line=heading===0?[p(0,-155),p(0,185),p(185,185)]:
        heading===270?[p(210),p(185),p(185,185)]:[p(-175),p(0),p(0,185),p(185,185)];
    const track=[-2,-1,0].map(i=>{
        const [lng,lat]=along(10*i);
        return {lng,lat,at:at+i*1000,speed:36,accuracy:4,heading};
    });
    return {line,track,start:along(0),end:p(185,115),heading,speed:36,accuracy:4,mode:'fastest',
        branchKey:'route-1',detour:'auto',endpointExact:true,dateMs:at,deadline:Date.now()+1000};
};
const live=(at,x=85)=>({...request(x,at),recovery:true});
const probe=(slots,x,at,heading)=>slots.probe(g,request(x,at,heading),at);

test('each prediction keeps its first fix and 20 s lifetime, including after reuse',()=>{
    const slots=B.createSlots();
    const first=probe(slots,-90,time);
    assert.equal(first.count,2);
    const forward=probe(slots,-50,time+4000);
    assert.deepEqual(forward,{candidates:[],count:0,attempts:0,reason:'direction-reuse',retained:true,reused:2});
    const drift=probe(slots,30,time+12000);
    assert.equal(drift.count,1);
    assert.equal(drift.attempts,1);
    assert.equal(drift.retained,true);
    const sameFix=slots.peek(g,live(time+12000,30),time+12000);
    assert.deepEqual(sameFix,[first.candidates[0]]);
    const repeat=probe(slots,70,time+16000);
    assert.equal(repeat.reused,1);
    assert.equal(repeat.attempts,0);
    const hints=slots.peek(g,live(time+17500),time+17500);
    assert.deepEqual(hints.map(c=>[c.kind,c.fixAt,c.preparedAt]),
        [['drift',time+12000,time+12000],['branch',time,time]]);
    assert.equal(slots.expire(time+19999),time+20000);
    assert.equal(slots.expire(time+20000),time+32000);
    assert.deepEqual(slots.peek(g,live(time+31999),time+31999),drift.candidates);
    assert.equal(slots.expire(time+32000),null);
    assert.equal(slots.take(g,live(time+32000),time+32000),undefined);
});

test('forward work can replace only the borrowed slot; the live planner still checks both hints once',()=>{
    const slots=B.createSlots();
    const drift=probe(slots,30,time);
    const forward=probe(slots,-90,time+6000);
    assert.equal(forward.attempts,1);
    assert.equal(forward.count,1);
    const now=Date.now(),r=live(time+12000);
    const cachedBranches=slots.take(g,r,time+12000);
    assert.deepEqual(cachedBranches,[...forward.candidates,...drift.candidates]);
    assert.equal(slots.take(g,r,time+12000),undefined);
    const opts={...r,expandedSearch:true,endpointAccess:true,streetSearch:false,
        track:r.track.map(f=>({...f,at:now+f.at-time-12000})),minLead:{speed:r.speed,accuracy:r.accuracy,at:now}};
    const direct=D.plan(g,r.start,r.end,opts),cached=D.plan(g,r.start,r.end,{...opts,cachedBranches});
    assert.equal(cached.search.branchHit,true);
    assert.equal(cached.search.expanded,0);
    assert.deepEqual(cached.routes[0],direct.routes[0]);
    const reversed=request(85,now,270);
    const back=D.plan(g,reversed.start,r.end,{...opts,cachedBranches,heading:270,track:reversed.track});
    assert.ok(!back?.search.branchHit);
});

test('a repeated direction never crosses graphs, targets, policy, generation or approach',()=>{
    for(const change of [{branchKey:'route-2'},{end:p(185,116)},{mode:'shade'},{detour:2},
        {maxExtraSec:25},{tollFree:true},{endpointExact:false},{graph:graph()}]){
        const slots=B.createSlots();
        probe(slots,-90,time);
        const next=change.graph||g,at=time+4000;
        assert.equal(slots.peek(next,{...live(at),...change},at),undefined);
        const result=slots.probe(next,{...request(-50,at),...change},at);
        assert.equal(result.reused,undefined);
        assert.equal(result.retained,undefined);
        assert.ok(result.attempts>0);
    }
    const slots=B.createSlots();
    const first=probe(slots,-90,time).candidates[0];
    const other=probe(slots,-60,time+4000,0);
    assert.ok(other.attempts>0);
    assert.equal(other.reused,undefined);
    const sameArm=other.candidates.find(c=>c.edgeId===first.edgeId);
    assert.notEqual(sameArm.approachId,first.approachId);
});

test('drift reuse rejects backward progress, the reverse arm, a short cue and stale or unstable motion',()=>{
    for(const [x,heading] of [[25,90],[80,270],[155,90]]){
        const slots=B.createSlots();
        probe(slots,40,time);
        const result=probe(slots,x,time+4000,heading);
        assert.equal(result.reused,undefined);
        assert.ok(result.attempts>0);
    }
    const slots=B.createSlots();
    probe(slots,40,time);
    const unstable=request(80,time+4000);
    unstable.track[0].lat=.003;
    assert.equal(slots.probe(g,unstable,time+4000).reason,'unstable-motion');
    assert.equal(slots.probe(g,unstable,time+8000).reason,'stale-fix');
    assert.equal(slots.peek(g,live(time+4000),time+8000),undefined);
    assert.equal(slots.peek(g,{...live(time+4000),observation:true},time+4000),undefined);
    assert.equal(slots.expire(time-1),null);
});

test('a run of turns cannot use the final drift call or all of its rolling budget',()=>{
    const s=S.create(),line=[p(-180),p(300)];
    const sample=(at,gap=0)=>s.sample({enabled:true,now:at,key:String(at),line,progress:90,gap,turnMeters:50,
        fix:request(-90,at).track.at(-1)});
    for(const at of [0,12000,24000]){
        const job=sample(at);
        assert.equal(job.budgetMs,at===24000?18:40);
        s.complete({elapsedMs:Math.min(35,job.budgetMs)},at+40);
    }
    assert.equal(sample(36000),null);
    assert.equal(sample(37000,18).budgetMs,12);
    s.complete({elapsedMs:12},37012);
    assert.equal(sample(49000,18),null);
});

test('worker retains the unexpired slot privately and posts counters only',async()=>{
    let now=time;
    class Clock extends Date{static now(){return now;}}
    const messages=[],jobs=new Map();
    const ctx=vm.createContext({Date:Clock,postMessage:data=>messages.push(structuredClone(data)),
        setTimeout(fn,ms){jobs.set(fn,ms);return fn;},clearTimeout:fn=>jobs.delete(fn),
        importScripts(...names){
            for(const name of names)vm.runInContext(fs.readFileSync(__dirname+'/../js/'+name,'utf8'),ctx);
        }});
    ctx.self=ctx;
    ctx.importScripts('road-network-worker.js');
    const send=data=>ctx.onmessage({data:{device:true,id:1,...data}});
    const run=delay=>{
        const [fn]=[...jobs].find(([,ms])=>ms===delay);
        jobs.delete(fn);fn();
    };
    const propose=async x=>{
        const {start,end,...options}=request(x,now);
        await send({prepareBranches:true,start,end,options});
        run(0);
        return messages.at(-1).branchStats;
    };
    await send({prime:true,pack});
    assert.equal(messages.at(-1).ready,true);
    assert.equal((await propose(-90)).count,2);
    now+=12000;
    assert.equal((await propose(30)).retained,true);
    now+=4000;
    const stats=await propose(70);
    assert.deepEqual(stats,{count:0,attempts:0,reason:'direction-reuse',retained:true,reused:1,elapsedMs:0});
    now+=4000;
    run(8000);
    assert.deepEqual([...jobs.values()],[12000]);
    const engine=ctx.DeviceRouting;
    let held;
    ctx.DeviceRouting={...engine,plan(g,a,b,o){held=o.cachedBranches;return engine.plan(g,a,b,o);}};
    const {start,end,...options}=live(now,110);
    await send({start,end,options:{...options,expandedSearch:true,endpointAccess:true,minLead:options.track.at(-1)}});
    assert.equal(held.length,1);
    assert.equal(held[0].kind,'drift');
    assert.equal(held[0].preparedAt,time+12000);
    assert.equal(messages.at(-1).plan.search.branchHit,true);
    assert.equal(jobs.size,0);

    // Expire while preparing the live request. The timer callback cannot
    // run until the worker yields, so the consumer must check time itself.
    assert.equal((await propose(-90)).count,2);
    now+=19990;
    ctx.ShadeExposure={reader(){now+=10;}};
    const delayed=live(now,110);
    await send({start,end,options:{...delayed,expandedSearch:true,endpointAccess:true,shadeTiles:[],
        solarDeadline:now+400,minLead:delayed.track.at(-1)}});
    assert.equal(held,undefined);
    assert.equal(messages.at(-1).plan.search.branchHit,undefined);
    assert.equal(jobs.size,0);
});
