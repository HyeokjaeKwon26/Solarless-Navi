const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const zlib=require('node:zlib'),fflate=require('../js/fflate.js');
const code=fs.readFileSync(require.resolve('../js/regional-terrain.js'),'utf8');
const index=fs.readFileSync(require.resolve('../js/regional-terrain-index.js'),'utf8');
const GradeTiles=require('../js/grade-tiles.js');
globalThis.fflate=fflate;
const WorldTerrain=require('../js/world-terrain.js');
const tick=()=>new Promise(done=>setImmediate(done));
async function untilReady(tiles,count){
    const timeout=Date.now()+3000;
    while(Object.keys(tiles).length<count&&Date.now()<timeout)await new Promise(done=>setTimeout(done,5));
    assert.equal(Object.keys(tiles).length,count);
}
const N=2**22;
const point=(x,y)=>[(x+.5)/N*360-180,Math.atan(Math.sinh(Math.PI*(1-2*(y+.5)/N)))*180/Math.PI];
const X=14547*256,Y=6463*256,city='ca1-1171758-1530220';
const ca=point(1171758+512.5,1530220+512.5);
const jp=point(X+123.5,Y+123.5);
function sandbox(overrides={}){
    const g={WorldTerrain,fflate,GradeTiles,crypto:crypto.webcrypto,navigator:{onLine:true},
        Capacitor:{isNativePlatform:()=>true},AbortController,setTimeout,clearTimeout,...overrides};
    vm.runInNewContext(index+'\n'+code,g);
    return g;
}
function grid(){
    const n=1024*1024,raw=Buffer.alloc(n*2);
    // Crossing the signed 16-bit boundary is intentional. Predictors reset per row.
    for(let y=0;y<1024;y++){
        let prev=0;
        for(let x=0;x<1024;x++){
            const z=x===4?-32768:x+y-1000;
            raw[y*1024+x]=(z-prev)&255;
            raw[n+y*1024+x]=(z-prev)>>8;
            prev=z;
        }
    }
    return zlib.deflateSync(raw);
}
const packed=grid(),entry=[packed.length,crypto.createHash('sha256').update(packed).digest('hex')];
function png(cm){
    function chunk(name,data){
        const body=Buffer.concat([Buffer.from(name),data]),result=Buffer.alloc(body.length+8);
        result.writeUInt32BE(data.length);
        body.copy(result,4);
        result.writeUInt32BE(zlib.crc32(body),body.length+4);
        return result;
    }
    const line=Buffer.alloc(769);
    for(let i=1;i<769;i+=3)line.writeIntBE(cm,i,3);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
        chunk('IHDR',Buffer.from('00000100000001000802000000','hex')),
        chunk('IDAT',zlib.deflateSync(Buffer.concat(Array(256).fill(line)))),chunk('IEND',Buffer.alloc(0))]);
}
test('every indexed regional window is a pinned bounded CA or NZ asset',()=>{
    const {tag,entries}=sandbox().RegionalTerrainIndex;
    assert.equal(tag,'terrain-regional-v1');
    for(const [key,[bytes,hash]] of Object.entries(entries)){
        assert.match(key,/^(ca1|nz1)-\d+-\d+$/);
        assert.ok(bytes>0&&bytes<=1800000);
        assert.match(hash,/^[0-9a-f]{64}$/);
    }
    assert.equal(Object.keys(entries).filter(k=>k.startsWith('ca1-')).length,40);
    assert.equal(Object.keys(entries).filter(k=>k.startsWith('nz1-')).length,16);
});
test('decimetre row deltas preserve negative, zero and missing heights and vertical frame selection',()=>{
    const r=sandbox().RegionalTerrain,tiles={[city]:packed};
    const read=r.reader(tiles,'ca1');
    assert.ok(Math.abs(read(...ca)-2.5)<1e-6);
    assert.ok(Math.abs(read(...point(1171758+499.5,1530220+500.5)))<1e-6);
    assert.ok(Math.abs(read(...point(1171758+8.5,1530220+8.5))+98.3)<1e-6);
    assert.equal(read(...point(1171758+3.5,1530220+504.5)),null);
    assert.equal(read(...point(1171758+1023.5,1530220+400)),null);
    assert.equal(read(NaN,0),null);
    assert.equal(r.source(...ca,tiles),'ca1');
    assert.equal(r.source(...jp,tiles),null);
    assert.equal(r.reader(tiles,'nz1')(...ca),null);
    assert.equal(r.reader({[city]:new Uint8Array([0,1,2])})(...ca),null);
});
test('GSI signed cm cells and missing 0x800000. An edge requires both valid DEM tiles',()=>{
    const r=sandbox().RegionalTerrain,key='jp10-'+X+'-'+Y,tiles={[key]:png(1500)};
    const edge=point(X+255.5,Y+100);
    assert.equal(r.reader(tiles)(...edge),null);
    tiles['jp10-'+(X+256)+'-'+Y]=png(2500);
    assert.ok(Math.abs(r.reader(tiles)(...edge)-20)<1e-6);
    assert.equal(r.source(...edge,tiles),'jp10');
    for(const v of [-8388608,400000,-220000]){
        assert.equal(r.source(...jp,{[key]:png(v)}),null);
    }
    assert.equal(r.reader({[key]:png(0)})(...jp),0);
    assert.equal(r.reader({[key]:png(-50)})(...jp),-.5);
    assert.equal(sandbox({WorldTerrain:null}).RegionalTerrain.source(...jp,tiles),null);
    const corrupt=png(200);corrupt[65]^=1;
    assert.equal(r.reader({[key]:corrupt})(...jp),null);
});
test('pinned asset download uses a region key, validates before caching, and survives worker cloning',async()=>{
    const saved=[],calls=[];
    const g=sandbox({
        fetch:async(url,opts)=>{calls.push([url,opts]);return new Response(packed);},
        MapCache:{terrainStore:()=>({get:async()=>Uint8Array.of(1),put:async(...args)=>saved.push(args)})}
    });
    g.RegionalTerrainIndex.entries[city]=entry;
    const out=g.RegionalTerrain.preload([[ca,ca,jp]]);
    await untilReady(out,1);
    assert.deepEqual(Object.keys(out),[city]);
    assert.equal(calls.length,1);
    assert.equal(calls[0][0],'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/terrain-regional-v1/'+city+'.z');
    assert.equal(calls[0][1].credentials,'omit');
    assert.equal(saved.length,1);
    assert.equal(saved[0][0],'regional:'+entry[1]);
    assert.equal(g.RegionalTerrain.source(...ca,structuredClone(out)),'ca1');
});
test('bad hashes, cancellation, offline state, saving data, and unsupported locations prevent use',async()=>{
    let calls=0;
    const wrong=Buffer.from(packed);
    wrong[0]^=1;
    const g=sandbox({fetch:async()=>{calls++;return new Response(wrong);}});
    g.RegionalTerrainIndex.entries[city]=entry;
    const r=g.RegionalTerrain;
    const result=r.preload([[ca]]);
    const control=new AbortController();
    control.abort();
    r.preload([[jp]],control.signal);
    r.preload([[[126.98,37.56],[-71.061,42.35],[-.13,51.52]]]);
    g.navigator.connection={saveData:true};
    r.preload([[jp]]);
    g.navigator.connection.saveData=false;
    g.navigator.onLine=false;
    r.preload([[jp]]);
    for(let i=0;i<8;i++)await tick();
    assert.equal(calls,1);
    assert.deepEqual(Object.keys(result),[]);
});
test('GSI requests are bounded, credential-free, uncached, and do not fetch a second datum',async()=>{
    const calls=[];
    let stores=0;
    const g=sandbox({
        fetch:async(url,opts)=>{calls.push([url,opts]);return new Response(png(50));},
        MapCache:{terrainStore:()=>{stores++;}}
    });
    const route=[jp,ca,...Array.from({length:5},(_,i)=>point(X+(i+1)*256+50,Y+90))];
    const tiles=g.RegionalTerrain.preload([route]);
    await untilReady(tiles,3);
    assert.equal(calls.length,3);
    assert.equal(calls[0][0],'https://cyberjapandata.gsi.go.jp/xyz/dem_png/14/14547/6463.png');
    assert.ok(calls.every(([url,opts])=>url.endsWith('.png')&&opts.cache==='no-store'&&opts.credentials==='omit'));
    assert.equal(stores,0);
    assert.equal(g.RegionalTerrain.source(...ca,tiles),null);
    assert.equal(g.RegionalTerrain.reader(tiles)(...jp),.5);
});
