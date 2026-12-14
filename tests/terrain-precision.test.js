const test=require('node:test');
const assert=require('node:assert/strict');
const zlib=require('node:zlib');
const fs=require('node:fs'),vm=require('node:vm');
global.fflate=require('fflate');
global.SolarPhysics=require('../js/solar-physics');
const S=global.SceneShadow=require('../js/scene-shadow');
const R=global.RoadTerrain=require('../js/road-terrain');
const W=global.WorldTerrain=require('../js/world-terrain');
const L=require('../js/road-light'),E=require('../js/field-evidence');
const pos=m=>[m/111195,0];
const sun={altitude:12,azimuth:90};
const encode=points=>({a:fflate.zlibSync(fflate.strToU8(JSON.stringify({v:1,key:'a',points})))});
const point=(m,z,flag=0,id=1)=>[Math.round(pos(m)[0]*1e6),0,z,90,flag,id,Array(36).fill(14)];
function chunk(name,data){
    const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(name,4);
    data.copy(b,8);b.writeUInt32BE(zlib.crc32(b.subarray(4,-4)),b.length-4);return b;
}
function tile(z){
    const row=Buffer.alloc(769);
    for(let i=1;i<769;i+=3)row.writeUInt16BE(z+32768,i);
    const header=Buffer.from('00000100000001000802000000','hex');
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
        chunk('IDAT',zlib.deflateSync(Buffer.concat(Array(256).fill(row)))),chunk('IEND',Buffer.alloc(0))]);
}
test('samples agree on way, heading, cross-track position, level and height',()=>{
    const road=R.reader(encode([point(0,100),point(10,110)]));
    assert.ok(Math.abs(road(pos(5),90).z-10.5)<.01);
    assert.equal(road(pos(5),-90).source,'road1');
    assert.equal(road(pos(5),180),null);
    assert.equal(road([0,.00008],90),null);
    assert.equal(R.reader(encode([point(0,100),point(10,300)]))(pos(5),90).z,null);
    assert.equal(R.reader(encode([point(0,100),point(0,210,1,2)]))(pos(0),90).reason,'ambiguous');
    assert.equal(R.reader({a:new Uint8Array([1])}),null);
});
test('no bare earth on bridges, tunnels or unknown levels',()=>{
    const resolve=(flag,z,kind)=>L.resolveSurface(pos,50,100,[[0,100,kind]],()=>9,null,
        R.reader(encode([point(50,z,flag)])),()=>12).surface;
    for(const s of [resolve(1,null,'bridge'),resolve(0,100,'bridge'),resolve(1,300,'tunnel'),resolve(3,null,'elevated')]){
        assert.equal(s.z,null);assert.equal(s.quality,'held');
    }
    const deck=resolve(1,300,'bridge');
    assert.equal(deck.source,'deck17');assert.equal(deck.z,30);assert.equal(deck.pitch,null);
});
test('separate approach and departure slopes at crests, corners, and road ends',()=>{
    const grade=(path,fn,m=50)=>{
        const read=xy=>({z:fn(...xy),id:2,flag:0});
        return R.localGrade(read,path,m,100,[],read(path(m)));
    };
    const slope=x=>x*111195*.05;
    assert.ok(Math.abs(grade(pos,slope).pitch-2.8624)<.01);
    const crest=grade(pos,x=>-Math.abs(x*111195-50)*.07);
    assert.equal(crest.pitch,null);assert.ok(crest.approach>0&&crest.exit<0);
    const corner=grade(d=>d<50?pos(d):[pos(50)[0],pos(d-50)[0]],()=>0);
    assert.equal(corner.reason,'bend');assert.equal(corner.pitch,null);
    assert.equal(grade(pos,slope,0).approach,null);
});
test('a horizon is relative to its own ground and a clipped ray is incomplete',()=>{
    const read=x=>x*111195>1000?null:x*111195>70?50:30;
    const ray=L.terrainRay(read,[0,0],30,1.5,sun);
    assert.ok(ray.angle>12&&ray.distance<=80);assert.equal(ray.complete,false);
    const offsets=L.terrainRay(x=>read(x)===null?null:read(x)+500,[0,0],530,1.5,sun);
    assert.deepEqual(offsets,ray);
    const h=Array(36).fill(-900);h[0]=120;h[35]=90;
    assert.equal(R.nearHorizon({horizon:h},{azimuth:359},1.5).angle,12);
    assert.equal(R.nearHorizon({horizon:h},{azimuth:12},1.5),null);
});
test('building and observer use a complete pair or the two original references',()=>{
    const scene={origin:{lat:0,lng:0},coverage:{buildings:true},
        terrainSamples:[{x:0,y:0,elevation:5}],buildings:[{ground:5,height:12,
            polygon:[{x:15,y:-10},{x:20,y:-10},{x:20,y:10},{x:15,y:10},{x:15,y:-10}]}]};
    const hit=f=>S.getSegmentOcclusion([0,0],[0,0],sun,scene,0,f);
    assert.equal(hit(null).occlusionRatio,1);
    const missing=hit({roadZ:400,ground:()=>null});
    assert.equal(missing.occlusionRatio,1);assert.equal(missing.uncertainty.legacyBuildings,1);
    const pair=hit({roadZ:400,ground:()=>370});
    assert.equal(pair.uncertainty.pairedBuildings,1);assert.equal(pair.occlusionRatio,0);
});
test('3D gaze, downhill floor and shade do not change the sun or irradiance',()=>{
    const light={dni:700},physics=global.SolarPhysics;
    assert.ok(Math.abs(physics.sunViewAngleDegrees(90,sun,5)-7)<1e-6);
    assert.ok(Math.abs(physics.sunViewAngleDegrees(90,sun,-4)-16)<1e-6);
    assert.equal(L.glare(90,sun,light,1,5,true).glareRisk,0);
    assert.deepEqual(L.glare(90,sun,light,0,-3,true),physics.drivingGlare(90,sun,light,0));
    assert.ok(L.glare(90,sun,light,0,5,true).glareRisk>physics.drivingGlare(90,sun,light,0).glareRisk);
    assert.equal(sun.altitude,12);assert.equal(light.dni,700);
});
test('world PNG checksums, invalid ocean cells, date line and coverage edges',()=>{
    const p=W.position(2.35,48.85),buf=tile(42);
    assert.equal(W.reader({[p.key]:buf})(2.35,48.85),42);
    assert.equal(W.reader({[p.key]:tile(-15)})(2.35,48.85),null);
    assert.equal(W.reader({[p.key]:buf})(0,0),null);
    assert.equal(W.position(-180,1).key,W.position(180,1).key);
    assert.equal(W.position(0,87),null);
    buf[43]^=1;
    assert.throws(()=>W.png(buf),/checksum/);
    assert.equal(W.reader({[p.key]:buf})(2.35,48.85),null);
});
test('unindexed tiles use bounded public URLs, respect opt-outs and do not require coordinates in the URL',async()=>{
    const calls=[],ctx=vm.createContext({AbortController,crypto,Response,fflate,setTimeout,clearTimeout,
        navigator:{connection:{saveData:true}},Capacitor:{isNativePlatform:()=>true},
        fetch:async url=>{calls.push(url);return new Response(tile(79));}});
    vm.runInContext(fs.readFileSync('js/world-terrain.js','utf8'),ctx);
    const api=ctx.WorldTerrain,lines=[Array.from({length:12},(_,i)=>[2.357+i,48.854])];
    api.preload(lines);assert.equal(calls.length,0);
    ctx.navigator.connection.saveData=false;
    api.preload(lines,AbortSignal.abort());assert.equal(calls.length,0);
    const out=api.preload(lines);
    for(let n=0;n<100&&Object.keys(out).length<6;n++)await new Promise(r=>setTimeout(r,10));
    assert.equal(Object.keys(out).length,6);assert.equal(calls.length,6);
    assert.ok(calls.every(u=>/^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/12\/\d+\/\d+\.png$/.test(u)));
    const seam=api.preload([[[9.60,47.10]]]);
    for(let n=0;n<100&&Object.keys(seam).length<2;n++)await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(Object.keys(seam).sort(),['2157-1438','2157-1439']);
    assert.equal(api.reader(seam)(9.60,47.10),79);
    const count=calls.length;
    const observer=api.observer();
    observer.sample(3,2,1000);observer.sample(6,5,1500);observer.stop();observer.sample(2,3,90000);
    await new Promise(r=>setTimeout(r,15));assert.ok(calls.length<=count+1);
});
test('terrain-only evidence stays heuristic and comparison never changes baseline samples',()=>{
    const raw=[[2.35,48.85],[2.355,48.85]],key=W.position(...raw[0]).key;
    const input={raw,axis:[0,366],times:[0,41],anchors:[0,180,366],worldTiles:{[key]:tile(100)}};
    const scene={terrainOnly:true,origin:{lng:2.35,lat:48.85},coverage:{buildings:false,terrain:false,tunnels:false}};
    const run=o=>L.prepare({...input,...o},scene,0,()=>sun);
    const base=run({shadowOnly:true}),paired=run({shadowOnly:true,compareTerrain:true});
    assert.deepEqual(base.coordinates,paired.coordinates);assert.deepEqual(base.lookup,paired.lookup);
    assert.ok(paired.hits.some(h=>h.surface?.shadow&&h.surface.source==='world12'));
    assert.ok(paired.hits.every(h=>h.occlusionRatio===null&&h.pitch===0));
    assert.equal(run({excluded:[[0,366,'bridge']]}).hits[1].surface.source,'structure');
    const bad=run({worldTiles:{[key]:new Uint8Array(12)},shadowOnly:true,compareTerrain:true});
    assert.deepEqual(bad.lookup,base.lookup);
});
test('field diagnostics compare the trial against the previous score and omit road ids',()=>{
    const live=E.prediction({surface:{z:11,id:90213,source:'road1',pitch:3.2}});
    assert.equal(live.gradeDeg,3.2);assert.equal(live.id,undefined);
    const r=E.summary([{valid:true,sensor:{},live:{...live,previousRisk:.4,risk:.4,trialRisk:.6}}]);
    assert.equal(r.terrain.thresholdChanges,1);assert.equal(r.terrain.road,1);
});
