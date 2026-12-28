// Node 24. Offline only. Supply two or more validation ZIPs or their folder.
// node tools/phone-regression-121.cjs --baseline 1.3.120 --candidate 1.3.121 FOLDER
// Without both version flags, report every version separately. Only aggregate
// metrics and numeric versions can leave this process, including on errors.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {decode}=require('./analyze-validation.cjs');
const {deviceSummary}=require('../js/field-evidence');
const finite=Number.isFinite;
const round=x=>Math.round(x*100)/100;
const p95=values=>values.length?round(values.sort((a,b)=>a-b)[Math.ceil(.95*values.length)-1]):null;
const maximum=values=>values.length?values.reduce((a,b)=>Math.max(a,b)):null;
const rate=(n,d)=>d?round(n*100/d):null;

// Native callbacks can precede the acceptance event in the exported list.
// Build the complete app-ID to engine-group link within each trip, then use
// only the first callback for an utterance. Accepted alone proves no start.
function speech(events){
    const requests=new Map(),groups=new Map(),first=new Map(),engine=[];
    const voice=events.filter(e=>e.kind==='voice'&&finite(e.at));
    for(const e of voice){
        if(e.source==='web'&&e.status==='requested'&&e.id)requests.set(e.id,e.at);
        if(e.source==='native-foreground'&&e.status==='accepted'&&e.id&&e.engineGroup)
            groups.set(e.engineGroup,e.id);
    }
    for(const e of voice){
        if(e.status!=='started')continue;
        let id;
        if(e.source==='android-foreground'){
            if(finite(e.elapsedMs)&&e.elapsedMs>=0)engine.push(e.elapsedMs);
            id=groups.get(e.engineGroup||e.id);
        }else if(e.source==='web')id=e.id;
        if(!requests.has(id)||e.at<requests.get(id))continue;
        const elapsed=e.at-requests.get(id);
        first.set(id,Math.min(first.get(id)??Infinity,elapsed));
    }
    return {requests:requests.size,starts:[...first.values()],engine};
}

// A rate needs a long, continuous unplugged run. Shorter spans remain
// eligible for the app's descriptive percentage-point summary only.
function battery(power){
    if(power.length<2||!power.every(e=>e.plugged===false&&e.charging===false&&
        finite(e.percent)&&e.percent>=0&&e.percent<=100&&finite(e.at)))return null;
    for(let i=1;i<power.length;i++){
        const gap=power[i].at-power[i-1].at;
        if(gap<=0||gap>90000||power[i].percent>power[i-1].percent)return null;
    }
    const hours=(power.at(-1).at-power[0].at)/3600000;
    return hours>=.5?{hours,drop:power[0].percent-power.at(-1).percent}:null;
}

function summarize(trips){
    const accuracy=[],intervals=[],display=[],starts=[],engine=[],recovery=[],thermal=[],temperature=[];
    let rowsSeen=0,valid=0,resumes=0,requests=0,powerRows=0,plugged=0,partial=0,
        unpluggedSec=0,drop=0,hours=0,rateDrop=0,eligible=0,reroutes=0,powerTrips=0,guidanceTrips=0;
    for(const {session,rows} of trips){
        const events=session.guidance?.events||[];
        if(events.length)guidanceTrips++;
        const incomplete=session.guidance?.dropped>0||session.guidance?.errors>0;
        if(incomplete)partial++;
        const app=deviceSummary(rows,events);
        unpluggedSec+=app.unpluggedSec;
        drop+=app.batteryDropPoints??0;
        if(finite(app.peakTemperatureC))temperature.push(app.peakTemperatureC);
        const power=events.filter(e=>e.kind==='power');
        if(power.length)powerTrips++;
        powerRows+=power.length;
        plugged+=power.filter(e=>e.plugged===true||e.charging===true).length;
        for(const e of power)if(Number.isInteger(e.thermal)&&e.thermal>=0&&e.thermal<=6)thermal.push(e.thermal);
        const span=!incomplete&&battery(power);
        if(span){eligible++;hours+=span.hours;rateDrop+=span.drop;}
        for(const [i,r] of rows.entries()){
            rowsSeen++;
            if(r.resumed)resumes++;
            else if(i&&r.at>rows[i-1].at)intervals.push(r.at-rows[i-1].at);
            if(!r.valid)continue;
            valid++;
            if(finite(r.accuracy)&&r.accuracy>0)accuracy.push(r.accuracy);
            if(finite(r.display?.at)&&r.display.at>=r.at)display.push(r.display.at-r.at);
        }
        const v=speech(events);
        requests+=v.requests;starts.push(...v.starts);engine.push(...v.engine);
        for(const e of events){
            if(e.kind==='reroute-start'&&e.reason==='off-route')reroutes++;
            if(e.kind==='recovery-stage'&&e.stage==='spoken'&&finite(e.elapsedMs)&&e.elapsedMs>=0)
                recovery.push(e.elapsedMs);
        }
    }
    return {trips:trips.length,guidanceTrips,powerTrips,partialTraces:partial,rows:rowsSeen,validPercent:rate(valid,rowsSeen),
        accuracySamples:accuracy.length,reportedAccuracyP95M:p95(accuracy),
        activeIntervals:intervals.length,excludedResumes:resumes,recordedIntervalP95Ms:p95(intervals),
        gapsOver4s:intervals.filter(ms=>ms>4000).length,
        glareDisplayChecks:display.length,fixToGlareDisplayCheckP95Ms:p95(display),
        speechRequests:requests,pairedStarts:starts.length,startCoveragePercent:rate(starts.length,requests),
        requestToSpeechStartP95Ms:p95(starts),engineStarts:engine.length,androidStartP95Ms:p95(engine),
        offRouteRequests:reroutes,recoveryStarts:recovery.length,recoveryToSpeechP95Ms:p95(recovery),
        powerSamples:powerRows,pluggedSamples:plugged,peakTemperatureC:maximum(temperature),peakThermal:maximum(thermal),
        unpluggedSec,batteryDropPoints:unpluggedSec?round(drop):null,rateEligibleTrips:eligible,
        batteryPointsPerHour:hours?round(rateDrop/hours):null};
}

function compare(trips,baseline,candidate){
    if(trips.length<2||new Set(trips.map(t=>t.session.started)).size!==trips.length)
        throw Error('Expected at least two distinct trips');
    const groups=new Map();
    for(const trip of trips){
        const v=trip.session.version;
        if(typeof v!=='string'||!/^\d{1,4}\.\d{1,4}\.\d{1,5}$/.test(v))throw Error('Invalid version');
        if(!groups.has(v))groups.set(v,[]);
        groups.get(v).push(trip);
    }
    const versions=Object.fromEntries([...groups].map(([v,group])=>[v,summarize(group)]));
    const report={all:summarize(trips),versions,
        interpretation:'Pooled observations. Accuracy is reported uncertainty for valid rows. Intervals reflect active logging. Display checks include hidden cues. Speech starts are callbacks. Device, brightness, traffic, route and conditions are uncontrolled.'};
    if(baseline||candidate){
        if(!groups.has(baseline)||!groups.has(candidate)||baseline===candidate)
            throw Error('Both distinct versions must be represented');
        const a=versions[baseline],b=versions[candidate];
        const keys=['validPercent','reportedAccuracyP95M','recordedIntervalP95Ms','fixToGlareDisplayCheckP95Ms',
            'startCoveragePercent','requestToSpeechStartP95Ms','androidStartP95Ms','recoveryToSpeechP95Ms',
            'peakTemperatureC','peakThermal','batteryPointsPerHour'];
        report.comparison={baseline,candidate,candidateMinusBaseline:Object.fromEntries(keys.map(k=>[k,
            finite(a[k])&&finite(b[k])?round(b[k]-a[k]):null]))};
    }
    return report;
}

function run(args){
    let baseline,candidate;
    const paths=[];
    for(let i=0;i<args.length;i++){
        if(args[i]==='--baseline')baseline=args[++i];
        else if(args[i]==='--candidate')candidate=args[++i];
        else if(fs.statSync(args[i]).isDirectory()){
            const dir=args[i];
            for(const f of fs.globSync('**/SolarLess-Validation-*.zip',{cwd:dir}))
                if(fs.statSync(path.join(dir,f)).size)paths.push(path.join(dir,f));
        }else paths.push(args[i]);
    }
    const trips=paths.map(f=>{
        if(fs.statSync(f).size>9*1024*1024)throw Error('Oversize archive');
        const {session,rows}=decode(fs.readFileSync(f));
        return {session,rows};
    });
    return compare(trips,baseline,candidate);
}
module.exports={compare,summarize,run};
if(require.main===module){
    try{console.log(JSON.stringify(run(process.argv.slice(2)),null,2));}
    catch{console.error('Supply distinct, valid validation ZIPs or folders. For deltas supply --baseline and --candidate with two recorded versions.');process.exitCode=1;}
}
