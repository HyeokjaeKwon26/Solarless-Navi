// Local paired replay. Only route timing and the fix stream enter ETA.
// Plan adherence, final duration and the observed display are evaluation only.
// node tools/compare-eta119.cjs .codex-attachments
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {decode}=require('./analyze-validation.cjs');
const {baseline,replay,stats}=require('./compare-passage.cjs');
const {geometries}=require('./replay-continuity.cjs');
const {adherence}=require('./compare-eta-releases.cjs');
const reference='app-v1.3.118';
const round=n=>Math.round(n*10)/10;
function score(rows){
    return {reference:stats(rows.map(p=>p.before)),candidate:stats(rows.map(p=>p.after))};
}
function group(pairs){
    const departures=pairs.map(x=>x.departure);
    return {departure:score(departures),live:score(pairs.flatMap(x=>x.live)),signals:score(pairs.flatMap(x=>x.signals)),
        liveTrips:pairs.filter(x=>x.live.length).length,
        improved:departures.filter(x=>Math.abs(x.after)<Math.abs(x.before)).length,
        worse:departures.filter(x=>Math.abs(x.after)>Math.abs(x.before)).length};
}
function review(trips,old=baseline(reference)){
    const pairs=[],hud=[];
    for(const [i,t] of trips.entries()){
        const {session:s,routes,rows}=t,events=s.guidance?.events||[];
        if(s.reason!=='arrived'||events.some(e=>e.kind==='reroute-start'&&e.reason==='destination-change'))continue;
        const first=rows.find(p=>p.valid&&p.route>=0&&p.at>=s.started&&p.at<=s.ended&&
            Number.isFinite(p.eta?.hudSec)&&!p.eta.laterLegSec);
        const observed=first?round(first.eta.hudSec-(s.ended-first.at)/1000):null;
        if(first)hud.push(observed);
        const result=replay(t,old);
        if(!result)continue;
        const fixes=rows.filter(p=>p.at>=s.started&&p.at<=s.ended&&p.accuracy>0&&p.accuracy<=25&&
            Number.isFinite(p.lat)&&Number.isFinite(p.lng));
        const share=adherence(geometries(routes,events)[0]?.line,fixes)?.share??null;
        pairs.push({...result,trip:i+1,version:s.version,share,observed});
    }
    // Fixed rules, no learned coefficients. Leave one trip out at a time
    // to check whether any single drive explains the aggregate benefit.
    const omitted=pairs.length<2?[]:pairs.map((_,i)=>{
        const a=score(pairs.filter((_,j)=>i!==j).map(p=>p.departure));
        return round(a.reference.mae-a.candidate.mae);
    });
    return {reference,files:trips.length,observedFirstHud:stats(hud),all:group(pairs),
        planAtLeast90:group(pairs.filter(p=>p.share>=90)),
        planBelow90:group(pairs.filter(p=>p.share!==null&&p.share<90)),
        omitOneDepartureImprovementSec:omitted.length?[Math.min(...omitted),Math.max(...omitted)]:null,
        byTrip:pairs.map(p=>({trip:p.trip,version:p.version,nearPlanPct:p.share,
            observedFirstErrorSec:p.observed,departureErrorSec:[round(p.departure.before),round(p.departure.after)],
            live:score(p.live)}))};
}
if(require.main===module){
    const inputs=process.argv.slice(2).filter(p=>!p.startsWith('--'));
    if(!inputs.length)throw Error('Pass validation files or a folder');
    const files=inputs.flatMap(p=>fs.statSync(p).isDirectory()?fs.readdirSync(p,{recursive:true})
        .filter(f=>/^SolarLess-Validation-\d+\.zip$/i.test(path.basename(f))).map(f=>path.join(p,f)):[p]);
    const trips=files.filter(f=>fs.statSync(f).size).map(f=>decode(fs.readFileSync(f)))
        .sort((a,b)=>a.session.started-b.session.started);
    if(!trips.length)throw Error('No nonempty validation ZIPs');
    console.log(JSON.stringify({empty:files.length-trips.length,...review(trips)},null,2));
}
module.exports={review};
