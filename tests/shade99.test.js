'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const S=require('../js/shade-exposure'),fflate=require('fflate');
const sun={altitude:30,azimuth:90};
test('regional height datums, negative longitudes, overlaps and tile holes',()=>{
    const r={west:-72,south:42,dx:64,dy:64,w:16,h:16,z0:450};
    const idx={regions:Array.from({length:12},()=>({...r})),entries:{'9-0-0':[1]},side:16};
    assert.equal(S.locate(idx,-71.9,42.01).id,9);
    assert.equal(S.locate(idx,-71.75,42.125),null);
    assert.equal(S.locate(idx,-71.9001,41.99),null);
    const raw=new Uint8Array(576);raw[2]=13;raw[256+2]=117;raw[512]=4;raw[544]=4;
    global.fflate=fflate;
    const read=S.reader({'9-0-0':fflate.zlibSync(raw)},idx);
    assert.deepEqual(read(9,2,0),{z:474,tree:0,roof:0,uncertainHeight:20,newCanopy:true,measured:true});
    delete global.fflate;
});
test('hemisphere changes the foliage cycle, tropical weight stays neutral',()=>{
    assert.ok(S.foliage(42,7)>S.foliage(42,1));
    assert.equal(S.foliage(42,7),S.foliage(-42,1));
    assert.equal(S.foliage(10,7),S.foliage(10,1));
    assert.ok(S.foliage(60,5)<S.foliage(40,5));
    assert.ok(S.foliage(60,NaN)<S.foliage(60,8));
});
test('mapped approaches require travel direction, proximity and valid lane counts',()=>{
    const p=[-71,42],step={maneuver:{location:p,type:'turn',bearing_before:0},intersections:[{lanes:[{},{}],location:p}]};
    const h=S.approaches([step,{...step,maneuver:{...step.maneuver,type:'depart'}},{intersections:[]}]);
    assert.equal(h.length,1);assert.equal(S.laneCount(h,-71,41.9998,0),2);
    for(const v of [[-71,42.0001,0],[-71,41.999,0],[-71.001,41.9998,0],[-71,41.9998,90]])
        assert.equal(S.laneCount(h,...v),0);
});
test('unclassified objects never count as shade, inconsistent lane rays can only reduce the credit',()=>{
    const index={regions:[{west:0,south:30,w:80,h:80}],side:16,dx:1,dy:1,step:6};
    const shoot=(read,n,city)=>S.ray(read,index,12,42.5,90,sun,1.5,null,7,n,city);
    const blob={z:10,measured:true,uncertainHeight:20};
    const u=shoot(()=>blob,2);
    assert.ok(u.uncertain);assert.equal(u.blocked,0);
    const crowns=(id,x,y)=>({z:10,measured:true,tree:y<11.5?0:15});
    const a=shoot(crowns,0),b=shoot(crowns,4);
    assert.equal(a.kind,'tree');assert.ok(a.blocked>0);assert.equal(b.blocked,0);
    assert.equal(b.byLane.length,4);assert.ok(Math.max(...b.byLane)>0);
    assert.ok(shoot(()=>blob,2,()=>15).local);
    const near=S.crowns([[-71,42,20,6]]);
    assert.equal(near(-71,42),20);assert.ok(near(-71.00001,42)>19&&near(-71.00006,42)<19);assert.equal(near(-71.001,42),0);
});
function city(fetch){
    const ctx={fetch,AbortController,URLSearchParams,TextDecoder,setTimeout,clearTimeout,
        localStorage:{setItem(){},getItem(){}},Capacitor:{isNativePlatform:()=>true},navigator:{connection:{}}};
    vm.runInNewContext(fs.readFileSync('js/city-canopy.js','utf8'),ctx);return ctx;
}
const path=[[[-71.10011,42.31003],[-71.08003,42.32002],[-71.07003,42.34003],[-71.06003,42.35003]]];
test('Boston stays opt-in and bounded, transmits grid boxes and discards cached data on opt-out',async()=>{
    let n=0;
    const ctx=city(async(url,opts)=>{
        assert.equal(opts.credentials,'omit');assert.ok(!url.includes('71.10011'));
        const box=new URL(url).searchParams.get('geometry').split(',').map(Number);
        n++;
        return Response.json({spatialReference:{wkid:4326},features:[{geometry:{x:box[0]+.001,y:box[1]+.001},
            attributes:{height:50,radius:10}}]});
    });
    const C=ctx.CityCanopy;
    assert.equal(C.start(path),null);C.set(true);
    assert.equal(C.start([[[2.42,48.8]]]),null);
    ctx.navigator.connection.saveData=true;assert.equal(C.start(path),null);ctx.navigator.connection.saveData=false;
    const job=C.start(path);
    assert.equal(job.budget,168000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(n,3);assert.equal(job.snapshot().length,3);
    assert.ok(Math.abs(job.snapshot()[0][2]-15.24)<.01);
    assert.equal(C.parse({features:[],exceededTransferLimit:true},''),null);
    C.set(false);assert.equal(job.snapshot().length,0);assert.equal(C.start(path),null);
});
test('city rejects oversized and partial responses; cancellation prevents late commits',async()=>{
    const C=city(async()=>new Response(new Uint8Array(56001))).CityCanopy;
    C.set(true);const a=C.start(path);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(a.snapshot().length,0);assert.equal(C.start(path).budget,0);
    let stopped=false;
    const other=city(async(url,{signal})=>new Promise((resolve,reject)=>{
        signal.addEventListener('abort',()=>{stopped=true;reject(new Error('aborted'));});
    })).CityCanopy;
    other.set(true);const b=other.start(path);other.set(false);
    assert.ok(stopped);assert.equal(b.snapshot().length,0);
});
test('city lookups share the terrain byte budget and tile ceiling',()=>{
    const idx={regions:[{west:0,south:0,w:150,h:4}],side:16,dx:1,dy:1,
        entries:Object.fromEntries(Array.from({length:9},(_,i)=>['0-'+i+'-0',[200000]]))};
    const line=[Array.from({length:9},(_,i)=>[16*i,0])];
    assert.equal(S.tileKeys(line,idx).size,6);assert.equal(S.tileKeys(line,idx,168000).size,5);
});
