/* node tools/analyze-validation.cjs one.zip [another.zip ...] > analysis.json
   Offline, no extraction to disk and no changes to the navigation algorithm. */
'use strict';
const fs=require('node:fs');
const zip=require('fflate');
const E=require('../js/field-evidence.js');
const feedback=require('../js/glare-feedback.js');
const {edges,compareEvidence,inspectMark}=require('./validation-comparison.cjs');

function decode(data){
    if(data.length>9*1024*1024)throw Error('Archive too large');
    const expected=new Set(['session.json','routes.json','samples.json','timeline.csv']);
    let total=0;
    const files=zip.unzipSync(data,{filter(file){
        total+=file.originalSize;
        if(!expected.delete(file.name)||total>32*1024*1024)throw Error('Unexpected entry or size');
        return true;
    }});
    if(expected.size)throw Error('Incomplete validation ZIP');
    const read=key=>JSON.parse(zip.strFromU8(files[key+'.json']));
    const session=read('session'),rows=read('samples'),routes=read('routes');
    if(session.type!==E.type||session.schema!==E.schema||!Number.isFinite(session.started)||
       !Array.isArray(routes)||routes.length>64||!Array.isArray(rows)||rows.length>7200||
       rows.length!==session.summary?.samples)throw Error('Unsupported or incomplete session');
    let last=-Infinity;
    for(const [i,r] of rows.entries()){
        if(!Number.isFinite(r.at)||r.at<=last||r.seq!==i||!r.sensor||typeof r.valid!=='boolean'||
           (r.glare!=null&&typeof r.glare!=='boolean'))throw Error('Invalid sample '+i);
        if(!session.precise&&('lat' in r||'lng' in r||'street' in r))throw Error('Unexpected location field');
        if(r.route!==-1&&(!Number.isInteger(r.route)||!routes[r.route]))throw Error('Unknown route');
        for(const field of ['clockRisk','lightRisk','openRisk','flatRisk']){
            const value=r.matched?.[field];
            if(value!=null&&(!Number.isFinite(value)||value<0||value>1))throw Error('Invalid diagnostic risk');
        }
        for(const p of [r.planned,r.live,r.matched]){
            if(p?.risk!=null&&(!Number.isFinite(p.risk)||p.risk<0||p.risk>1))throw Error('Invalid risk');
        }
        last=r.at;
    }
    const marks=session.marks??[];
    if(!Array.isArray(marks)||marks.length>600)throw Error('Invalid live marks');
    for(const mark of marks){
        const row=rows[mark?.seq];
        if(!Number.isFinite(mark?.at)||!['linked','no-fix','held','stale','uncertain'].includes(mark.reason)||
           (mark.seq===null?mark.reason==='linked':!Number.isInteger(mark.seq)||mark.reason!=='linked'||
            !row?.valid||mark.ageMs!==mark.at-row.at||mark.ageMs<0||mark.ageMs>2500))
            throw Error('Invalid live mark');
    }
    if(!session.precise&&routes.some(p=>'coordinates' in p))throw Error('Unexpected geometry');
    for(const [i,plan] of routes.entries()){
        const ref=plan.geometryFrom;
        if(ref===undefined)continue;
        if(!Number.isInteger(ref)||ref<0||ref>=i||routes[ref].geometryFrom!==undefined||'coordinates' in plan)
            throw Error('Invalid geometry reference');
        if(session.precise)plan.coordinates=routes[ref].coordinates;
    }
    if(session.guidance){
        const {version,events}=session.guidance;
        if(version!==1||!Array.isArray(events)||events.length>10000||
            events.some((e,i)=>!e||e.seq!==i||!Number.isFinite(e.at)||typeof e.kind!=='string'||
                (!session.precise&&'detail' in e)))throw Error('Invalid guidance trace');
    }
    return {session,rows,routes};
}
// Never echo speech or geometry in CLI output, including for precise exports.
function guidanceLog(trace){
    if(!trace)return undefined;
    const {events}=trace;
    const changes=events.filter(e=>['map','selected','candidates','route-match','offer-search','offer-skipped','offer-accepted','offer-decision','offer-outcome','application','queue','remaining-forecast'].includes(e.kind)||e.kind.startsWith('reroute-'));
    const playback=events.filter(e=>e.kind==='voice');
    const counts={};
    for(const v of playback){
        const key=v.source+'/'+v.status;
        counts[key]=(counts[key]||0)+1;
    }
    const measured=changes.filter(e=>e.kind==='offer-outcome'&&Number.isFinite(e.errorSec));
    return {events:events.length,paths:trace.paths,
        liveOffers:{searches:changes.filter(e=>e.kind==='offer-search').length,accepted:changes.filter(e=>e.kind==='offer-accepted').length,
            measured:measured.length,meanAbsoluteErrorSec:measured.length?Math.round(measured.reduce((n,e)=>n+Math.abs(e.errorSec),0)/measured.length):null},partial:events.filter(e=>e.kind==='path'&&e.partial).length,
        dropped:trace.dropped,errors:trace.errors,playback:counts,
        decisions:changes.map(({detail,...event})=>event),
        voices:playback.map(({detail,...event})=>event)};
}
function analyze(trip){
    const {session,rows,routes}=trip;
    const candidates=[],events=[],changes=[],gaps=[];
    let previous=null,warningChanges=0;
    for(const r of rows){
        if(previous&&r.at-previous.at>4000)gaps.push({from:previous.seq,gapMs:r.at-previous.at});
        if(!r.valid){previous=null;continue;}
        const a=r.planned,b=r.live;
        const notes=[];
        if(a?.risk!=null&&b?.risk!=null&&(a.risk>.45)!==(b.risk>.45)){
            warningChanges++;
            notes.push('forecast-vs-passage');
        }
        if(typeof r.glare==='boolean'&&b?.evidence&&Number.isFinite(b.risk)&&r.glare!==(b.risk>.45))
            notes.push(r.glare?'driver-miss':'driver-false-alarm');
        if(previous && previous.route===r.route&&r.at-previous.at<=4000&&
            [0,1].includes(b?.occlusion)&&[0,1].includes(previous.live?.occlusion)&&b.occlusion!==previous.live.occlusion)
            changes.push({row:r,direction:b.occlusion?'darker':'brighter'});
        const night=Number.isFinite(b?.sunAltitude)&&b.sunAltitude<=0;
        if(!night&&['darker','brighter'].includes(r.signal))events.push(r);
        const rear=E.rearSignal(r);
        if(rear==='localized'&&b?.occlusion===1)notes.push('rear-peak-in-predicted-shade');
        if(!rear&&!night&&r.signal==='bright-center'&&b?.occlusion===1)notes.push('bright-center-in-predicted-shade');
        if(notes.length)candidates.push({seq:r.seq,at:r.at,route:r.route,segment:r.segment,notes,
            predicted:a?.risk,atPassage:b?.risk,observed:r.glare??null,
            timingSec:Number.isFinite(a?.passAt)?Math.round((r.at-a.passAt)/1000):null});
        previous=r;
    }
    const boundaries=edges(rows,changes,events);
    const liveMarks=(session.marks||[]).map(m=>({elapsedMs:m.at-session.started,seq:m.seq,ageMs:m.ageMs,
        reason:m.reason,confirmed:m.seq==null?null:rows[m.seq].glare??null,prior3s:inspectMark(rows,m)}));
    return {validation:E.validation(rows),channels:E.channels(rows),exposureReview:E.review(rows,session.marks),guidanceLog:guidanceLog(session.guidance),version:session.version,started:session.started,reason:session.reason,includesCoordinates:session.precise,
        etaAudit:E.etaAudit(session,rows),liveMarkCount:liveMarks.length,timeOnlyCount:liveMarks.filter(m=>m.seq==null).length,liveMarks,
        motionWindows:require('./replay-glare-motion.cjs').windows(rows,session.marks||[]),
        geometryTruncated:routes.some(r=>r.truncated),...E.summary(rows),warningChanges,comparison:compareEvidence(rows),
        sensorStates:[...new Set(rows.map(r=>r.sensor.status))],gaps:gaps.slice(0,50),
        boundarySource:'ambient-context-only',boundaryCandidates:boundaries.slice(0,50),reviewCount:candidates.length,
        review:candidates.sort((a,b)=>Number(b.observed!==null)-Number(a.observed!==null)).slice(0,60)};
}
function compare(trips){
    const seen=new Set(),observations=[];
    const reports=trips.map(trip=>{
        if(seen.has(trip.session.started))throw Error('Duplicate trip');
        seen.add(trip.session.started);
        for(const r of trip.rows){
            if(r.valid&&!['revised','live'].includes(r.reviewMethod)&&typeof r.glare==='boolean'&&r.live?.evidence===true&&Number.isFinite(r.live.risk))
                observations.push({glare:r.glare,timestamp:r.at,prediction:{...r.live,
                    roadHeading:r.live.heading,weatherModel:r.live.weather,occlusionRatio:r.live.occlusion,evidenceKnown:true}});
        }
        return analyze(trip);
    });
    return {trips:reports,comparison:compareEvidence(trips.flatMap(t=>t.rows)),driverLabelsByCondition:feedback.stratify(observations),
        thresholdEvaluation:new Set(reports.map(r=>r.version)).size===1?feedback.evaluateThreshold(observations):
            {eligible:false,reason:'mixed-versions'},automaticCalibration:false,
        interpretation:'Only driver labels score glare. Factor changes are model sensitivity checks, not proof of cause. Sensor and shadow transitions are review candidates. Positive distance means the measured change came later along the route.'};
}
if(require.main===module){
    try {
        const args=process.argv.slice(2);
        if(!args.length)throw Error('Usage: node tools/analyze-validation.cjs trip.zip [more.zip ...]');
        const report=compare(args.map(file=>{
            if(fs.statSync(file).size>9*1024*1024)throw Error('Archive too large');
            return decode(fs.readFileSync(file));
        }));
        console.log(JSON.stringify(report,null,2));
    }catch(error){console.error(error.message);process.exitCode=1;}
}
module.exports={decode,analyze,compare};
