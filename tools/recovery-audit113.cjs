'use strict';
// Run from the project root. Input archives stay local. No positions, times,
// road names, prompts, identifiers or file names are included in the summary.
const fs=require('node:fs'),vm=require('node:vm'),{execFileSync}=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const base='8fb5cbb8321092660f869279109630e2861eb734'; // app-v1.3.112
const source=(name,old)=>old?execFileSync('git',['show',base+':js/'+name+'.js'],{encoding:'utf8'}):fs.readFileSync('js/'+name+'.js','utf8');
const modules=(names,old=false)=>{
    const c=vm.createContext({Date,AbortController,AbortSignal,setTimeout,clearTimeout,console,URL,navigator:{onLine:true}});
    c.window=c.self=c;
    for(const n of names)vm.runInContext(source(n,old),c,{filename:n+'.js'});
    return c;
};
const line=Array.from({length:11},(_,i)=>[-71.1+i*.001,42.35]);
const geometry={type:'LineString',coordinates:line};
const route={device:true,duration:150,distance:823,geometry,legs:[{steps:[{name:'Test Road',distance:823,duration:150,intersections:[],maneuver:{type:'depart',location:line[0]},geometry}]}]};
async function recovery(old=false,delay=1200,customize=()=>{}){
    const c=modules(['nrel-spa','solar-physics','suncalc','road-network','public-traffic','shadow-router'],old);
    c.RoadPack={canPlanDevice:()=>true,devicePlan:async()=>({routes:[route],waypoints:[{location:line[0]},{location:line.at(-1)}]})};
    let feeds=0,received=false,first,late=0;
    c.fetch=async url=>{
        if(!url.includes('massdot'))throw Error('Unexpected fetch');
        feeds++;
        await (typeof delay==='number'?new Promise(r=>setTimeout(r,delay)):delay);
        received=true;
        return {ok:false,status:503};
    };
    const opt={recovery:true,startHeading:90,deviceFirst:true,viaRequestBudget:0,preferredRouteRole:'fastest',disableWeatherRefinement:true,disableLiveSceneFallback:true,
        moving:{check:()=>({allowed:true,risk:0})},onTrafficRefresh:()=>{late++;},onProgress:()=>{first??=performance.now();}};
    customize(c,opt);
    const start=performance.now();
    const answer=await c.ShadowRouter.fetchAndAnalyzeRoutes({lat:42.35,lng:-71.1},{lat:42.35,lng:-71.09},new Date('2026-12-18T20:00:00Z'),false,opt);
    return {ms:Math.round((first??performance.now())-start),feeds,received,verified:!!answer.routes?.fastest?.raw?.device,callbacks:()=>late};
}
function review(files,old){
    const {RoutePresentation:P}=modules(['route-presentation'],old);
    const stats={drives:0,empty:0,rows:0,valid:0,withRisk:0,labels:0,scorable:0,hits:0,misses:0,falseAlerts:0,trueNegative:0,shadeLabels:0,strongPrior10s:0,unverified:0,excludedStrong:0,unknownForecastStrong:0};
    const seen=new Set();
    for(const file of files){
        const bytes=fs.readFileSync(file);
        if(!bytes.length){stats.empty++;continue;}
        const {session,rows}=decode(bytes);
        if(seen.has(session.started))continue;
        seen.add(session.started);stats.drives++;
        let previousStrong=-Infinity;
        for(const r of rows){
            stats.rows++;
            const label=typeof r.glare==='boolean';
            if(label)stats.labels++;
            if(typeof r.shade==='boolean')stats.shadeLabels++;
            if(!r.valid)continue;
            stats.valid++;
            const s=r.live;
            if(!Number.isFinite(s?.risk))continue;
            stats.withRisk++;
            const known=s.weather==='OPEN_METEO_FORECAST';
            const result=P.assessment({glareRisk:s.risk,occlusionRatio:s.occlusion,shadeFresh:s.shadeFresh,shadeBoundary:s.boundary,
                peripheralGlare:s.peripheralGlare,irradiance:{model:s.weather,weather:{volatile:s.volatile}}});
            const alert=result.warningRisk>.45;
            if(s.risk>.45&&!alert)stats.excludedStrong++;
            if(!known&&alert)stats.unknownForecastStrong++;
            if(!known||s.evidence!==true||s.shadeFresh===false||s.volatile){stats.unverified++;continue;}
            if(alert)previousStrong=r.at;
            if(!label)continue;
            if(r.glare&&r.at>=previousStrong&&r.at-previousStrong<=10000)stats.strongPrior10s++;
            stats.scorable++;
            stats[r.glare?(alert?'hits':'misses'):(alert?'falseAlerts':'trueNegative')]++;
        }
    }
    return stats;
}
async function main(){
    const files=process.argv.slice(2);
    for(const old of [true,false]){
        const results=[];
        for(let i=0;i<3;i++)results.push(await recovery(old));
        console.log(old?base:'working',JSON.stringify({results,...(files.length?{field:review(files,old)}:{})}));
    }
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={recovery,route,line,review};
