'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const A=require('../js/auto-roads');
const line=[[0,0],[.01,0],[.02,0]], revised=[[.001,0],[.011,.0002],[.02,0]];
const elements=[
    {type:'node',id:1,lon:0,lat:0},{type:'node',id:2,lon:.01,lat:0},{type:'node',id:3,lon:.02,lat:0},
    {type:'way',id:4,nodes:[1,2,3],tags:{highway:'residential'}}
];
const drain=()=>new Promise(resolve=>setImmediate(resolve));
async function session(t,foreground){
    t.mock.timers.enable({apis:['setTimeout']});
    const store=new Map(),workers=[],commits=[],accepted=[],events=[];
    let now=Date.now(),automatic=null,allowed=true,room=3*1048576;
    const env={now:()=>now,ready:async()=>{},allowed:()=>allowed,areas:()=>[automatic,null],foreground,
        key:p=>p,room:()=>room,diagnostic:data=>events.push(data),
        storage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
        worker:()=>{const w={postMessage(job){this.job=job;},terminate(){this.dead=true;}};workers.push(w);return w;},
        commit:msg=>{
            const tx=Promise.withResolvers();
            tx.abort=()=>{tx.aborted=true;tx.reject(new Error('Aborted'));};
            commits.push({msg,tx});return {tx,done:tx.promise};
        },
        accept:meta=>{accepted.push(meta);automatic=meta;}
    };
    const auto=A.create(env);
    const tick=async ms=>{now+=ms;t.mock.timers.tick(ms);await drain();};
    auto.select(line);await tick(3200);
    if(!workers.length)return {auto,env,workers,meter:()=>store.get('solarless_road_transfers')};
    const worker=workers[0];
    t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({elements})));
    const reply=await A.prepare(worker.job.prepare);
    const deliver=async(data=reply)=>{worker.onmessage({data});await drain();};
    return {auto,env,tick,worker,workers,commits,accepted,events,reply,deliver,
        meter:()=>JSON.parse(store.get('solarless_road_transfers')),
        replace:m=>{automatic=m;},pause:()=>{allowed=false;auto.refresh();},shrink:()=>{room=10;}};
}

test('two nearby route replacements retain one compatible transfer, charged once and trusted only after commit',async t=>{
    const s=await session(t);
    await s.tick(11933);
    s.auto.select(revised);
    await s.tick(300);
    s.auto.select([[.0012,0],[.012,.0001],[.02,0]]);
    assert.ok(!s.worker.dead);
    await s.deliver();
    assert.equal(s.commits.length,1);
    assert.equal(s.accepted.length,0);
    assert.equal(s.commits[0].msg.stored.sha256,s.reply.meta.sha256);
    s.commits[0].tx.resolve();await s.tick(100);
    assert.equal(s.auto.state,'covered');
    assert.deepEqual(s.accepted,[s.reply.meta]);
    assert.equal(s.events.at(-1).result,'reused');
    await s.tick(90000);
    assert.equal(s.workers.length,1);
    assert.deepEqual(s.meter().map(r=>[r.bytes,r.attempts]),[[s.reply.length,1]]);
});

test('a compatible reselect during the atomic data/index write does not abort the transaction',async t=>{
    const s=await session(t);await s.deliver();
    const {tx}=s.commits[0];
    s.auto.select(revised);
    assert.ok(!tx.aborted);
    tx.resolve();await drain();
    assert.equal(s.accepted.length,1);
    assert.equal(s.events.at(-1).result,'reused');
});

for(const [reason,abort] of [
    ['different destination',s=>s.auto.select([[.001,0],[.02,.0005]])],
    ['same end but incompatible middle',s=>s.auto.select([[.001,0],[.01,.013],[.02,0]])],
    ['disabled',s=>s.auto.toggle(false)],['power restriction',s=>s.pause()],['reset',s=>s.auto.reset()]
])test('a retained road job still cancels on '+reason,async t=>{
    const s=await session(t);s.auto.select(revised);
    abort(s);assert.ok(s.worker.dead);
    await s.deliver();
    assert.equal(s.commits.length,0);
    assert.equal(s.accepted.length,0);
});

for(const [reason,alter] of [
    ['superseded area',s=>s.replace({...s.reply.meta,sha256:'replacement'})],
    ['storage full',s=>s.shrink()],
    ['stale',s=>{s.reply.meta.savedAt-=8*86400000;}],
    ['mismatched hash',s=>{s.reply.meta.sha256='0'.repeat(64);}],
    ['mismatched extent',s=>{s.reply.meta.boxes=[[-1,-1,1,1]];}]
])test('a retained result cannot replace valid roads when '+reason,async t=>{
    const s=await session(t);s.auto.select(revised);alter(s);await s.deliver();
    assert.equal(s.commits.length,0);
    assert.equal(s.accepted.length,0);
});

test('a foreground planner can finish with its pinned roads before a background write',async t=>{
    const s=await session(t),pending=Promise.withResolvers();
    s.env.foreground=()=>pending.promise;
    await s.deliver();
    assert.equal(s.commits.length,0);
    s.auto.select(revised);
    s.env.foreground=()=>null;pending.resolve();await drain();
    assert.equal(s.commits.length,1);
    s.commits[0].tx.resolve();await drain();
    assert.equal(s.accepted.length,1);
});

test('no transfer slot or bytes are reserved while a foreground route owns the planner',async t=>{
    const pending=Promise.withResolvers();
    const s=await session(t,()=>pending.promise);
    assert.equal(s.workers.length,0);
    assert.equal(s.meter(),undefined);
    s.env.foreground=()=>null;pending.resolve();await drain();
    assert.equal(s.workers.length,1);
    s.auto.reset();
});

test('a reset during foreground planning discards the queued write',async t=>{
    const s=await session(t),pending=Promise.withResolvers();
    s.env.foreground=()=>pending.promise;
    await s.deliver();s.auto.reset();s.env.foreground=()=>null;pending.resolve();await drain();
    assert.equal(s.commits.length,0);
});

test('a synchronous index put error aborts the data put in the same transaction',async()=>{
    const receive=result=>{const r={result};queueMicrotask(()=>r.onsuccess?.());return r;};
    let env,aborted=false,puts=[];
    const db={transaction:()=>({
        objectStore:()=>({get:()=>receive(null),put:(_,key)=>{puts.push(key);if(key==='automatic-index')throw Error('DataCloneError');}}),
        abort(){aborted=true;queueMicrotask(()=>this.onabort?.());}
    })};
    const document={getElementById:()=>null,addEventListener(){}};
    const window={document,AutoRoads:{create:config=>{env=config;return {enabled:true};}}};
    vm.runInNewContext(fs.readFileSync(__dirname+'/../js/road-pack.js','utf8'),{document,window,indexedDB:{open:()=>receive(db)}});
    await env.ready();
    await assert.rejects(async()=>env.commit({stored:{},meta:{}}).done);
    assert.deepEqual(puts,['automatic','automatic-index']);
    assert.equal(aborted,true);
});
