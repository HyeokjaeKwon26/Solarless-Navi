// Local ZIP analysis. Print only aggregates, never the itinerary, voice text or GPS.
'use strict';
const fs=require('node:fs');
const {decode}=require('./analyze-validation.cjs');
const {review}=require('./review-hump-impacts.cjs');
const E=require('../js/field-evidence');
// Freeze the reference algorithm even when this checkout contains newer code.
let reference;
function baseline90(){
    if(!reference){
        const source=require('node:child_process').execFileSync('git',['show','app-v1.3.90:js/eta-progress.js'],
            {cwd:__dirname,encoding:'utf8'});
        if(require('node:crypto').createHash('sha256').update(source).digest('hex')!==
           '3cd2c1413ce5e620bae19209b03e8f5c2ce785845feeea01cbad7f098879486f')throw Error('Unexpected 1.3.90 reference');
        const ctx={module:{exports:{}}};
        require('node:vm').runInNewContext(source,ctx);
        reference=ctx.module.exports;
    }
    return reference;
}
const R=require('../js/route-state');
const api={SolarPhysics:require('../js/solar-physics'),SunCalc:require('../js/suncalc')};
const distance=(a,b)=>111195*Math.hypot(a[1]-b[1],(a[0]-b[0])*Math.cos(a[1]*Math.PI/180));
const coord=p=>[p.lng,p.lat];
const round=n=>Math.round(n*10)/10;
function metrics(errors){
    const values=errors.map(Math.abs).sort((a,b)=>a-b);
    return values.length?{n:values.length,mae:round(values.reduce((a,b)=>a+b)/values.length),
        p90:round(values[Math.ceil(.9*values.length)-1])}:null;
}
function geometries(routes,events){
    const paths=new Map(events.filter(e=>e.kind==='path').map(e=>[e.path,e.detail?.coordinates]));
    return routes.map((p,i)=>{
        const line=paths.get(events.find(x=>x.kind==='selected'&&x.plan===i)?.path)||p.coordinates;
        return {line,length:line?.length?line.slice(1).reduce((m,b,j)=>m+distance(line[j],b),0):null};
    });
}
// Only the evaluation end time uses future samples. Never feed a future delay,
// second destination or future route into either predictor.
function replayLeg(data,shapes,start,end,arrival,plan){
    const {routes,rows}=data;
    let closest=null;
    if(!arrival){
        const endpoint=shapes[plan]?.line?.at(-1);
        if(!endpoint)return null;
        let best=Infinity;
        for(const p of rows){
            if(p.at<start||p.at>=end||!p.valid)continue;
            const d=distance(coord(p),endpoint);
            if(d<best){best=d;closest=p.at;}
        }
        if(!closest||best>100)return null;
        end=closest;
    }
    // 1.3.89's unchanged pace tracker, then the new layer with the same inputs.
    const pace=baseline90().tracker(),residual=baseline90().corridor();
    const old=[],next=[],hud=[];
    let due=start;
    for(const p of rows){
        if(!p.valid||!p.eta||p.at<start||p.at>end||p.route<0)continue;
        const route=routes[p.route],at=p.at,base=p.eta.baseSec;
        const m=p.eta.remainingM??(Number.isFinite(shapes[p.route].length)?shapes[p.route].length-p.progress:null);
        if(!Number.isFinite(m)||!Number.isFinite(p.progress)||!Number.isFinite(base))continue;
        const meters=Math.max(0,m),eligible=p.eta.paceEligible??true;
        const context={speed:p.speed,accuracy:p.accuracy,progress:p.progress,controls:route.controls};
        const near=route.controls?.some(h=>h.at>=p.progress&&h.at-p.progress<55);
        const a=pace.observe(route,at,base,meters,eligible,near,context);
        const b=residual.observe({...context,at,route,base,meters,pace:a,eligible,steps:route.timing});
        if(at<due)continue;
        due=start+10000*(Math.floor((at-start)/10000)+1);
        const remaining=(end-at)/1000;
        old.push(Math.max(30,base+a)-remaining);next.push(Math.max(30,base+b)-remaining);
        hud.push(p.eta.hudSec-remaining);
    }
    return {end:arrival?'arrival':'nearest-valid-fix-proxy',recorded:metrics(hud),tracker89:metrics(old),
        tracker90:metrics(next),gainSum:round(old.reduce((sum,v,i)=>sum+Math.abs(v)-Math.abs(next[i]),0))};
}
function inspect(data){
    const {session:s,rows,routes}=data,events=s.guidance?.events||[],shapes=geometries(routes,events);
    const changes=events.filter(e=>e.kind==='reroute-start'&&e.reason==='destination-change');
    const legs=[s.started,...changes.map(e=>e.at)].map((t,i)=>{
        const end=changes[i]?.at??s.ended;
        const plan=i?routes.findIndex(p=>p.at>=t):0;
        return replayLeg(data,shapes,t,end,!changes.length&&s.reason==='arrived',plan);
    });
    const delays=events.filter(e=>e.kind==='reroute-start'&&e.reason==='off-route')
        .map(e=>events.find(a=>a.kind==='reroute-ready'&&a.request===e.request)?.elapsedMs).filter(Number.isFinite);
    let rebuilt=0,overThreshold=0,night=0;
    for(const [i,p] of rows.entries()){
        if(E.classify(p,rows[i-1])==='night-bright-center')night++;
        const v=p.planned;
        if(!p.valid||!v||p.matched||p.reason!=='prediction-unavailable'||!p.live)continue;
        const point=shapes[p.route]?.line?.[v.geometryIndex]||coord(p);
        // Old archives lack subcells and duration. Test the fallback only.
        const cell={p1:[point[1],point[0]],dni:v.dni,weather:v.weather,occlusionRatio:v.occlusion,
            roadPitch:v.pitch,heading:v.heading,passAt:v.passAt,shadeSource:v.source};
        const result=E.matchPoint(cell,p.fraction,p.live,api);
        if(result){rebuilt++;if(result.risk>.45)overThreshold++;}
    }
    // Upper bound for deduplicated historical segment cost using path edges.
    // Exact full predictions cannot be recovered for old truncated plans.
    const compact=[];
    let cost=0;
    for(const {line} of shapes)if(line?.length){
        cost+=E.storePlan(compact,{coordinates:line,segments:new Array(line.length-1)},12000-cost).cost;
    }
    const passes=E.impulsePassages(rows);
    return {version:s.version,legs,samples:rows.length,valid:rows.filter(p=>p.valid).length,
        warningValues:rows.filter(p=>Number.isFinite(p.warningRisk)).length,warnings:rows.filter(p=>p.warningRisk>0).length,
        nightHighlights:night,matched:rows.filter(p=>p.matched).length,fallbackRebuilt:rebuilt,overThreshold,
        missingPlan:rows.filter(p=>p.valid&&!p.planned&&p.route>=0).length,
        plans:routes.length,storedSegments:routes.reduce((n,p)=>n+p.segments.length,0),compactEdges:cost,
        completedDeviations:s.guidance?delays.length:null,
        voiceOmittedByDelay:s.guidance?delays.filter(d=>d<R.rerouteVoiceDelayMs).length:null,
        powerEvents:events.filter(e=>e.kind==='power').length,
        impulses:rows.filter(p=>p.impulseCandidate).length,bursts:passes.length,mappedBursts:passes.filter(p=>p.mapped).length};
}
function summarize(data){
    const trips=data.map(inspect);
    const {candidates,repeated}=review(data.map(({session,rows})=>({session,samples:rows})));
    return {trips,candidates,repeatLocations:repeated.length};
}
if(require.main===module){
    if(process.argv.length<3)throw Error('Expected local validation ZIPs');
    const trips=process.argv.slice(2).map(f=>decode(fs.readFileSync(f))).sort((a,b)=>a.session.started-b.session.started);
    console.log(JSON.stringify(summarize(trips),null,2));
}
module.exports={inspect,summarize,baseline90,metrics,geometries,distance};
