// Paired warm latency, one thread and balanced arm order. No I/O, loading
// geometry, phone timeout, service calls, rendering or cold-start in the timer.
'use strict';
const assert=require('node:assert/strict');
const {initSpa,times,source108,load108,sites,roadElements,sample}=require('./device-conditions.cjs');
const baseline=source108(),load=load108(baseline);
initSpa(baseline['nrel-spa']);
const G=load('road-network'),A=load('device-routing');
const B=require('../js/device-routing'),H=require('../js/road-network');
const pack={version:1,savedAt:Date.now(),bounds:[38.89,-77.0516,38.9057,-77.0123],elements:roadElements()};
const old=G.build(pack,Date.now(),{device:true}),current=H.build(pack,Date.now(),{device:true});
const solarScene={buildings:sites(),terrain:[],trees:[]};
const timesMs=[[],[],[]],orders=[[0,1,2],[1,2,0],[2,0,1],[0,2,1],[1,0,2],[2,1,0]];
const ods=sample(G,pack,400).filter(({a,b,heading})=>A.plan(old,a,b,{mode:'fastest',heading}));
assert.equal(ods.length,125);
for(const id of [1,15,22]){
    for(const {a,b,heading} of ods){
        for(const mode of ['shade','glareFree']){
            const options={heading,mode,dateMs:times[id],detour:'auto'};
            const withScene={...options,solarScene};
            const clocks=[()=>A.plan(old,a,b,options),()=>B.plan(current,a,b,options),()=>B.plan(current,a,b,withScene)];
            const results=[];
            for(const i of orders[timesMs[0].length%6]){
                const start=performance.now();
                const plan=clocks[i]();
                timesMs[i].push(performance.now()-start);
                results[i]=plan.routes[0];
            }
            assert.deepEqual(results[0].geometry,results[1].geometry);
            assert.deepEqual(results[0].geometry,results[2].geometry);
        }
    }
}
const describe=ms=>{
    ms.sort((a,b)=>a-b);
    const at=p=>Math.round(ms[Math.floor(ms.length*p)]*100)/100;
    return {n:ms.length,p50:at(.5),p95:at(.95),p99:at(.99)};
};
console.log(JSON.stringify({unit:'ms',workers:1,baseline:describe(timesMs[0]),candidateNoScene:describe(timesMs[1]),
    candidateScene:describe(timesMs[2])}));
