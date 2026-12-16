// Local, paired 1.3.93 ZIP replay. Do not upload traces or print coordinates.
// Freeze the shared upstream road and pace clocks. Compare only the changed
// residuals. Neither prediction sees future locations, actions or end times.
'use strict';
const fs=require('node:fs');
const {decode}=require('./analyze-validation.cjs');
const {metrics,geometries,distance}=require('./replay-continuity.cjs');
const E=require('../js/eta-progress'),N=require('../js/navigation-guidance');
const D=require('../js/drive-continuity'),R=require('../js/route-state'),S=require('../js/solar-physics');
const ref='0149ef62ed69940a75c6d1caefd5b0fd674801bd';
function baseline(name){
    const ctx={module:{exports:{}}};
    const src=require('node:child_process').execFileSync('git',['show',ref+':js/'+name+'.js'],{cwd:__dirname,encoding:'utf8'});
    require('node:vm').runInNewContext(src,ctx);
    return ctx.module.exports;
}
const round=n=>Math.round(n*10)/10;
function waits(r,mode){
    // Older validation exports lack per-control cycle deltas. Allocate the
    // route's cycle component only within steps reporting prior seconds.
    const total=r.timeBreakdown?.cycleSec||0;
    const steps=r.timing||[],sum=steps.reduce((n,s)=>n+(s.priorSec||0),0);
    if(mode==='zero'||!total)return [];
    if(mode==='late')return [{priorWaits:[{at:1e7,seconds:total}]}];
    let m=0;
    return steps.map(s=>{
        const from=m;m+=s.meters;
        const lights=r.controls.filter(c=>c.kind==='signal'&&c.at>=from&&c.at<m);
        const sec=sum?total*(s.priorSec||0)/sum:0;
        return {meters:s.meters,priorWaits:sec>0?(lights.length?lights.map(h=>({at:h.at-from,seconds:sec/lights.length})):
            [{at:s.meters,seconds:sec}]):[]};
    });
}
function score(points){
    const a=points.map(p=>p.before-p.truth),b=points.map(p=>p.after-p.truth);
    return {reference:metrics(a),candidate:metrics(b),improved:a.filter((e,i)=>Math.abs(e)>Math.abs(b[i])).length};
}
function replay({session:s,rows,routes},mode='step'){
    if(s.version!=='1.3.93'||s.reason!=='arrived')throw Error('Expected a completed 1.3.93 trip');
    const A=baseline('eta-progress'),B=baseline('route-state');
    const events=s.guidance.events,G=geometries(routes,events),qs=events.filter(e=>e.kind==='queue');
    const models=G.map(g=>({analyzed:{coordinates:g.line}})),steps=routes.map(r=>waits(r,mode));
    const press=A.signalPressure(),current=E.signalPressure(),traffic=E.congestion(),stop=D.create();
    const bins=new Map(),detect=[[],[]],holds=[],alerts={samples:0,before:0,after:0};
    let queue=false,idx=-1,past={},branch=null,evidence=[{},{}],end,arrival,lead=null;
    const leads=events.filter(e=>e.kind==='turn-lead');
    for(const p of rows){
        const r=routes[p.route];
        if(!r||!G[p.route]?.line?.length)continue;
        const t=round((p.at-s.started)/1000);
        if(idx!==p.route){
            if(JSON.stringify(G[p.route].line)!==JSON.stringify(G[idx]?.line)){
                stop.reset();past={};branch=null;evidence=[{},{}];lead=null;
            }
            idx=p.route;end=G[idx].line.at(-1);
        }
        const f={...p,timestamp:p.at,speedKmh:p.speed},model=models[idx];
        const m=N.match(model,f,past.snap),c=N.confirmMatch(m,f,past),snap=c.result;
        const offset=snap.isSnapped?snap.distMeters:N.match(model,f).distMeters;
        snap.rawDistanceMeters=offset;
        while(qs[0]?.at<=p.at)queue=qs.shift().sustained;
        const direct=distance([p.lng,p.lat],end);
        const st=stop.observe(f,snap,{queue,progress:past.snap?.progressMeters,controls:r.controls,nearEnd:direct<75});
        if(st.enter)holds.push(t);
        past=st.held?{...past,recovering:true,pending:null}:{...c,snap:snap.isSnapped?snap:past.snap};
        while(leads[0]?.at<=p.at){
            const e=leads.shift();
            if(e.at>=r.at&&Number.isFinite(p.progress))lead={...e,pos:p.progress+e.meters};
        }
        const uncertain=['ambiguous','nearby-road-conflict','reacquiring','motion-conflict','inaccurate'].includes(snap.reason);
        branch=R.observeDeparture(branch,{...p,roadHeading:snap.roadHeading,offset,aligned:snap.followsRouteCourse,
            hold:uncertain||st.held||(lead&&lead.pos-p.progress<=65&&lead.pos-p.progress>=0)});
        for(const [i,engine] of [B,R].entries()){
            // There is no counterfactual response after an earlier request.
            // Measure time to first request on this route, not retry count.
            if(evidence[i].shouldReroute)continue;
            const ev=evidence[i]=engine.evaluateOffRoute(evidence[i],{...f,uncertain,distanceMeters:offset,
                forkConfirmed:i===1&&branch?.confirmed,oppositeDirection:snap.reason==='opposite-direction'});
            if(ev.shouldReroute)detect[i].push(t);
        }
        if(p.valid&&Number.isFinite(p.progress)){
            const pending=lead?[{type:lead.action,modifier:lead.direction,distanceFromCar:lead.pos-p.progress}]:[];
            const args=[direct,Math.max(0,G[idx].length-p.progress),p.accuracy,p.speed];
            arrival={reference:B.canConfirmArrival(...args),candidate:R.canConfirmArrival(...args,pending),
                lastAction:lead?.action,untilActionM:lead?round(lead.pos-p.progress):null};
        }
        if(Number.isFinite(p.screenRisk)){
            alerts.samples++;
            if(p.screenRisk>.45)alerts.before++;
            if(p.screenRisk*S.beamConfidence({model:p.live?.weather,dni:p.live?.dni})>.45)alerts.after++;
        }
        if(!Number.isFinite(p.eta?.hudSec)||!Number.isFinite(p.progress))continue;
        const {baseSec:base,remainingM:meters,paceEligible:eligible,paceSec,signalReserveSec=0}=p.eta;
        // Before 1.3.95 paceSec is integer and the reserve is rounded to
        // tenths. A sub-half-second residual must not flip the sign gate.
        const upstream=paceSec-signalReserveSec;
        const data={route:r,steps:steps[idx],controls:r.controls,base,meters,eligible,at:p.at,
            accuracy:p.accuracy,speed:p.speed,progress:p.progress,delay:Math.abs(upstream)<.5?0:upstream};
        function predict(engine,pressure,adjust){
            const delay=engine.paceAdjustment(data),reserve=pressure.observe({...data,delay});
            return Math.round(Math.max(30,base+(adjust?adjust.observe({...data,delay,reserve}):delay+reserve)));
        }
        const before=predict(A,press),after=predict(E,current,traffic);
        const bin=Math.floor((p.at-s.started)/10000);
        if(!bins.has(bin))bins.set(bin,{t,before,after,truth:(s.ended-p.at)/1000});
    }
    const points=[...bins.values()];
    const initial=routes[0],base=initial.initialSec;
    const prior=A.allowance(base,initial.timeBreakdown?.cycleSec||0);
    const density=E.junctionReserve({base,meters:G[0].length,controls:initial.controls});
    const preview={base,before:Math.round(base+prior),after:Math.round(base+Math.max(prior,density))};
    return {n:rows.length,elapsed:round((s.ended-s.started)/1000),preview,first:points[0],...score(points),detect,holds,arrival,alerts,points};
}
if(require.main===module){
    const all=[];
    for(const file of process.argv.slice(2)){
        const data=decode(fs.readFileSync(file));
        const {points,...review}=replay(data);
        all.push(...points);
        const limits=['zero','late'].map(m=>{const v=replay(data,m);return [v.reference.mae,v.candidate.mae];});
        console.log(JSON.stringify({...review,limits}));
    }
    console.log(JSON.stringify(score(all)));
}
module.exports={replay,score};
