// Shared desktop and Android fixture. This function executes inside the WebView.
module.exports=async function exercise(sample){
    const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('lab-road-atlas',1);
        request.onupgradeneeded=()=>request.result.createObjectStore('packs');
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
    let fresh=0,requests=0,ready=0,hits=0,maxBytes=0;
    const req=r=>new Promise((resolve,reject)=>{
        r.onsuccess=()=>resolve(r.result);
        r.onerror=()=>reject(r.error);
    });
    const cache=AtlasCache.create({
        allowed:()=>true,db:()=>db,req,api:RoadAtlas,index:RoadAtlasIndex,
        nation:globalThis.NationAtlas,nationIndex:globalThis.NationIndex,
        downloadAllowed:()=>true,reserve:()=>true,
        fetch:async(url,opts)=>{
            requests++;return fetch('/'+url.split('/').at(-1),opts);
        },
        saved:o=>{maxBytes=Math.max(maxBytes,o.bytes);},
        worker:()=>new Worker('/atlas-worker.js'),ready:()=>ready++
    });
    const elapsedMs=[];
    for(const row of sample){
        const t=performance.now();
        cache.select(row);await cache.warm(row);
        if(cache.use(row))fresh++;
        elapsedMs.push(Math.round(performance.now()-t));
        const calls=requests;
        cache.stop();cache.select(row);await cache.warm(row);
        if(cache.use(row)&&calls===requests)hits++;
    }
    cache.stop();db.close();
    return {fresh,requests,ready,hits,maxBytes,elapsedMs};
};
