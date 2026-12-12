// Offline paired diagnostics. Never use brightness changes as driver labels.
'use strict';
const {continuous}=require('../js/field-review.js');
const {n}=require('../js/field-evidence.js');
const finite=Number.isFinite;
const above=x=>x>.45;
const rate=(a,b)=>b?n(a/b):null;

function paired(rows){
    const result={count:0,excluded:0,beforeOnlyCorrect:0,afterOnlyCorrect:0};
    const before={hit:0,miss:0,falseAlarm:0,correctNegative:0};
    const after={...before};
    for(const [a,b,label] of rows){
        if(typeof label!=='boolean')continue;
        if(!finite(a)||!finite(b)){result.excluded++;continue;}
        result.count++;
        for(const [v,m] of [[a,before],[b,after]])
            m[label?(above(v)?'hit':'miss'):(above(v)?'falseAlarm':'correctNegative')]++;
        if(above(a)!==above(b))result[above(a)===label?'beforeOnlyCorrect':'afterOnlyCorrect']++;
    }
    for(const m of [before,after]){
        m.missRate=rate(m.miss,m.miss+m.hit);
        m.falseAlarmRate=rate(m.falseAlarm,m.falseAlarm+m.correctNegative);
    }
    return {...result,before,after};
}
function compareEvidence(rows){
    const s={evaluated:0,subcell:0,unknownShade:0,midpointChanges:0,clockChanges:0,
        irradianceChanges:0,pitchChanges:0,openSkyChanges:0,intervalLabels:0,manualLabels:0,liveLabels:0,revisedLabels:0,unknownMethod:0};
    const shift=[],measured=[],baseline=[],interval=[],clock=[],liveOnly=[];
    for(const r of rows){
        if(!r.valid)continue;
        const p=r.planned,c=r.matched,b=r.live;
        const raw=p?.evidence===true?p.risk:null;
        const aligned=c?.evidence===true?c.risk:null;
        const live=b?.evidence===true?b.risk:null;
        const plannedClock=c?.clockEvidence===true?c.clockRisk:null;
        if(typeof r.glare==='boolean'){
            baseline.push([raw,live,r.glare]);
            measured.push([aligned,live,r.glare]);
            clock.push([aligned,plannedClock,r.glare]);
            if(r.reviewMethod==='interval'){interval.push([aligned,live,r.glare]);s.intervalLabels++;}
            else if(r.reviewMethod==='manual')s.manualLabels++;
            else if(r.reviewMethod==='live'){liveOnly.push([aligned,live,r.glare]);s.liveLabels++;}
            else if(r.reviewMethod==='revised')s.revisedLabels++;
            else s.unknownMethod++;
        }
        if(!finite(c?.risk))continue;
        s.evaluated++;
        if(c.subcell)s.subcell++;
        if(c.occlusion==null)s.unknownShade++;
        if(finite(c.passAt))shift.push((r.at-c.passAt)/1000);
        const changed=(a,b)=>finite(a)&&finite(b)&&above(a)!==above(b);
        if(changed(raw,aligned))s.midpointChanges++;
        if(changed(aligned,plannedClock))s.clockChanges++;
        if(finite(live)&&changed(plannedClock,c.lightRisk))s.irradianceChanges++;
        if(changed(aligned,c.flatRisk))s.pitchChanges++;
        if(changed(aligned,c.openRisk))s.openSkyChanges++;
    }
    shift.sort((a,b)=>a-b);
    const mid=Math.floor(shift.length/2);
    return {...s,medianSignedOffsetSec:shift.length?n((shift[mid]+shift[shift.length-1-mid])/2,1):null,
        originalVsPassage:paired(baseline),pointVsPassage:paired(measured),
        pointVsClockOnly:paired(clock),intervalOnly:paired(interval),liveOnly:paired(liveOnly)};
}

// Locate a light event on the recorded route at the sensor timestamp. A timestamp
// outside the trace or across a pause cannot be interpolated from future fixes.
function locate(rows,r){
    const t=r.sensor?.light?.at;
    if(!r.sensor?.lightFresh||!finite(t)||Math.abs(t-r.at)>2500)return null;
    let i=r.seq;
    while(i>0&&rows[i].at>t)i--;
    while(i+1<rows.length&&rows[i+1].at<=t)i++;
    const a=rows[i],b=rows[i+1];
    if(a.at===t)return {t,progress:a.progress,from:i,to:i};
    if(a.at>t||!continuous(a,b)||!finite(a.progress)||!finite(b.progress))return null;
    return {t,progress:a.progress+(b.progress-a.progress)*(t-a.at)/(b.at-a.at),from:i,to:i+1};
}
function edges(rows,changes,events){
    const boundaries=[];
    const localized=events.map(r=>({r,p:locate(rows,r)})).filter(e=>e.p&&finite(e.p.progress));
    for(const {r,p} of localized){
        const nearby=changes.filter(c=>c.row.route===r.route&&c.direction===r.signal&&Math.abs(c.row.at-p.t)<=6000);
        if(nearby.length!==1)continue;
        const edge=nearby[0].row;
        if(localized.filter(e=>e.r.route===r.route&&e.r.signal===r.signal&&Math.abs(e.p.t-edge.at)<=6000).length!==1)continue;
        const start=Math.min(r.seq-1,edge.seq-1,p.from),end=Math.max(r.seq,edge.seq,p.to);
        if(start<0)continue;
        const slice=rows.slice(start,end+1);
        if(slice.some((v,i)=>!v.valid||!finite(v.progress)||!finite(v.accuracy)||v.accuracy<=0||v.accuracy>15||
            v.route!==r.route||v.route<0||(i&&(!continuous(slice[i-1],v)||v.progress<slice[i-1].progress||
                v.progress-slice[i-1].progress>70*(v.at-slice[i-1].at)/1000))))continue;
        const accuracy=Math.max(...slice.map(v=>v.accuracy));
        if(slice.at(-1).progress-slice[0].progress<Math.max(3,accuracy))continue;
        const offset=p.progress-edge.progress;
        boundaries.push({direction:r.signal,measuredSeq:r.seq,predictedSeq:edge.seq,
            offsetMeters:n(offset,1),offsetMs:p.t-edge.at,receiptOffsetMeters:n(r.progress-edge.progress,1),
            sensorLagMs:r.at-p.t,accuracyMeters:accuracy,withinGpsAccuracy:Math.abs(offset)<=accuracy});
    }
    return boundaries;
}
// Keep the button timestamp and GPS fix distinct. Show a short lookback for
// response-time sensitivity, never move a label to the most convenient fix.
function inspectMark(rows,mark){
    const current=rows[mark.seq];
    if(mark.seq==null||!current?.valid)return null;
    const history=[];
    for(let i=mark.seq;i>=0;i--){
        const r=rows[i];
        if(!r.valid||mark.at-r.at>3000||mark.at<r.at||r.accuracy>15||
           (i!==mark.seq&&!continuous(r,rows[i+1])))break;
        history.push(r);
    }
    const scores=history.filter(r=>r.live?.evidence===true&&finite(r.live.risk)).map(r=>r.live.risk);
    const span=history.length>1?current.at-history.at(-1).at:0;
    const meters=span&&finite(current.progress)&&finite(history.at(-1).progress)?
        n(current.progress-history.at(-1).progress,1):null;
    return {samples:history.length,known:scores.length,spanMs:span,meters,
        firstSeq:history.at(-1)?.seq??null,
        minRisk:scores.length?Math.min(...scores):null,maxRisk:scores.length?Math.max(...scores):null,
        crossesThreshold:scores.length<2?null:scores.some(above)&&scores.some(v=>!above(v))};
}
module.exports={compareEvidence,edges,inspectMark};
