// Download only fixed filenames from a pinned GitHub data release. No tokens.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {inspect,hash,validate}=require('./merge.cjs');
const baseline=process.argv.includes('--baseline');
const src=baseline?require('node:child_process').execFileSync('git',['show','app-v1.3.98:js/shade-index.js'],{encoding:'utf8'}):fs.readFileSync('js/shade-index.js','utf8');
const ctx={};vm.runInNewContext(src,ctx);
const index=JSON.parse(JSON.stringify(ctx.ShadeIndex)),dir=baseline?'dist-release/shade98/assets':'dist-release/shade99/verified-tiles';
assert.match(index.tag,/^shade-(world|ma)-v[0-9]+(?:-[0-9a-f]+)?$/);
fs.mkdirSync(dir,{recursive:true});
async function download(name,expected,sha){
    const url='https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+'/'+name;
    for(let i=0;i<4;i++){
        try{
            const res=await fetch(url,{signal:AbortSignal.timeout(45000)});
            assert.ok(res.ok,name+' '+res.status);
            assert.ok(Number(res.headers.get('content-length'))<10000000);
            const buf=Buffer.from(await res.arrayBuffer());
            assert.ok(buf.length>0&&buf.length<10000000);
            if(expected)assert.equal(buf.length,expected);
            if(sha)assert.equal(hash(buf),sha);
            return buf;
        }catch(e){
            if(i===3)throw e;
            await new Promise(r=>setTimeout(r,1000*2**i));
        }
    }
}
(async()=>{
    const raw=await download('shade.json'),manifest=JSON.parse(raw);
    assert.deepEqual(manifest.entries,index.entries);
    if(!baseline){
        assert.deepEqual(manifest,index);
        const provenance=await download('sources.json',0,index.provenanceSha256);
        assert.equal(JSON.parse(provenance).inputs.length,index.regions.length);
        fs.writeFileSync(dir+'/sources.json',provenance);
        index.regions.forEach(validate);
    }else{
        assert.equal(index.tag,manifest.tag);
        for(const k of ['step','side','dx','dy'])assert.equal(index[k],manifest[k]);
        assert.deepEqual(index.regions,manifest.regions);
    }
    const entries=Object.entries(index.entries);
    let total=0;
    async function worker(){
        while(entries.length){
            const [key,entry]=entries.pop();assert.match(key,/^\d+-\d+-\d+$/);
            const name='shade-'+key+'.bin',b=await download(name,...entry);
            inspect(b,entry,!baseline&&key.startsWith('0-'));
            total+=b.length;
            fs.writeFileSync(dir+'/'+name,b);
        }
    }
    await Promise.all(Array.from({length:5},worker));
    fs.writeFileSync(dir+'/shade.json',raw);
    console.log('Verified',index.tag,Object.keys(index.entries).length,'tiles',total,'bytes');
})().catch(e=>{console.error(e);process.exitCode=1;});
