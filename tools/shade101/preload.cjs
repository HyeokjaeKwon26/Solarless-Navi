// Probe the production request picker with verified release bytes, without a network.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const primary='dist-release/shade99/',extended='dist-release/shade101/assets';
const json=path=>JSON.parse(fs.readFileSync(path,'utf8'));
global.ShadeIndex=json(primary+'verified-tiles/shade.json');
global.fflate=require('fflate');
global.CanopyLight=require('../../js/canopy-light');
global.ShadeHorizon=require('../../js/shade-horizon');
global.ShadeExposure=require('../../js/shade-exposure');
global.Capacitor={isNativePlatform:()=>true};
const work=['NE','SO','MW','KR','WE'].flatMap(r=>json(primary+'work/'+r+'.json'));
assert.equal(work.length,90);

const totals={cases:work.length,withHorizon:0,files:0,uniqueBytes:0,peakFiles:0,peakBytes:0,checks:0,different:0};
const unique=new Map();
let calls=[],failed;
global.GradeTiles={load:async (key,signal,preload,{index,file})=>{
    try{
        const extra=file==='/horizon-';
        const path=(extra?extended:primary+'verified-tiles')+file+key+'.bin';
        const bytes=fs.readFileSync(path),[size,hash]=index.entries[key];
        assert.equal(bytes.length,size);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),hash);
        if(extra){calls.push(size);unique.set(key,size);}
        return bytes;
    }catch(error){
        // The app can fall back when a tile is missing. The audit must fail.
        failed=error;
        throw error;
    }
}};
async function check(){
    for(const [i,job] of work.entries()){
        calls=[];
        const live=ShadeExposure.preload(job.lines,null,job.calls.map(c=>c.segments));
        // load above resolves synchronously. Flush the optional preload's promise chain.
        await new Promise(resolve=>setImmediate(resolve));
        if(failed)throw failed;
        const extra=calls.reduce((a,b)=>a+b,0);
        if(calls.length)totals.withHorizon++;
        assert.ok(extra<=260000&&calls.length<=2);
        totals.peakBytes=Math.max(totals.peakBytes,extra);
        totals.peakFiles=Math.max(totals.peakFiles,calls.length);
        const bare=Object.fromEntries(Object.entries(live).filter(([k])=>!k.startsWith('h:')));
        for(const {segments,approaches} of job.calls){
            const x=ShadeExposure.summarize(segments,{tiles:bare,batch:'base'+i,approaches});
            const y=ShadeExposure.summarize(segments,{tiles:live,batch:'extra'+i,approaches});
            if(Boolean(x)!==Boolean(y)||Math.abs((x?.weighted||0)-(y?.weighted||0))>.001)totals.different++;
            totals.checks++;
        }
    }
    totals.files=unique.size;
    totals.uniqueBytes=[...unique.values()].reduce((a,b)=>a+b,0);
    assert.ok(totals.withHorizon>0&&totals.checks>0);
    console.log(JSON.stringify(totals));
}
check().catch(error=>{console.error(error);process.exitCode=1;});
