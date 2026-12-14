// Local comparison on an identical chronology. Emits counts, no coordinates or times.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),cp=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const {replay}=require('./replay-glare-motion.cjs');
const baseline='bb64476292ee78f81d0fc284af8cbcc8585d4273';
function previous(){
    const context=vm.createContext({});
    for(const file of ['solar-physics','route-presentation','glare-motion']){
        const source=cp.execFileSync('git',['show',baseline+':www/js/'+file+'.js'],{encoding:'utf8'});
        vm.runInContext(source,context,{filename:file,timeout:2000});
    }
    return context.GlareMotion;
}
function score(rows,output){
    let strong=0,visual=0,runs=0,last=null,arc=0,hold=0;
    const labels={positive:0,positiveShown:0,negative:0,negativeShown:0,unscored:0};
    for(const [i,row] of rows.entries()){
        const state=output[i];
        if(!state){
            last=null;
            if(typeof row.glare==='boolean')labels.unscored++;
            continue;
        }
        const visible=state.warningRisk>.45||!!state.cue||state.uncertain;
        if(state.warningRisk>.45)strong++;
        if(state.cue)visual++;
        if(state.motion?.arc&&state.cue?.startsWith('turn-'))arc++;
        if(state.motion?.holdMs>0)hold++;
        if(visible&&(!last||row.at-last.at>2500||row.route!==last.route))runs++;
        last=visible?row:null;
        if(typeof row.glare==='boolean'){
            const label=row.glare?'positive':'negative';
            labels[label]++;
            if(visible)labels[label+'Shown']++;
        }
    }
    return {strong,visual,runs,arc,hold,labels};
}
function compare(trip,prior){
    const {rows,session}=trip;
    const before=replay(rows,prior),after=replay(rows);
    const classify=r=>!r?'unavailable':r.warningRisk>.45?'strong':r.cue||(r.uncertain?'uncertain':'none');
    const marks=(session.marks||[]).map(m=>{
        if(m.reason!=='linked'||!Number.isInteger(m.seq))return {linked:false};
        return {linked:true,previous:classify(before[m.seq]),current:classify(after[m.seq])};
    });
    const paired=rows.filter(r=>r.valid&&Number.isFinite(r.live?.trialRisk)&&Number.isFinite(r.live?.previousRisk));
    const changed=paired.filter(r=>(r.live.trialRisk>.45)!==(r.live.previousRisk>.45));
    return {samples:rows.length,usable:after.filter(Boolean).length,previous:score(rows,before),current:score(rows,after),marks,
        droppedStrong:before.filter((r,i)=>r?.warningRisk>.45&&!(after[i]?.warningRisk>.45)).length,
        pairedTerrain:paired.length,terrainThresholdChanges:changed.length,
        sources:rows.reduce((counts,r)=>{
            const source=r.live?.groundSource;
            if(r.valid&&typeof source==='string'&&/^[a-z0-9_-]{1,24}$/i.test(source))counts[source]=(counts[source]||0)+1;
            return counts;
        },Object.create(null))};
}
module.exports={score,compare,previous};
if(require.main===module){
    const args=process.argv.slice(2),dir=args.find(s=>s.startsWith('--elevation='))?.slice(12);
    const files=args.filter(s=>!s.startsWith('--elevation='));
    if(!files.length)throw Error('Pass one or more validation ZIPs');
    const prior=previous();
    const trips=files.map(file=>{
        if(fs.statSync(file).size>9*1024*1024)throw Error('Archive too large');
        const trip=decode(fs.readFileSync(file));
        return {...compare(trip,prior),grade:dir?require('./compare-road-grade.cjs').grade(trip,dir):undefined};
    });
    console.log(JSON.stringify({from:'1.3.77',to:require('../app-release.json').versionName,trips,
        note:'Replay uses saved positions and light. Future maneuver previews, alert settings and UI timing are not reconstructed. Unmarked fixes are unlabeled.'},null,2));
}
