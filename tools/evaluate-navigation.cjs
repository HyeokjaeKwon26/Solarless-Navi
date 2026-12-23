// Offline, read-only. Ordinals refer to distinct trips in chronological order.
// No links, positions, calendar times, street names or IDs leave the replay.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {decode}=require('./analyze-validation.cjs');
const P=require('./compare-passage.cjs'),H=require('./replay-glare-motion.cjs');
global.ShadeExposure=require('../js/shade-exposure');
const reference='0c42a6f2a17e74ded3e0ccdbdb499a9545978f6b';
function cohort(t,personal=false){
    const events=t.session.guidance?.events||[];
    const deviations=events.filter(e=>e.kind==='reroute-start'&&e.reason==='off-route').length;
    const stop=personal||events.some(e=>e.kind==='temporary-stop'&&e.held);
    return {stop,deviations,group:stop?'personal':deviations>2?'repeated-reroute':'other'};
}
function previousMotion(){
    const mod={exports:{}};
    require('node:vm').runInNewContext(require('node:child_process').execFileSync(
        'git',['show',reference+':js/glare-motion.js'],{cwd:__dirname,encoding:'utf8'}),
        {module:mod,SolarPhysics:global.SolarPhysics,RoutePresentation:global.RoutePresentation,ShadeExposure:global.ShadeExposure});
    return mod.exports;
}
function light(t,previous){
    const {rows,session:s}=t;
    const a=H.replay(rows,undefined,s.vehicle),marks=[];
    const before=previous?H.replay(rows,previous,s.vehicle):[];
    for(const [i,p] of rows.entries()){
        if(p.glare!==true)continue;
        const pressed=s.marks?.find(m=>m.seq===i)?.at??p.at;
        const signal=a[i]?.warningRisk>.45?'warning':a[i]?.cue||'none';
        // Only consecutive observations on this revision, never look past the tag.
        let first=i;
        for(let k=i;k>0&&signal!=='none';k--){
            const prev=rows[k-1];
            if(prev.route!==p.route||rows[k].resumed||rows[k].at-prev.at>2500||pressed-prev.at>10000||
                (a[k-1]?.warningRisk>.45?'warning':a[k-1]?.cue)!==signal)break;
            first=k-1;
        }
        marks.push({eligible:p.live?.evidence===true,prior:before[i]?.warningRisk>.45?'warning':before[i]?.cue||'none',signal,display:p.display?.kind??null,voiceRequested:!!p.glareRequest,
            beforePressMs:signal==='none'?null:pressed-rows[first].at,partial:!p.motion?.input});
    }
    return {marks,strong:a.filter(v=>v?.warningRisk>.45).length,cues:a.filter(v=>v?.cue).length,
        realDisplays:rows.filter(p=>p.display).length,replayInputs:rows.filter(p=>p.motion?.input).length};
}
function evaluate(trips,{personal=[],negative=[]}={}){
    const old=P.baseline(reference),previous=previousMotion(),timed=[],lights=[],negativeSet=[];
    for(const [i,t] of trips.entries()){
        const info=cohort(t,personal.includes(i+1)),l=light(t,previous);
        if(negative.includes(i+1)){
            if(l.marks.length)throw Error('Conflicting labels');
            negativeSet.push(l);
        }
        lights.push(l);
        const pair=P.replay(t,old);
        if(pair)timed.push({...info,...pair,ordinal:i+1,
            partial:t.routes.some(r=>r.truncated||!r.clockContext)||t.rows.some(p=>p.eta?.paceEligible&&!p.eta.inputs)});
    }
    const both=pairs=>({before:P.stats(pairs.map(p=>p.before)),after:P.stats(pairs.map(p=>p.after))});
    function summarize(list){
        return {departure:both(list.map(t=>t.departure)),live:both(list.flatMap(t=>t.live)),
            signal:both(list.flatMap(t=>t.signals)),liveTrips:list.filter(t=>t.live.length).length};
    }
    return {reference,drives:trips.length,all:summarize(timed),withoutPersonal:summarize(timed.filter(t=>!t.stop)),
        other:summarize(timed.filter(t=>t.group==='other')),byTrip:timed.map(({signals,departure,live,...rest})=>
            ({...rest,departure:both([departure]),live:both(live)})),marks:lights.flatMap(l=>l.marks),
        negativeTrips:negativeSet.length,negativeStrongSamples:negativeSet.reduce((s,l)=>s+l.strong,0),
        negativeCueSamples:negativeSet.reduce((s,l)=>s+l.cues,0),
        motionInputs:lights.reduce((s,l)=>s+l.replayInputs,0),displayRecords:lights.reduce((s,l)=>s+l.realDisplays,0)};
}
if(require.main===module){
    const args=process.argv.slice(2),trips=[],seen=new Set();
    for(const dir of args.filter(k=>!k.startsWith('--'))){
        for(const name of fs.readdirSync(dir,{recursive:true})){
            if(!/^SolarLess-Validation-\d+\.zip$/i.test(path.basename(name)))continue;
            const buf=fs.readFileSync(path.join(dir,name));if(!buf.length)continue;
            const t=decode(buf);if(seen.has(t.session.started))continue;
            trips.push(t);seen.add(t.session.started);
        }
    }
    if(!trips.length)throw Error('Provide a directory of local exports');
    const ordinals=key=>(args.find(v=>v.startsWith('--'+key+'='))?.split('=')[1]||'').split(',').filter(Boolean).map(Number);
    const report=evaluate(trips.sort((a,b)=>a.session.started-b.session.started),{personal:ordinals('personal'),negative:ordinals('negative')});
    console.log(JSON.stringify(report,null,2));
    if(args.includes('--gate')){
        const live=report.all.live, moving=report.withoutPersonal.live;
        if(report.marks.some(m=>m.prior==='warning'?m.signal!=='warning':m.prior!=='none'&&m.signal==='none')||
            report.all.signal.after?.mae>report.all.signal.before?.mae||
            !live.before||!moving.before||live.after.mae>live.before.mae||moving.after.mae>moving.before.mae||
            report.all.departure.after.mae>report.all.departure.before.mae||report.negativeStrongSamples||report.negativeCueSamples||
            report.byTrip.some(t=>!t.stop&&t.live.after?.mae>t.live.before?.mae))process.exitCode=1;
    }
}
module.exports={cohort,light,evaluate};