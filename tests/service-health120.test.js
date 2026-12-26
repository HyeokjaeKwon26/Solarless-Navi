'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Health=require('../js/service-health');
const Detours=require('../js/route-detours');
const response=(status=200,wait=null)=>({ok:status===200,status,headers:{get:key=>key==='retry-after'?wait:null}});
const cooldown=e=>e.code==='SERVICE_COOLDOWN';

test('actual routing launch queue: late A cannot clear B throttling, even with urgent C',async t=>{
    let now=0,completeA;
    const calls=[],h=Health.create(()=>now);
    const prior=globalThis.ServiceHealth;
    globalThis.ServiceHealth={shared:h};
    t.after(()=>{if(prior===undefined)delete globalThis.ServiceHealth;else globalThis.ServiceHealth=prior;});
    const fetch=Detours.createRoutingFetch(async name=>{
        calls.push([name,now]);
        if(name==='A')return new Promise(resolve=>{completeA=resolve;});
        return name==='B'?response(429,'90'):response();
    },()=>now,async delay=>{now+=delay;});
    const a=fetch('A');
    await fetch('B');
    now+=100;completeA(response());await a;
    assert.equal(h.status('routing').remainingMs,89900);
    await assert.rejects(fetch('C',{},true),cooldown);
    assert.equal(h.status('routing').blocked,1);
    now=91000;
    await fetch('D');
    assert.deepEqual(calls,[['A',0],['B',1000],['D',91000]]);
    assert.equal(h.status('routing').count,undefined);
});

test('Retry-After supports long delay and HTTP date, with no shortening on late transient errors',async()=>{
    let now=Date.UTC(2026,1,1);
    const h=Health.create(()=>now);
    await h.run('geo',async()=>response(429,'600'));
    assert.equal(h.status('geo').remainingMs,600000);
    now+=1000;
    h.failure('geo',0);
    h.failure('geo',429,'30');
    h.success('geo');
    assert.equal(h.status('geo').remainingMs,599000);
    const date=new Date(now+700000).toUTCString();
    await assert.rejects(h.run('area',async()=>{throw Object.assign(Error('busy'),{status:503,retryAfter:date});}));
    assert.equal(h.status('area').remainingMs,700000);
    h.failure('bad',429,'not a date');
    assert.equal(h.status('bad').remainingMs,30000);
    assert.doesNotThrow(()=>h.check('other'));
});

test('only one probe after cooldown, cancel releases the slot without resetting failure history',async()=>{
    let now=0,abort,calls=0;
    const h=Health.create(()=>now);
    h.failure('routing',429,'60');now=60000;
    const probe=h.run('routing',()=>new Promise((resolve,reject)=>{abort=()=>reject(new DOMException('gone','AbortError'));}));
    assert.equal(h.status('routing').probing,true);
    const tryAnother=()=>h.run('routing',async()=>{calls++;return response();});
    await Promise.all([assert.rejects(tryAnother(),cooldown),assert.rejects(tryAnother(),cooldown)]);
    await h.run('another',async()=>response());
    assert.equal(calls,0);
    abort();await assert.rejects(probe,{name:'AbortError'});
    assert.equal(h.status('routing').probing,false);
    assert.equal(h.status('routing').count,1);
    assert.equal(h.status('routing').cancelled,1);
    await tryAnother();assert.equal(calls,1);
    assert.equal(h.status('routing').count,undefined);
});

test('old success after expiry cannot serve as the recovery probe',async()=>{
    let now=0,finish;
    const h=Health.create(()=>now);
    const old=h.run('geo',()=>new Promise(resolve=>{finish=resolve;}));
    await h.run('geo',async()=>response(429,'60'));
    now=60001;finish(response());await old;
    assert.equal(h.status('geo').count,1);
    const probe=h.run('geo',async()=>response(503,'120'));
    await assert.rejects(h.run('geo',async()=>response()),cooldown);
    await probe;
    assert.equal(h.status('geo').remainingMs,120000);
});

test('status separates deadline failures, caller cancellation, and successful latency percentiles',async()=>{
    let now=0;
    const h=Health.create(()=>now);
    const series=Array(18).fill(100).concat(2000,2000);
    for(const [key,values] of [['front',series],['back',[...series].reverse()]]){
        for(const duration of values)await h.run(key,async()=>{now+=duration;return response();});
        const aborted=async()=>{now+=10000;throw new DOMException('private address','AbortError');};
        await assert.rejects(h.run(key,aborted));
        await assert.rejects(h.run(key,aborted,{timedOut:()=>true}));
        await assert.rejects(h.run(key,()=>{throw new DOMException('private street','TimeoutError');}));
        const stats=h.status(key);
        assert.equal(stats.count,2);assert.equal(stats.remainingMs,2000);
        assert.equal(stats.successes,20);assert.equal(stats.samples,22);
        assert.equal(stats.windowSamples,20);assert.equal(stats.cancelled,1);assert.equal(stats.timeouts,2);
        assert.equal(stats.p50,100);assert.equal(stats.p95,2000);
        assert.doesNotMatch(JSON.stringify(stats),/private|\[/);
    }
    assert.equal(h.status('new').p95,null);
});

test('recent window discards old observations and reports nearest ranks without changing session totals',async()=>{
    let now=0;
    const h=Health.create(()=>now);
    for(const duration of [...Array(30).fill(30000),...Array.from({length:100},(_,i)=>i+1)]){
        await h.run('test',async()=>{now+=duration;return response();});
    }
    const {windowSamples,successes,p50,p95}=h.status('test');
    assert.deepEqual([windowSamples,successes,p50,p95],[100,130,50,95]);
});
