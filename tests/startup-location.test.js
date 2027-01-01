const test=require('node:test');
const assert=require('node:assert/strict');
const startup=require('../js/startup-location.js');
const at=1780000000000;
const point={lat:42.36047,lng:-71.07081,accuracy:7,timestamp:at};
const sample=(accuracy,timestamp=at)=>({coords:{latitude:42.36,longitude:-71.07,accuracy},timestamp});
function harness(){
    const req=[],previews=[];
    let time=at;
    const gps={getCurrentPosition(ok,fail,opts){req.push({ok,fail,opts})}};
    const result=startup.acquire(gps,p=>previews.push(p),()=>time);
    return {req,previews,result,advance:ms=>time+=ms};
}
test('map cache stores one rounded point, expires after 12 hours and bounds writes',()=>{
    const store=new Map();
    const cache=startup.cache(()=>({getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}));
    cache.remember({...point,street:'private',heading:270},at);
    assert.deepEqual(cache.read(at),{lat:42.36,lng:-71.071,accuracy:87,timestamp:at});
    for(const ms of [1000,20000,29999])cache.remember({...point,lat:44,timestamp:at+ms},at+ms);
    assert.equal(cache.read(at+29999).lat,42.36);
    cache.remember({...point,lat:43,timestamp:at+30000},at+30000);
    assert.equal(store.size,1);
    assert.equal(cache.read(at+30000).lat,43);
    assert.equal(cache.read(at+30000+43200001),null);
    assert.equal(store.size,0);
    for(const p of [{lat:null},{lat:91},{lng:Infinity},{timestamp:at-5001},{timestamp:at+2001},{accuracy:101}])
        cache.remember({...point,...p},at);
    assert.equal(store.size,0);
    const denied=startup.cache(()=>{throw new Error('unavailable storage')});
    denied.remember(point,at);
    assert.equal(denied.read(at),null);
});
test('both requests start together and the first useful estimate is preview-only',async()=>{
    const {req,result,previews}=harness();
    assert.deepEqual(req.map(q=>q.opts.enableHighAccuracy),[false,true]);
    req[0].ok(sample(170));
    assert.equal(previews[0].accuracy,170);
    assert.equal(startup.zoom(170),14);
    req[1].ok(sample(8));
    assert.equal((await result).coords.accuracy,8);
    assert.equal(startup.zoom(8),16);
    assert.equal(previews.length,1);
});
test('a late, stale or denied fix cannot displace a precise response',async()=>{
    const a=harness();
    a.req[1].ok(sample(4));a.req[0].ok(sample(210));
    assert.equal((await a.result).coords.accuracy,4);
    assert.equal(a.previews.length,0);
    const b=harness();
    b.req[0].ok(sample(120));b.advance(7000);b.req[1].fail({code:3});
    await assert.rejects(b.result,{code:3});
    const c=harness();
    c.req[0].fail({code:1});c.req[1].ok(sample(90));
    await assert.rejects(c.result,{code:1});
    assert.equal(c.previews.length,0);
});
test('a quick precise fix need not wait for the second request and coarse fixes retain their uncertainty',async()=>{
    const a=harness();
    a.req[0].ok(sample(14));
    assert.equal((await a.result).coords.accuracy,14);
    const b=harness();
    b.req[0].ok(sample(125));b.req[1].ok(sample(280));
    assert.equal((await b.result).coords.accuracy,125);
    const c=harness();
    c.req[0].ok(sample(8,at-60000));c.req[1].ok(sample(60));
    assert.equal((await c.result).coords.accuracy,60);
});
