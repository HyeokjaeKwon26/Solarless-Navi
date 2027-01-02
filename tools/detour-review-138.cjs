// node tools/solar-opportunities-137.cjs --detours
// Optional local aggregate: node tools/detour-review-138.cjs <validation-folder>
// Fixed candidate pool, no routing API and no coordinates in the output.
'use strict';
const assert=require('node:assert/strict');
const D=require('../js/detour-policy'),J=require('../js/journey-upgrades'),L=require('../js/live-alternatives');
const oldCap=t=>Math.min(Math.floor(t*.35+.0001),900,Math.max(300,Math.round(.15*t)));
const oldMin=t=>Math.max(120,Math.ceil(.1*t));
const stats={};
let cases=0;
function observe(all,t,stress){
    cases++;
    const base=all[0],cap=D.recommend('auto',t);
    // Independent oracle uses normalized exposure seconds. It deliberately
    // isolates budget and near-best selection, not the complete app ranking.
    const shifted=new Map();
    function calc(p){
        if(!shifted.has(p))shifted.set(p,[-1,1].map(x=>stress(p.o,x)));
        return shifted.get(p);
    }
    for(const [key,mode,min] of [['glare','glareFree',5],['direct','shade',10]]){
        const s=stats[key]??={available:0,default:0,manualOnly:0,changed:0,oldExtra:0,newExtra:0,
            matchedOld:0,matchedOldBenefit:0,bestInside:0,oldBenefit:0,newBenefit:0,insideBenefit:0};
        const strong=(p,b)=>b[key]-p[key]>=Math.max(min,.2*b[key]);
        const paths=all.filter(p=>p.o.time-t<=oldCap(t)+.001&&strong(p,base)&&calc(p).every((q,i)=>strong(q,calc(base)[i])))
            .map(p=>({durationSec:p.o.time,gain:base[key]-p[key],tradeoff:{
                glareBurdenSaved:base[key]-p[key],continuousGlareSecondsSaved:0,sunlitTimeReductionSec:base[key]-p[key]}}))
            .sort((a,b)=>b.gain-a.gain);
        const top=paths[0];
        if(!top)continue;
        s.available++;s.oldExtra+=top.durationSec-t;s.oldBenefit+=top.gain;
        const within=paths.filter(p=>p.durationSec-t<=cap+.001);
        if(!within.length){s.manualOnly++;continue;}
        const best=within[0],pick=J.nearBest(within,mode);
        assert(pick.gain>=.9*best.gain&&pick.durationSec<=best.durationSec);
        s.default++;s.changed+=Number(pick!==best);s.bestInside+=best.durationSec-t;
        s.newExtra+=pick.durationSec-t;s.newBenefit+=pick.gain;s.insideBenefit+=best.gain;
        s.matchedOld+=top.durationSec-t;s.matchedOldBenefit+=top.gain;
    }
}
function report(){
    assert.equal(cases,2184);
    console.log('Detour sensitivity',JSON.stringify({cases,stats},(_,v)=>typeof v==='number'?+v.toFixed(2):v));
}
function replay(dir){
    const fs=require('node:fs'),path=require('node:path'),{decode}=require('./analyze-validation.cjs');
    const seen=new Set(),starts=[],checks=[],skips={},reasons={};
    let detailed=0,chosenOutside=0,offers=0,otherOutside=0,candidates=0;
    const timingOnly=[];
    for(const name of fs.readdirSync(dir,{recursive:true}).filter(n=>/^SolarLess-Validation-\d+\.zip$/i.test(path.basename(n)))){
        const buf=fs.readFileSync(path.join(dir,name));if(!buf.length)continue;
        const {session:s}=decode(buf);if(seen.has(s.started))continue;seen.add(s.started);
        const log=s.guidance?.events||[];
        const departure=log.find(e=>e.kind==='candidates'&&e.request==='departure');
        const sec=r=>r.passageSec??r.personalizedSec??r.etaSec;
        const rows=departure?.rows?.filter(r=>!r.raw&&sec(r)>0)||[];
        if(rows.length){
            const t=Math.min(...rows.map(sec)),limit=D.recommend('auto',t);
            starts.push([oldCap(t),limit]);candidates+=rows.length;
            for(const r of rows)if(sec(r)>t+limit){
                if(r.chosen)chosenOutside++;else otherOutside++;
            }
        }
        for(const e of log){
            if(e.kind==='offer-search'&&e.remainingSec>0){
                const q=e.trigger==='queue',t=e.remainingSec;
                checks.push([q?Math.min(oldMin(t),Math.max(90,Math.ceil(t*.15))):oldMin(t),L.minimumSaving(t,q)]);
            }
            if(e.kind==='offer-skipped')skips[e.reason]=(skips[e.reason]||0)+1;
            if(e.kind==='candidates'&&e.stage==='live-offer'){
                detailed++;offers+=Number(!!e.suggested);
                const a=e.rows.find(r=>r.reason==='current');
                for(const r of e.rows){
                    reasons[r.reason]=(reasons[r.reason]||0)+1;
                    if(!a||r.reason!=='insufficient-gain')continue;
                    const t=sec(a),gain=t-sec(r),robust=a.lowSec-r.highSec;
                    const required=L.minimumSaving(t,e.congested);
                    if(gain>=required&&robust>=60)timingOnly.push({gain,robust,required});
                }
            }
        }
    }
    const summarize=pairs=>({n:pairs.length,means:[0,1].map(i=>+(pairs.reduce((a,p)=>a+p[i],0)/pairs.length).toFixed(1)),
        lower:pairs.filter(([a,b])=>b<a).length});
    console.log(JSON.stringify({sessions:seen.size,starts:summarize(starts),candidates,chosenOutside,otherOutside,
        checks:summarize(checks),detailed,offers,skips,reasons,timingOnly}));
}
if(require.main===module)replay(process.argv[2]||'.codex-attachments');
module.exports={observe,report};
