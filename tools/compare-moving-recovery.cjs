// Offline comparison. Consume only privately supplied validation ZIPs.
// These checks re-score the same returned routes; a replacement route and
// driver decisions after a rejected maneuver are not observable in a ZIP.
'use strict';
const fs=require('node:fs');
const {decode}=require('./analyze-validation.cjs');
const {inspect}=require('./compare-eta-releases.cjs');
const {metrics,geometries}=require('./replay-continuity.cjs');
const moving=require('../js/moving-recovery');
const now=require('../js/eta-progress');
const round=x=>Math.round(x*10)/10;
function baseline(){
    const js=require('node:child_process').execFileSync('git',['show','app-v1.3.91:js/eta-progress.js'],{cwd:__dirname});
    if(require('node:crypto').createHash('sha256').update(js).digest('hex')!==
       'f742c20b38639686980654d7ea38802c4c0141a030d5e427297a73c4ae22ba7c')throw Error('Unexpected baseline');
    const ctx={module:{exports:{}}};require('node:vm').runInNewContext(js.toString(),ctx);return ctx.module.exports;
}
function reroutes({session,rows,routes}){
    const events=session.guidance?.events||[],shapes=geometries(routes,events);
    const requests=events.filter(e=>e.kind==='reroute-start'&&e.reason==='off-route');
    const detail=[];
    for(const request of requests){
        const ready=events.find(e=>e.request===request.request&&e.kind==='reroute-ready');
        if(!ready)continue;
        const first=events.find(e=>e.kind==='selected'&&e.path===ready.path&&e.seq>request.seq);
        const idx=first?.plan,steps=routes[idx]?.timing,line=shapes[idx]?.line;
        if(!line?.length||!steps?.length)continue;
        const start=rows.findLast(p=>p.at<=request.at),fix=rows.findLast(p=>p.at<=ready.at);
        const banner=events.find(e=>e.kind==='banner'&&e.seq>request.seq&&e.path===ready.path&&e.visible&&!e.hold);
        if(!banner||!start||!fix||request.at-start.at>3000)continue;
        const zero=events.find(e=>e.kind==='banner'&&e.path===ready.path&&e.seq>=banner.seq&&
            e.at-banner.at<=4000&&/^(?:In )?0 (?:ft|m)(?: 앞)?$/.test(e.detail?.distance||''));
        // Older records have no original maneuver types. Treat the first step
        // boundary conservatively as an ordinary turn, using no later GPS.
        const route={geometry:{coordinates:line},routeSteps:steps.map((s,i)=>({
            distance:s.meters,maneuver:{type:i===0?'depart':i===steps.length-1?'arrive':'turn'}}))};
        const score=moving.assess(route,start,fix,ready.at);
        detail.push({requestSec:round((request.at-session.started)/1000),latency:ready.at-request.at,
            zeroAfter:zero?round((zero.at-banner.at)/1000):null,
            originKmh:start.speed,accuracyM:start.accuracy,applied:score.leadM!==undefined,...score});
    }
    return {requests:session.guidance?requests.length:null,evaluated:detail.length,
        shortBefore:detail.filter(o=>o.zeroAfter!==null).length,
        shortRetained:detail.filter(o=>o.allowed&&o.zeroAfter!==null).length,
        otherBlocked:detail.filter(o=>!o.allowed&&o.zeroAfter===null).length,detail};
}
function run(trips,prev=baseline()){
    const scored=[],all=[];
    for(const trip of trips){
        const before=inspect(trip,prev,{api:prev}),after=inspect(trip,prev,{api:now,pressure:now.signalPressure});
        const legs=before.map((b,i)=>{
            const a=after[i];
            if(b.rows.length!==a.rows.length||b.rows.some((x,k)=>x.t!==a.rows[k].t))throw Error('Mismatched clocks');
            const rows=a.rows.map((x,k)=>({t:x.t,old:b.rows[k].combined,fresh:x.combined}));
            if(a.confirmed)all.push(...rows);
            const windows=[];
            for(let t=0;t<a.elapsed;t+=300){
                const part=rows.filter(p=>p.t>=t&&p.t<t+300);
                if(part.length)windows.push({start:t,...summary(part)});
            }
            return {arrival:a.confirmed,seconds:a.elapsed,start91:b.initialRepriced,windows,
                startNew:a.repriceAvailable?round(a.initialRepriced+now.allowance(a.initialRepriced,a.public.cycleSec)):null,
                errors:summary(rows),slices:trip.session.version==='1.3.89'?summary(rows.filter(x=>x.t>=1449&&x.t<1509)):null};
        });
        scored.push({version:trip.session.version,legs,recovery:reroutes(trip)});
    }
    return {baselineVersion:'1.3.91',version:require('../app-release.json').versionName,scored,arrivals:summary(all)};
}
function summary(rows){
    return {before:metrics(rows.map(r=>r.old)),after:metrics(rows.map(r=>r.fresh)),
        improved5:rows.filter(r=>Math.abs(r.old)-Math.abs(r.fresh)>=5).length,
        worse5:rows.filter(r=>Math.abs(r.fresh)-Math.abs(r.old)>=5).length};
}
if(require.main===module){
    const files=process.argv.slice(2);if(!files.length)throw Error('Supply ZIP files');
    console.log(JSON.stringify(run(files.map(f=>decode(fs.readFileSync(f)))),null,2));
}
module.exports={run,reroutes,summary};
