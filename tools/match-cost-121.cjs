'use strict';
// Timings for the position/road matching step only. No sockets or GPS upload.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=require('./replay-branches-117.cjs');
const {decode}=require('./analyze-validation.cjs');
const G=require('../js/road-network');
const [dir,src]=process.argv.slice(2);
const inputs=JSON.parse(fs.readFileSync(src,'utf8'));
const archives=fs.globSync('**/SolarLess-Validation-*.zip',{cwd:dir});
const zipFiles=inputs.map(r=>{
    const files=archives.filter(f=>path.basename(f)===r.file);
    assert.equal(files.length,1);
    return path.join(dir,files[0]);
});
const trips=zipFiles.map(f=>decode(fs.readFileSync(f)));
const arms=['app-v1.3.120','app-v1.3.121'].map(tag=>{
    const load=base.baseline(tag,['navigation-guidance','nearby-roads']);
    return {tag,guidance:load('navigation-guidance'),nearby:load('nearby-roads'),roads:load('auto-roads'),times:[]};
});
const records=base.roadPacks(trips,zipFiles,src,true,arms[0].roads);
const windows=trips.map(({session,rows,routes},i)=>({
    graph:G.build({...records[i].pack,savedAt:session.started},session.started,{device:true}),
    samples:rows.filter(p=>routes[p.route]?.coordinates?.length&&!routes[p.route].truncated&&[p.lat,p.lng,p.at].every(Number.isFinite))
        .map(p=>({key:p.route,coordinates:routes[p.route].coordinates,fix:{lat:p.lat,lng:p.lng,timestamp:p.at,speedKmh:p.speed,heading:p.heading,accuracy:p.accuracy}}))
}));
function pass({guidance,nearby,times},measure){
    let valid=0;
    for(const {graph,samples} of windows){
        let route,index,previous;
        for(const {key,coordinates,fix} of samples){
            if(!route||key!==index){
                index=key;route={analyzed:{coordinates}};previous={};
            }
            const start=performance.now();
            const c=guidance.match(route,fix,previous.snap);
            const n=nearby.assess(graph,fix,c,previous.nearby);
            if(c.isSnapped&&n.hold)Object.assign(c,{isSnapped:false,lat:fix.lat,lng:fix.lng,reason:'nearby-road-conflict'});
            const confirm=guidance.confirmMatch(c,fix,previous),r=confirm.result;
            if(nearby.marker)r.marker=nearby.marker(route,r,n,guidance.next);
            const elapsed=performance.now()-start;
            if(measure)times.push(elapsed);
            previous.nearby=n;previous.pending=confirm.pending;previous.recovering=confirm.recovering;
            if(r.isSnapped){previous.snap=r;valid++;}
        }
    }
    return valid;
}
for(let round=0;round<8;round++){
    for(const j of round%2?[1,0]:[0,1]){
        const count=pass(arms[j],round>=2);
        assert.equal(count,[4104,4115][j]);
    }
}
for(const {tag,times} of arms){
    times.sort((a,b)=>a-b);
    const q=p=>Number(times[Math.ceil(p*times.length)-1].toFixed(4));
    console.log(JSON.stringify({tag,trips:windows.length,repeats:6,n:times.length,p50ms:q(.5),p95ms:q(.95),p99ms:q(.99),p999ms:q(.999),over10ms:times.filter(t=>t>10).length}));
}
