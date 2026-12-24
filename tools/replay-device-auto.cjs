// Offline comparison. Requires the app-v1.3.115 tag, a region-sized PBF,
// and Python with osmium. Only aggregate results are printed.
// node tools/replay-device-auto.cjs region.osm.pbf trip1.zip [trip2.zip ...]
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const {gzipSync}=require('node:zlib');
const {decode}=require('./analyze-validation.cjs');
const {load108,initSpa}=require('./device-conditions.cjs');
const G=require('../js/road-network'),D=require('../js/device-routing');
const A=require('../js/auto-roads'),M=require('../js/moving-recovery');
const tag='app-v1.3.115';

function baseline() {
    const names=['road-network','device-routing','sun-paths','detour-policy','solar-physics',
        'nrel-spa','moving-recovery','journey-preparation','auto-roads'];
    const source=Object.fromEntries(names.map(k=>[k,execFileSync('git',['show',tag+':js/'+k+'.js'],
        {cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true})]));
    return load108(source);
}
function windows(trips,old) {
    return trips.flatMap(({routes})=>{
        const route=routes[0];
        if(!route?.coordinates?.length||route.truncated)throw Error('INCOMPLETE_INPUT');
        return [old('auto-roads'),A].map((auto,i)=>{
            const {boxes}=auto.windowAt(route.coordinates);
            // First normal window with an empty ledger and full storage.
            return {boxes,sites:i===1&&boxes.length<=16};
        });
    });
}
function extract(pbf,jobs) {
    const run=spawnSync(process.env.PYTHON||'python',[path.join(__dirname,'extract-device-auto.py'),pbf],
        {input:JSON.stringify(jobs),maxBuffer:256*1024*1024,windowsHide:true});
    if(run.error||run.status!==0)throw Error('EXTRACTION');
    const packs=run.stdout.toString('utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x));
    assert.equal(packs.length,jobs.length);
    return packs;
}
function add(counts,key) {counts[key]=(counts[key]||0)+1;}
function metrics() {
    return {ready:0,accepted:0,matchedGate:0,denied:{},fallback:{},details:{},cpuMs:[]};
}
function storage(pack,total) {
    const bytes=Buffer.from(JSON.stringify(pack));
    if(bytes.length>3*1048576||pack.elements.length>30000)throw Error('OVERSIZED');
    total.raw+=bytes.length;
    total.gzip+=gzipSync(bytes).length;
    total.peakEntries=Math.max(total.peakEntries,pack.elements.length);
}
function validate(route,a,b) {
    const steps=route.legs[0].steps,line=route.geometry.coordinates;
    assert.equal(steps[0].maneuver.type,'depart');
    assert.equal(steps.at(-1).maneuver.type,'arrive');
    assert(G.distance(line[0],a)<=12.01&&G.distance(line.at(-1),b)<=(route.mappedVehicleEntry?90.01:18.01));
    assert.deepEqual(line,steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)));
    for(const k of ['distance','duration'])assert(Math.abs(steps.reduce((n,s)=>n+s[k],0)-route[k])<.001);
}

// The original path defines the simulated cache footprint only. The planner
// receives endpoints and past fixes. No future observations or maneuvers are
// used to choose a road. We do not emulate traffic, battery limits, network,
// or subsequent cache refreshes. Storage totals are local, not network bytes.
function compare(trips,jobs,packs,old) {
    initSpa();
    const engines=[old('device-routing'),D,D],graphs=[old('road-network'),G,G];
    const motionModels=[old('moving-recovery'),M,M],columns=['before','sameArea','after'];
    const empty=()=>({raw:0,gzip:0,peakEntries:0});
    const report={baseline:tag,asOf:packs[0].asOf,records:trips.length,unpaired:0,missingFirst:0,
        storage:{before:empty(),after:empty()},scenarios:{}};
    for(const [i,{routes,rows,session}] of trips.entries()) {
        const now=Date.now(),r=routes[0],line=r.coordinates,dest=line.at(-1);
        const [original,expanded]=[old('auto-roads'),A].map((auto,j)=>
            auto.merge(null,packs[i*2+j],jobs[i*2+j].boxes,now));
        storage(original,report.storage.before);
        storage(expanded,report.storage.after);
        const areas=graphs.map((graph,k)=>graph.build(k===2?expanded:original,now,{device:true}));
        // Separate the algorithm effect from additional roads in the cache.
        assert.deepEqual(areas[0].edges,areas[1].edges);
        function evaluate(key,x,end=dest,at=x.at) {
            const first=key==='first'||key==='planned',a=[x.lng,x.lat],idx=rows.indexOf(x);
            const counts=report.scenarios[key]??={n:0,before:metrics(),sameArea:metrics(),after:metrics(),
                gained:0,lost:0,acceptedGains:0,acceptedLosses:0};
            counts.n++;
            const results=engines.map((engine,k)=>{
                const stat=counts[columns[k]],movement=motionModels[k].create();
                if(!first)for(const row of rows.slice(Math.max(0,idx-19),idx+1))movement.observe(row);
                // Rebase GPS age only; keep speed, intervals, and event time intact.
                const motion=movement.request(at),shift=Date.now()-at;
                const track=motion?.track?.map(f=>({...f,at:f.at+shift}));
                if(x.accuracy>20){add(stat.fallback,'gps-accuracy');return {};}
                let why,trace;
                const options={expandedSearch:k!==0,endpointAccess:k!==0,endpointExact:false,
                    recovery:!first,streetSearch:first,mode:r.mode,heading:first?undefined:x.heading,
                    dateMs:at,detour:'auto',track,solarDeadline:Date.now()+(first?585:215),
                    onDecision:(q,t)=>{why=q;trace=t;}};
                const start=performance.now();
                const plan=engine.plan(areas[k],a,end,options);
                stat.cpuMs.push(performance.now()-start);
                assert.equal(!!plan,why==='ready');
                if(!plan) {
                    add(stat.fallback,why);
                    if(trace)add(stat.details,trace.stage+'/'+trace.detail);
                    return {};
                }
                stat.ready++;
                if(plan.routes.some(route=>route.mappedVehicleEntry))stat.matchedGate++;
                let accepted=false,deny;
                for(const route of plan.routes) {
                    validate(route,a,end);
                    const check=motion?.check(route,at);
                    if(!check||check.allowed)accepted=true;
                    else deny=check.reason;
                }
                if(accepted)stat.accepted++;
                else add(stat.denied,deny);
                return {ready:true,accepted};
            });
            if(!results[0].ready&&results[2].ready)counts.gained++;
            if(results[0].ready&&!results[2].ready)counts.lost++;
            if(!results[0].accepted&&results[2].accepted)counts.acceptedGains++;
            if(results[0].accepted&&!results[2].accepted)counts.acceptedLosses++;
        }
        const first=rows.find(x=>x.valid&&Number.isFinite(x.lng)&&Number.isFinite(x.lat));
        if(first)evaluate('first',first);else report.missingFirst++;
        evaluate('planned',{lng:line[0][0],lat:line[0][1],at:r.at});
        for(const event of session.guidance?.events||[]) {
            if(event.kind!=='reroute-start'||event.reason!=='off-route')continue;
            const x=rows.findLast(row=>row.at<=event.at);
            if(!x||event.at-x.at>2000){report.unpaired++;continue;}
            const active=routes.findLast(v=>v.coordinates?.length&&!v.truncated&&v.at<=event.at);
            evaluate('off',x,active?.coordinates.at(-1)??dest,event.at);
        }
        let last=-Infinity;
        for(const x of rows) {
            if(!(x.speed>=8)||x.at-last<30000)continue;
            last=x.at;
            evaluate('moving',x);
        }
    }
    for(const counts of Object.values(report.scenarios))for(const key of columns) {
        const v=counts[key],arr=v.cpuMs.sort((a,b)=>a-b);
        v.cpuMs=arr.length?[.5,.95,.99].map(p=>Math.round(arr[Math.floor(p*arr.length)]*100)/100):[];
    }
    return report;
}
module.exports={baseline,windows,extract,compare};
if(require.main===module) {
    try {
        const [pbf,...files]=process.argv.slice(2);
        if(!pbf||!files.length||files.length>16)throw Error('INPUT');
        const trips=files.map(f=>decode(fs.readFileSync(f))),old=baseline(),jobs=windows(trips,old);
        console.log(JSON.stringify(compare(trips,jobs,extract(pbf,jobs),old),null,2));
    } catch {
        console.error('Check local region PBF, Python osmium, app-v1.3.115 tag, up to 16 complete ZIPs and room limits.');
        process.exitCode=1;
    }
}
