// Offline paired counterfactual. Feed both models the same saved, pre-personal
// road clocks, control points, progress and departure times. No route request,
// user location or arrival enters a prediction. No private data in output.
// node tools/compare-passage.cjs [--omit=3] <folder of ZIPs or individual ZIPs>
// --against109 --fill-priors reconstructs pre-demand ZIPs with the current
// local demand table for BOTH arms. Stored priors are never reapplied.
// --omit is the one-based ordinal of a confirmed timed arrival, in start order,
// e.g. to show a sensitivity analysis without a known personal stop.
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const next=require('../js/eta-progress.js');
const reference=process.argv.includes('--against121')?'app-v1.3.121':process.argv.includes('--against120')?'app-v1.3.120':process.argv.includes('--against118')?'app-v1.3.118':
    process.argv.includes('--against113')?'0c42a6f2a17e74ded3e0ccdbdb499a9545978f6b':
    process.argv.includes('--against112')?'8fb5cbb8321092660f869279109630e2861eb734':
    process.argv.includes('--against109')?'app-v1.3.109':process.argv.includes('--against108')?'app-v1.3.108':'7c4a34e1dc40e6c11cfeedd9f218a2a6aa93f9b3';
function baseline(ref=reference){
    const mod={exports:{}};
    vm.runInNewContext(execFileSync('git',['show',ref+':js/eta-progress.js'],
        {cwd:__dirname,encoding:'utf8'}),{module:mod});
    return mod.exports;
}
const sum=(a,f)=>a.reduce((t,v)=>t+f(v),0);
const round=v=>Math.round(v*10)/10;
function stats(errors){
    if(!errors.length)return null;
    const a=errors.map(Math.abs).sort((a,b)=>a-b);
    return {n:a.length,mae:round(sum(a,v=>v)/a.length),bias:round(sum(errors,v=>v)/a.length),
        p90:round(a[Math.ceil(a.length*.9)-1])};
}
function paired(points){
    return {before:stats(points.map(p=>p.before)),after:stats(points.map(p=>p.after))};
}
const fill=process.argv.includes('--fill-priors');
// Older validation files do not contain the planner's local hour. Rebuild
// only if the caller knows the road timezone, never from the replay machine.
const zone=process.argv.find(s=>s.startsWith('--clock-zone='))?.slice(13);
const clock=zone&&new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',hour:'2-digit'});
function restored(r,approximation='proportional'){
    if(clock&&Number.isFinite(r.at)&&r.timeBreakdown&&r.timeBreakdown.departureHour==null)
        r={...r,timeBreakdown:{...r.timeBreakdown,departureHour:Number(clock.format(r.at))}};
    if(!r.timing?.length||!r.controls||!r.initialSec||r.timeBreakdown?.learnedStops||
        Math.abs(sum(r.timing,t=>t.sec)-r.initialSec)>3)return null;
    const allPrior=sum(r.timing,t=>t.priorSec||0),cycle=r.timeBreakdown?.cycleSec||0;
    // Newer exports omit empty per-step arrays. A step with a rolling
    // demand cost but no wait must not acquire another step's cycle cost.
    const mapped=r.timing.some(s=>s.priorWaits?.length);
    let from=0;
    const routeSteps=r.timing.map(s=>{
        const start=from;
        from+=s.meters;
        const selected=r.controls.filter(h=>h.at>start&&h.at<=from&&h.seconds>0);
        const waits=selected.map(h=>({at:h.at-start,seconds:h.seconds}));
        if(s.turnSec>0)waits.push({at:s.meters,seconds:s.turnSec});
        // Older ZIPs include rounded per-control seconds, but group total
        // control time by step. Never subtract more than the step budget.
        const raw=sum(waits,w=>w.seconds);
        if(raw>0){
            const f=Math.min(s.sec,(s.controlSec||0)+(s.turnSec||0))/raw;
            for(const w of waits)w.seconds*=f;
        }
        const signals=selected.filter(h=>h.kind==='signal');
        const shared=allPrior?cycle*(s.priorSec||0)/allPrior:0;
        // 1.3.93 lacks per-signal cycle weights. Use the original step's
        // share of total prior cost or bracket it with the limits below.
        const priorWaits=s.priorWaits||(!mapped&&approximation==='proportional'&&shared?
            signals.length?signals.map(c=>({at:c.at-start,seconds:shared/signals.length})):
                [{at:s.meters,seconds:shared}]:[]);
        return {duration:s.sec,distance:s.meters,timingGroup:s.group,waits:s.waits||waits,priorWaits};
    });
    if(approximation==='late'&&!r.timing.some(s=>s.priorWaits)&&cycle>0){
        const last=routeSteps.findLast(s=>s.distance>0);
        if(last)last.priorWaits=[{at:last.distance,seconds:cycle}];
    }
    if(fill&&r.timeBreakdown&&r.timeBreakdown.priorSec==null&&!r.truncated&&r.coordinates?.length>1){
        const timing=require('../js/road-timing')({RoadDemand:require('../js/road-demand')});
        const {steps,controls,extra,breakdown}=timing.reprice(r.coordinates,r.timing,r.controls,new Date(r.at));
        const timeBreakdown={...r.timeBreakdown,...breakdown};
        for(const k of ['roadSec','controlSec','queueSec','turnSec','arterialSec'])
            timeBreakdown[k]=(r.timeBreakdown[k]||0)+(breakdown[k]||0);
        return {durationSec:r.initialSec+extra,controls,distanceMeters:from,timeBreakdown,
            routeSteps:steps.map((s,i)=>({...s,waits:[...(routeSteps[i].waits||[]),...(s.priorWaits||[])]}))};
    }
    return {...(r.clockContext||{}),durationSec:r.initialSec,controls:r.controls,distanceMeters:from,routeSteps,timeBreakdown:r.timeBreakdown};
}
function initial(api,r){
    const base=r.durationSec;
    const reserve=api.departureReserve?api.departureReserve(r):Math.max(api.allowance(base,api.remainingCycles(r.routeSteps)),
        api.junctionReserve({base,meters:r.distanceMeters,controls:r.controls}));
    return Math.round(base+reserve);
}
// Reconstruct the piecewise clock including the dwell at the crossing. The
// approximation omits rounding of a wait to the next geometry vertex. All
// crossings use the same model and pre-existing coordinates in both arms.
function crossing(clock,meters){
    let from=0,elapsed=0;
    const factor=clock.durationSec/sum(clock.steps,s=>s.duration);
    for(const step of clock.steps){
        const d=step.distance;
        if(d>0&&meters<=from+d+.001){
            const fraction=Math.min(1,Math.max(0,(meters-from)/d));
            const delay=sum(step.waits||[],w=>w.seconds);
            const stopped=sum(step.waits||[],w=>w.at<=meters-from+.001?w.seconds:0);
            return (elapsed+fraction*(step.duration-delay)+stopped)*factor;
        }
        from+=d;elapsed+=step.duration;
    }
    return null;
}
function predictor(api){
    const recent=api.tracker(),queue=api.corridor(),pressure=api.signalPressure(),traffic=api.congestion();
    return (r,p)=>{
        const {baseSec:base,remainingM:meters,paceEligible:eligible}=p.eta;
        if(api.estimateFix){
            const x=p.eta.inputs||{wall:p.at,at:p.at,base,progress:p.progress,speed:p.speed,accuracy:p.accuracy,
                snap:p.snapDistance,interrupted:!!p.context?.stop,
                nearControl:r.controls.some(c=>c.at>=p.progress+3&&c.at-p.progress<55)};
            return Math.round(api.estimateFix({recent,queue,pressure,traffic},{...x,route:r,sourceRoute:r,steps:r.routeSteps,controls:r.controls,meters,eligible}).seconds);
        }
        const ctx={progress:p.progress,accuracy:p.accuracy,speed:p.speed,controls:r.controls};
        const near=p.eta.nearControl??r.controls.some(c=>c.at>=p.progress+3&&c.at-p.progress<55);
        const pace=recent.observe(r,p.at,base,meters,eligible,near,ctx);
        const data={...ctx,route:r,at:p.at,steps:r.routeSteps,eligible,pace,base,meters};
        const delay=api.paceAdjustment({...data,delay:queue.observe(data)});
        const reserve=pressure.observe({...data,delay});
        return Math.round(Math.max(30,base+traffic.observe({...data,delay,reserve})));
    };
}
function replay(trip,old,approximation='proportional'){
    const {session:s,routes,rows}=trip;
    if(s.reason!=='arrived'||!routes.length||s.guidance?.events?.some(e=>e.kind==='reroute-start'&&e.reason==='destination-change'))return;
    const models=routes.map(r=>restored(r,approximation));
    if(!models[0])return;
    const truth=(s.ended-s.started)/1000;
    const departure={before:initial(old,models[0])-truth,after:initial(next,models[0])-truth};
    // Require a recorded handoff, not just a second plan (it may instead
    // be a weather refresh, an offer or a later deviation).
    const ready=s.guidance?.events?.find(e=>e.kind==='reroute-ready'&&e.reason==='gps-origin-refinement');
    const origin=ready&&models[1]&&routes[1].at>=s.started&&Math.abs(ready.at-routes[1].at)<=250?
        {before:initial(old,models[1])-(s.ended-routes[1].at)/1000,
            after:initial(next,models[1])-(s.ended-routes[1].at)/1000}:null;
    const signals=[],live=[];
    for(const [i,r] of models.entries()){
        if(!r)continue;
        const before=old.passage?old.passage(r):{durationSec:r.durationSec,steps:r.routeSteps};
        const after=next.passage(r);
        for(const entry of routes[i].passages||[]){
            if(entry.kind!=='signal')continue;
            const h=r.controls.find(c=>c.kind==='signal'&&Math.round(c.at)===entry.m);
            if(!h)continue;
            const actual=(entry.at-routes[i].at)/1000;
            const a=crossing(before,h.at),b=crossing(after,h.at);
            if(a!==null&&b!==null&&actual>0)signals.push({before:a-actual,after:b-actual});
        }
    }
    let a=predictor(old),b=predictor(next),bin=-1;
    for(const p of rows){
        const r=models[p.route];
        if(!r||!p.valid||!p.eta?.paceEligible||p.eta.laterLegSec>0||
            ![p.progress,p.eta.baseSec,p.eta.remainingM,p.accuracy,p.speed].every(Number.isFinite)){
            a=predictor(old);b=predictor(next);continue;
        }
        const x=a(r,p),y=b(r,p),t=Math.floor((p.at-s.started)/10000);
        if(t===bin)continue;
        const actual=(s.ended-p.at)/1000;
        live.push({before:x-actual,after:y-actual});bin=t;
    }
    return {departure,origin,signals,live};
}
function compare(trips,omit){
    const old=baseline();
    function run(mode){
        const pairs=trips.map(t=>replay(t,old,mode)).filter(Boolean).filter((_,i)=>i+1!==omit);
        return {departure:paired(pairs.map(r=>r.departure)),gpsOrigin:paired(pairs.map(r=>r.origin).filter(Boolean)),
            signals:paired(pairs.flatMap(r=>r.signals)),
            live:paired(pairs.flatMap(r=>r.live)),liveTrips:pairs.filter(r=>r.live.length).length,
            byTrip:pairs.map(r=>({departureErrorSec:[round(r.departure.before),round(r.departure.after)],
                signal:paired(r.signals),live:paired(r.live)}))};
    }
    const result=run('proportional');
    function bound(mode){const {byTrip,...summary}=run(mode);return summary;}
    return {...result,missingPerLightCycleSensitivity:{zero:bound('zero'),late:bound('late')}};
}
if(require.main===module){
    const inputs=process.argv.slice(2);
    const paths=inputs.filter(p=>!p.startsWith('--')).flatMap(p=>fs.statSync(p).isDirectory()?
        fs.readdirSync(p,{recursive:true}).filter(f=>/^SolarLess-Validation-\d+\.zip$/i.test(path.basename(f))).map(f=>path.join(p,f)):[p]);
    if(!paths.length)throw Error('Specify one or more local validation ZIPs or a folder');
    const files=paths.filter(p=>fs.statSync(p).size>0);
    const trips=files.map(p=>decode(fs.readFileSync(p))).sort((a,b)=>a.session.started-b.session.started);
    const omit=Number(inputs.find(p=>p.startsWith('--omit='))?.slice(7));
    console.log(JSON.stringify({reference,...(fill?{fillPriors:true}:{}),files:files.length,empty:paths.length-files.length,...compare(trips,omit)}));
}
module.exports={baseline,replay,predictor,restored,initial,crossing,compare,stats};
