#!/usr/bin/env node
// Paired, offline app searches. Uses the 1,400 public directed ODs frozen in
// device-coverage-116. OSM © OpenStreetMap contributors. See tests/fixtures.
// Run with Node 24, Git history for app-v1.3.115 and app-v1.3.122.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {previous,modules,samples,pairs,create,inspectRoute,digest}=require('./device-coverage-116.cjs');
const {initSpa,sites}=require('./device-conditions.cjs');
const S=require('../js/sun-paths'),P=require('../js/solar-physics');
const js=path.resolve(__dirname,'../js');
initSpa();
const browser={};browser.window=browser;
vm.runInNewContext(fs.readFileSync(path.join(js,'shadow-router.js'),'utf8'),browser);
const similar=browser.ShadowRouter.areRoutesGeometricallySimilar;
// --v136 compares identical origin/destination pairs and resident scenes.
const frozen=previous(),old=previous(process.argv.includes('--v136')?'app-v1.3.136':'app-v1.3.122',['device-endpoints','moving-recovery']),live=modules(js);
const {dc,dcPad,bos,bosPad}=samples(),used=new Set();
const sets=[
    ['dc',dcPad,pairs(frozen,dc,200,1138,used),'f789b8d98677da133a60ef56411d34a87512cbdfd481975f5143a2fa56a6f220'],
    ['dc-holdout',dcPad,pairs(frozen,dc,1000,773991,used),'a5c39b8e8b5b7d74ace8d5315da4997602c694bf93a80fe67714d5b8b40a214f'],
    ['boston',bosPad,pairs(frozen,bos,200,611602,new Set()),'8cfe5f4ba63d77cecf163ba979408efea4cc3b767c09e702446d4ca0a34e4057']
];
const dateMs=Date.UTC(2026,1,16,13,30),pack=S.createAtlas();
for(const b of sites())pack.building(b);
const atlas=pack.finish();
const options={dateMs,weight:75,detour:'auto',streetSearch:true,expandedSearch:true,endpointAccess:true};
const rounds=['glareFree','shade'];
// Independent sampling clock (1 s vs planner's 15 s) and at most 35 m
// between probes. Use the same clear-sky physics and available DC roofs.
// The minimum over returned certified candidates is an opportunity, not
// a measured exposure, a recommendation or proof of global optimality.
function sampler(area,solarScene){
    const [s,w,n,e]=area.bounds,sky=new Map();
    const scene=solarScene&&S.sceneProbe(solarScene,area.bounds,new Date(dateMs).getUTCMonth());
    return (coordinate,heading,elapsed,mode)=>{
        const bin=Math.floor(elapsed);
        if(!sky.has(bin)){
            const at=new Date(dateMs+1000*bin);
            const sun=P.spaPosition(at,(s+n)/2,(w+e)/2);
            assert(Number.isFinite(sun.altitude)&&sun.altitude>0);
            sky.set(bin,{sun,light:P.birdClearSky(sun,at,{})});
        }
        const {sun,light}=sky.get(bin),shade=scene?.shade(coordinate,sun,1.5)||0;
        return mode==='glareFree'?P.drivingGlare(heading,sun,light,shade).glareRisk:
            Math.min(1,light.dni/600)*(1-shade);
    };
}
function counts(){
    return {plans:0,routes:0,distinct:0,withChoice:0,withLocalChoice:0,minExposure:0,ms:[]};
}
function compare(name,area,rows,expected){
    assert.equal(digest(JSON.stringify(rows.map(x=>x.key))),expected);
    const contexts=[old,live].map(engine=>create(engine,area,false));
    const solarScene=name==='boston'?undefined:atlas;
    const measure=sampler(area,solarScene);
    for(const mode of rounds){
        const totals=contexts.map(counts);
        let gained=0,lost=0,exposureLower=0,exposureHigher=0;
        for(const [i,pair] of rows.entries()){
            const results=[];
            for(const k of i%2?[1,0]:[0,1]){
                const ctx=contexts[k],n=totals[k];
                const start=performance.now();
                const plan=ctx.device.plan(ctx.g,pair.a,pair.b,
                    {...options,mode,solarScene,heading:pair.heading,solarDeadline:Date.now()+585});
                n.ms.push(performance.now()-start);
                if(!plan)continue;
                const routes=plan.routes,base=routes[0],reference=plan.corridorRetry?.referenceSec??base.duration;
                const cap=plan.corridorRetry?.limitSec??ctx.policy.limit('auto',reference);
                assert(routes.length<=5);
                const unique=[],baseIds=new Set();
                let localChoice=false,best=Infinity;
                for(const route of routes){
                    assert(route.duration>=base.duration-.001&&route.duration<=reference+cap+.001);
                    let localMeters=0,elapsed=0,exposure=0,previous=null,idx=0;
                    const line=route.geometry.coordinates;
                    inspectRoute(ctx,pair,route,(edge,meters)=>{
                        if(route===base)baseIds.add(edge.id);
                        else if(!baseIds.has(edge.id)&&['residential','unclassified'].includes(edge.highway))localMeters+=meters;
                        if(previous&&Math.abs((previous.heading-edge.heading+540)%360-180)>40)elapsed+=3;
                        const a=line[idx++],b=line[idx],dt=edge.seconds*meters/edge.length,parts=Math.ceil(meters/35);
                        if(!edge.tunnel)for(let k=0;k<parts;k++){
                            const f=(k+.5)/parts,point=[a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])];
                            exposure+=dt/parts*measure(point,edge.heading,elapsed+f*dt,mode);
                        }
                        elapsed+=dt;previous=edge;
                    });
                    assert(Math.abs(elapsed-route.duration)<.01);
                    best=Math.min(best,exposure);
                    if(unique.some(r=>similar(r,route)))continue;
                    unique.push(route);
                    if(localMeters>=80)localChoice=true;
                }
                results[k]={base,best,choice:unique.length>1};
                n.minExposure+=best;
                n.plans++;n.routes+=routes.length;n.distinct+=unique.length;
                n.withChoice+=Number(unique.length>1);n.withLocalChoice+=Number(localChoice);
            }
            assert.deepEqual(results[0]?.base,results[1]?.base,name+' #'+(i+1));
            if(results[1]?.choice&&!results[0]?.choice)gained++;
            if(results[0]?.choice&&!results[1]?.choice)lost++;
            if(results[0]){
                if(results[1].best<results[0].best-1e-6)exposureLower++;
                if(results[1].best>results[0].best+1e-6)exposureHigher++;
            }
        }
        for(const n of totals){
            n.ms.sort((a,b)=>a-b);
            n.p50ms=+n.ms[Math.ceil(rows.length*.5)-1].toFixed(2);
            n.p95ms=+n.ms[Math.ceil(rows.length*.95)-1].toFixed(2);
            n.totalMs=Math.round(n.ms.reduce((a,b)=>a+b));
            n.minExposure=+n.minExposure.toFixed(2);
            delete n.ms;
        }
        console.log(JSON.stringify({name,pairs:rows.length,mode,old:totals[0],current:totals[1],gained,lost,exposureLower,exposureHigher}));
    }
}
for(const set of sets)compare(...set);
