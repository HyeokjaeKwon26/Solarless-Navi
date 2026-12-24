// Offline, private inputs. Print aggregate counters only.
// node tools/replay-branches-117.cjs [--moving] region.osm.pbf trip1.zip [trip2.zip ...]
// Alternative: --cache private-local-cache.json in place of the PBF.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const {load108,initSpa}=require('./device-conditions.cjs');
const {extract}=require('./replay-device-auto.cjs');
const G=require('../js/road-network'),A=require('../js/auto-roads');
const M=require('../js/moving-recovery'),D=require('../js/device-routing');
const tag='app-v1.3.116';

function baseline(ref=tag,extra=[]){
    const names=['road-network','device-routing','device-endpoints','sun-paths','detour-policy',
        'solar-physics','nrel-spa','moving-recovery','journey-preparation','auto-roads',...extra];
    const source=Object.fromEntries(names.map(name=>[name,execFileSync('git',['show',ref+':js/'+name+'.js'],
        {cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true})]));
    return load108(source);
}

// Identical, simulated first automatic window for every arm. No network,
// additional packs or expansion using the actual driven track.
function roadPacks(trips,files,source,useCache,roads=A){
    const jobs=trips.map(({routes})=>{
        if(!routes[0]?.coordinates?.length||routes[0].truncated)throw Error('FIRST_ROUTE');
        const {boxes}=roads.windowAt(routes[0].coordinates);
        return {boxes,sites:boxes.length<=16};
    });
    if(useCache){
        const records=JSON.parse(fs.readFileSync(source,'utf8'));
        return files.map((file,i)=>{
            const entry=records.find(r=>r.file===path.basename(file));
            if(!entry||JSON.stringify(entry.pack.boxes)!==JSON.stringify(jobs[i].boxes))throw Error('CACHE_MISMATCH');
            return entry;
        });
    }
    return extract(source,jobs).map((p,i)=>({asOf:p.asOf,pack:roads.merge(null,p,jobs[i].boxes,Date.now())}));
}

const point=x=>[x.lng,x.lat];
const add=(counts,k)=>{counts[k]=(counts[k]||0)+1;};
const round=n=>Math.round(n*100)/100;
function times(samples){
    const sorted=samples.slice().sort((a,b)=>a-b),q=p=>round(sorted[Math.floor(p*sorted.length)]||0);
    return {count:samples.length,total:round(samples.reduce((n,x)=>n+x,0)),p50:q(.5),p95:q(.95),max:round(sorted.at(-1)||0)};
}

// Validation exports omit the match during drift. Prefer trusted logged
// progress and otherwise project to a local window of the *known* path.
function projection(line,fix,previous){
    if(fix.valid&&Number.isFinite(fix.progress)&&Number.isFinite(fix.snapDistance))
        return {progress:fix.progress,gap:fix.snapDistance};
    const p=point(fix),from=previous==null?0:previous-40,to=previous==null?Infinity:previous+130;
    let offset=0,gap=Infinity,progress;
    for(let j=1;j<line.length&&offset<=to;j++){
        const a=line[j-1],b=line[j],len=G.distance(a,b);
        if(offset+len>=from){
            const hit=G.projection(p,a,b);
            if(hit.distance<gap){gap=hit.distance;progress=offset+hit.t*len;}
        }
        offset+=len;
    }
    return {progress:previous??progress,gap};
}

function checkRoute(route,a,b){
    const steps=route.legs[0].steps,line=route.geometry.coordinates;
    assert(steps[0].maneuver.type==='depart'&&steps.at(-1).maneuver.type==='arrive');
    assert(G.distance(line[0],a)<=12.01&&G.distance(line.at(-1),b)<=(route.mappedVehicleEntry?90.01:18.01));
    assert(JSON.stringify(line)===JSON.stringify(steps.flatMap(s=>s.geometry.coordinates.slice(0,-1))));
    for(const k of ['distance','duration'])assert(Math.abs(steps.reduce((n,s)=>n+s[k],0)-route[k])<.001);
}

function rebase(motion,at,now){
    return motion?.track?.map(f=>({...f,at:f.at+now-at}));
}
function evaluate(engine,graph,fix,at,end,motion,current,candidates){
    const now=Date.now(),start=point(fix);
    let why,trace;
    const opts={expandedSearch:true,endpointAccess:true,endpointExact:false,recovery:true,streetSearch:false,
        mode:'fastest',heading:fix.heading,dateMs:at,detour:'auto',track:rebase(motion,at,now),
        solarDeadline:now+215,onDecision:(q,t)=>{why=q;trace=t;}};
    if(current&&motion)opts.minLead={speed:fix.speed,accuracy:fix.accuracy,at:now-(at-fix.at),
        ...(motion.previous?{previous:{...motion.previous,at:now-(at-motion.previous.at)}}:{})};
    if(candidates?.length)opts.cachedBranches=candidates;
    const t=performance.now();
    const plan=engine.plan(graph,start,end,opts);
    const ms=performance.now()-t;
    assert(!!plan===(why==='ready'));
    let accepted=false,denied;
    for(const route of plan?.routes||[]){
        checkRoute(route,start,end);
        const verdict=motion?.check(route,at);
        if(!verdict||verdict.allowed)accepted=true;
        else denied=verdict.reason;
    }
    return {ready:!!plan,accepted,ms,why,trace,expanded:plan?.search?.expanded,hit:!!plan?.search?.branchHit,
        seconds:plan?.routes[0].duration,distance:plan?.routes[0].distance,retry:plan?.corridorRetry,
        denied:accepted?undefined:denied};
}

function counters(){
    return {ready:0,accepted:0,declined:{},stages:{},details:{},ms:[]};
}
function change(){
    return {readyGained:0,readyLost:0,acceptedGained:0,acceptedLost:0};
}
function difference(stats,a,b){
    if(!a.ready&&b.ready)stats.readyGained++;
    if(a.ready&&!b.ready)stats.readyLost++;
    if(!a.accepted&&b.accepted)stats.acceptedGained++;
    if(a.accepted&&!b.accepted)stats.acceptedLost++;
}

// Deliberately bypass the worker's screening and give bad fixes the very
// same live candidates that just passed. A full search or a refusal is fine,
// but direct reuse after a discontinuity would be a regression.
function corruptions(graph,fix,at,end,track,hints,stats){
    const change=(name,when=at,x=fix,history=track)=>{
        const result=evaluate(D,graph,x,when,end,{track:history,check:()=>null},true,hints);
        add(stats.probes,name);
        if(result.hit)add(stats.hits,name);
        assert(!result.hit);
    };
    const earlier=(fn)=>track.map((f,i)=>i===track.length-1?f:fn(f,i));
    change('jitter',at,fix,earlier((f,i)=>i===track.length-2?{...f,lat:f.lat+40/111195}:f));
    change('inaccurate',at,{...fix,accuracy:22},track.map(f=>({...f,accuracy:22})));
    change('stale',at+5000);
    change('gap',at,fix,earlier(f=>({...f,at:f.at-4000})));
    change('reversed',at,fix,earlier(f=>({...f,lat:2*fix.lat-f.lat,lng:2*fix.lng-f.lng})));
}

// Independent 30-second moving controls from the 1.3.116 protocol. These
// are counterfactual requests, so they must not consume or prime the live
// candidate cache, alter the off-route triggers, or move the real clock.
function controls(samples,matchedFixes,rows,pack,engines,graphs,old,stats,preparedBaseline=false){
    const now=Date.now(),areas=graphs.map(g=>g.build(pack,now,{device:true}));
    engines.forEach((engine,k)=>engine.prime(areas[k]));
    for(const {fix,end,candidates,matched,baselineCandidates} of samples){
        stats.samples++;
        if(matched)stats.matched++;
        if(candidates)stats.offered++;
        if(fix.accuracy>20){stats.inaccurate++;continue;}
        const movement=[old('moving-recovery').create(),M.create()];
        for(const f of rows.slice(Math.max(0,fix.seq-19),fix.seq+1))movement.forEach(m=>m.observe(f));
        const probes=engines.map((engine,k)=>{
            const motion=movement[k?1:0].request(fix.at);
            const hints=k===2?candidates:k===0&&preparedBaseline?baselineCandidates:null;
            const v=evaluate(engine,areas[k],fix,fix.at,end,motion,k!==0||preparedBaseline,hints);
            const counter=[stats.before,stats.withoutCache,stats.after][k];
            if(preparedBaseline&&k===0){
                if(hints)counter.offered++;
                if(v.hit)counter.hits++;
            }
            if(v.ready)counter.ready++;
            if(v.accepted)counter.accepted++;
            if(v.why==='time-limit')counter.timeouts++;
            return v;
        });
        const [base,cold,hot]=probes;
        difference(stats.totalEffect,base,hot);
        difference(stats.cacheEffect,cold,hot);
        if((base.accepted||cold.accepted)&&!hot.accepted)add(stats.lossReasons,hot.denied||hot.why);
        if(hot.hit){
            stats.hits++;
            if(matched)stats.matchedHits++;
            if(!cold.ready||Math.abs(hot.seconds-cold.seconds)>.001)stats.durationMismatch++;
        }
    }
    // Stress the cache at every reliable on-path sample for which a hint
    // really existed. These artificial requests never occurred in the app.
    // If a hint is reused, check against an independent search without hints.
    for(const {fix,end,candidates} of matchedFixes){
        const movement=M.create();
        for(const f of rows.slice(Math.max(0,fix.seq-19),fix.seq+1))movement.observe(f);
        const motion=movement.request(fix.at);
        const hot=evaluate(D,areas[2],fix,fix.at,end,motion,true,candidates);
        stats.liveNegatives.checked++;
        if(!hot.hit)continue;
        stats.liveNegatives.hits++;
        const cold=evaluate(D,areas[1],fix,fix.at,end,motion,true);
        if(!cold.ready||Math.abs(hot.seconds-cold.seconds)>.001)stats.liveNegatives.durationMismatch++;
    }
}

function replay(trips,records,old=baseline(),diagnose=()=>{},moving=false){
    initSpa();
    const Schedule=require('../js/branch-schedule'),Preparation=require('../js/branch-preparation');
    const engines=[old('device-routing'),D,D],graphs=[old('road-network'),G,G];
    const before=counters(),withoutCache=counters(),after=counters(),arms=[before,withoutCache,after];
    const prep={calls:0,attempts:0,successes:0,candidates:0,triggers:{},reasons:{},kinds:{},ms:[],
        scheduleMs:[],budgetMs:[],maxRollingMs:0,maxRollingCalls:0,overruns:0,maxOverageMs:0,
        threadCpuMs:typeof process.threadCpuUsage==='function'?0:null};
    const cache={offered:0,hits:0,accepted:0,expired:0,sameFix:0,reasons:{},ageMs:[],retries:0,sameDuration:0,
        beforeHitMs:[],coldHitMs:[],afterHitMs:[],beforeExpanded:0,coldExpanded:0,afterExpanded:0};
    const report={baseline:tag,records:trips.length,asOf:records[0].asOf,fixes:0,reducedFixes:0,
        reducedFixesEligible:0,reducedActualAttempts:0,seconds:0,corruptions:{probes:{},hits:{}},
        events:0,unpaired:0,paired:0,before,withoutCache,after,recoveryEffect:change(),cacheEffect:change(),
        totalEffect:change(),preparation:prep,cache};
    const deferred=[];
    if(moving)report.moving={samples:0,matched:0,offered:0,inaccurate:0,hits:0,matchedHits:0,durationMismatch:0,
        before:{ready:0,accepted:0,timeouts:0},withoutCache:{ready:0,accepted:0,timeouts:0},
        after:{ready:0,accepted:0,timeouts:0},lossReasons:{},
        totalEffect:change(),cacheEffect:change(),liveNegatives:{checked:0,hits:0,durationMismatch:0}};
    for(const [i,{routes,rows,session}] of trips.entries()){
        const now=Date.now(),pack={...records[i].pack,savedAt:now};
        const areas=graphs.map(g=>g.build(pack,now,{device:true}));
        assert.deepEqual(areas[0].edges,areas[1].edges);
        // Preparation only runs on a warm graph. Give the control arms the
        // same advantage and exclude one-off graph initialisation in all arms.
        engines.forEach((engine,k)=>engine.prime(areas[k]));
        const {covered}=D.branchContext(areas[2]);
        const movements=[old('moving-recovery').create(),M.create()],schedule=Schedule.create();
        const samples=[],matchedFixes=[],initial=routes[0].coordinates.at(-1);
        let last=-Infinity,rolling=[];
        if(moving)deferred.push(()=>controls(samples,matchedFixes,rows,pack,engines,graphs,old,report.moving));
        const events=session.guidance?.events||[];
        report.seconds+=Math.round((rows.at(-1).at-rows[0].at)/1000);
        // Interleave in timestamp order. Nothing consulted by sample() or
        // prepare() has a timestamp later than the current GPS observation.
        const timeline=[...routes.map((r,id)=>({at:r.at,id,kind:'plan'})),
            ...rows.map(fix=>({at:fix.at,fix,kind:'fix'})),...events.filter(e=>
                ['power','turn-lead','reroute-start','reroute-ready','reroute-deferred','route-match'].includes(e.kind))]
            .sort((a,b)=>a.at-b.at);
        let key,line,end,fix,progress,turnAt,latest,reduced=false,pending=false,confirmed=false;
        for(const event of timeline){
            const at=event.at;
            if(event.kind==='plan'){
                const route=routes[event.id];
                key=String(event.id);line=route.truncated?null:route.coordinates;end=line?.at(-1);
                latest=progress=turnAt=undefined;
            }else if(event.kind==='power'){
                reduced=event.mode==='reduced';
                if(reduced){latest=undefined;schedule.reset();}
            }else if(event.kind==='route-match'){
                confirmed=event.confirmed||event.reroute;
            }else if(event.kind==='turn-lead'){
                if(Number.isFinite(progress)&&Number.isFinite(event.meters))turnAt=progress+event.meters;
            }else if(event.kind==='fix'){
                report.fixes++;
                fix=event.fix;
                movements.forEach(m=>m.observe(fix));
                if(reduced)report.reducedFixes++;
                if(moving){
                    const live=latest&&latest.key===key&&latest.done<=at&&at-latest.at<20000&&
                        movements[1].request(at)?.track;
                    const matched=fix.valid&&!confirmed&&!pending;
                    if(live&&matched&&Number.isFinite(fix.snapDistance)&&fix.snapDistance<=Math.max(6,1.5*fix.accuracy))
                        matchedFixes.push({fix,end,candidates:latest.candidates});
                    if(fix.speed>=8&&at-last>=30000){
                        last=at;
                        const usable=live&&end[0]===initial[0]&&end[1]===initial[1];
                        samples.push({fix,end:initial,candidates:usable?latest.candidates:null,matched});
                    }
                }
                if(!end||!point(fix).every(Number.isFinite))continue;
                const pos=projection(line,fix,progress);
                progress=pos.progress;
                const turnMeters=fix.valid&&turnAt>=progress?turnAt-progress:undefined;
                const motion=movements[1].request(at);
                if(!motion?.track||!motion.origin||confirmed||!(progress>=0)||!covered(point(fix))||!covered(end))continue;
                if(reduced&&!pending)report.reducedFixesEligible++;
                const s=performance.now();
                const sample=schedule.sample({now:at,fix,key,line,progress,gap:pos.gap,turnMeters,enabled:!reduced&&!pending});
                prep.scheduleMs.push(performance.now()-s);
                if(!sample)continue;
                if(reduced)report.reducedActualAttempts++;
                assert(!reduced&&!pending);
                const cpu=process.threadCpuUsage?.(),wall=Date.now(),t=performance.now();
                const budgetMs=sample.budgetMs;
                assert(budgetMs>0&&budgetMs<=65);
                const result=Preparation.prepare(areas[2],{start:point(fix),end,heading:fix.heading,speed:fix.speed,
                    accuracy:fix.accuracy,track:rebase(motion,at,wall),line:sample.line,tollFree:false,
                    endpointExact:false,detour:'auto',dateMs:at,mode:'fastest',deadline:wall+budgetMs});
                const elapsedMs=performance.now()-t,done=at+Math.ceil(elapsedMs);
                if(cpu){
                    const delta=process.threadCpuUsage(cpu);
                    prep.threadCpuMs+=(delta.user+delta.system)/1000;
                }
                rolling=rolling.filter(r=>at-r.at<60000);
                rolling.push({at,elapsedMs});
                prep.maxRollingMs=Math.max(prep.maxRollingMs,rolling.reduce((sum,x)=>sum+x.elapsedMs,0));
                prep.maxRollingCalls=Math.max(prep.maxRollingCalls,rolling.length);
                prep.budgetMs.push(budgetMs);
                if(elapsedMs>budgetMs+1)prep.overruns++;
                prep.maxOverageMs=Math.max(prep.maxOverageMs,elapsedMs-budgetMs);
                const {candidates,reason,attempts}=result;
                schedule.complete({count:candidates.length,reason,attempts,elapsedMs},done);
                prep.calls++;prep.attempts+=attempts;prep.ms.push(elapsedMs);
                add(prep.triggers,sample.trigger);add(prep.reasons,reason);
                if(elapsedMs>=200)latest=undefined;
                else if(candidates.length){
                    assert(candidates.length<=2);
                    prep.successes++;prep.candidates+=candidates.length;
                    for(const c of candidates)add(prep.kinds,c.kind);
                    latest={at,done,key,candidates};
                }
            }else if(event.kind==='reroute-start'){
                pending=true;
                const previous=latest;
                latest=undefined; // the worker consumes a batch at most once
                if(event.reason!=='off-route')continue;
                report.events++;
                if(!fix||at-fix.at>2000||!end||!point(fix).every(Number.isFinite)||fix.accuracy>20){
                    report.unpaired++;continue;
                }
                report.paired++;
                // Even if recorded trigger time trails the fix, do not give
                // credit for a preparation started on that very same fix.
                if(previous?.at>=fix.at)cache.sameFix++;
                if(previous&&at-previous.at>=20000)cache.expired++;
                const hint=previous?.key===key&&previous.at<fix.at&&previous.done<=at&&at-previous.at<20000&&
                    movements[1].request(at)?.track?previous:null;
                if(hint)cache.offered++;
                const results=[];
                // Alternate order to avoid always timing the same arm last.
                const order=report.paired%2?[0,1,2]:[2,1,0];
                for(const k of order){
                    const motion=movements[k?1:0].request(at);
                    const v=evaluate(engines[k],areas[k],fix,at,end,motion,k!==0,k===2?hint?.candidates:null);
                    const counts=arms[k];
                    counts.ms.push(v.ms);
                    if(v.ready)counts.ready++;
                    if(v.accepted)counts.accepted++;else add(counts.declined,v.denied||v.why);
                    add(counts.stages,v.trace?.stage);add(counts.details,v.trace?.detail);
                    results[k]=v;
                }
                const [base,cold,hot]=results;
                difference(report.recoveryEffect,base,cold);
                difference(report.cacheEffect,cold,hot);
                difference(report.totalEffect,base,hot);
                if(hint)add(cache.reasons,hot.trace?.branch||hot.trace?.stage||'unused');
                if(hot.hit){
                    assert(hint&&hot.ready);
                    cache.hits++;
                    if(hot.accepted)cache.accepted++;
                    if(hot.retry)cache.retries++;
                    if(cold.ready&&Math.abs(cold.seconds-hot.seconds)<.001)cache.sameDuration++;
                    cache.ageMs.push(at-hint.at);
                    cache.beforeHitMs.push(base.ms);cache.coldHitMs.push(cold.ms);cache.afterHitMs.push(hot.ms);
                    cache.beforeExpanded+=base.expanded||0;cache.coldExpanded+=cold.expanded||0;
                    cache.afterExpanded+=hot.expanded||0;
                    const track=movements[1].request(at).track,x=fix,destination=end;
                    deferred.push(()=>corruptions(areas[2],x,at,destination,track,hint.candidates,report.corruptions));
                }
                diagnose({ordinal:report.paired,base,cold,hot,hintAge:hint?at-hint.at:null});
            }else pending=false;
        }
    }
    for(const run of deferred)run();
    assert.equal(report.reducedActualAttempts,0);
    for(const obj of [...arms,prep,cache])for(const [k,v] of Object.entries(obj))if(Array.isArray(v))obj[k]=times(v);
    for(const k of ['maxRollingMs','maxOverageMs','threadCpuMs'])if(prep[k]!=null)prep[k]=round(prep[k]);
    prep.wallMsPerMinute=round((prep.ms.total+prep.scheduleMs.total)*60/Math.max(1,report.seconds));
    cache.savedMsVsCold=round(cache.coldHitMs.total-cache.afterHitMs.total);
    return report;
}

module.exports={baseline,roadPacks,projection,replay,controls,evaluate,rebase,corruptions,
    point,add,round,times,counters,change,difference};
if(require.main===module){
    try{
        const args=process.argv.slice(2).filter(v=>v!=='--moving'),useCache=args[0]==='--cache';
        if(useCache)args.shift();
        const [source,...files]=args;
        if(!source||!files.length||files.length>16)throw Error('INPUT');
        const trips=files.map(f=>decode(fs.readFileSync(f)));
        const records=roadPacks(trips,files,source,useCache);
        console.log(JSON.stringify(replay(trips,records,baseline(),undefined,process.argv.includes('--moving')),null,2));
    }catch{
        console.error('Check app-v1.3.116 tag, regional PBF with Python osmium or local cache, and complete precise ZIPs.');
        process.exitCode=1;
    }
}
