#!/usr/bin/env node
'use strict';
// Isolate the production AutoRoads.windowAt footprint from routing changes.
// Pass --against121 to isolate the 1.3.122 change to selected bends.
// Same frozen DC OD sequence as device-route-gate.cjs. Only the subset with a
// legacy reference polyline can simulate preparing a corridor. For the stress
// case, start on the aligned edge closest to 400 m BEHIND that polyline. This
// is sensitivity to an earlier departure, not a drive or a phone success rate.
// Both sides use the current graph/solver and exactly the same clipped OSM
// snapshot. Sizes are uncompressed pack JSON excluding digest/index, not wire
// bytes. The static fixture excludes the optional site and service additions.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {execFileSync}=require('node:child_process'),{gunzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const A=require('../js/auto-roads'),G=require('../js/road-network'),P=require('../js/journey-preparation');
const D=require('../js/device-routing');
const previous=process.argv.includes('--against121')?'app-v1.3.121':'a04911845fa879e25c2fa3d155ac61ceee621e74';
const snapshot=Date.parse('2026-12-16T23:40:05Z');
const ctx={RoadGraph:G,JourneyPreparation:P};
vm.runInNewContext(execFileSync('git',['show',previous+':js/auto-roads.js'],{cwd:__dirname,encoding:'utf8'}),ctx);
function fixture(name,sha){
    const raw=gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/'+name+'.osm.json.gz'));
    assert.equal(createHash('sha256').update(raw).digest('hex'),sha);
    return JSON.parse(raw);
}
const dc=fixture('dc-20261216','946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
const pad=fixture('dc-20261216-pad120','e29651c46b6cb7691d5ba9a150dc14ab6b5a0065166603a4202ec2b479434a6e');
const data={elements:dc.elements.concat(pad.elements)};
const inside=([s,w,n,e],[x,y])=>x>=w&&x<=e&&y>=s&&y<=n;
const clip=b=>[Math.max(b[0],pad.bounds[0]),Math.max(b[1],pad.bounds[1]),
    Math.min(b[2],pad.bounds[2]),Math.min(b[3],pad.bounds[3])];
const pack={version:1,savedAt:snapshot,bounds:[38.89,-77.0516,38.9057,-77.0123],elements:dc.elements};
const legacy=G.build(pack,snapshot);
const edges=legacy.edges.filter(e=>!e.service&&inside(pack.bounds,e.a)&&inside(pack.bounds,e.b));
assert.equal(edges.length,5140);
let seed=1138;
const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];
const mid=e=>e.a.map((v,i)=>(v+e.b[i])/2);
const delta=(a,b)=>Math.abs((a-b+540)%360-180);
function earlier(start){
    const point=mid(start);
    let closest=null,score=Infinity;
    for(const e of edges){
        if(delta(e.heading,start.heading)>=45)continue;
        const p=mid(e),m=G.distance(p,point);
        if(m<300||m>500||delta(G.bearing(p,point),start.heading)>=30)continue;
        if(Math.abs(m-400)<score){score=Math.abs(m-400);closest=e;}
    }
    return closest;
}
function prepare(version,line){
    const boxes=version.windowAt(line).boxes.map(clip).filter(([s,w,n,e])=>s<n&&w<e);
    const p=A.merge(null,data,boxes,snapshot),bytes=Buffer.byteLength(JSON.stringify(p));
    assert.ok(bytes<3*1048576);
    return {graph:G.build(p,snapshot,{device:true}),bytes};
}
const stats=()=>({cases:0,before:0,after:0,gains:0,losses:0,bytesBefore:0,bytesAfter:0});
const original=stats(),earlierDeparture=stats();
function compare(row,start,b,old,current){
    const run=p=>!!D.plan(p.graph,mid(start),b,{heading:start.heading,expandedSearch:true});
    const x=run(old),y=run(current);
    row.cases++;row.before+=+x;row.after+=+y;row.gains+=+(!x&&y);row.losses+=+(x&&!y);
    row.bytesBefore+=old.bytes;row.bytesAfter+=current.bytes;
}
const used=new Set();
for(let i=0;i<10000&&used.size<200;i++){
    const start=pick(),end=pick(),a=mid(start),b=mid(end),m=G.distance(a,b);
    const key=start.id+'-'+end.id;
    if(m<400||m>1300||used.has(key))continue;
    used.add(key);
    let route;
    try{route=legacy.route(a,b,{heading:start.heading});}catch{continue;}
    const line=route.geometry.coordinates;
    const old=prepare(ctx.AutoRoads,line),current=prepare(A,line);
    compare(original,start,b,old,current);
    const from=earlier(start);
    if(from)compare(earlierDeparture,from,b,old,current);
}
assert.equal(used.size,200);assert.equal(original.cases,114);assert.equal(earlierDeparture.cases,95);
for(const row of [original,earlierDeparture]){
    row.bytesChangePct=Number((100*(row.bytesAfter/row.bytesBefore-1)).toFixed(2));
}
console.log(JSON.stringify({sampled:used.size,noLegacyPolyline:used.size-original.cases,original,earlierDeparture},null,2));
