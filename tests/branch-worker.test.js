'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),{createHash,webcrypto}=require('node:crypto');
const G=require('../js/road-network');
const read=name=>fs.readFileSync(__dirname+'/../js/'+name,'utf8');
const start={lng:.0003,lat:0},end={lng:.0038,lat:.001},after={lng:.00135,lat:0};
function options(p,now){
    const track=[-2,-1,0].map(i=>({...p,lng:p.lng+i*.00009,accuracy:3,speed:36,heading:90,at:now+i*1000}));
    return {track,heading:90,speed:36,accuracy:3,dateMs:now,mode:'fastest',branchKey:'session-1:leg-1',
        line:[[start.lng,0],[.001,0],[.001,.001],[.003,.001],[end.lng,end.lat]],
        endpointAccess:true,minLead:{speed:36,accuracy:3,at:now}};
}

// Execute the real page and worker with separate, structured-cloned messages.
// Explicit timer turns allow deterministic races without sleeping for 20 s.
async function session({automatic=false,cold=false}={}){
    let now=Date.now(),ready;
    class Clock extends Date{static now(){return now;}}
    const warm=new Promise(resolve=>{ready=resolve;});
    const r=1500/111195,bounds=[-r,-r,r,r];
    const node=(id,lon,lat)=>({type:'node',id,lon,lat});
    const way=(id,nodes)=>({type:'way',id,nodes,tags:{name:'Street '+id,highway:'residential'}});
    const elements=[node(1,0,0),node(2,.001,0),node(3,.003,0),node(4,.001,.001),node(5,.003,.001),node(6,.004,.001),
        way(10,[1,2,3]),way(20,[2,4]),way(30,[3,5]),way(40,[4,5,6])];
    const sha256=createHash('sha256').update(JSON.stringify([bounds,elements])).digest('hex');
    const saved={version:1,bounds,elements,savedAt:now,sha256};
    const records=automatic?{automatic:saved,'automatic-index':{
        bounds,savedAt:now,sha256,size:2048,disk:1024,entryCount:elements.length}}:{local:saved};
    const calls={reads:0,workers:0,sent:[],returned:[],plans:[],imports:[]};
    const request=result=>{const req={result};queueMicrotask(()=>req.onsuccess());return req;};
    const indexedDB={open:()=>request({close(){},transaction:()=>({objectStore:()=>({
        get(key){calls.reads++;return request(records[key]??null);}
    })})})};
    const jobs=new Map();
    const turn=ms=>{
        const job=[...jobs].find(([,delay])=>delay===ms)?.[0];
        if(job){jobs.delete(job);job();}
        return !!job;
    };
    let ctx;
    class Worker {
        constructor(){
            calls.workers++;
            ctx=vm.createContext({indexedDB,TextEncoder,crypto:webcrypto,Date:Clock,
                setTimeout(fn,ms){jobs.set(fn,ms);return fn;},clearTimeout:fn=>jobs.delete(fn),
                postMessage:data=>{
                    calls.returned.push(data);
                    this.onmessage?.({data:structuredClone(data)});
                    if(data.ready)ready();
                },
                importScripts(...files){
                    for(const name of files){calls.imports.push(name);vm.runInContext(read(name),ctx);}
                }});
            ctx.self=ctx;
            vm.runInContext(read('road-network-worker.js'),ctx);
        }
        postMessage(data,transfer=[]){calls.sent.push(data);ctx.onmessage({data:structuredClone(data,{transfer})});}
        terminate(){jobs.clear();}
    }
    const style=new Set();
    const document={visibilityState:cold?'hidden':'visible',body:{classList:{contains:key=>style.has(key)}},
        getElementById:()=>null,addEventListener(){}};
    const window={document,navigator:{deviceMemory:4,connection:{}},localStorage:{getItem:()=>null}};
    if(automatic)window.AutoRoads=require('../js/auto-roads');
    const timers=new Map();
    vm.runInNewContext(read('road-pack.js'),{Worker,indexedDB,crypto:webcrypto,TextEncoder,window,Date:Clock,AbortController,MessageChannel,
        RoadGraph:G,OfflineCatalog:{build:()=>[]},document,
        setTimeout:(fn,ms)=>{timers.set(fn,ms);return fn;},clearTimeout:fn=>timers.delete(fn)});
    const api=window.RoadPack;
    assert.equal((await api.prepareBranches(start,end,options(start,now))).reason,'cold');
    assert.equal(calls.reads+calls.workers,0);
    await api.init();
    if(cold){
        assert.equal(calls.workers,0);
        assert.ok(await api.devicePlan(start,end,options(start,now)));
        document.visibilityState='visible';
    }
    api.guidance(start,end);
    if(!cold)await warm;
    assert.equal(api.warmCoverage(start,end),true);
    const device=ctx.DeviceRouting;
    ctx.DeviceRouting={...device,plan(g,s,e,o){calls.plans.push(o);return device.plan(g,s,e,o);}};
    const propose=(changes={})=>api.prepareBranches(start,end,{...options(start,now),...changes});
    const run=()=>{const result=propose();assert.equal(turn(0),true);return result;};
    const recover=(changes={},dest=end)=>{
        const request=options(after,now);
        if(changes.heading===270)for(const p of request.track){p.heading=270;p.lng=2*after.lng-p.lng;}
        return api.devicePlan(after,dest,{...request,recovery:true,...changes});
    };
    return {api,ctx,turn,timers,calls,propose,run,recover,style,window,advance:ms=>{now+=ms;}};
}

test('a local branch stays inside the verified worker until a live fix requests recovery',async()=>{
    const {api,calls,timers,run,recover,advance}=await session();
    const reads=calls.reads,imports=calls.imports.length;
    assert.ok(calls.imports.indexOf('device-routing.js')<calls.imports.indexOf('branch-preparation.js'));
    const stats=await run();
    assert.deepEqual(Object.keys(stats).sort(),['attempts','count','elapsedMs','reason']);
    assert.equal(stats.count,1,JSON.stringify(stats));
    assert.equal(calls.returned.at(-1).branchStats.count,1);
    assert.deepEqual(Object.keys(calls.returned.at(-1)).sort(),['branchStats','id']);
    advance(12000);
    let trace;
    const plan=await recover({onDecision:(_,t)=>{trace=t;}});
    assert.equal(calls.plans.at(-1).cachedBranches?.length,1);
    assert.equal(calls.plans.at(-1).minLead.speed,36);
    assert.equal(trace.stage,'branch-hit',JSON.stringify(trace));
    assert.equal(plan.source,'device');
    assert.equal(plan.search.expanded,0);
    assert.equal(plan.search.branchHit,true);
    assert.equal(plan.routes[0].edgeIds,undefined);
    assert.ok(G.distance(plan.routes[0].geometry.coordinates[0],[after.lng,after.lat])<.1);
    const ordinary=await recover();
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    assert.deepEqual(plan.routes[0],ordinary.routes[0]);
    assert.equal(calls.reads,reads);assert.equal(calls.workers,1);assert.equal(calls.imports.length,imports);
    assert.equal(timers.size,1);
    api.guidance(null,null);
    assert.equal(timers.size,0);
});

test('ordinary plans and automatic packs can become ready without an additional prime or storage read',async()=>{
    for(const args of [{cold:true},{automatic:true},{cold:true,automatic:true}]){
        const {api,calls,run}=await session(args);
        assert.equal(!!calls.sent[0].prime,!args.cold);
        assert.equal(!!calls.sent[0].stored.auto,!!args.automatic);
        const reads=calls.reads;
        assert.equal((await run()).count,1);
        assert.equal(calls.reads,reads);assert.equal(calls.workers,1);
        assert.equal(calls.sent.length,2);
        api.guidance(null,null);
    }
});

test('a later empty probe preserves a prior candidate without renewing its lifetime',async()=>{
    for(const wait of [3000,8500]){
        const {ctx,run,recover,advance}=await session();
        assert.equal((await run()).count,1);
        advance(11860);
        ctx.BranchPreparation={prepare:()=>({candidates:[],reason:'no-branch',attempts:0})};
        const next=await run();
        assert.equal(next.count,0);assert.equal(next.retained,true);
        advance(wait);
        const plan=await recover();
        assert.equal(!!plan.search.branchHit,wait===3000);
    }
});

test('a fix travelling back toward the junction cannot use the cached forward maneuver',async()=>{
    const {run,recover,calls,advance}=await session();
    assert.equal((await run()).count,1);
    advance(11000);
    let trace;
    await recover({heading:270,onDecision:(_,t)=>{trace=t;}});
    assert.equal(calls.plans.at(-1).cachedBranches?.length,1);
    assert.notEqual(trace.stage,'branch-hit');
});

test('one-shot hints expire, never survive an endpoint or policy change, and cannot be injected by the caller',async()=>{
    const {api,ctx,turn,calls,run,recover,advance}=await session();
    ctx.BranchPreparation={prepare:()=>({candidates:[{},{},{}],reason:'ready',attempts:2})};
    for(const change of [{branchKey:'other'},{mode:'shade'},{detour:2},{maxExtraSec:30},
        {tollFree:true},{endpointExact:true},{recovery:false},{observation:true},{track:[]},{track:options(after,0).track}]){
        assert.equal((await run()).count,2);
        await recover({...change,cachedBranches:[{}]});
        assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    }
    await run();await recover({},{...end,lng:.0037});
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    await run();advance(20000);await recover();
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    await run();assert.equal(turn(20000),true);await recover();
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    await run();api.clearBranches();await recover();
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    assert.ok(calls.plans.at(-1).minLead);
});

test('foreground wins queued work; a cold, constrained or busy worker never prepares branches',async()=>{
    const {api,ctx,calls,turn,window,style,propose,recover,advance}=await session();
    const sent=calls.sent.length;
    for(const key of ['pip-mode','thermal-reduced','battery-saver-active']){
        style.add(key);assert.equal((await propose()).reason,'resource-limit');style.clear();
    }
    window.navigator.connection.saveData=true;
    assert.equal((await propose()).reason,'resource-limit');
    window.navigator.connection.saveData=false;
    assert.equal((await propose({track:[]})).reason,'stale-fix');
    assert.equal((await propose({line:Array(129).fill([0,0])})).reason,'invalid-request');
    assert.equal(calls.sent.length,sent);
    let attempts=0;
    ctx.BranchPreparation={prepare(){attempts++;throw Error('unexpected');}};
    const pending=propose();
    assert.equal((await propose()).reason,'busy');
    const plan=recover();
    assert.equal((await pending).reason,'foreground');
    assert.ok(await plan);assert.equal(turn(0),false);assert.equal(attempts,0);
    const stale=propose();advance(4000);turn(0);
    assert.equal((await stale).reason,'stale-fix');assert.equal(attempts,0);
    const stopped=propose();api.guidance(null,null);
    assert.equal((await stopped).reason,'cleared');
    assert.equal(turn(0),false);assert.equal(calls.workers,1);
});

test('speculation failure and watchdog timeout leave ordinary recovery usable',async()=>{
    const {ctx,timers,turn,calls,run,propose,recover}=await session();
    ctx.BranchPreparation={prepare(){throw Error('internal');}};
    assert.equal((await run()).reason,'preparation-failed');
    const hung=propose();
    const [cancel]=[...timers].find(([,delay])=>delay===200);
    cancel();
    assert.equal((await hung).reason,'time-limit');
    assert.equal(turn(0),false);
    assert.ok(await recover());
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    assert.equal(calls.workers,1);
});

test('a cached branch is never consumed on the observation that created it',async()=>{
    const {run,recover,calls}=await session();
    assert.equal((await run()).count,1);
    const plan=await recover();
    assert.equal(calls.plans.at(-1).cachedBranches,undefined);
    assert.ok(plan&&!plan.search.branchHit);
});

test('review calculation is single use and rejected after edits, expiry and resource limits',async()=>{
    const {api,calls,advance,style}=await session();
    const o={dateMs:Date.now(),mode:'fastest',endpointAccess:true,tollFree:false};
    const warm=async()=>{
        assert.equal(api.prepareReview(start,end,o),true);
        await new Promise(resolve=>setImmediate(resolve));
    };
    await warm();
    const before=calls.sent.length;
    let reason;
    assert.ok(await api.devicePlan(start,end,{...o,onDecision:r=>reason=r}));
    assert.equal(reason,'review-hit');
    assert.equal(calls.sent.length,before);
    for(const changes of [{tollFree:true},{endpointExact:true},{mode:'shade'},{dateMs:o.dateMs+9000},{}]){
        await warm();
        if(!Object.keys(changes).length)advance(9000);
        const count=calls.sent.length;
        await api.devicePlan(start,end,{...o,...changes});
        assert.equal(calls.sent.length,count+1);
    }
    style.add('battery-saver-active');
    assert.equal(api.prepareReview(start,end,o),false);
});

test('automatic guidance graph answers signs without restarting the worker or replacing its planner listener',async()=>{
    const {api,calls,style}=await session({automatic:true});
    const count=calls.reads,workers=calls.workers;
    const abort=new AbortController();
    const roads=await api.guidanceRules(start.lat,start.lng,90,abort.signal);
    assert.equal(roads[0].tags.name,'Street 10');
    assert.equal(roads[0].sign,'forward');
    assert.equal(calls.reads,count);
    assert.equal(calls.workers,workers);
    abort.abort();
    assert.equal(api.guidanceRules(start.lat,start.lng,90,abort.signal),null);
    style.add('thermal-reduced');
    assert.equal(api.guidanceRules(start.lat,start.lng,90,new AbortController().signal),null);
});
