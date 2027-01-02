// Offline paired replay. No locations, street names or filenames in output.
// node tools/replay-navigation-135.cjs <private zip directory> <verified control tile directory>
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),z=require('node:zlib');
const {decode}=require('./analyze-validation.cjs');
const [dir,tiles]=process.argv.slice(2);
if(!dir)throw Error('Supply a private directory of validation ZIPs');
const baseline=name=>{
    const m={exports:{}};
    const source=require('node:child_process').execFileSync('git',['show',(process.argv.includes('--v136')?'app-v1.3.136:js/':'app-v1.3.134:js/')+name+'.js'],{encoding:'utf8'});
    new Function('module',source)(m);
    return m.exports;
};
const eta=[baseline('eta-progress'),require('../js/eta-progress')];
const gps=[baseline('navigation-guidance'),require('../js/navigation-guidance')];
require('../js/control-index');
const road=global.RoadControls=require('../js/road-controls');
const loaded=new Set(),unavailable=new Set();
function hydrate(route){
    const line=route.analyzed.coordinates;
    if(!line?.length||!route.routeSteps.length)return;
    for(const k of new Set(line.map(([x,y])=>Math.floor(x*2)+'_'+Math.floor(y*2)))){
        if(loaded.has(k)||!ControlIndex.entries[k])continue;
        const file=tiles&&path.join(tiles,'controls-'+k+'.bin');
        if(!file||!fs.existsSync(file)){unavailable.add(k);continue;}
        const b=fs.readFileSync(file);
        if(crypto.createHash('sha256').update(b).digest('hex')!==ControlIndex.entries[k][1])throw Error('Tile digest mismatch');
        road.register(k,JSON.parse(z.inflateSync(b)));loaded.add(k);
    }
}
const avg=a=>a.length?Math.round(10*a.reduce((n,x)=>n+x,0)/a.length)/10:null;
function state(E){return {recent:E.tracker(),queue:E.corridor(),pressure:E.signalPressure(),traffic:E.congestion()};}
function score(s,rows,routes,lag){
    const states=eta.map(state),errors=[[],[]],stored=[],changes=[],stats={};
    let bin=-1;
    for(const row of rows){
        const v=row.eta,r=routes[row.route];
        if(!r?.analyzed.coordinates?.length||!v?.inputs)continue;
        const ctrl=row.at-s.started>=lag*1000?road.onRoute(r):r.controls;
        const p={...v.inputs,sourceRoute:r,route:r.analyzed.coordinates,steps:r.routeSteps,
            controls:ctrl,meters:v.remainingM,eligible:v.paceEligible};
        const result=eta.map((E,i)=>E.estimateFix(states[i],p));
        const slot=Math.floor((row.at-s.started)/10000);
        if(slot===bin||!row.valid||!v.paceEligible||v.laterLegSec>0||!Number.isFinite(v.hudSec)||
            row.at<s.started||row.at>s.ended)continue;
        bin=slot;
        const truth=(s.ended-row.at)/1000;
        result.forEach((o,i)=>{
            if(!Number.isFinite(o.seconds))throw Error('Invalid ETA');
            errors[i].push(Math.abs(o.seconds-truth));
        });
        stored.push(Math.abs(v.hudSec-truth));
        changes.push(result[1].late);
        if(result[1].late>0){
            stats.max=Math.round(Math.max(stats.max||0,result[1].late));
            stats.changed=(stats.changed||0)+1;
        }
    }
    return {bins:stored.length,observed:avg(stored),mae:errors.map(avg),...stats,errors};
}
// ZIPs omit the full OSRM step list. Rebuild only connector anchors for
// zero-distance actions with a matching GPS timestamp and geometry vertex.
function rejoins(s,rows,routes){
    const leads=(s.guidance?.events||[]).filter(e=>e.kind==='turn-lead'&&e.stage==='at'&&e.meters===0);
    const result=[];
    for(const [i,end] of leads.entries()){
        const out=leads[i-1];
        if(!['continue','merge','fork'].includes(end.action)||out?.action!=='off ramp'||
           end.path!==out.path||end.at-out.at>12000)continue;
        const a=rows.findIndex(x=>x.at===out.at),b=rows.findIndex(x=>x.at===end.at);
        if(a<0||b<=a||rows[a].route!==rows[b].route||rows[b-1].reason!=='unmatched')continue;
        const source=routes[rows[b].route];
        if(!source?.analyzed.coordinates?.length)continue;
        const model=gps[0].model(source);
        const anchors=[a,b].map(i=>model.cumulative.findLastIndex(x=>x<=(rows[i].progress??-1)+.1));
        if(anchors.some(k=>k<0))continue;
        const route={...source,maneuvers:anchors.map((k,i)=>({type:[out,end][i].action,location:model.coordinates[k]}))};
        const cue=gps.map(G=>{
            let prev={};
            for(const row of rows.slice(Math.max(0,a-12),b+1)){
                const fix={...row,speedKmh:row.speed,timestamp:row.at};
                const c=G.confirmMatch(G.match(route,fix,prev.snap),fix,prev,route);
                prev={...prev,...c};
                if(c.result.isSnapped)prev.snap=c.result;
            }
            if(!prev.result.isSnapped)return 'uncertain';
            return G.next(route,prev.result)?.type||'retired';
        });
        result.push(cue);
    }
    return result;
}
const seen=new Set(),summary={trips:0,empty:0,duplicate:0,fixes:0,snaps:[0,0],changed:0,eligibleTrips:0,voiceWindows:0,nearby:0,arrivals:[]};
const pooled=[[],[]];
for(const name of fs.readdirSync(dir,{recursive:true}).filter(n=>/SolarLess-Validation-\d+\.zip$/i.test(path.basename(n))).sort((a,b)=>path.basename(a).localeCompare(path.basename(b)))){
    const data=fs.readFileSync(path.join(dir,name));
    if(!data.length){summary.empty++;continue;}
    const {session:s,rows,routes:records}=decode(data);
    if(seen.has(s.started)){summary.duplicate++;continue;}
    seen.add(s.started);summary.trips++;
    const routes=records.map(v=>{
        const steps=(v.timing||[]).map(t=>({...t,distance:t.meters,duration:t.sec,timingGroup:t.group}));
        const coordinates=v.coordinates?.length?v.coordinates:records[v.geometryFrom]?.coordinates;
        return {analyzed:{coordinates},controls:v.controls||[],routeSteps:steps,distanceMeters:steps.reduce((n,t)=>n+t.distance,0),
            durationSec:v.initialSec,timeBreakdown:v.timeBreakdown};
    });
    let last,previous=[null,null];
    for(const row of rows){
        const route=routes[row.route];
        if(!(route?.analyzed.coordinates?.length>=2&&Number.isFinite(row.lat)&&Number.isFinite(row.lng)))continue;
        if(last!==route){last=route;previous=[null,null];}
        const fix={lat:row.lat,lng:row.lng,accuracy:row.accuracy,heading:row.heading,speedKmh:row.speed,timestamp:row.at};
        const pair=gps.map((G,i)=>{
            const x=G.match(route,fix,previous[i]);
            if(x.isSnapped){previous[i]=x;summary.snaps[i]++;}
            return x;
        });
        summary.fixes++;
        if(['isSnapped','lat','lng','progressMeters','reason'].some(k=>!Object.is(pair[0][k],pair[1][k])))summary.changed++;
    }
    const cues=(s.guidance?.events||[]).filter(e=>e.kind==='turn-lead'&&e.stage==='close'&&e.meters>gps[0].thresholds(e.speedKmh).execute);
    const near=cues.filter(e=>gps[1].closeCue(e.meters,e.speedKmh));
    summary.voiceWindows+=cues.length;summary.nearby+=near.length;
    if(!rows.some(row=>row.eta?.inputs))continue;
    summary.eligibleTrips++;
    if(s.reason!=='arrived'||s.guidance?.events?.some(e=>e.kind==='reroute-start'&&e.reason==='destination-change'))continue;
    routes.forEach(hydrate);
    const {errors,...main}=score(s,rows,routes,30);
    errors.forEach((v,i)=>pooled[i].push(...v));
    const counts=routes.map(r=>r.routeSteps.length&&r.analyzed.coordinates?.length?eta[1].approachPlan(r,road.onRoute(r)):null).filter(Boolean);
    summary.arrivals.push({version:s.version,...main,
        controls:[...new Set(counts.map(x=>[x.initial,x.available,x.charges.length].join("/")))],nearby:near.length,rejoins:rejoins(s,rows,routes),
        sensitivity:[0,300,720,Infinity].map(lag=>score(s,rows,routes,lag).mae)});
}
console.log(JSON.stringify({...summary,tiles:loaded.size,missing:unavailable.size,pooled:pooled.map(avg)},null,2));
