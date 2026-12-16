'use strict';
// Replay recorded fixes in timestamp order. No outbound requests or location output.
// Compare ETA policies on the SAME recorded plan/clock. Reroutes and signal
// timings in a future drive are not observable in these validation archives.
const fs=require('node:fs');
const {decode}=require('./analyze-validation.cjs');
const {geometries,distance,metrics}=require('./replay-continuity.cjs');
const Guidance=require('../js/navigation-guidance');
const Continuity=require('../js/drive-continuity');
const Eta=require('../js/eta-progress');
const State=require('../js/route-state');
const round=n=>Math.round(n*10)/10;
function replay({session,rows,routes}){
    const events=session.guidance?.events||[],paths=geometries(routes,events);
    const models=paths.map(g=>({analyzed:{coordinates:g.line}}));
    const stop=Continuity.create(),pressure=Eta.signalPressure();
    const time=t=>round((t-session.started)/1000);
    const holds=[],eta=[],arrivals=[],rejoins=[];
    const queues=events.filter(e=>e.kind==='queue');
    let queue=false,qi=0;
    let previous={},index=null,reservePeak=0,positives=0;
    for(const row of rows){
        const model=models[row.route],route=routes[row.route],line=model?.analyzed.coordinates;
        if(!line?.length||![row.lat,row.lng,row.at].every(Number.isFinite))continue;
        if(index!==row.route){
            const old=models[index]?.analyzed.coordinates;
            if(!old||JSON.stringify(old)!==JSON.stringify(line)){
                previous={};stop.reset();pressure.reset();
            }
            index=row.route;
        }
        const fix={timestamp:row.at,lat:row.lat,lng:row.lng,speedKmh:row.speed,accuracy:row.accuracy,heading:row.heading};
        const near=distance([fix.lng,fix.lat],line.at(-1));
        const candidate=Guidance.match(model,fix,previous.snap);
        const verified=Guidance.confirmMatch(candidate,fix,previous),snap=verified.result;
        if(!snap.isSnapped)snap.rawDistanceMeters=Guidance.match(model,fix).distMeters;
        while(qi<queues.length&&queues[qi].at<=row.at)queue=queues[qi++].sustained;
        const s=stop.observe(fix,snap,{queue,controls:route.controls,progress:previous.snap?.progressMeters,nearEnd:near<75});
        if(s.enter)holds.push({since:time(s.since),from:time(row.at),source:s.reason});
        if(s.exit&&holds.length)holds.at(-1).until=time(row.at);
        if(s.held){
            previous={snap:previous.snap,recovering:true};
            pressure.reset();
        }else{
            if(Number.isFinite(snap.skipTo)&&snap.skipTo!==previous.snap?.skipTo)
                rejoins.push({at:time(row.at),progress:round(snap.progressMeters),skipTo:round(snap.skipTo)});
            previous={...verified,snap:snap.isSnapped?snap:previous.snap};
        }
        const remaining=row.eta?.remainingM??(Number.isFinite(row.progress)?paths[row.route].length-row.progress:Infinity);
        if(row.valid&&row.speed<20&&near<=35&&remaining<=65){
            arrivals.push({at:time(row.at),speed:row.speed,near:round(near),remaining:round(remaining),
                allowed:State.canConfirmArrival(near,remaining,row.accuracy,row.speed)});
        }
        const r=row.eta;
        if(!r||!Number.isFinite(r.paceSec)||!Number.isFinite(r.hudSec)||s.held)continue;
        // Use the recorded pace before the old signal reserve. Old per-step
        // priorWaits cannot be recovered from earlier exports. Refuse to
        // silently synthesize them when the total could have changed the result.
        if(route.timeBreakdown?.cycleSec>=5||r.signalReserveSec>0)throw Error('Requires step-level wait priors');
        const sample={at:row.at,route:line,base:r.baseSec,progress:row.progress,accuracy:row.accuracy,
            eligible:r.paceEligible,speed:row.speed,controls:route.controls,delay:r.paceSec};
        sample.delay=Eta.paceAdjustment(sample);
        const reserve=pressure.observe(sample);
        reservePeak=Math.max(reservePeak,reserve);
        if(reserve>0)positives++;
        eta.push({at:time(row.at),before:r.hudSec,after:Math.max(30,r.hudSec-r.paceSec+sample.delay+reserve)});
    }
    const elapsed=time(session.ended);
    const compare=(min=0)=>{
        const buckets=new Map();
        for(const p of eta){
            const b=Math.floor(p.at/10);
            if(!buckets.has(b))buckets.set(b,p);
        }
        const selected=[...buckets.values()].filter(p=>p.at>=min);
        const errors=k=>selected.map(p=>p[k]+p.at-elapsed);
        return {before:metrics(errors('before')),after:metrics(errors('after'))};
    };
    const voice=events.filter(e=>e.kind==='voice'&&e.status==='started'&&e.source==='android-foreground');
    for(const h of holds){
        h.started=voice.filter(e=>time(e.at)>=h.from&&time(e.at)<(h.until??elapsed)).length;
        h.dropouts=rows.filter((r,i)=>r.at&&time(r.at)>=h.from&&time(r.at)<(h.until??elapsed)&&!r.valid&&rows[i-1]?.valid).length;
    }
    const start=rows[0],initial=paths[0]?.line;
    const bearing=Continuity.departure(initial,{...start,speedKmh:start.speed});
    const directed=rows.find(r=>r.speed>=10&&Number.isFinite(r.heading));
    const last=rows.at(-1);
    return {version:session.version,elapsed,fixes:rows.length,initialSec:routes[0]?.initialSec,
        headingHint:bearing===null?null:round(bearing),movingHeading:directed?.heading,
        holds,rejoins,arrival:arrivals.at(-1)??{endSpeed:last.speed},eta:compare(),
        afterRejoin:holds.length&&rejoins.length?compare(rejoins.find(x=>x.at>holds.at(-1).until)?.at??Infinity):null,
        reservePeak:round(reservePeak),reserveSamples:positives};
}
if(require.main===module){
    if(process.argv.length<=2)throw Error('Supply local validation ZIPs');
    for(const file of process.argv.slice(2))console.log(JSON.stringify(replay(decode(fs.readFileSync(file)))));
}
module.exports={replay};
