'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{gzipSync}=require('node:zlib');
const C=require('../js/atlas-cache'),N=require('../js/nation-atlas');
const line=[[127.02,37.51],[127.26,37.51]],ma=[[-71.12,42.35],[-71.8,42.26]];
const hint={advisory:true,points:[[127.1,37.51]],cells:[1,2]};
const buffer=data=>Uint8Array.from(data).buffer;
function grid(scale=10){
    const coarse=scale===10,width=coarse?80:300,height=coarse?70:300;
    const raw=Buffer.alloc(24+8*width*height);
    [0x3141524e,scale,coarse?1240:12700,coarse?320:3500,width,height].forEach((v,i)=>raw.writeInt32LE(v,i*4));
    // Only two eastbound edges between three adjacent synthetic Korean cells.
    if(coarse)raw.fill(160,24+55*width+30,24+55*width+32);
    return gzipSync(raw);
}
function fixture(){
    const bytes={},rows=new Map(),calls=[],writes=[],jobs=[],ready=[],reserved=[],saved=[];
    function asset(name,data){
        bytes[name]=data;
        return {name,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
    }
    const files={'nation-kr':asset('nation-kr.gz',grid()),'feeder-kr-1-1':asset('feeder-kr-1-1.gz',grid(100))};
    const nationIndex={format:1,tag:'road-atlas-nation-v1',regions:{kr:{files}}};
    const db={transaction(_,mode){
        const tx={objectStore:()=>({get:k=>structuredClone(rows.get(k)),delete:k=>rows.delete(k),
            put(v,k){writes.push(k);rows.set(k,structuredClone(v));}})};
        if(mode==='readwrite')queueMicrotask(()=>tx.oncomplete());
        return tx;
    }};
    const env={nation:N,nationIndex,allowed:()=>true,downloadAllowed:()=>true,db:()=>db,req:r=>r,
        reserve:a=>{reserved.push(a);return true;},saved:v=>saved.push(v),ready:n=>ready.push(n),
        fetch:async(url,opts)=>{calls.push({url,opts});return new Response(bytes[url.split('/').at(-1)]);},
        worker:()=>({postMessage(msg){jobs.push(msg);this.onmessage({data:env.result});},terminate(){}}),
        result:hint};
    const cache=C.create(env);
    cache.select(line);
    return {cache,env,asset,files,bytes,rows,calls,writes,jobs,ready,reserved,saved};
}

test('national selectors reject unsupported trips, missing files, bad pins and oversized selections before fetch',()=>{
    const {env,files}=fixture(),idx=env.nationIndex;
    assert.deepEqual(N.assets(idx,line),Object.values(files));
    for(const trip of [[],[line[0],line[0]],[line[0],ma[0]],[line[0],[NaN,37],line[1]],[[139.7,35.6],[140,35.7]]])
        assert.deepEqual(N.assets(idx,trip),[]);
    for(const change of [{format:2},{tag:'../bad'},{regions:{kr:{files:{'nation-kr':files['nation-kr']}}}}])
        assert.deepEqual(N.assets({...idx,...change},line),[]);
    for(const change of [{name:'../nation-kr.gz'},{sha256:'a'.repeat(63)},{sha256:'g'.repeat(64)},{bytes:0},{bytes:2097152}]){
        const bad=structuredClone(idx);
        Object.assign(bad.regions.kr.files['nation-kr'],change);
        assert.deepEqual(N.assets(bad,line),[]);
    }
});

test('national file names must match both the chosen region and the exact feeder key',()=>{
    const {env}=fixture();
    for(const [key,name] of [['nation-kr','nation-us.gz'],['feeder-kr-1-1','feeder-us-1-1.gz'],
        ['feeder-kr-1-1','feeder-kr-0-1.gz']]){
        const idx=structuredClone(env.nationIndex);
        idx.regions.kr.files[key].name=name;
        assert.deepEqual(N.assets(idx,line),[],name);
    }
});

test('selection checks all later coordinates even after choosing a second feeder',()=>{
    const {env,files,asset}=fixture(),via=[126.96,37.5];
    files['feeder-kr-0-1']=asset('feeder-kr-0-1.gz',Buffer.from('adjacent'));
    const choose=p=>N.assets(env.nationIndex,[line[0],via,p,line[1]]);
    assert.deepEqual(choose([127.10,37.5]),Object.values(files));
    for(const p of [[NaN,37.5],[127,Infinity],[181,37.5],[127,-91],null])
        assert.deepEqual(choose(p),[]);
});

test('synthetic directed national grid supplies advisory crossings only and rejects malformed gzip and reverse travel',async()=>{
    const {bytes}=fixture(),raw=bytes['nation-kr.gz'];
    const result=await N.advise(...line,bytes,line);
    assert.equal(result?.advisory,true);
    assert.equal(result.points.length,2);
    assert.deepEqual(result.cells,[[1270,375],[1271,375],[1272,375]]);
    for(const key of ['geometry','steps','duration','distance'])assert.ok(!(key in result));
    assert.equal(await N.plan(line[1],line[0],raw),null);
    for(const bad of [raw.subarray(0,-3),gzipSync(Buffer.alloc(12)),grid(100)])
        assert.equal(await N.plan(...line,bad),null);
    assert.equal(await N.plan(...line,raw,{signal:AbortSignal.abort()}),null);
});

test('verified national cache works offline without reserving bytes, rewriting or extending its age',async()=>{
    const f=fixture();
    await f.cache.warm();
    assert.equal(f.calls.length,2);
    assert.deepEqual(f.writes,['atlas-core','atlas-first','atlas-stats']);
    assert.equal(f.saved.length,1);
    assert.deepEqual(f.cache.use(line),hint.points);
    for(const {url,opts} of f.calls){
        assert.match(url,/\/road-atlas-nation-v1\/(nation-kr|feeder-kr-1-1)\.gz$/);
        assert.equal(opts.credentials,'omit');assert.equal(opts.referrerPolicy,'no-referrer');
    }
    f.env.downloadAllowed=()=>false;
    const cache=C.create(f.env);cache.select(line);await cache.warm();
    assert.deepEqual(cache.use(line),hint.points);
    assert.equal(f.calls.length,2);assert.equal(f.reserved.length,1);
    assert.equal(f.saved.length,1);assert.equal(f.writes.length,3);
    assert.equal(f.jobs.length,2);assert.ok(f.jobs.every(j=>j.national===true));
    assert.deepEqual(f.ready,[2,2]);
});

test('download denial never reserves or starts a worker on missing, expired or corrupt cached bytes',async()=>{
    for(const kind of ['missing','expired','corrupt']){
        const f=fixture();
        f.env.downloadAllowed=()=>false;
        if(kind!=='missing')Object.values(f.files).forEach((a,i)=>{
            const data=buffer(f.bytes[a.name]);
            if(kind==='corrupt')new Uint8Array(data)[0]^=1;
            f.rows.set(i?'atlas-first':'atlas-core',{sha256:a.sha256,at:Date.now()-(kind==='expired'?C.life:0),data});
        });
        await f.cache.warm();
        assert.equal(f.cache.use(line),null);
        for(const list of [f.calls,f.jobs,f.writes,f.ready,f.reserved])assert.equal(list.length,0);
    }
});

test('truncated, oversized and digest-mismatched downloads stop before work or storage',async()=>{
    for(const kind of ['short','long','corrupt']){
        const f=fixture(),raw=f.bytes['nation-kr.gz'];
        if(kind==='corrupt')raw[0]^=1;
        else f.bytes['nation-kr.gz']=kind==='short'?raw.subarray(0,-1):Buffer.concat([raw,Buffer.alloc(1)]);
        await f.cache.warm();
        assert.equal(f.calls.length,1);assert.equal(f.jobs.length,0);
        assert.equal(f.writes.length,0);assert.equal(f.cache.use(line),null);
    }
});

test('a superseded line aborts in-flight work and never publishes or commits its reply',async()=>{
    const f=fixture(),fetch=f.env.fetch;
    f.env.fetch=async(...args)=>{const res=await fetch(...args);f.cache.select(ma);return res;};
    await f.cache.warm();
    assert.equal(f.calls.length,1);assert.ok(f.calls[0].opts.signal.aborted);
    assert.equal(f.writes.length,0);assert.equal(f.jobs.length,0);
    assert.equal(f.cache.use(ma),null);assert.equal(f.cache.use(line),null);
});

test('null and invalid worker replies never replace previously stored atlas data',async()=>{
    for(const result of [null,{...hint,advisory:false},{...hint,points:[]},{...hint,points:[[NaN,37]]}]){
        const f=fixture();f.rows.set('atlas-core',{old:true});f.env.result=result;
        await f.cache.warm();
        assert.equal(f.jobs.length,1);assert.equal(f.writes.length,0);assert.equal(f.ready.length,0);
        assert.deepEqual(f.rows.get('atlas-core'),{old:true});assert.equal(f.cache.use(line),null);
    }
});

test('Massachusetts portals take priority without a national retry on failure',async()=>{
    for(const result of [null,hint]){
        const f=fixture(),part=f.asset('atlas-ma-1-000.gz',Buffer.from('part'));
        f.env.index={tag:'road-atlas-ma-v1',index:f.asset('atlas-ma-1.gz',Buffer.from('core'))};
        f.env.api={supports:()=>true,cellFor:()=>1,packageFor:()=>part};
        let national=0;
        f.env.nation={assets(){national++;return [];}};
        f.cache.select(ma);f.env.result=result;
        await f.cache.warm();await f.cache.warm();
        assert.equal(national,0);assert.equal(f.calls.length,2);assert.equal(f.jobs.length,1);
        assert.ok(f.calls.every(c=>c.url.includes('/road-atlas-ma-v1/')));
        assert.ok(!('national' in f.jobs[0]));assert.ok(!('line' in f.jobs[0]));
    }
});
