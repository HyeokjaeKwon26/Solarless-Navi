'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../js/auto-roads'),G=require('../js/road-network'),P=require('../js/journey-preparation');
const east=[[0,0],[.018,0],[.036,0]],north=[[.036,0],[.036,.018],[.036,.036]];
const contains=([s,w,n,e],[a,b,c,d])=>s<=a&&w<=b&&n>=c&&e>=d;
const covers=(outer,inner)=>inner.every(b=>outer.some(c=>contains(c,b)));
const prior=()=>({sha256:'a'.repeat(64),savedAt:Date.now()-60000,boxes:A.windowAt(east).boxes});
const node=(id,lon,lat)=>({type:'node',id,lon,lat});
const way=(id,nodes)=>({type:'way',id,nodes,tags:{highway:'residential',name:'Test'}});
const oldData=()=>({...prior(),elements:[node(1,0,0),node(2,.003,0),way(10,[1,2])]});
const newData=()=>({elements:[node(3,.036,.015),node(4,.036,.018),way(11,[3,4])]});
const job=plan=>({...plan,limit:4*1048576,room:3*1048576,attempts:1});

test('only a significant bend gains a surrounding block, using the same boxes and coarse grid',()=>{
    const line=[[0,0],[.018,0],[.018,.028]];
    const before=P.corridor(line).boxes,after=A.windowAt(line).boxes;
    assert.equal(after.length,before.length);
    assert.ok(after.every((b,i)=>contains(b,before[i])&&b.every(v=>Math.abs(v*2000-Math.round(v*2000))<1e-8)));
    const grown=after.flatMap((b,i)=>b.every((v,j)=>Math.abs(v-before[i][j])*111195>=99.99)?[i]:[]);
    assert.deepEqual(grown,[4]);
    const compact=A.windowAt(line,0,true).boxes;
    assert.ok(compact.every(([s,,n])=>(n-s)*111195<=710));
    for(const l of [east,[[0,0],[.004,0],[.004,.004]]]){
        const base=P.corridor(l).boxes;
        assert(!A.windowAt(l).boxes.some((b,i)=>b.every((v,j)=>Math.abs(v-base[i][j])*111195>99)));
    }
});

test('after a destination change retain adjoining blocks even when the old strip runs in reverse',()=>{
    const old=prior(),now=Date.now(),detached=[-.01,-.09,.01,-.075];
    const src={...old,boxes:[detached,...old.boxes]};
    const route=A.windowAt(north).boxes;
    for(const boxes of [src.boxes,src.boxes.slice().reverse()]){
        const p=A.plan(north,0,[{...src,boxes}],now);
        assert.ok(covers(p.boxes,old.boxes)&&covers(p.boxes,route));
        assert.deepEqual(p.fallback,route);
        assert.ok(!p.boxes.includes(detached));
        assert.deepEqual(p.need,A.missing(route,boxes));
        assert.ok(p.boxes.length<=32);
        assert.deepEqual(A.plan(east,0,[{...old,boxes:p.boxes}],now).need,[]);
    }
    const stale=A.plan(north,0,[old],now+8*86400000);
    assert.deepEqual(stale.boxes,route);
    assert.ok(!stale.src&&!stale.fallback);
    const long=Array.from({length:100},(_,i)=>[.036,i*.002]);
    const limited=A.plan(long,0,[old],now);
    assert.ok(limited.boxes.length<=32&&covers(limited.boxes,A.windowAt(long).boxes));
    assert.ok(!covers(A.plan(north,0,[old],now,true).boxes,old.boxes));
});

test('a saturated reroute window keeps existing junction coverage before any optional backfill',()=>{
    const line=[[.036,0],[.036,.065],[.036,.13]];
    const first=A.windowAt(line).boxes;
    // The previous trip came south on the parallel street. Its leading
    // boxes touch the *last* part of the new northbound window.
    const boxes=Array.from({length:20},(_,i)=>{
        const y=.09-i*.0045;
        return [y-.0035,.038,y+.0035,.045];
    });
    const plan=A.plan(line,0,[{...prior(),boxes}]);
    assert.equal(plan.boxes.length,32);
    assert.deepEqual(plan.boxes,[...first,...boxes.slice(0,32-first.length)]);
    assert.deepEqual(plan.need,A.missing(first,boxes));
});

test('worker keeps the old branch when it fits and drops only optional ground on pressure without refetch',async t=>{
    const old=oldData(),p=A.plan(north,0,[old]);
    let calls=0;
    t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(JSON.stringify(newData()));});
    const both=await A.prepare(job(p),old);
    assert.equal(calls,1);
    assert.equal(both.meta.savedAt,old.savedAt);
    assert.deepEqual(both.meta.boxes,p.boxes);
    const compact=await A.prepare({...job(p),room:both.meta.size-1},old);
    assert.equal(calls,2);
    assert.equal(compact.meta.savedAt,old.savedAt);
    assert.deepEqual(compact.meta.boxes,p.fallback);
    const read=msg=>msg.stored.codec?G.decodePack(msg.stored):msg.stored;
    assert.equal((await read(both)).elements.filter(x=>x.type==='way').length,2);
    assert.deepEqual((await read(compact)).elements.filter(x=>x.type==='way').map(x=>x.id),[11]);
    await assert.rejects(A.prepare({...job(p),room:1},old),/TOO_LARGE/);
    assert.equal(calls,3);
});

test('retention fallback never suppresses data conflicts',async t=>{
    const old=oldData(),p=A.plan(north,0,[old]),data=newData();
    data.elements.push(node(1,.0001,0));
    t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify(data)));
    await assert.rejects(A.prepare({...job(p),room:1},old),/CONFLICTING_ROAD_PACK/);
});

for(const forged of [false,true])test('cache commit '+(forged?'rejects a clipped window with missing mandatory ground':'accepts the exact fallback window'),async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const src=oldData(),worker={postMessage(data){this.request=data;},terminate(){}};
    const accepted=[];
    const auto=A.create({allowed:()=>true,ready:async()=>{},now:Date.now,areas:()=>[src,null],key:s=>s.sha256,
        room:()=>3*1048576,worker:()=>worker,storage:{getItem(){},setItem(){}},
        commit:()=>({done:Promise.resolve()}),accept:m=>accepted.push(m)});
    auto.select(north);
    t.mock.timers.tick(3200);
    await new Promise(resolve=>setImmediate(resolve));
    const p=worker.request.prepare;
    assert.ok(p.fallback.length<p.boxes.length);
    t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify(newData())));
    const boxes=forged?p.fallback.slice(1):p.fallback;
    const data=await A.prepare({...p,boxes,fallback:undefined},src);
    worker.onmessage({data});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(accepted.length,forged?0:1);
    assert.equal(auto.state,forged?'failed':'covered');
});

for(const trimmed of [false,true])test('a revised route using retained roads '+(trimmed?'is rechecked after trimming':'keeps its in-flight download'),async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const src=oldData(),workers=[],accepted=[],cache=new Map();
    const auto=A.create({allowed:()=>true,ready:async()=>{},now:Date.now,areas:()=>[src,null],key:s=>s.sha256,
        room:()=>3*1048576,worker:()=>{
            const w={postMessage(data){this.request=data;},terminate(){this.dead=true;}};
            workers.push(w);return w;
        },storage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)},
        commit:()=>({done:Promise.resolve()}),accept:m=>accepted.push(m)});
    const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
    auto.select(north);await tick(3200);
    auto.select(east.concat(north.slice(1)));
    assert.ok(!workers[0].dead);
    const p=workers[0].request.prepare;
    t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify(newData())));
    const data=await A.prepare({...p,boxes:trimmed?p.fallback:p.boxes,fallback:undefined},src);
    workers[0].onmessage({data});await tick(0);
    assert.equal(accepted.length,trimmed?0:1);
    assert.equal(auto.state,trimmed?'waiting':'covered');
    await tick(5000);
    assert.equal(workers.length,1);
    auto.reset();
});
