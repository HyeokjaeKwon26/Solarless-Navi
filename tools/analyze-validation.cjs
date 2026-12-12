/* node tools/analyze-validation.cjs one.zip [another.zip ...] > analysis.json
   Offline, no extraction to disk and no changes to the navigation algorithm. */
'use strict';
const fs=require('node:fs');
const zip=require('fflate');
const E=require('../js/field-evidence.js');
const feedback=require('../js/glare-feedback.js');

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
        for(const p of [r.planned,r.live]){
            if(p?.risk!=null&&(!Number.isFinite(p.risk)||p.risk<0||p.risk>1))throw Error('Invalid risk');
        }
        last=r.at;
    }
    if(!session.precise&&routes.some(p=>'coordinates' in p))throw Error('Unexpected geometry');
    return {session,rows,routes};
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
        if(['darker','brighter'].includes(r.signal))events.push(r);
        if(r.signal==='bright-center'&&b?.occlusion===1)notes.push('bright-center-in-predicted-shade');
        if(notes.length)candidates.push({seq:r.seq,at:r.at,route:r.route,segment:r.segment,notes,
            predicted:a?.risk,atPassage:b?.risk,observed:r.glare??null,
            timingSec:Number.isFinite(a?.passAt)?Math.round((r.at-a.passAt)/1000):null});
        previous=r;
    }
    // Pair only isolated, same-direction transitions on the same route.
    // Proximity is a diagnostic lead, never proof of an occlusion error.
    const boundaries=[];
    for(const r of events){
        const nearby=changes.filter(c=>c.row.route===r.route&&c.direction===r.signal&&Math.abs(c.row.at-r.at)<=6000);
        if(nearby.length!==1)continue;
        const edge=nearby[0].row;
        if(!Number.isFinite(edge.progress)||!Number.isFinite(r.progress))continue;
        if(events.filter(e=>e.route===r.route&&e.signal===r.signal&&Math.abs(e.at-edge.at)<=6000).length!==1)continue;
        const slice=rows.slice(Math.min(r.seq,edge.seq),Math.max(r.seq,edge.seq)+1);
        if(slice.some((p,i)=>!p.valid||p.accuracy>15||p.route!==r.route||(i&&p.at-slice[i-1].at>4000)))continue;
        boundaries.push({direction:r.signal,measuredSeq:r.seq,predictedSeq:edge.seq,
            offsetMeters:E.n(r.progress-edge.progress,1),offsetMs:r.at-edge.at});
    }
    return {version:session.version,started:session.started,reason:session.reason,includesCoordinates:session.precise,
        geometryTruncated:routes.some(r=>r.truncated),...E.summary(rows),warningChanges,
        sensorStates:[...new Set(rows.map(r=>r.sensor.status))],gaps:gaps.slice(0,50),
        boundaryCandidates:boundaries.slice(0,50),reviewCount:candidates.length,
        review:candidates.sort((a,b)=>Number(b.observed!==null)-Number(a.observed!==null)).slice(0,60)};
}
function compare(trips){
    const seen=new Set(),observations=[];
    const reports=trips.map(trip=>{
        if(seen.has(trip.session.started))throw Error('Duplicate trip');
        seen.add(trip.session.started);
        for(const r of trip.rows){
            if(r.valid&&typeof r.glare==='boolean'&&r.live?.evidence&&Number.isFinite(r.live.risk))
                observations.push({glare:r.glare,timestamp:r.at,prediction:{...r.live,
                    roadHeading:r.live.heading,weatherModel:r.live.weather,occlusionRatio:r.live.occlusion,evidenceKnown:true}});
        }
        return analyze(trip);
    });
    return {trips:reports,driverLabelsByCondition:feedback.stratify(observations),
        thresholdEvaluation:new Set(reports.map(r=>r.version)).size===1?feedback.evaluateThreshold(observations):
            {eligible:false,reason:'mixed-versions'},automaticCalibration:false,
        interpretation:'Only driver labels score glare. Sensor and shadow transitions are review candidates. Positive distance means the measured change came later along the route.'};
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
