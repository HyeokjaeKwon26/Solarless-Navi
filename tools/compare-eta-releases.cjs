// Run locally with a checkout containing tag app-v1.3.90. No network, GPS or names in output.
'use strict';
const fs=require('node:fs');
const {decode}=require('./analyze-validation.cjs');
const {baseline90,metrics,geometries,distance}=require('./replay-continuity.cjs');
const fresh=require('../js/eta-progress.js');
const roads=require('../js/road-timing.js')({RoadDemand:require('../js/road-demand.js')});
const round=x=>Math.round(x*10)/10;

// Measure plan adherence separately from trip duration. Only use recorded geometry
// for evaluation; never pass observed travel or the final path to the forecaster.
function adherence(line,fixes){
    if(!line?.length||fixes.length<2)return null;
    const c=Math.cos(line[0][1]*Math.PI/180);
    const xy=p=>[p[0]*111195*c,p[1]*111195];
    const points=fixes.map(p=>({...p,xy:xy([p.lng,p.lat])}));
    let all=0,same=0;
    for(let i=1;i<line.length;i++){
        const a=xy(line[i-1]),b=xy(line[i]),dx=b[0]-a[0],dy=b[1]-a[1];
        const length=Math.hypot(dx,dy),n=Math.ceil(length/15);
        all+=length;
        for(let j=0;j<n;j++){
            const x=a[0]+dx*(j+.5)/n,y=a[1]+dy*(j+.5)/n;
            for(let k=1;k<points.length;k++){
                const p=points[k-1],q=points[k];if(q.at-p.at>4000)continue;
                const u=q.xy[0]-p.xy[0],v=q.xy[1]-p.xy[1];
                const t=Math.max(0,Math.min(1,((x-p.xy[0])*u+(y-p.xy[1])*v)/(u*u+v*v||1)));
                if((x-p.xy[0]-t*u)**2+(y-p.xy[1]-t*v)**2<=625){same+=length/n;break;}
            }
        }
    }
    return all?{planM:Math.round(all),nearTraceM:Math.round(same),share:round(100*same/all)}:null;
}
function remaining(steps,progress){
    let from=0,total=0;
    for(const s of steps||[]){
        const d=s.distance,at=Math.max(0,progress-from);
        if(d>0&&at<d){
            total+=((s.priorDelta||0)+(s.typicalDelta||0)-(s.cycleDelta||0))*(1-at/d);
            for(const w of s.priorWaits||[])if(at<w.at)total+=w.seconds;
        }
        from+=d;
    }
    return total;
}
function predictor(api,pressure){
    const pace=api.tracker(),queue=api.corridor();
    return (r,step,p,base,meters)=>{
        const context={speed:p.speed,accuracy:p.accuracy,progress:p.progress,controls:r.controls};
        const near=r.controls?.some(h=>h.at>=p.progress&&h.at-p.progress<55);
        const eligible=p.eta.paceEligible??true;
        const a=pace.observe(r,p.at,base,meters,eligible,near,context);
        const b=queue.observe({...context,at:p.at,route:r,base,meters,pace:a,eligible,steps:step});
        const c=pressure?.observe({...context,at:p.at,route:r,base,eligible,steps:step,delay:b})||0;
        return Math.max(30,base+b+c);
    };
}
const summary=rows=>Object.fromEntries(['before','dynamic','combined'].map(k=>[k,metrics(rows.map(p=>p[k]))]));
function inspect({session:s,rows,routes},reference=baseline90(),options={}){
    const events=s.guidance?.events||[],shapes=geometries(routes,events);
    const times=[s.started,...events.filter(e=>e.kind==='reroute-start'&&e.reason==='destination-change').map(e=>e.at)];
    const adjusted=routes.map((r,i)=>{
        const line=shapes[i]?.line,plan=r.timing;
        if(!line?.length||!plan?.length||r.timeBreakdown?.learnedStops||r.timeBreakdown?.priorSec!=null||
            Math.abs(plan.reduce((a,p)=>a+p.meters,0)-shapes[i].length)>Math.max(80,.04*shapes[i].length))return null;
        return roads.reprice(line,plan,r.controls,new Date(r.at));
    });
    return times.map((start,i)=>{
        const until=times[i+1]??s.ended;
        const plan=i?routes.findIndex(r=>r.at>=start&&r.at<until):0;
        const line=shapes[plan]?.line,r=routes[plan],repriced=adjusted[plan];
        const fixes=rows.filter(p=>p.at>=start&&p.at<=until&&p.accuracy>0&&p.accuracy<=25&&
            Number.isFinite(p.lat)&&Number.isFinite(p.lng));
        const destination=line?.at(-1);
        const confirmed=s.reason==='arrived'&&times.length===1;
        let end=confirmed?until:null,best=100;
        if(!confirmed&&destination)for(const p of rows){
            if(!p.valid||p.at<start||p.at>=until)continue;
            const d=distance([p.lng,p.lat],destination);
            if(d<best){end=p.at;best=d;}
        }
        const result={version:s.version,confirmed,elapsed:end?round((end-start)/1000):null,
            reroutes:events.filter(e=>e.at>=start&&e.at<until&&e.kind==='reroute-start'&&e.reason==='off-route').length,
            geometry:adherence(line,fixes),initialRecorded:r?.initialSec,repriceAvailable:!!repriced,
            initialRepriced:repriced?round(r.initialSec+repriced.extra):null,public:repriced?.breakdown,
            rows:[]};
        if(!end)return result;
        const old=predictor(reference),dynamic=predictor(fresh),combined=predictor(options.api||fresh,options.pressure?.());
        let due=start;
        for(const p of rows){
            if(!p.valid||p.at<start||p.at>end||!p.eta||p.route<0||p.eta.laterLegSec>0)continue;
            const route=routes[p.route],base=p.eta.baseSec,mod=adjusted[p.route];
            const m=p.eta.remainingM??(Number.isFinite(shapes[p.route].length)?shapes[p.route].length-p.progress:null);
            if(![p.progress,base,m].every(Number.isFinite))continue;
            const meters=Math.max(0,m),actual=(end-p.at)/1000;
            const before=old(route,route.timing,p,base,meters)-actual;
            const adapt=dynamic(route,route.timing,p,base,meters)-actual;
            const delta=p.eta.paceEligible===false?0:remaining(mod?.steps,p.progress);
            const next=combined(route,mod?.steps||route.timing,p,base+delta,meters)-actual;
            if(p.at<due)continue;
            due=start+10000*(Math.floor((p.at-start)/10000)+1);
            result.rows.push({t:round((p.at-start)/1000),before,dynamic:adapt,combined:next});
        }
        return {...result,errors:summary(result.rows)};
    });
}
function compare(trips,series=false){
    const legs=trips.flatMap(t=>inspect(t)),arrivals=legs.filter(l=>l.confirmed).flatMap(l=>l.rows);
    return {arrivals:summary(arrivals),legs:legs.map(({rows,...leg})=>series?{...leg,rows}:leg)};
}
if(require.main===module){
    const files=process.argv.slice(2).filter(f=>f!=='--series');
    if(!files.length)throw Error('Expected validation ZIPs');
    const trips=files.map(f=>decode(fs.readFileSync(f))).sort((a,b)=>a.session.started-b.session.started);
    console.log(JSON.stringify(compare(trips,process.argv.includes('--series')),null,2));
}
module.exports={compare,inspect,remaining,adherence,summary};
