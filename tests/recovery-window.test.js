'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const R=require('../js/recovery-window'),A=require('../js/auto-roads');
const start=1700012345000;
function position(at=start,heading=0){
    return {at,speed:36,accuracy:4,lat:(at-start)/100/111195,lng:.018,heading};
}
const track=at=>[position(at-2000),position(at-1000),position(at)];
function simulation(overrides={}){
    const clock={now:start,enabled:true,fix:position(),allowed:true};
    const log=[];
    const c=new AbortController();
    const plan={routes:[{device:true,duration:12,geometry:{coordinates:[[0,0],[1,0]]},legs:[{steps:[{}]}]}],waypoints:[{},{}]};
    const watch=R.create({now:()=>clock.now,initialAt:start,allowed:()=>clock.enabled,valid:()=>true,
        signal:c.signal,observe:()=>({origin:clock.fix,check:()=>({allowed:clock.allowed})}),
        attempt:async(_m,n)=>{log.push(n);return plan;},...overrides});
    const tick=async(ms,patch={})=>{clock.now=start+ms;clock.fix={...position(clock.now),...patch};await watch.tick();};
    return {watch,clock,log,plan,tick,c};
}
test('a second look needs a newer accurate observation and a full usable plan',async()=>{
    const {watch,tick,log,clock}=simulation();
    await tick(1);watch.arm();await tick(0);await tick(100,{accuracy:11});await tick(200,{speed:0});
    assert.deepEqual(log,[]);
    clock.allowed=false;await tick(300);await tick(500);
    assert.deepEqual(log,[1]);
    clock.allowed=true;await tick(1500);
    assert.equal((await watch.result).motion.origin.at,start+1500);
    assert.equal(watch.active,false);await tick(2800);assert.deepEqual(log,[1,2]);
});
test('late worker, abort, resource loss and route replacement cannot publish',async()=>{
    for(const mode of ['abort','new','low','late']){
        let release,n=0;
        const {watch,tick,c,clock,plan}=simulation({attempt:()=>new Promise(r=>{release=r;})});
        watch.arm(()=>n++);
        const job=tick(300);
        if(mode==='abort')c.abort();
        if(mode==='new')watch.stop();
        if(mode==='low')clock.enabled=false;
        if(mode==='late')clock.now+=7100;
        release(plan);await job;assert.equal(n,0);
    }
});
test('an intervening fix discards a deferred answer without consuming the whole window',async()=>{
    let resolve;
    const {watch,tick,plan}=simulation({attempt:(_m,n)=>n===1?new Promise(r=>{resolve=r;}):plan});
    const adopted=[];watch.arm(({motion})=>adopted.push(motion.origin.at));
    const first=tick(1000);
    await tick(1050);resolve(plan);await first;
    assert.deepEqual(adopted,[]);assert.equal(watch.active,true);
    await tick(2200);assert.deepEqual(adopted,[start+2200]);assert.equal(watch.active,false);
});
test('a stationary start may resume only after a measured moving fix',async()=>{
    const {watch,tick,log}=simulation({initialAt:start});
    const adopted=[];watch.arm(({motion})=>adopted.push(motion.origin.at));
    await tick(1000,{speed:0});await tick(2000,{speed:4});
    assert.deepEqual(log,[]);await tick(3000);
    assert.deepEqual(adopted,[start+3000]);
});
test('no polling, no fourth probe, and a final opportunity at five seconds',async()=>{
    const {watch,clock,log,tick}=simulation();
    clock.allowed=false;watch.arm();
    for(const t of [100,1100,2100,3100,4100])await tick(t);
    assert.deepEqual(log,[1,2]);
    await tick(5100);await tick(6200);assert.deepEqual(log,[1,2,3]);assert.equal(watch.active,false);
    let count=0;const other=simulation();other.watch.arm(()=>count++);
    await other.tick(7200);assert.equal(count,0);
});
test('fixed diagnostic schema never forwards coordinates, user data, paths or errors',()=>{
    const trace=R.summary('ready',{stage:'search',attempts:2,detail:'go 12,34',track:[{}],branchHit:true,
        lng:22,expanded:120,tailEdges:43,raw:'123 More St',workerMs:7},19);
    assert.deepEqual(trace,{stage:'search',attempts:2,cause:'unknown',reason:'ready',elapsedMs:19,
        expanded:120,tailEdges:43,workerMs:7,reused:true});
});
const pack=boxes=>({sha256:'test',boxes,savedAt:start});
test('only the uncovered forward margin is requested on a fresh stable heading',()=>{
    const src=pack([[-.004,0,.002,.04]]),a=A.forwardArea(src,track(start),start);
    assert.equal(a.src,src);assert.equal(a.boxes.length,2);assert(a.need.length>0);
    assert(a.need.every(b=>b[0]>=.002));assert(a.boxes[1][2]*111195>600);
    assert.equal(A.forwardArea(pack(a.boxes),track(start),start),undefined);
    for(const patch of [{accuracy:12},{heading:175},{lat:.02},{heading:null},{speed:4},{at:start-2200}]){
        assert.equal(A.forwardArea(src,[...track(start).slice(0,2),{...position(),...patch}],start),undefined);
    }
    assert.equal(A.forwardArea(src,track(start),start+3000),undefined);
});
test('forward transfers yield to existing ledger, use one attempt, stop on power loss and cap at two',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const cache=new Map(),workers=[];
    let clock=start,allowed=true;
    const src=pack([[-.004,0,.002,.042]]);
    const c=A.create({ready:async()=>{},now:()=>clock,areas:()=>[src],allowed:()=>allowed,key:x=>x,
        storage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)},room:()=>3*1048576,
        worker:()=>{const w={postMessage(data){this.request=data;},terminate(){this.dead=true;}};workers.push(w);return w;}});
    const wait=async ms=>{clock+=ms;t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
    c.select([[0.004,0],[.018,0],[.036,0]]);await wait(3300);assert.equal(c.state,'covered');
    const probe=async()=>{c.ahead(track(start).map(p=>({...p,at:p.at+clock-start})));await wait(1);};
    cache.set('solarless_road_transfers',JSON.stringify([{at:clock-80000,bytes:12*1048576}]));
    await probe();assert.equal(workers.length,0);cache.clear();await wait(6000);
    await probe();assert.equal(workers.length,1);assert.equal(workers[0].request.prepare.limit,768*1024);
    assert.equal(workers[0].request.prepare.attempts,1);
    allowed=false;c.refresh();assert(workers[0].dead);
    allowed=true;c.refresh();await wait(61000);await probe();assert.equal(workers.length,2);
    workers[1].onmessage({data:{error:'TOO_LARGE'}});await wait(310000);await probe();
    assert.equal(workers.length,2);assert.equal(c.state,'covered');
});
