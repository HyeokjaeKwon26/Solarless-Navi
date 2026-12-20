// Washington DC motor graph, © OpenStreetMap contributors. Independent of
// the private drives. Both engines receive exactly the same mid-edge fixes.
'use strict';
const assert=require('node:assert/strict');
const {sample,verify,roadElements,source108,load108}=require('./device-conditions.cjs');
const G=require('../js/road-network'),D=require('../js/device-routing');
const P=require('../js/journey-preparation'),{limit}=require('../js/detour-policy');
const ref='app-v1.3.109',load=load108(source108(ref));
const pack={version:1,savedAt:Date.now(),bounds:[38.89,-77.0516,38.9057,-77.0123],elements:roadElements()};
const old=load('device-routing'),prior=load('road-network').build(pack,Date.now(),{device:true});
const g=G.build({...pack,elements:P.compactCorridor(pack.elements)},Date.now(),{device:true});
assert.deepEqual(g.edges,prior.edges);
const queries=sample(G,pack,2000),paths=[],ids=new Map();
const result={ref,pairs:queries.length,before:0,after:0,gains:0,losses:0,reasons:{}};
for(const {a,b,heading} of queries){
    const opts={mode:'fastest',recovery:true,heading,detour:'auto'};
    const original=old.plan(prior,a,b,opts),updated=D.plan(g,a,b,opts);
    if(original)result.before++;
    if(updated){
        result.after++;
        verify(G,g,updated,a,b,limit,paths,ids,true);
        if(!original){
            result.gains++;
            const reason=updated.corridorRetry?.reason||'direct';
            result.reasons[reason]=(result.reasons[reason]||0)+1;
        }
    }else if(original)result.losses++;
}
console.log(JSON.stringify(result));
assert.equal(result.losses,0);
assert(result.gains>0);
