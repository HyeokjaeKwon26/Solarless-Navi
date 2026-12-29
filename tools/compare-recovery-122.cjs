// Offline, paired first-window replay. Requires a local app-v1.3.121 tag,
// a regional OSM PBF and Python with osmium. No private output or network.
// node tools/compare-recovery-122.cjs region.osm.pbf <ZIP or folder> ...
// Each arm receives its own automatic first window. Count subsequent off-route
// requests against that fixed snapshot. This isolates the initial preparation
// policy. It does not model a phone's actual cache, refreshes or network.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {decode}=require('./analyze-validation.cjs');
const {extract}=require('./replay-device-auto.cjs');
const prior=require('./replay-branches-117.cjs');
const {replay}=require('./replay-branches-118.cjs');
const current=require('../js/auto-roads');
const tag='app-v1.3.121';
const baseline=()=>prior.baseline(tag,['branch-preparation','branch-schedule']);

function load(inputs){
    const files=inputs.flatMap(f=>fs.statSync(f).isDirectory()?
        fs.globSync('**/SolarLess-Validation-*.zip',{cwd:f}).map(v=>path.join(f,v)):f);
    const records=files.filter(f=>fs.statSync(f).size).map(f=>decode(fs.readFileSync(f)));
    const trips=records.filter(t=>t.session.guidance?.events?.some(e=>
        e.kind==='reroute-start'&&e.reason==='off-route')).sort((a,b)=>a.session.started-b.session.started);
    assert.equal(new Set(trips.map(t=>t.session.started)).size,trips.length,'Duplicate trip');
    assert(trips.length&&trips.length<=16);
    return trips;
}

function windows(trips,roads){
    return trips.map(t=>{
        const r=t.routes[0];
        assert(r?.coordinates?.length&&!r.truncated,'Incomplete first route');
        const {boxes}=roads.windowAt(r.coordinates);
        return {boxes,sites:boxes.length<=16};
    });
}
function packs(trips,source,old){
    const engines=[old('auto-roads'),current];
    const jobs=engines.flatMap(a=>windows(trips,a));
    const data=extract(source,jobs);
    const now=Date.now();
    return engines.map((roads,arm)=>trips.map((_,i)=>{
        const idx=i+arm*trips.length,p=data[idx];
        return {asOf:p.asOf,pack:roads.merge(null,p,jobs[idx].boxes,now)};
    }));
}

function compare(trips,old,records){
    const columns=['baseline','candidateOnOldRoads','candidate'];
    const scenarios={},requests=trips.map(()=>[]),cost=[];
    assert.equal(new Set(records.flat().map(x=>x.asOf)).size,1);
    for(const [arm,rows] of records.entries()){
        assert.equal(rows.length,trips.length);
        const jobs=windows(trips,arm?current:old('auto-roads'));
        const sizes=rows.map(({pack},i)=>{
            assert.deepEqual(pack.boxes,jobs[i].boxes,'Stale road window');
            const data=Buffer.from(JSON.stringify({...pack,savedAt:0}));
            assert(data.length<=3*1048576&&pack.elements.length<=30000,'Oversized road window');
            return gzipSync(data).length;
        });
        cost.push(sizes);
        // The original harness runs both engines on ONE graph coverage.
        // Repeat on the second coverage. Never transfer route candidates
        // between the two independently prepared graphs or schedulers.
        const probes=[];
        const r=replay(trips,rows,old,x=>probes.push(x));
        assert.equal(r.reducedActualAttempts,0);
        assert.equal(Object.keys(r.corruptions.hits).length,0);
        if(arm===0){
            scenarios.baseline={...r.before,hits:r.beforeCache.hits,attempts:r.beforePreparation.attempts};
            scenarios.candidateOnOldRoads={...r.after,hits:r.cache.hits,attempts:r.preparation.attempts};
        }else scenarios.candidate={...r.after,hits:r.cache.hits,attempts:r.preparation.attempts};
        let cursor=0;
        for(const [i,t] of trips.entries()){
            const events=t.session.guidance.events.filter(e=>e.kind==='reroute-start'&&e.reason==='off-route');
            let local=0;
            for(const e of events){
                const fix=t.rows.findLast(x=>x.at<=e.at);
                const route=t.routes.findLast(v=>v.at<=e.at);
                if(!fix||e.at-fix.at>2000||!route?.coordinates?.length||route.truncated||
                    !prior.point(fix).every(Number.isFinite)||fix.accuracy>20)continue;
                const x=probes[cursor++];
                assert.equal(x.ordinal,cursor);
                if(!arm)requests[i].push([x.base,x.hot]);
                else requests[i][local++].push(x.hot);
            }
            if(arm)assert.equal(local,requests[i].length);
        }
        assert.equal(cursor,r.paired);
        if(arm)Object.assign(scenarios.candidate,{corruptions:r.corruptions,
            reducedAttempts:r.reducedActualAttempts,reducedFixes:r.reducedFixes});
    }
    const diff=prior.change(),engineEffect=prior.change(),mapEffect=prior.change();
    const saves=cost[1].map((v,i)=>v-cost[0][i]);
    let improvedTrips=0,regressedTrips=0;
    for(const rows of requests){
        for(const [before,same,after] of rows){
            prior.difference(diff,before,after);
            prior.difference(engineEffect,before,same);
            prior.difference(mapEffect,same,after);
        }
        if(rows.some(([a,,b])=>!a.accepted&&b.accepted))improvedTrips++;
        if(rows.some(([a,,b])=>a.accepted&&!b.accepted))regressedTrips++;
    }
    const events=trips.map(t=>t.session.guidance.events.filter(e=>e.kind==='reroute-start'&&e.reason==='off-route').length);
    const total=xs=>xs.reduce((s,v)=>s+v,0);
    for(const [k,name] of columns.entries())assert.equal(requests.flat().filter(row=>row[k].accepted).length,
        scenarios[name].accepted);
    return {tag,asOf:records[0][0].asOf,trips:trips.length,events:total(events),paired:requests.flat().length,
        scenarios,diff,engineEffect,mapEffect,improvedTrips,regressedTrips,
        gzipBytes:{before:total(cost[0]),after:total(cost[1]),meanDelta:Math.round(total(saves)/trips.length),
            maxDelta:Math.max(...saves)}};
}
module.exports={baseline,windows,load,packs,compare};
if(require.main===module){
    try{
        const [source,...inputs]=process.argv.slice(2),old=baseline(),trips=load(inputs);
        const result=compare(trips,old,packs(trips,source,old));
        console.log(JSON.stringify(result,null,2));
        if(result.diff.acceptedLost)process.exitCode=2;
    }catch{
        console.error('Check matching git tag, local OSM extract, Python osmium and complete non-duplicate validation ZIPs.');
        process.exitCode=1;
    }
}
