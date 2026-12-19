// Cached-tile CPU comparison on the exact same 90 workloads, not a phone energy measurement.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root='dist-release/shade99/',dir=root+'verified-tiles/';
const parse=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const index=global.ShadeIndex=parse(dir+'shade.json'),buffers={};
for(const [k,[length,hash]] of Object.entries(index.entries)){
    const b=fs.readFileSync(dir+'shade-'+k+'.bin');
    assert.equal(b.length,length);
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'),hash);
    buffers[k]=b;
}
const work=['NE','SO','MW','KR','WE'].flatMap(r=>parse(root+'work/'+r+'.json'));
assert.equal(work.length,90);
const old={exports:{}};
require('node:vm').compileFunction(require('node:child_process').execFileSync('git',
    ['show','app-v1.3.100:js/shade-exposure.js'],{encoding:'utf8'}),['module'])(old);
global.CanopyLight=require('../../js/canopy-light');
global.ShadeHorizon=require('../../js/shade-horizon');
const current=global.ShadeExposure=require('../../js/shade-exposure');
let batch=0;
function run(api){
    let peak=0,bytes=0,decodes=0,ms=0,calls=0;
    const cost=[],fflate=require('fflate');
    global.fflate={unzlibSync(b){decodes++;return fflate.unzlibSync(b);}};
    for(const job of work){
        const keys=api.tileKeys(job.lines,index,0,job.calls.map(c=>c.segments));
        const tiles=Object.fromEntries([...keys].map(k=>[k,buffers[k]]));
        const n=Object.values(tiles).reduce((s,t)=>s+t.length,0);
        bytes+=n;peak=Math.max(peak,n);batch++;
        const start=performance.now();
        for(const {segments,approaches} of job.calls){
            api.summarize(segments,{tiles,batch,approaches});calls++;
        }
        const elapsed=performance.now()-start;
        ms+=elapsed;cost.push(elapsed);
    }
    return {calls,bytes,peak,decodes,ms:Math.round(ms),p95:+cost.sort((a,b)=>a-b)[85].toFixed(2)};
}
for(let i=0;i<3;i++){
    const pair=i%2?[run(current),run(old.exports)].reverse():[run(old.exports),run(current)];
    assert.equal(pair[0].bytes,pair[1].bytes);
    console.log(JSON.stringify({before:pair[0],after:pair[1]}));
}
