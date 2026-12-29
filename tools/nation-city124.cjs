#!/usr/bin/env node
// Run at the 1.3.124 checkout with app-v1.3.115 and app-v1.3.123 fetched.
// Generate each cohort once, under 1.3.115 as in device-coverage-116.cjs.
// Then compare two tagged planners with identical options and road crops.
'use strict';
const assert=require('node:assert/strict');
const {previous,samples,pairs,create,digest}=require('./device-coverage-116.cjs');
const version=tag=>previous(tag,['device-endpoints','moving-recovery']);
const base=previous(),before=version('app-v1.3.123'),after=version('app-v1.3.124');
const {dc,dcPad,bos,bosPad}=samples(),used=new Set();
const cohorts=[
    ['dc',pairs(base,dc,200,1138,used),dc,dcPad],
    ['dc-holdout',pairs(base,dc,1000,773991,used),dc,dcPad],
    ['boston',pairs(base,bos,200,611602,new Set()),bos,bosPad]
];
const unique=new Set(cohorts.flatMap(([,rows])=>rows.map(p=>JSON.stringify([p.a,p.b]))));
assert.equal(unique.size,1400);
const rows=[];
function run(engine,area,queries){
    const {g,device}=create(engine,area,false);
    return queries.map(({a,b,heading})=>{
        const result=device.plan(g,a,b,{mode:'fastest',dateMs:Date.UTC(2026,1,16,5),detour:'auto',
            streetSearch:false,expandedSearch:true,endpointAccess:true,heading});
        // The elapsed time of computing a lower bound changes between runs.
        if(!result)return null;
        const stable={...result,search:{...result.search,boundMs:undefined}};
        return digest(JSON.stringify(stable));
    });
}
for(const [group,queries,small,large] of cohorts){
    for(const [range,area] of [['base',small],['expanded',large]]){
        const a=run(before,area,queries),b=run(after,area,queries);
        const row={group,range,count:queries.length,keys:digest(JSON.stringify(queries.map(p=>p.key))),
            before:a.filter(Boolean).length,after:b.filter(Boolean).length,
            changed:b.filter((v,i)=>v!==a[i]).length};
        rows.push(row);assert.deepEqual(row.changed,0,group+'/'+range);
    }
}
console.log(JSON.stringify(rows,null,2));
