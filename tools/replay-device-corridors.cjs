// Offline-only regression. Pass a local OSM PBF and validation ZIPs.
// The planned line defines the area download and query points. Neither that
// line nor the original turns/ETA are given to the routing engine.
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {decode}=require('./analyze-validation.cjs');
const G=require('../js/road-network'),D=require('../js/device-routing'),prep=require('../js/journey-preparation');
const {createHash}=require('node:crypto');
const ctx={};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/nrel-spa.js'),'utf8'),ctx);
globalThis.NrelSpaCore=ctx.NrelSpaCore;

function extract(pbf,files){
    const trips=[];
    for(const file of files){
        if(!fs.statSync(file).size)continue;
        const route=decode(fs.readFileSync(file)).routes[0];
        if(!route?.coordinates?.length||route.truncated)throw Error('INCOMPLETE_INPUT');
        const line=route.coordinates,{boxes,bounds}=prep.corridor(line);
        trips.push({boxes,bounds,line,mode:route.mode,at:route.at});
    }
    if(!trips.length||trips.length>64)throw Error('Expected 1..64 trips');
    const out=spawnSync(process.env.PYTHON||'python',[path.join(__dirname,'extract-device-corridors.py'),pbf],
        {input:JSON.stringify(trips),maxBuffer:384*1024*1024,stdio:['pipe','pipe','inherit'],windowsHide:true});
    if(out.error||out.status!==0)throw Error('LOCAL_PBF_EXTRACTION_FAILED');
    const packs=out.stdout.toString('utf8').trim().split(/\r?\n/).map(row=>JSON.parse(row));
    assert.equal(packs.length,trips.length);
    return packs;
}
function checkRoute(route,a,b){
    const steps=route.legs[0].steps,points=route.geometry.coordinates;
    assert.equal(steps[0].maneuver.type,'depart');
    assert.equal(steps.at(-1).maneuver.type,'arrive');
    assert(G.distance(points[0],a)<=12.01&&G.distance(points.at(-1),b)<=18.01);
    assert.deepEqual(points,steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)));
    assert(Math.abs(steps.reduce((n,s)=>n+s.duration,0)-route.duration)<.001);
    assert(Math.abs(steps.reduce((n,s)=>n+s.distance,0)-route.distance)<.001);
}
async function replay(packs){
    const result={trips:packs.length,rawBytes:0,encodedBytes:0,queries:{},routes:0,
        arrivals:0,steps:0,chainHops:0,queueExpansions:0};
    for(const {bounds,boxes,elements,line,mode,at} of packs){
        const pack={version:1,savedAt:Date.now(),bounds,source:'© OpenStreetMap contributors · ODbL',elements,boxes,
            sha256:createHash('sha256').update(JSON.stringify([bounds,elements,boxes])).digest('hex')};
        const bytes=Buffer.from(JSON.stringify(pack)),enc=await G.encodePack(pack,bytes);
        result.rawBytes+=bytes.length;
        result.encodedBytes+=enc.gzip?.byteLength||bytes.length;
        const decoded=await G.decodePack(enc);
        assert.equal(JSON.stringify(decoded)===bytes.toString('utf8'),true);
        const g=G.build(decoded,Date.now(),{device:true});
        const headingAt=p=>{
            let hit={distance:Infinity};
            for(let j=1;j<line.length;j++){
                const a=line[j-1],b=line[j],d=G.projection(p,a,b);
                if(d.distance<hit.distance&&G.distance(a,b)>1)hit={...d,bearing:G.bearing(a,b)};
            }
            return hit.bearing;
        };
        const check=(key,a,b,heading)=>{
            const counts=result.queries[key]??={total:0,ready:0,multiple:0,fallback:{}};
            counts.total++;
            let reason;
            const r=D.plan(g,a,b,{heading,mode,dateMs:at,detour:'auto',onDecision:v=>{reason=v;}});
            if(!r){
                counts.fallback[reason]=(counts.fallback[reason]||0)+1;
                return;
            }
            assert.equal(reason,'ready');
            counts.ready++;
            if(r.routes.length>1)counts.multiple++;
            result.chainHops+=r.search.chainHops;
            result.queueExpansions+=r.search.expanded;
            for(const route of r.routes){
                checkRoute(route,a,b);
                result.routes++;
                const steps=route.legs[0].steps;
                result.steps+=steps.length;
                result.arrivals+=steps.filter(s=>s.maneuver.type==='arrive').length;
            }
        };
        check('departure',line[0],line.at(-1),headingAt(line[0]));
        check('stationary',line[0],line.at(-1));
        const samples=prep.samples(line,500).points;
        for(let j=0;j<samples.length-2;j++){
            const heading=headingAt(samples[j]);
            if(j)check('remaining',samples[j],line.at(-1),heading);
            if(j<samples.length-3)check('kilometer',samples[j],samples[j+2],heading);
        }
    }
    assert.equal(result.arrivals,result.routes);
    return result;
}
module.exports={replay,extract};
if(require.main===module){
    const [, ,pbf,...files]=process.argv;
    if(!pbf||!files.length)throw Error('Usage: node tools/replay-device-corridors.cjs area.osm.pbf trip1.zip [trip2.zip ...]');
    Promise.resolve().then(()=>replay(extract(pbf,files))).then(report=>console.log(JSON.stringify(report,null,2)))
        .catch(()=>{console.error('Replay failed. Check local PBF, Python osmium, complete ZIPs, and route assertions.');process.exitCode=1;});
}
