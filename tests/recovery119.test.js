'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRoutingFetch}=require('../js/route-detours');
const {recovery,route,line}=require('../tools/recovery-audit113.cjs');
const {create}=require('../js/guidance-trace');

test('an urgent retry supersedes a queued revision without borrowing a launch slot',async()=>{
    let now=0,wake;
    const calls=[];
    const enqueue=createRoutingFetch(url=>calls.push([url,now]),()=>now,
        wait=>new Promise(resolve=>{const slot=now+wait;wake=()=>{now=slot;resolve();};}));
    await enqueue('already-started');
    const first=enqueue('first-quote'),second=enqueue('second-quote');
    now=125;
    const old=new AbortController();
    const stale=enqueue('old-recovery',{signal:old.signal},true);
    now=880;
    old.abort();
    const current=enqueue('retry',{},true);
    await assert.rejects(stale,/REQUEST_CANCELLED/);
    wake();await current;
    wake();await first;
    wake();await second;
    assert.deepEqual(calls,[['already-started',0],['retry',1000],['first-quote',2000],['second-quote',3000]]);
});

test('a denied turn request and late callbacks cannot stand in for the audible retry',()=>{
    const t=create(),at=Date.now()-4000,request='late-audio';
    const path={analyzed:{coordinates:[[0,0],[1,1]],segments:[{}]}};
    t.add('reroute-start',{request,reason:'off-route',decisionAt:at},null,at);
    t.select(path,'fastest',1,{request,stage:'initial'});
    t.add('reroute-ready',{request,path:t.path(path)},null,at+20);
    t.voice({status:'requested',turn:true,utteranceId:'a',timestamp:at+40});
    t.voice({status:'denied',utteranceId:'a',timestamp:at+50});
    t.voice({status:'started',utteranceId:'a',timestamp:at+60});
    t.voice({status:'requested',turn:true,utteranceId:'b',timestamp:at+510});
    t.voice({status:'accepted',utteranceId:'b',group:'retry',timestamp:at+540});
    t.voice({status:'started',group:'retry',timestamp:at+3400});
    const spoken=t.flush().filter(e=>e.kind==='recovery-stage'&&e.stage==='spoken');
    assert.deepEqual(spoken.map(e=>e.elapsedMs),[3400]);
});

test('a diversion takes the next public slot even after the quote began to wait',async()=>{
    let now=0,release;
    const calls=[],request=createRoutingFetch(url=>{calls.push([url,now]);return url;},()=>now,
        ms=>new Promise(resolve=>{release=()=>{now+=ms;resolve();};}));
    await request('running');
    const a=request('quote'),b=request('other'),c=request('divert',{},true);
    release();assert.equal(await c,'divert');
    release();assert.equal(await a,'quote');
    release();assert.equal(await b,'other');
    assert.deepEqual(calls,[['running',0],['divert',1000],['quote',2000],['other',3000]]);
    const cancel=new AbortController(),d=request('abort',{signal:cancel.signal},true);
    cancel.abort();await assert.rejects(d,/REQUEST_CANCELLED/);
    release();await new Promise(r=>setImmediate(r));
    assert.equal(await request('still works'),'still works');
    assert.equal(calls.length,5);
});

test('no speculative probe is reserved when its deadline precedes the next launch',async()=>{
    let probes=0,skips=0,actions=0;
    await recovery(false,0,(c,opt)=>{
        opt.deviceFirst=false;
        c.PublicTraffic=null;
        c.RouteDetours={routingFetch:Object.assign(async()=>({ok:true,json:async()=>({
            routes:[{...route,device:false}],waypoints:[{location:line[0]},{location:line.at(-1)}]})}),{nextSlotMs:()=>920})};
        opt.moving={check:()=>({allowed:true,risk:28}),probe:()=>{probes++;}};
        opt.onMoving=e=>{if(e.phase==='probe-skipped')skips++;};
        opt.onProgress=()=>actions++;
    });
    assert.equal(probes,0);assert.equal(skips,1);assert.ok(actions);
});

test('a fresh verified device fix cancels the pending public request without cancelling guidance',async()=>{
    let signal,adopted=false;
    const outer=new AbortController();
    const result=await recovery(false,0,(c,opt)=>{
        c.PublicTraffic=null;
        c.RoadPack.devicePlan=async(a,b,o)=>{o.onDecision('unresolved');return null;};
        c.fetch=(_,opts)=>new Promise((resolve,reject)=>{
            signal=opts.signal;
            signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
        });
        opt.signal=outer.signal;
        opt.follow={arm(){},stop(){},result:Promise.resolve({
            plan:{routes:[route],waypoints:[{location:line[0]},{location:line.at(-1)}]},motion:opt.moving
        })};
        opt.adoptFix=()=>{adopted=true;};
    });
    assert.ok(adopted&&result.verified&&signal.aborted);
    assert.equal(outer.signal.aborted,false);
});

test('diversion telemetry links only the committed map and its first turn playback, even out of order',()=>{
    const t=create(),at=Date.now()-100,request='test';
    const path={analyzed:{coordinates:[[0,0],[1,1]],segments:[{}]}};
    t.add('reroute-start',{request,reason:'off-route',decisionAt:at},null,at);
    t.select(path,'fastest',1,{request,stage:'initial'});
    t.add('reroute-ready',{request,path:t.path(path)},null,at+20);
    t.render('3d',path.analyzed.segments,0,17,30,true);
    t.voice({status:'started',group:'old',timestamp:at+21});
    assert.ok(!t.flush().some(e=>e.kind==='recovery-stage'));
    t.render('3d',path.analyzed.segments,0,17,30);
    t.voice({status:'requested',turn:true,utteranceId:'web-1',timestamp:at+40});
    t.voice({status:'started',group:'spoken-1',timestamp:at+65});
    t.voice({status:'accepted',utteranceId:'web-1',group:'spoken-1',timestamp:at+70});
    t.voice({status:'started',group:'spoken-1',timestamp:at+80});
    const rows=t.flush().filter(e=>e.kind==='recovery-stage');
    assert.deepEqual(rows.map(r=>r.stage),['map','turn-request','spoken']);
    assert.equal(rows[2].elapsedMs,65);
    assert.ok(rows.every(r=>r.request===request&&r.path===1));
});
