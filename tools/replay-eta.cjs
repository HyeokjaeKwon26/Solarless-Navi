// Local, offline. The legacy ZIP lacks actual HUD ETA and OSRM steps.
// Use its matched passage clock as a proxy and stop at the last usable fix.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),zlib=require('node:zlib');
const controls=require('../js/road-controls'),progress=require('../js/eta-progress');
const legacy=require('../js/journey-evidence');
const {decode}=require('./analyze-validation.cjs');
function load(dir,line){
    const entries=JSON.parse(fs.readFileSync(path.join(dir,'controls.json'))).entries;
    const keys=new Set(line.map(([x,y])=>Math.floor(2*x)+'_'+Math.floor(2*y)));
    for(const k of keys){
        if(!entries[k])continue;
        const b=fs.readFileSync(path.join(dir,'controls-'+k+'.bin'));
        assert.equal(crypto.createHash('sha256').update(b).digest('hex'),entries[k][1]);
        controls.register(k,JSON.parse(zlib.inflateSync(b)));
    }
}
function stats(values){
    const abs=values.map(Math.abs).sort((a,b)=>a-b),sum=a=>a.reduce((s,x)=>s+x,0);
    return {n:abs.length,mae:sum(abs)/abs.length,bias:sum(values)/abs.length,
        p90:abs[Math.ceil(abs.length*.9)-1],start:values[0],within60:abs.filter(v=>v<=60).length};
}
function replay(file,dir){
    const trip=decode(fs.readFileSync(file));
    const idx=trip.routes.map((_,i)=>trip.rows.filter(r=>r.route===i&&r.valid&&r.matched?.passAt).length)
        .reduce((best,count,i)=>count>best.count?{i,count}:best,{count:0}).i;
    const rows=trip.rows.filter(r=>r.route===idx&&r.valid&&r.matched?.passAt);
    const line=trip.routes[idx].coordinates,first=rows[0],last=rows.at(-1);
    assert.ok(first&&last&&line?.length>1,'Requires a precise validation ZIP with a matched route');
    load(dir,line);
    const observed=(last.at-first.at)/1000,scheduled=(last.matched.passAt-first.matched.passAt)/1000;
    const approximated=[{distance:last.progress,duration:scheduled}];
    const plan=controls.plan(line,approximated,scheduled,new Date(first.at));
    const passages=progress.passages(rows,plan.controls);
    const old=legacy.delayTracker(),next=progress.tracker(),newPace=progress.tracker();
    const a=[],b=[],c=[];let nextTime=0;
    for(const r of rows){
        const t=r.at,remaining=last.progress-r.progress,truth=(last.at-t)/1000;
        if(remaining<0||truth<30)continue;
        const raw=Math.max(30,Math.round((last.matched.passAt-r.matched.passAt)/1000));
        const adjusted=Math.max(30,Math.round(raw+plan.extra*remaining/last.progress));
        const near=controls.ahead(plan.controls,r.progress,r.speed)?.distance<55;
        const x=old.observe(line,t,raw,remaining,true),y=next.observe(line,t,adjusted,remaining,true,near);
        const z=newPace.observe(line,t,raw,remaining,true,near);
        if(t<nextTime)continue;
        nextTime=first.at+(Math.floor((t-first.at)/10000)+1)*10000;
        a.push(raw+x-truth);b.push(Math.max(30,adjusted+y)-truth);c.push(Math.max(30,raw+z)-truth);
    }
    return {valid:rows.length,observed,scheduled,controlCount:plan.controls.length,
        kinds:plan.controls.map(h=>h.kind),residual:plan.extra,passages:passages.length,
        approachSec:passages.reduce((s,p)=>s+p.approachMs,0)/1000,dwellSec:passages.reduce((s,p)=>s+p.dwellMs,0)/1000,
        legacy:stats(a),paceOnly:stats(c),combinedProxy:stats(b),
        better:b.filter((v,i)=>Math.abs(v)<Math.abs(a[i])).length,worse:b.filter((v,i)=>Math.abs(v)>Math.abs(a[i])).length};
}
if(require.main===module)console.log(JSON.stringify(replay(process.argv[2],process.argv[3]),null,2));
module.exports={load,replay};
