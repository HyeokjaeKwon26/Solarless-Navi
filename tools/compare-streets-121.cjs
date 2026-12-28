#!/usr/bin/env node
/* Existing public OSM fixtures only. No archived user journeys or network.
 * See tests/fixtures/device-coverage-116.md for the source and ODbL notice. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {previous,modules,samples,pairs,create,inspectRoute,digest}=require('./device-coverage-116.cjs');
const js=path.resolve(__dirname,'../js');
const context={};
vm.runInNewContext(fs.readFileSync(path.join(js,'nrel-spa.js'),'utf8'),context);
globalThis.NrelSpaCore=context.NrelSpaCore;
const browser={};
browser.window=browser;
vm.runInNewContext(fs.readFileSync(path.join(js,'shadow-router.js'),'utf8'),browser);
const similar=browser.ShadowRouter.areRoutesGeometricallySimilar;
const frozen=previous();
const old=previous('app-v1.3.120',['device-endpoints','moving-recovery']);
const live=modules(js);
const {dc,dcPad,bos,bosPad}=samples();
const options={mode:'glareFree',dateMs:Date.UTC(2026,1,16,13,30),weight:75,
    detour:'auto',streetSearch:true,expandedSearch:true,endpointAccess:true};
function compare(name,area,padded,seed,expected){
    const rows=pairs(frozen,area,200,seed,new Set());
    assert.equal(digest(JSON.stringify(rows.map(x=>x.key))),expected);
    const contexts=[old,live].map(engine=>create(engine,padded,false));
    const counts=contexts.map(()=>({plans:0,routes:0,distinct:0,withChoice:0,withLocalChoice:0,ms:[]}));
    let gained=0,lost=0;
    for(const [i,pair] of rows.entries()){
        const results=[];
        for(const k of i%2?[1,0]:[0,1]){
            const ctx=contexts[k],n=counts[k];
            const start=performance.now();
            const plan=ctx.device.plan(ctx.g,pair.a,pair.b,{...options,heading:pair.heading,solarDeadline:Date.now()+585});
            n.ms.push(performance.now()-start);
            if(!plan)continue;
            const routes=plan.routes,base=routes[0],reference=plan.corridorRetry?.referenceSec??base.duration;
            const cap=plan.corridorRetry?.limitSec??ctx.policy.limit('auto',reference);
            assert(routes.length<=5);
            const unique=[],baseIds=new Set();
            let localChoice=false;
            for(const route of routes){
                assert(route.duration>=base.duration-.001&&route.duration<=reference+cap+.001);
                let localMeters=0;
                inspectRoute(ctx,pair,route,(edge,meters)=>{
                    if(route===base)baseIds.add(edge.id);
                    else if(!baseIds.has(edge.id)&&['residential','unclassified'].includes(edge.highway))localMeters+=meters;
                });
                if(unique.some(r=>similar(r,route)))continue;
                unique.push(route);
                if(localMeters>=80)localChoice=true;
            }
            results[k]={base,choice:unique.length>1};
            n.plans++;n.routes+=routes.length;n.distinct+=unique.length;
            n.withChoice+=Number(unique.length>1);n.withLocalChoice+=Number(localChoice);
        }
        assert.deepEqual(results[0]?.base,results[1]?.base,name+' #'+(i+1));
        if(results[1]?.choice&&!results[0]?.choice)gained++;
        if(results[0]?.choice&&!results[1]?.choice)lost++;
    }
    for(const n of counts){
        n.ms.sort((a,b)=>a-b);
        n.p50ms=+n.ms[99].toFixed(2);
        n.p95ms=+n.ms[189].toFixed(2);
        delete n.ms;
    }
    console.log(JSON.stringify({name,pairs:rows.length,old:counts[0],current:counts[1],gained,lost}));
}
compare('dc',dc,dcPad,1138,'f789b8d98677da133a60ef56411d34a87512cbdfd481975f5143a2fa56a6f220');
compare('boston',bos,bosPad,611602,'8cfe5f4ba63d77cecf163ba979408efea4cc3b767c09e702446d4ca0a34e4057');
