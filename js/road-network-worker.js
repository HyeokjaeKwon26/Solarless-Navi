importScripts('road-network.js');
let graphReady=null,warmGraph=null;

// Only this worker holds speculative routes. They never cross the bridge
// unless the live recovery planner first revalidates a matching candidate.
let prepared=null,queued=null,expiry=null;
function clearBranches(){
    if(queued!==null)clearTimeout(queued);
    if(expiry!==null)clearTimeout(expiry);
    prepared=queued=expiry=null;
}
function branchPolicy({branchKey,tollFree,endpointExact,mode,detour,maxExtraSec}){
    return {branchKey,tollFree:!!tollFree,endpointExact:!!endpointExact,mode,
        detour:detour??'auto',maxExtraSec:Number.isFinite(maxExtraSec)?maxExtraSec:Infinity};
}
function matchingBranches(end,options){
    if(!prepared||!options?.branchKey||prepared.end[0]!==end[0]||prepared.end[1]!==end[1])return;
    const age=Date.now()-prepared.at,policy=branchPolicy(options);
    if(age>=0&&age<20000&&Object.keys(policy).every(k=>prepared.policy[k]===policy[k]))
        return prepared.candidates;
}
function prepareBranches({id,start,end,options}){
    // An unsuccessful probe at the next corner must not erase a still valid
    // prediction. Never extend its lifetime or combine sets across probes.
    if(!matchingBranches(end,options))clearBranches();
    const reply=(reason,attempts=0,count=0,elapsedMs=0)=>
        self.postMessage({id,branchStats:{reason,attempts,count,elapsedMs,
            ...(!count&&prepared?{retained:true}:{})}});
    if(!warmGraph||typeof BranchPreparation==='undefined'||!options?.branchKey)return reply('cold');
    // Yield once so a queued foreground request can cancel this job. No
    // recurring timer, new worker, graph read or remote fallback here.
    queued=setTimeout(()=>{
        queued=null;
        const now=Date.now(),fix=options.track?.at(-1)?.at;
        if(!Number.isFinite(fix)||now-fix>3500||fix-now>300)return reply('stale-fix');
        try{
            const budget=Number.isFinite(options.budgetMs)?Math.max(0,Math.min(65,options.budgetMs)):65;
            const result=BranchPreparation.prepare(warmGraph,{...options,start,end,deadline:now+budget});
            const candidates=result.candidates.slice(0,2);
            if(candidates.length){
                clearBranches();
                prepared={at:now,fix,end,policy:branchPolicy(options),candidates};
                expiry=setTimeout(()=>{prepared=expiry=null;},20000);
            }
            reply(result.reason,result.attempts,candidates.length,Math.max(0,Date.now()-now));
        }catch{reply('preparation-failed');}
    },0);
}
function takeBranches(end,options){
    const candidates=options?.recovery&&options.track?.at(-1)?.at>prepared?.fix?matchingBranches(end,options):undefined;
    clearBranches();
    return candidates;
}

// A saved pack may be 12 MB. Open it here, rather than serializing tens of
// thousands of objects on the UI thread. Match the main thread's verified
// content hash to avoid racing a replacement, deletion or expired download.
async function readStored(key) {
    const get=request=>new Promise((resolve,reject)=>{
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
    const db=await get(indexedDB.open('solarless-road-pack',1));
    let value;
    try { value=await get(db.transaction('packs').objectStore('packs').get(key.auto?'automatic':'local')); }
    finally { db.close(); }
    if (!value||value.savedAt!==key.savedAt||value.sha256!==key.sha256) throw Error('STALE_ROAD_PACK');
    if(value.codec)value=await RoadGraph.decodePack(value);
    const payload=[value.bounds,value.elements];
    if (value.boxes) payload.push(value.boxes);
    const bytes=new TextEncoder().encode(JSON.stringify(payload));
    if (bytes.length>12*1024*1024) throw Error('ROAD_PACK_TOO_LARGE');
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    if ([...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')!==key.sha256)
        throw Error('CORRUPT_PACK');
    if(key.coverage&&JSON.stringify(key.coverage)!==JSON.stringify(value.boxes||[value.bounds]))
        throw Error('CORRUPT_PACK');
    return value;
}

self.onmessage = async event => {
    const {id,pack,start,end,options,device,stored,other,prime} = event.data;
    try {
        if(event.data.clearBranches){clearBranches();return;}
        if(event.data.prepareBranches){prepareBranches(event.data);return;}
        if(event.data.prepare){
            importScripts('journey-preparation.js','auto-roads.js');
            const previous=stored?await readStored(stored):null;
            const result=await AutoRoads.prepare(event.data.prepare,previous,other?await readStored(other):null);
            self.postMessage(result,result.stored.gzip?[result.stored.gzip]:[]);
            return;
        }
        if (!device) {
            self.postMessage({id,route:RoadGraph.build(pack).route(start,end,options)});
            return;
        }
        const cachedBranches=takeBranches(end,options);
        // One worker owns one immutable road area. A route can arrive while
        // the startup read is awaiting IndexedDB; both await the same build.
        if (!graphReady) graphReady=(async()=>{
            importScripts('detour-policy.js','nrel-spa.js','solar-physics.js','sun-paths.js','device-endpoints.js',
                'moving-recovery.js','device-routing.js','branch-preparation.js');
            let area=stored?await readStored(stored):pack;
            if(other){
                importScripts('journey-preparation.js','auto-roads.js');
                area=AutoRoads.join(area,await readStored(other));
            }
            return RoadGraph.build(area,Date.now(),{device:true});
        })();
        const deviceGraph=await graphReady;
        warmGraph=deviceGraph;
        if(prime){DeviceRouting.prime?.(deviceGraph);self.postMessage({id,ready:true});return;}
        if(options?.shadeTiles&&Date.now()+120<options.solarDeadline)try{
            if(!self.ShadeExposure)importScripts('fflate.js','shade-index.js','shade-exposure.js');
            const read=self.ShadeExposure.reader(options.shadeTiles,self.ShadeIndex);
            const month=new Date(options.dateMs).getUTCMonth()+1;
            options.rasterShade=(p,heading,sun,eye)=>self.ShadeExposure.ray(
                read,self.ShadeIndex,p[0],p[1],heading,sun,eye,null,month)?.blocked||0;
        }catch{/* the certified road graph and compact scene are independent */}
        let reason,trace;
        const plan=DeviceRouting.plan(deviceGraph,start,end,{...options,cachedBranches,onDecision:(r,t)=>{reason=r;trace=t;}});
        self.postMessage({id,plan,reason,trace});
    }
    catch(e) { self.postMessage({id,error:e.message}); }
};
