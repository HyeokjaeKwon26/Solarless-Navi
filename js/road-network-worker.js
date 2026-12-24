importScripts('road-network.js');
let graphReady=null;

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
        // One worker owns one immutable road area. A route can arrive while
        // the startup read is awaiting IndexedDB; both await the same build.
        if (!graphReady) graphReady=(async()=>{
            importScripts('detour-policy.js','nrel-spa.js','solar-physics.js','sun-paths.js','device-endpoints.js','device-routing.js');
            let area=stored?await readStored(stored):pack;
            if(other){
                importScripts('journey-preparation.js','auto-roads.js');
                area=AutoRoads.join(area,await readStored(other));
            }
            return RoadGraph.build(area,Date.now(),{device:true});
        })();
        const deviceGraph=await graphReady;
        if(prime){DeviceRouting.prime?.(deviceGraph);return;}
        if(options?.shadeTiles&&Date.now()+120<options.solarDeadline)try{
            if(!self.ShadeExposure)importScripts('fflate.js','shade-index.js','shade-exposure.js');
            const read=self.ShadeExposure.reader(options.shadeTiles,self.ShadeIndex);
            const month=new Date(options.dateMs).getUTCMonth()+1;
            options.rasterShade=(p,heading,sun,eye)=>self.ShadeExposure.ray(
                read,self.ShadeIndex,p[0],p[1],heading,sun,eye,null,month)?.blocked||0;
        }catch{/* the certified road graph and compact scene are independent */}
        let reason,trace;
        const plan=DeviceRouting.plan(deviceGraph,start,end,{...options,onDecision:(r,t)=>{reason=r;trace=t;}});
        self.postMessage({id,plan,reason,trace});
    }
    catch(e) { self.postMessage({id,error:e.message}); }
};
