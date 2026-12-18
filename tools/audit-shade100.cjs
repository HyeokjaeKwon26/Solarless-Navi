// Local release benchmark. Reuses offline measurements and verified public tiles.
'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),vm=require('node:vm'),assert=require('node:assert/strict');
const load=f=>JSON.parse(fs.readFileSync(f)),root='dist-release/shade99',dir=root+'/verified-tiles';
const index=global.ShadeIndex=load(dir+'/shade.json');
const all={};
for(const [k,[size,hash]] of Object.entries(index.entries)){
    const buf=fs.readFileSync(dir+'/shade-'+k+'.bin');
    assert.equal(buf.length,size);assert.equal(crypto.createHash('sha256').update(buf).digest('hex'),hash);
    all[k]=buf;
}
const legacy={exports:{}};
vm.compileFunction(require('node:child_process').execFileSync('git',['show','app-v1.3.99:js/shade-exposure.js'],{encoding:'utf8'}),['module'])(legacy);
const current=require('../js/shade-exposure.js');
const regions=['NE','SO','MW','KR','WE'];
const work=regions.flatMap(r=>load(root+'/work/'+r+'.json'));
assert.equal(work.length,90);
let batch=0;
function bench(api){
    const result={calls:0,bytes:0,peak:0,decodes:0,checksum:0};
    const fflate=require('fflate');
    global.fflate={unzlibSync(buf){result.decodes++;return fflate.unzlibSync(buf);}};
    const start=performance.now();
    for(const {lines,calls} of work){
        const keys=[...api.tileKeys(lines,index)],tiles=Object.fromEntries(keys.map(k=>[k,all[k]]));
        const budget=keys.reduce((n,k)=>n+tiles[k].length,0);
        const prioritized=api.tileKeys(lines,index,0,calls.map(c=>c.segments));
        assert([...prioritized].reduce((n,k)=>n+all[k].length,0)<=budget&&prioritized.size<=6);
        result.peak=Math.max(result.peak,budget);result.bytes+=budget;batch++;
        for(const {segments,approaches} of calls){
            result.calls++;
            const h=api.summarize(segments,{tiles,batch,approaches});
            if(h)result.checksum+=h.weighted;
        }
    }
    result.ms=Math.round(performance.now()-start);
    return result;
}
const before=bench(legacy.exports),after=bench(current);
assert(after.peak<=1200000&&after.bytes===before.bytes&&after.decodes<=before.decodes);
console.log({before,after});
const {points}=load(root+'/ma/raw/cambridge-road-samples.json'),sun=require('../js/suncalc.js');
for(const api of [legacy.exports,current]){
    let observed=0,trees=0,roofs=0,near=0;
    const read=api.reader(all,index);
    for(const [lng,lat,heading] of points){
        const p=sun.getPosition(new Date('2026-06-21T12:00:00-04:00'),lat,lng);
        const r=api.ray(read,index,lng,lat,heading,p,1.2,null,6);
        if(!r)continue;
        observed++;if(r.kind==='tree')trees++;if(r.kind==='roof')roofs++;if(r.near)near++;
    }
    console.log({observed,trees,roofs,near});
}
