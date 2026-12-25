// node tools/compare-guidance119.cjs <validation ZIP folder>
// Replays fixes locally. Only aggregate counts leave this process.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {execFileSync}=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const guidance=require('../js/navigation-guidance');
const queue=require('../js/route-detours');
function baseline(name){
    const code=execFileSync('git',['show','app-v1.3.118:js/'+name+'.js'],{encoding:'utf8'});
    const mod={exports:{}};
    new Function('module',code)(mod);
    return mod.exports;
}
function compare(trips){
    const old=baseline('navigation-guidance');
    const report={trips:trips.length,fixes:0,skipped:0,snapped:0,thresholds:0};
    for(const {rows,routes,session} of trips){
        let index,route,a,b;
        for(const p of rows){
            const r=routes[p.route];
            if(!r?.coordinates?.length||r.truncated||![p.lat,p.lng,p.at].every(Number.isFinite)){
                report.skipped++;continue;
            }
            if(index!==p.route){
                index=p.route;route={analyzed:{coordinates:r.coordinates}};a={};b={};
            }
            const fix={lat:p.lat,lng:p.lng,timestamp:p.at,speedKmh:p.speed,heading:p.heading,accuracy:p.accuracy};
            const step=(api,state)=>{
                const candidate=api.match(route,fix,state.snap);
                const next=api.confirmMatch(candidate,fix,state);
                state.pending=next.pending;
                state.recovering=next.recovering;
                if(next.result.isSnapped)state.snap=next.result;
                return next.result;
            };
            const before=step(old,a),after=step(guidance,b);
            assert.deepEqual(after,before,'Route match changed at sample '+report.fixes);
            report.fixes++;
            if(after.isSnapped)report.snapped++;
        }
        for(const e of session.guidance?.events||[]){
            if(e.kind!=='turn-lead'||!Number.isFinite(e.speedKmh))continue;
            const turn={type:e.action,modifier:e.direction,verifiedBranch:e.verifiedBranch};
            assert.deepEqual(guidance.thresholds(e.speedKmh,turn),old.thresholds(e.speedKmh,turn));
            report.thresholds++;
        }
    }
    return report;
}
async function replayQueue(api,backlog){
    // Same deterministic launch clock and same number of requests. Waiting
    // for the first slot has begun when the diversion is submitted.
    let now=0;
    const times=[];
    const request=api.createRoutingFetch(name=>times.push({name,now}),()=>now,
        ms=>new Promise(resolve=>setImmediate(()=>{now+=ms;resolve();})));
    await request('first');
    const quotes=Array.from({length:backlog},()=>request('quote'));
    await Promise.resolve();
    await Promise.all([...quotes,request('divert',{},true)]);
    assert.equal(times.length,backlog+2);
    assert.ok(times.slice(1).every((r,i)=>r.now-times[i].now>=1000));
    return times.find(x=>x.name==='divert').now;
}
async function run(folder){
    const files=fs.readdirSync(folder,{recursive:true}).filter(f=>/^SolarLess-Validation-\d+\.zip$/i.test(path.basename(f)));
    const trips=files.map(f=>fs.readFileSync(path.join(folder,f))).filter(b=>b.length)
        .map(b=>decode(b)).sort((a,b)=>a.session.started-b.session.started);
    if(!trips.length)throw Error('No validation recordings');
    const old=baseline('route-detours'),slots=[];
    for(const queued of [0,1,2,3]){
        slots.push({queued,beforeMs:await replayQueue(old,queued),afterMs:await replayQueue(queue,queued)});
    }
    console.log(JSON.stringify({latestFive:compare(trips.slice(-5)),all:compare(trips),simulatedSlots:slots},null,2));
}
if(require.main===module)run(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
