'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../js/auto-roads'),G=require('../js/road-network');
const now=1700000000000,MiB=1048576;
const east=[[0,0],[.018,0],[.036,0]],north=[[.018,0],[.018,.018],[.018,.036]];
const small=(boxes,savedAt=now)=>({savedAt,sha256:'dummy',boxes});
const point=(id,lon,lat)=>({type:'node',id,lon,lat});
const way=(id,nodes)=>({type:'way',id,nodes,tags:{name:'Thru',highway:'primary'}});
const body={elements:[point(1,0,0),point(2,.018,0),point(3,.036,0),way(7,[1,2,3])]};
function complete(w,savedAt){
    const stored={version:1,savedAt,sha256:'a'.repeat(64),boxes:w.req.prepare.boxes,elements:body.elements};
    const {elements,...meta}=stored;
    w.onmessage({data:{length:200,attempts:1,stored,meta:{...meta,size:200,disk:200,entryCount:elements.length}}});
}
const more={elements:[point(2,.018,0),point(4,.018,.018),point(5,.018,.036),way(8,[2,4,5]),
    {type:'relation',id:9,tags:{type:'restriction',restriction:'no_left_turn'},
        members:[{type:'way',ref:7,role:'from'},{type:'node',ref:2,role:'via'},{type:'way',ref:8,role:'to'}]}]};
const inBox=([s,w,n,e],x,y)=>x>w&&x<e&&y>s&&y<n;
test('geometric subtraction preserves holes and requests only uncovered rectangles',()=>{
    const old=[[0,0,2,1],[1,1,2,3],[0,2,1,3]];
    assert.deepEqual(A.missing([[0,0,2,3]],old),[[0,1,1,2]]);
    const calls=A.missing([[-1,-1,4,4]],old);
    for(let i=-10;i<40;i++)for(let j=-10;j<40;j++){
        const f=r=>inBox(r,(i+.5)/10,(j+.5)/10);
        assert.notEqual(old.some(f),calls.some(f));
    }
});
test('no repeated area fetch, expiry enforced, changed destination only fills missing roads',()=>{
    const initial=A.plan(east,0,[],now),p=small(initial.boxes);
    assert.deepEqual(A.plan(east,0,[p],now).need,[]);
    assert.deepEqual(A.plan([[.001,.00002],[.036,0]],0,[p],now).need,[]);
    const m=A.plan(north,0,[p],now);
    assert.equal(m.src,p);
    assert(m.need.length&&m.boxes.length<=32);
    assert(m.need.some(r=>inBox(r,.018,.036)));
    assert(m.need.every(r=>!inBox(r,.018,0)));
    for(const b of m.need)for(const c of p.boxes)
        assert(c[2]<=b[0]||b[2]<=c[0]||b[3]<=c[1]||c[3]<=b[1]);
    assert.equal(A.plan(east,0,[p],now+7*86400000+1).src,null);
    assert.equal(A.plan(east,0,[p],now-1).src,null);
    const manual={...small(),bounds:[-.04,-.04,.04,.04]};
    assert.deepEqual(A.plan(north,0,[manual],now).need,[]);
    const q=A.query(m.need);
    assert.match(q,/restriction/);assert.doesNotMatch(q,/addr:|amenity|name=|lat=|lon=/);
    assert.throws(()=>A.query([[1,3,2,1]]));
});
test('long drives prepare a finite forward section and advance only after progress',()=>{
    const line=Array.from({length:200},(_,i)=>[i*.003,0]);
    const a=A.plan(line,0,[],now);
    assert.equal(a.next,7000);
    assert(a.boxes.length<=32&&a.boxes.every(b=>b[3]<.12));
    const m=A.plan(line,7100,[small(a.boxes)],now);
    assert(m.next>13000&&m.need.length);
    assert(m.need.every(b=>b[1]>.09));
    assert.throws(()=>A.windowAt([[0,0],[1,2]]));
});
test('merging preserves shared IDs and restrictions, expires with the oldest contributor, rejects conflicts',()=>{
    const first=A.plan(east,0,[],now);
    const p={...A.merge(null,body,first.boxes,now),sha256:'dummy'};
    const before=JSON.stringify(p);
    const change=A.plan(north,0,[p],now+500);
    const n=A.merge(p,more,change.boxes,now+500);
    const g=G.build(n,now+500,{device:true});
    assert.equal(n.savedAt,now);
    assert.equal(g.nodes.size,5);
    assert.equal(g.permitted(g.edges.find(e=>e.from===1&&e.to===2),g.edges.find(e=>e.from===2&&e.to===4)),false);
    assert.throws(()=>A.merge(p,{elements:[point(2,.10,.11)]},change.boxes,now),/CONFLICT/);
    assert.throws(()=>A.merge(p,{elements:[way(90,[1,91])]},change.boxes,now),/INCOMPLETE/);
    assert.throws(()=>A.merge(p,{...body,remark:'timed out'},change.boxes,now),/INCOMPLETE/);
    assert.throws(()=>A.merge(p,more,change.boxes,now+8*86400000),/STALE/);
    assert.equal(JSON.stringify(p),before);
});
test('one provider fallback shares the byte limit, never bypasses quota, HTML and partial data fail closed',async()=>{
    const boxes=[[0,0,.001,.001]],payload=JSON.stringify(body);
    const calls=[];
    const result=await A.receive(boxes,2000,async(url,options)=>{
        calls.push(url);assert.equal(options.credentials,'omit');
        return new Response(calls.length===1?'<html>runtime error</html>':payload);
    });
    assert.equal(calls.length,2);assert.notEqual(calls[0],calls[1]);
    assert.equal(result.length,payload.length+26);
    for(const [lat,lon,host] of [[42,-71,'ovp.dresel.systems/api-na'],[37,127,'ovp.dresel.systems/api-as'],
        [50,1,'ovp.dresel.systems/api'],[35,33,'overpass.private.coffee/api']]){
        await A.receive([[lat,lon,lat+.01,lon+.01]],2000,async url=>{
            assert.equal(url,'https://'+host+'/interpreter');
            return new Response(payload);
        });
    }
    for(const response of [()=>new Response('busy',{status:429}),()=>new Response('x'.repeat(301)),
        ()=>new Response('short',{headers:{'content-length':'9999'}}),()=>new Response('{"remark":"timeout","elements":[]}')]){
        let count=0;
        await assert.rejects(A.receive(boxes,300,async()=>{count++;return response();}));
        assert.equal(count,1);
    }
    await assert.rejects(A.receive(boxes,payload.length+2,async url=>new Response(url.includes('dresel')?'<html>':payload)),/TOO_LARGE/);
    await assert.rejects(A.receive(boxes,2000,async()=>new Response('bad',{status:500}),1));
});
test('data ceiling, cooldown and attempt limits survive restarts and roll off after 24 hours',()=>{
    assert.equal(A.allowance([],now).limit,4*MiB);
    assert.equal(A.allowance([{at:now,bytes:500}],now).delay,45000);
    assert.equal(A.allowance([{at:now,bytes:500,failed:true}],now).delay,300000);
    assert.equal(A.allowance([{at:now,bytes:16*MiB}],now).limit,0);
    const ledger=Array.from({length:6},()=>({at:now-50000,bytes:200,attempts:2}));
    assert.equal(A.allowance(ledger,now).limit,0);
    assert.equal(A.allowance(ledger,now+86400000).attempts,2);
});
test('only the newest visible route may commit, aborted requests cannot replace good roads',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const workers=[],cache=new Map(),accepted=[];
    let allowed=true,clock=now;
    const c=A.create({now:()=>clock,allowed:()=>allowed,ready:async()=>{},key:p=>p,areas:()=>[],
        worker:()=>{const w={postMessage(req){this.req=req;},terminate(){this.dead=true;}};workers.push(w);return w;},
        room:()=>4*MiB,storage:{setItem:(k,v)=>cache.set(k,v),getItem:k=>cache.get(k)},
        commit:()=>({done:Promise.resolve()}),accept:meta=>accepted.push(meta)});
    const tick=async ms=>{clock+=ms;t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
    const respond=w=>complete(w,clock);
    c.select(east);await tick(2000);c.select(north);await tick(1300);
    assert.equal(workers.length,0);
    await tick(2100);assert.equal(workers.length,1);
    c.select(north.map(p=>p.slice()));assert(!workers[0].dead);
    allowed=false;c.refresh();assert(workers[0].dead);respond(workers[0]);await tick(100);
    assert.equal(accepted.length,0);
    allowed=true;c.refresh();await tick(2000);await tick(45000);
    assert.equal(workers.length,2);respond(workers[1]);await tick(100);
    assert.equal(accepted.length,1);assert.equal(c.state,'covered');
    c.toggle(false);c.select(east);await tick(60000);
    assert.equal(workers.length,2);
});

test('paused or failed transfers replan from latest progress and retry only once',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const workers=[],cache=new Map();
    let allowed=true,clock=now;
    const c=A.create({now:()=>clock,allowed:()=>allowed,ready:async()=>{},areas:()=>[],
        worker:()=>{const w={postMessage(req){this.req=req;},terminate(){this.dead=true;}};workers.push(w);return w;},
        room:()=>4*MiB,storage:{setItem:(k,v)=>cache.set(k,v),getItem:k=>cache.get(k)},
        commit:()=>({done:Promise.resolve()}),accept:()=>{}});
    const tick=async ms=>{clock+=ms;t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
    const line=Array.from({length:361},(_,i)=>[i*.001,0]);
    c.select(line);await tick(3300);
    complete(workers[0],clock);await tick(10);
    allowed=false;c.refresh();c.advance(7100);await tick(150000);c.advance(20000);
    allowed=true;c.refresh();await tick(2000);
    const start=w=>Math.min(...w.req.prepare.boxes.map(b=>b[1]))*111.195;
    assert.equal(workers.length,2);assert(start(workers[1])>19);
    workers[1].onmessage({data:{error:'CONFLICTING_ROAD_PACK'}});c.advance(22500);
    await tick(299999);assert.equal(workers.length,2);
    await tick(15);assert.equal(workers.length,3);assert(start(workers[2])>21);
    workers[2].onerror();await tick(600000);assert.equal(workers.length,3);
});

test('storage pressure during transfer does not redownload on resume',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const workers=[],cache=new Map();
    let clock=now,room=4*MiB;
    const c=A.create({now:()=>clock,allowed:()=>true,ready:async()=>{},areas:()=>[],
        worker:()=>{const w={postMessage(){},terminate(){}};workers.push(w);return w;},
        room:()=>room,storage:{setItem:(k,v)=>cache.set(k,v),getItem:k=>cache.get(k)},
        commit:()=>{throw Error('unexpected commit');}});
    const tick=async ms=>{clock+=ms;t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
    c.select(east);await tick(4000);room=50;
    workers[0].onmessage({data:{length:551,attempts:1,meta:{size:200},stored:{}}});
    await tick(10);assert.equal(c.state,'limit');
    for(let i=0;i<4;i++){c.refresh();await tick(310000);}
    assert.equal(workers.length,1);
    const [transfer]=JSON.parse(cache.get('solarless_road_transfers'));
    assert.equal(transfer.bytes,551);assert(transfer.failed);
});
