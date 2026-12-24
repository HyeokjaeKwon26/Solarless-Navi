// Offline only. Print aggregates, never coordinates, file names or routes.
// node tools/replay-branches-118.cjs [--moving] [--cache] SOURCE ZIP...
// SOURCE is a regional .osm.pbf, or the private 117 road cache with --cache.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {decode}=require('./analyze-validation.cjs'),{initSpa}=require('./device-conditions.cjs');
const prior=require('./replay-branches-117.cjs');
const {point,add,times,round,counters,change,difference,projection,rebase,evaluate,controls,corruptions}=prior;
const G=require('../js/road-network'),D=require('../js/device-routing'),M=require('../js/moving-recovery');
const tag='app-v1.3.117';
const baseline=()=>prior.baseline(tag,['branch-preparation','branch-schedule']);
// Isolate routing from changes in how much road data an update can retain.
const roadPacks=(trips,files,source,useCache,roads=baseline()('auto-roads'))=>
    prior.roadPacks(trips,files,source,useCache,roads);

function preparation(){
    return {calls:0,attempts:0,successes:0,candidates:0,reused:0,retained:0,triggers:{},reasons:{},kinds:{},
        ms:[],scheduleMs:[],budgetMs:[],maxRollingMs:0,maxRollingCalls:0,overruns:0,maxOverageMs:0,
        threadCpuMs:typeof process.threadCpuUsage==='function'?0:null};
}
function cacheStats(){
    return {offered:0,bothKinds:0,hits:0,accepted:0,expired:0,sameFix:0,reasons:{},ageMs:[],retries:0};
}
function movingStats(){
    const arm=()=>({ready:0,accepted:0,timeouts:0});
    return {samples:0,matched:0,offered:0,inaccurate:0,hits:0,matchedHits:0,durationMismatch:0,
        before:{...arm(),offered:0,hits:0},withoutCache:arm(),after:arm(),lossReasons:{},
        totalEffect:change(),cacheEffect:change(),liveNegatives:{checked:0,hits:0,durationMismatch:0}};
}

// The 117 worker retained a single batch. The current worker keeps both
// kinds in createSlots(). Give each side its own scheduler and graph.
// Only the planner uses wall time. Observations, eligibility and each
// individual slot's age stay on the original driving clock.
function stream(load,graph,stats,cache){
    const schedule=load('branch-schedule').create(),B=load('branch-preparation');
    const compute=(g,r,held)=>B.prepare(g,{...r,track:rebase(r,r.dateMs,Date.now())},held);
    const slots=B.createSlots?.(compute),done=new WeakMap();
    let latest,rolling=[];
    const clear=()=>{latest=undefined;slots?.clear();};
    const reset=()=>{clear();schedule.reset();};
    function sample(input,motion,end){
        const {fix,now:at,key}=input;
        const s=performance.now(),job=schedule.sample(input);
        stats.scheduleMs.push(performance.now()-s);
        if(!job)return false;
        const {budgetMs,line,trigger}=job;
        assert(input.enabled&&budgetMs>0&&budgetMs<=65);
        const cpu=process.threadCpuUsage?.(),t=performance.now();
        const r={start:point(fix),end,heading:fix.heading,speed:fix.speed,accuracy:fix.accuracy,
            track:motion.track,line,branchKey:key,tollFree:false,endpointExact:false,detour:'auto',
            dateMs:at,mode:'fastest',deadline:Date.now()+budgetMs};
        const result=slots?slots.probe(graph,r,at):compute(graph,r);
        const elapsedMs=performance.now()-t,completed=at+Math.ceil(elapsedMs);
        if(cpu){
            const delta=process.threadCpuUsage(cpu);
            stats.threadCpuMs+=(delta.user+delta.system)/1000;
        }
        const {candidates,attempts,reason}=result;
        assert(candidates.length<=2&&attempts<=2);
        schedule.complete({count:candidates.length,reason,attempts,elapsedMs},completed);
        rolling=rolling.filter(x=>at-x.at<60000);
        rolling.push({at,elapsedMs});
        assert(rolling.length<=4);
        stats.maxRollingCalls=Math.max(stats.maxRollingCalls,rolling.length);
        stats.maxRollingMs=Math.max(stats.maxRollingMs,rolling.reduce((n,x)=>n+x.elapsedMs,0));
        stats.budgetMs.push(budgetMs);
        if(elapsedMs>budgetMs+1)stats.overruns++;
        stats.maxOverageMs=Math.max(stats.maxOverageMs,elapsedMs-budgetMs);
        stats.calls++;stats.attempts+=attempts;stats.ms.push(elapsedMs);
        stats.reused+=result.reused||0;
        if(result.retained||!slots&&!candidates.length&&latest?.key===key&&at-latest.at<20000)stats.retained++;
        add(stats.triggers,trigger);add(stats.reasons,reason);
        if(elapsedMs>=200)clear();
        else if(candidates.length){
            stats.successes++;stats.candidates+=candidates.length;
            for(const h of candidates){add(stats.kinds,h.kind);done.set(h,completed);}
            latest={at,key,candidates};
        }
        return true;
    }
    function hints(key,end,at,motion,consume=false){
        const track=motion?.track;
        const r={branchKey:key,end,track,recovery:true,detour:'auto',mode:'fastest'};
        let offered;
        if(slots)offered=consume?slots.take(graph,r,at):slots.peek(graph,r,at);
        else if(track&&latest?.key===key&&latest.at<track.at(-1).at&&at-latest.at<20000)
            offered=latest.candidates;
        const ready=offered?.filter(h=>done.get(h)<=at);
        if(consume){
            if(ready?.length){
                cache.offered++;
                if(new Set(ready.map(h=>h.kind)).size===2)cache.bothKinds++;
            }else if(latest&&at-latest.at>=20000)cache.expired++;
            else if(track&&latest?.at>=track.at(-1).at)cache.sameFix++;
        }
        const batchAt=latest?.at;
        if(consume)latest=undefined;
        if(!ready?.length)return;
        assert(ready.length<=2);
        for(const h of ready){
            assert((h.fixAt??batchAt)<track.at(-1).at);
            assert(at-(h.preparedAt??batchAt)<20000);
        }
        return {candidates:ready,age:index=>at-(ready[index]?.preparedAt??batchAt)};
    }
    return {sample,hints,reset,clear};
}

function record(arm,cache,hint,v){
    arm.ms.push(v.ms);
    if(v.ready)arm.ready++;
    if(v.accepted)arm.accepted++;else add(arm.declined,v.denied||v.why);
    add(arm.stages,v.trace?.stage);add(arm.details,v.trace?.detail);
    if(hint)add(cache.reasons,v.trace?.branch||v.trace?.stage||'unused');
    if(!v.hit)return;
    assert(hint&&v.ready);
    cache.hits++;
    if(v.accepted)cache.accepted++;
    if(v.retry)cache.retries++;
    cache.ageMs.push(hint.age(v.trace?.branchIndex??0));
}

function replay(trips,records,old=baseline(),diagnose=()=>{},moving=false){
    initSpa();
    const engines=[old('device-routing'),D,D],graphs=[old('road-network'),G,G];
    const before=counters(),withoutCache=counters(),after=counters(),arms=[before,withoutCache,after];
    const prep=preparation(),beforePrep=preparation(),beforeCache=cacheStats();
    const cache={...cacheStats(),sameDuration:0,beforeHitMs:[],coldHitMs:[],afterHitMs:[],
        beforeExpanded:0,coldExpanded:0,afterExpanded:0};
    const report={baseline:tag,records:trips.length,asOf:records[0].asOf,fixes:0,reducedFixes:0,
        reducedFixesEligible:0,reducedActualAttempts:0,seconds:0,corruptions:{probes:{},hits:{}},
        events:0,unpaired:0,paired:0,before,withoutCache,after,cacheEffect:change(),totalEffect:change(),
        beforePreparation:beforePrep,preparation:prep,beforeCache,cache};
    const deferred=[];
    if(moving)report.moving=movingStats();
    for(const [i,{routes,rows,session}] of trips.entries()){
        const now=Date.now(),pack={...records[i].pack,savedAt:now};
        const areas=graphs.map(g=>g.build(pack,now,{device:true}));
        assert.deepEqual(areas[0].edges,areas[1].edges);
        engines.forEach((engine,k)=>engine.prime(areas[k]));
        const {covered}=D.branchContext(areas[2]);
        const movements=[old('moving-recovery').create(),M.create()];
        const streams=[stream(old,areas[0],beforePrep,beforeCache),
            stream(name=>require('../js/'+name),areas[2],prep,cache)];
        const samples=[],matchedFixes=[],initial=routes[0].coordinates.at(-1);
        if(moving)deferred.push(()=>controls(samples,matchedFixes,rows,pack,engines,graphs,old,report.moving,true));
        report.seconds+=Math.round((rows.at(-1).at-rows[0].at)/1000);
        const timeline=[...routes.map((r,id)=>({at:r.at,id,kind:'plan'})),
            ...rows.map(fix=>({at:fix.at,fix,kind:'fix'})),...(session.guidance?.events||[]).filter(e=>
                ['power','turn-lead','reroute-start','reroute-ready','reroute-deferred','route-match'].includes(e.kind))]
            .sort((a,b)=>a.at-b.at);
        let key,line,end,fix,progress,turnAt,last=-Infinity,reduced=false,pending=false,confirmed=false;
        for(const event of timeline){
            const at=event.at;
            if(event.kind==='plan'){
                const route=routes[event.id];
                key=String(event.id);line=route.truncated?null:route.coordinates;end=line?.at(-1);
                progress=turnAt=undefined;
                streams.forEach(s=>s.reset());
            }else if(event.kind==='power'){
                reduced=event.mode==='reduced';
                if(reduced)streams.forEach(s=>s.reset());
            }else if(event.kind==='route-match'){
                confirmed=event.confirmed||event.reroute;
            }else if(event.kind==='turn-lead'){
                if(Number.isFinite(progress)&&Number.isFinite(event.meters))turnAt=progress+event.meters;
            }else if(event.kind==='fix'){
                report.fixes++;
                fix=event.fix;
                movements.forEach(m=>m.observe(fix));
                const motions=movements.map(m=>m.request(at));
                if(reduced)report.reducedFixes++;
                if(moving){
                    const matched=fix.valid&&!confirmed&&!pending;
                    const candidates=streams[1].hints(key,end,at,motions[1])?.candidates;
                    if(candidates&&matched&&Number.isFinite(fix.snapDistance)&&fix.snapDistance<=Math.max(6,1.5*fix.accuracy))
                        matchedFixes.push({fix,end,candidates});
                    if(fix.speed>=8&&at-last>=30000){
                        last=at;
                        const same=end&&end[0]===initial[0]&&end[1]===initial[1];
                        samples.push({fix,end:initial,matched,candidates:same?candidates:null,
                            baselineCandidates:same?streams[0].hints(key,end,at,motions[0])?.candidates:null});
                    }
                }
                if(!end||!point(fix).every(Number.isFinite))continue;
                const pos=projection(line,fix,progress);
                progress=pos.progress;
                if(confirmed||!(progress>=0)||!covered(point(fix))||!covered(end))continue;
                const turnMeters=fix.valid&&turnAt>=progress?turnAt-progress:undefined;
                const input={now:at,fix,key,line,progress,gap:pos.gap,turnMeters,enabled:!reduced&&!pending};
                for(const k of report.fixes%2?[0,1]:[1,0]){
                    if(!motions[k]?.track||!motions[k].origin)continue;
                    if(k===1&&reduced&&!pending)report.reducedFixesEligible++;
                    if(streams[k].sample(input,motions[k],end)&&reduced)report.reducedActualAttempts++;
                }
            }else if(event.kind==='reroute-start'){
                pending=true;
                const motions=movements.map(m=>m.request(at));
                if(event.reason!=='off-route'){streams.forEach(s=>s.clear());continue;}
                report.events++;
                if(!fix||at-fix.at>2000||!end||!point(fix).every(Number.isFinite)||fix.accuracy>20){
                    report.unpaired++;streams.forEach(s=>s.clear());continue;
                }
                report.paired++;
                const hints=[streams[0].hints(key,end,at,motions[0],true),null,
                    streams[1].hints(key,end,at,motions[1],true)];
                const results=[];
                for(const k of report.paired%2?[0,1,2]:[2,1,0]){
                    // 117 already used the live lead check. Keep it on in all three arms.
                    const v=evaluate(engines[k],areas[k],fix,at,end,motions[k?1:0],true,hints[k]?.candidates);
                    record(arms[k],k?cache:beforeCache,hints[k],v);
                    results[k]=v;
                }
                const [base,cold,hot]=results;
                difference(report.cacheEffect,cold,hot);
                difference(report.totalEffect,base,hot);
                if(hot.hit){
                    if(cold.ready&&Math.abs(cold.seconds-hot.seconds)<.001)cache.sameDuration++;
                    cache.beforeHitMs.push(base.ms);cache.coldHitMs.push(cold.ms);cache.afterHitMs.push(hot.ms);
                    cache.beforeExpanded+=base.expanded||0;cache.coldExpanded+=cold.expanded||0;
                    cache.afterExpanded+=hot.expanded||0;
                    const track=motions[1].track,x=fix,destination=end;
                    deferred.push(()=>corruptions(areas[2],x,at,destination,track,hints[2].candidates,report.corruptions));
                }
                diagnose({ordinal:report.paired,base,cold,hot,hintAge:hints[2]?.age(hot.trace?.branchIndex??0)??null});
            }else pending=false;
        }
    }
    for(const run of deferred)run();
    assert.equal(report.reducedActualAttempts,0);
    for(const obj of [...arms,prep,beforePrep,cache,beforeCache])
        for(const [k,v] of Object.entries(obj))if(Array.isArray(v))obj[k]=times(v);
    for(const arm of [beforePrep,prep]){
        for(const k of ['maxRollingMs','maxOverageMs','threadCpuMs'])if(arm[k]!=null)arm[k]=round(arm[k]);
        arm.wallMsPerMinute=round((arm.ms.total+arm.scheduleMs.total)*60/Math.max(1,report.seconds));
    }
    cache.savedMsVsCold=round(cache.coldHitMs.total-cache.afterHitMs.total);
    return report;
}

module.exports={baseline,roadPacks,projection,replay};
if(require.main===module){
    try{
        const args=process.argv.slice(2),[source,...files]=args.filter(v=>v!=='--moving'&&v!=='--cache');
        if(!source||!files.length||files.length>16)throw Error('INPUT');
        const old=baseline(),trips=files.map(file=>decode(fs.readFileSync(file)));
        const records=roadPacks(trips,files,source,args.includes('--cache'),old('auto-roads'));
        console.log(JSON.stringify(replay(trips,records,old,undefined,args.includes('--moving')),null,2));
    }catch{
        console.error('Check app-v1.3.117 tag, matching first-window road data, and complete precise ZIPs.');
        process.exitCode=1;
    }
}
