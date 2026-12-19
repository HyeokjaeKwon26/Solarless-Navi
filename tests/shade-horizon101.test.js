const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const zlib=require('node:zlib'),crypto=require('node:crypto'),fflate=require('fflate');
const {prepare,render,split,limits}=require('../tools/shade101/build.cjs');
const {index}=require('../js/shade-horizon.js');
const runtime=fs.readFileSync('tools/shade101/runtime.js','utf8');
const source=fs.readFileSync('js/shade-horizon.js','utf8');
function evaluate(catalog,mock){
    const ctx={crypto:crypto.webcrypto,fflate,Uint8Array,AbortController,setTimeout,clearTimeout,
        navigator:{connection:{}},Capacitor:{isNativePlatform:()=>true},
        ShadeIndex:{tag:catalog.source,step:6,side:512,provenanceSha256:catalog.provenance,
            regions:[{west:0,south:0,w:128,h:128,dx:100,dy:100}],entries:{'0-0-0':[1,'not-a-hash']}},
        fetch:mock};
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync('js/grade-tiles.js','utf8'),ctx);
    vm.runInContext(runtime.replace('/*catalog*/null',()=>JSON.stringify(catalog)),ctx);
    return ctx;
}
test('directional asset list is reproducible and pinned to the same base as the app',()=>{
    assert.equal(source,runtime.replace('/*catalog*/null',()=>JSON.stringify(index)));
    assert.equal(fs.readFileSync('www/js/shade-horizon.js','utf8'),source);
    const ctx={};
    vm.runInNewContext(fs.readFileSync('js/shade-index.js','utf8'),ctx);
    assert.equal(ctx.ShadeIndex.tag,index.source);
    assert.equal(ctx.ShadeIndex.provenanceSha256,index.provenance);
    assert.ok(Object.keys(index.entries).length>300);
    for(const [k,[n,hash]] of Object.entries(index.entries)){
        assert.match(k,/^\d+-\d+-\d+-[012]$/);
        assert.ok(ctx.ShadeIndex.entries[k.slice(0,-2)]);
        assert.ok(n>0&&n<=170000);
        assert.match(hash,/^[a-f0-9]{64}$/);
    }
});
test('north roofs, south trees, no obstacle, gaps and single return retain separate meanings',async()=>{
    const w=128,h=128,field=new Uint8Array(w*h).fill(5),code=new Uint8Array(w*h),ground=new Uint8Array(w*h).fill(1);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const k=y*w+x;
        if(y>=86&&y<92)code[k]=148;
        if(y>=39&&y<45)code[k]=18;
        if(x===88&&y>=56&&y<76)code[k]=189;
        if(x<50&&y>=48&&y<80)field[k]=0;
    }
    const {data}=render(prepare({field,code,ground,w,h}),0,0);
    const catalog={tag:'shade-horizon-v1',source:'shade-world-v1',provenance:'test',entries:{}},bodies={};
    for(let s=0;s<3;s++){
        const bytes=zlib.deflateSync(split(data,s)),group='0-0-0-'+s;
        bodies[group]=bytes;
        catalog.entries[group]=[bytes.length,crypto.createHash('sha256').update(bytes).digest('hex')];
    }
    const requests=[];
    const ctx=evaluate(catalog,async url=>{
        const group=url.split('/horizon-').pop().slice(0,-4);
        requests.push(url);
        return new Response(bodies[group]);
    });
    const H=ctx.ShadeHorizon;
    assert.equal(H.reader({'0-0-0':Uint8Array.of(1)}),null);
    for(const az of [0,90,180,270]){
        const tiles={'0-0-0':Uint8Array.of(1)};
        await H.preload(tiles,['0-0-0'],null,az);
        const read=H.reader(tiles);
        assert.equal(read(NaN,0,az),null);
        assert.equal(read(.66,.66,NaN),null);
        assert.equal(read(-.01,-.01,az),null);
        const hit=read(.66,.66,az);
        assert.deepEqual(read(.66,.66,az-360),hit);
        assert.deepEqual(read(.66,.66,az+360),hit);
        if(az===0){assert.ok(hit.roof>=6);assert.equal(hit.tree,0);}
        if(az===180){assert.ok(hit.tree>=4);assert.equal(hit.roof,0);}
        if(az===90){assert.equal(hit.roof,0);assert.equal(hit.tree,0);assert.ok(hit.ceiling>=20);}
        if(az===270)assert.equal(hit,null);
        if(hit)assert.ok(limits.includes(hit.ceiling)||hit.ceiling===null);
    }
    assert.equal(requests.length,3);
    assert.match(requests[0],/\/shade-horizon-v1\/horizon-0-0-0-0\.bin$/);
    const snapshot={'0-0-0':Uint8Array.of(1)};
    assert.equal(H.cached(snapshot,NaN),false);
    assert.equal(H.cached(snapshot,0),true);
    assert.equal(H.cached(snapshot,1),false);
    assert.ok(H.reader(snapshot)(.66,.66,0).roof>=6);
    assert.equal(H.cached(snapshot,180),true);
    assert.ok(H.reader(snapshot)(.66,.66,180).tree>=4);
    assert.equal(H.reader(snapshot)(.66,.66,0),null);
    assert.equal(requests.length,3);
    const corrupted=evaluate(catalog,async()=>new Response(Buffer.alloc(bodies['0-0-0-0'].length)));
    const tiles={'0-0-0':Uint8Array.of(1)};
    await corrupted.ShadeHorizon.preload(tiles,['0-0-0'],null,0);
    assert.equal(corrupted.ShadeHorizon.reader(tiles),null);
});
test('at most two verified sectors within budget and no requests without loaded bases',async()=>{
    const ctx=evaluate(index),H=ctx.ShadeHorizon;
    const ids=Object.keys(index.entries).filter(k=>k.endsWith('-0')).map(k=>k.slice(0,-2));
    const calls=[];
    ctx.GradeTiles.load=async(k,signal,roads,layer)=>{
        assert.equal(layer.file,'/horizon-');assert.equal(roads,false);
        const size=layer.index.entries[k][0];
        calls.push(size);return new Uint8Array(size);
    };
    const tiles=Object.fromEntries(ids.map(k=>[k,Uint8Array.of(1)]));
    await H.preload({},ids,null,0);
    await H.preload(tiles,ids,{aborted:true},0);
    await H.preload(tiles,ids,null,NaN);
    ctx.navigator.connection.saveData=true;await H.preload(tiles,ids,null,0);
    ctx.navigator.connection.saveData=false;
    assert.equal(calls.length,0);
    await H.preload(tiles,ids,null,0);
    await H.preload(tiles,ids,null,180);
    assert.equal(calls.length,2);
    assert.ok(calls.reduce((a,b)=>a+b)<=260000);
    const snapshot=Object.fromEntries(ids.map(k=>[k,Uint8Array.of(1)]));
    ctx.GradeTiles.cached=(index,group)=>new Uint8Array(index.entries[group][0]);
    assert.equal(H.cached(snapshot,0),true);
    assert.equal(H.cached(snapshot,0),false);
    assert.equal(Object.keys(snapshot).length,ids.length+2);
    assert.equal(calls.length,2);
    assert.equal(H.reader(tiles,{...ctx.ShadeIndex,tag:'other'}),null);
    assert.equal(H.reader(tiles)(.66,.66,0),null);
});
