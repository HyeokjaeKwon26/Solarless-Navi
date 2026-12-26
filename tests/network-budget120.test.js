const test=require('node:test');
const assert=require('node:assert/strict');
const {bounded}=require('../js/route-detours');
const Health=require('../js/service-health');

test('an expired POI budget cancels the fetch even when its consumer is gone',async()=>{
    const h=Health.create();
    const task=bounded(null,10,(signal,timedOut)=>h.run('along-route',()=>new Promise((_,reject)=>{
        signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));
    }),{timedOut}));
    await assert.rejects(task,{name:'TimeoutError'});
    assert.equal(h.status('along-route').timeouts,1);
    assert.equal(h.status('along-route').cancelled,0);
});

test('a superseding route cancels the wait for shared feeds without aborting another consumer',async()=>{
    const parent=new AbortController();
    let resolve;
    const feed=new Promise(r=>resolve=r);
    const wait=bounded(parent.signal,20000,()=>feed);
    parent.abort();
    await assert.rejects(wait,{name:'AbortError'});
    await assert.rejects(bounded(parent.signal,20,()=>assert.fail()),{name:'AbortError'});
    resolve(42);
    assert.equal(await feed,42);
    assert.equal(await bounded(null,20000,()=>feed),42);
});

test('public diagnostics exclude request URLs and address fields',async()=>{
    global.__SOLARLESS_DEBUG__=true;
    const logger=require('../js/debug-logger');
    await logger.init();
    logger.log('network',{message:'error at https://example.com/a?q=private',address:'private',elapsedMs:31});
    const record=logger.getEntries().at(-1);
    assert.ok(!JSON.stringify(record).includes('private'));
    assert.equal(record.details.elapsedMs,31);
    delete global.__SOLARLESS_DEBUG__;
});

test('detour quotes reuse only the same recent direct road and never skip verification',async()=>{
    const {rank}=require('../js/route-detours');
    const start={lat:1,lng:1},end={lat:2,lng:2},stop={lat:1.5,lng:1.5};
    let calls=0,checks=0;
    const opts={baseRevision:'a',fetcher:async url=>{
        const n=url.split('/driving/')[1].split('?')[0].split(';').length;
        calls++;
        return new Response(JSON.stringify({code:'Ok',routes:[{distance:300,duration:100,geometry:{coordinates:[[1,1],[2,2]]},
            legs:Array.from({length:n-1},()=>({steps:[]}))}],waypoints:Array.from({length:n},()=>({distance:0}))}));
    },inspect:async()=>[true,++checks!==2]};
    await rank([stop],start,end,opts);
    const second=await rank([stop],start,end,opts);
    assert.equal(second[0].blocked,true);
    assert.equal(calls,3);
    await rank([stop],start,end,{...opts,baseRevision:'b'});
    await rank([stop],start,end,{...opts,heading:80});
    await rank([stop],start,end,{...opts,tollFree:true});
    assert.equal(calls,9);
});
