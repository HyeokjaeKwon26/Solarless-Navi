// Compare the shade stage on fixed public route inputs captured by solar-cases.
// Excludes networking, JS worker startup, GPS, rendering and all other routing work.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),cp=require('node:child_process'),vm=require('node:vm');
const base='dist-release/shade99/work/';
global.fflate=require('fflate');
const work=['NE','SO','MW','WE','KR'].flatMap(r=>JSON.parse(fs.readFileSync(base+r+'.json')));
assert.equal(work.length,90);
const percentile=(xs,p)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1];
const sum=xs=>xs.reduce((s,x)=>s+x,0);
const round=v=>Math.round(v*100)/100;
function read(version){
    const from=version===98?'dist-release/shade98/assets/':'dist-release/shade99/verified-tiles/';
    const index=JSON.parse(fs.readFileSync(from+'shade.json'));
    const tiles={};
    for(const k of Object.keys(index.entries))tiles[k]=fs.readFileSync(from+'shade-'+k+'.bin');
    const module={exports:{}};
    const script=cp.execFileSync('git',['show','app-v1.3.'+version+':www/js/shade-exposure.js'],{encoding:'utf8'});
    vm.compileFunction(script,['module'])(module);
    return {index,tiles,api:module.exports};
}
const models=[read(98),read(99)];
const samples=work.map(()=>[[],[]]),sent=work.map(()=>[0,0]),counts=[[],[]];
function time(i,j){
    const {index,api,tiles}=models[j];
    global.ShadeIndex=index;
    const {lines,calls}=work[i];
    const start=performance.now();
    const keys=[...api.tileKeys(lines,index)];
    if(keys.length){
        const selected=Object.fromEntries(keys.map(k=>[k,tiles[k]]));
        for(const call of calls)api.summarize(call.segments,{tiles:selected,approaches:call.approaches});
    }
    const elapsed=performance.now()-start;
    sent[i][j]=sum(keys.map(k=>index.entries[k][0]));
    assert.ok(sent[i][j]<=1200000&&keys.length<=6);
    counts[j][i]=keys.length;
    return elapsed;
}
for(let round=-2;round<6;round++){
    for(let i=0;i<work.length;i++){
        for(const j of ((round+i)%2?[0,1]:[1,0])){
            const value=time(i,j);
            if(round>=0)samples[i][j].push(value);
        }
    }
}
const results={node:process.version,device:process.platform,cases:work.length,iterations:6,warmups:2};
for(const j of [0,1]){
    const a=sent.map(r=>r[j]),times=samples.map(s=>percentile(s[j],.5)),used=a.filter(Boolean);
    const common=times.filter((v,i)=>sent[i][0]&&sent[i][1]);
    results['v'+(98+j)]={requested:used.length,maxFiles:Math.max(...counts[j]),sumBytes:sum(a),
        meanBytes:Math.round(sum(a)/a.length),maxBytes:Math.max(...a),p95Bytes:percentile(a,.95),
        wallMeanMs:round(sum(times)/times.length),p95Ms:round(percentile(times,.95)),
        sharedCases:common.length,sharedMeanMs:round(sum(common)/common.length)};
}
console.log(results);
fs.writeFileSync('docs/data/shade-cost-1.3.99.json',JSON.stringify(results,null,2)+'\n');
