/* On-demand map resources only: no area download or speculative prefetch. */
(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;else root.MapCache=api;})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';
    const MAX_BYTES=32*1024*1024,MAX_ENTRIES=1500,MAX_ITEM=2*1024*1024,MAX_AGE=7*86400000;
    const STORES=['meta','data','usage'];
    let dbPromise,disabled=false,generation=0,active=0,pendingWrites=0,offline=false,storageFailed=false,installed=false;const queue=[];
    function allowed(url){try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&['tiles.openfreemap.org','tiles.mapterhorn.com'].includes(u.hostname);}catch{return false;}}
    function native(){return root.Capacitor?.isNativePlatform?.()===true;}
    const byteLimit=()=>root.StorageBudget?.limit('map')||MAX_BYTES;
    function setOffline(value){if(offline===value)return;offline=value;root.dispatchEvent?.(new Event('map-cache-status'));}
    function enabled(){return native()&&!disabled&&(root.MapDetailSettings?.get()||root.NavigationMap?.settings(root.LocalPreferences?.storage||root.localStorage))?.cache!==false;}
    function expiry(headers,now){
        const control=headers.get('cache-control')||'';if(/no-store|private|no-cache/i.test(control))return null;
        const age=Number(headers.get('age'))||0,match=control.match(/(?:^|,)\s*max-age=(\d+)/i);
        const fresh=match?Math.max(0,Number(match[1])-age)*1000:3600000;
        const freshUntil=now+Math.min(MAX_AGE,fresh);
        return {freshUntil,expires:/must-revalidate/i.test(control)?freshUntil:now+MAX_AGE};
    }
    function eviction(rows,newKey,newSize,maxBytes=MAX_BYTES,maxEntries=MAX_ENTRIES,now=Date.now()){
        const kept=rows.filter(r=>r.key!==newKey),remove=kept.filter(r=>r.expires<=now).map(r=>r.key),live=kept.filter(r=>r.expires>now).sort((a,b)=>a.used-b.used);
        let size=live.reduce((n,r)=>n+r.size,0)+newSize,count=live.length+1;
        while((size>maxBytes||count>maxEntries)&&live.length){const row=live.shift();remove.push(row.key);size-=row.size;count--;}
        return remove;
    }
    function database(){
        if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
            if(!root.indexedDB){reject(Error('CACHE_UNAVAILABLE'));return;}
            let settled=false;const timer=setTimeout(()=>{settled=true;reject(Error('CACHE_OPEN_TIMEOUT'));},2000);
            const req=root.indexedDB.open('solarless-map-cache-v1',2);
            req.onupgradeneeded=event=>{
                const db=req.result;
                const meta=event.oldVersion?req.transaction.objectStore('meta'):db.createObjectStore('meta',{keyPath:'key'});
                if(!event.oldVersion)db.createObjectStore('data');
                meta.createIndex('used','used');
                meta.createIndex('expires','expires');
                // Scan only metadata once on upgrade. Indexes, totals and schema
                // commit together, leaving the existing tile payloads untouched.
                const usage=db.createObjectStore('usage'),rows=meta.getAll();
                rows.onsuccess=()=>usage.put({count:rows.result.length,bytes:rows.result.reduce((sum,row)=>sum+row.size,0)},'total');
            };
            req.onsuccess=()=>{if(settled){req.result.close();return;}settled=true;clearTimeout(timer);req.result.onversionchange=()=>req.result.close();resolve(req.result);};req.onerror=()=>{settled=true;clearTimeout(timer);reject(req.error);};
        }).catch(error=>{storageFailed=true;throw error;});return dbPromise;
    }
    async function read(key,timeoutMs=500){
        try{const db=await database();return await new Promise((resolve,reject)=>{
            const tx=db.transaction(STORES,'readwrite'),meta=tx.objectStore('meta'),r=meta.get(key);let result=null;
            const timer=setTimeout(()=>{try{tx.abort();}catch{}resolve(null);},timeoutMs);
            r.onsuccess=()=>{try{const row=r.result;if(!row)return;if(row.expires<=Date.now()){
                if(!root.StorageBudget?.protected()){
                    const usage=tx.objectStore('usage'),total=usage.get('total');
                    total.onsuccess=()=>{
                        if(root.StorageBudget?.protected())return;
                        meta.delete(key);tx.objectStore('data').delete(key);
                        usage.put({count:total.result.count-1,bytes:total.result.bytes-row.size},'total');
                    };
                }
                return;
            }
                const body=tx.objectStore('data').get(key);body.onsuccess=()=>{try{if(body.result){result={...row,body:body.result};meta.put({...row,used:Date.now()});}}catch{tx.abort();}};}catch{tx.abort();}};
            tx.oncomplete=()=>{clearTimeout(timer);resolve(result);};tx.onerror=tx.onabort=()=>{clearTimeout(timer);reject(tx.error);};
        });}catch{storageFailed=true;return null;}
    }
    // Serialize replacement, expired removal, LRU eviction and byte accounting
    // in one transaction. No in-memory totals can drift after a failed commit.
    function update(db,entry){
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(STORES,'readwrite');
            const meta=tx.objectStore('meta'),data=tx.objectStore('data'),usage=tx.objectStore('usage');
            const previous=entry&&meta.get(entry.key),total=usage.get('total');
            // During navigation an eviction would reject this write. Probe
            // only enough rows to exclude a same-key replacement.
            const protectedData=root.StorageBudget?.protected();
            const expired=meta.index('expires').getAll(IDBKeyRange.upperBound(Date.now()),protectedData?2:MAX_ENTRIES);
            tx.oncomplete=()=>resolve(true);
            tx.onabort=()=>reject(tx.error);
            expired.onsuccess=()=>{
                if(protectedData&&expired.result.some(row=>row.key!==entry?.key))return;
                const limit=byteLimit(),replacement=previous?.result,size=entry?.body.byteLength||0;
                if(size>limit)return;
                let {bytes,count}=total.result;
                if(entry){bytes+=size-(replacement?.size||0);if(!replacement)count++;}
                const removals=new Set();
                const over=()=>count>MAX_ENTRIES||bytes>limit;
                function discard(row){
                    if(row.key===entry?.key||removals.has(row.key))return;
                    removals.add(row.key);count--;bytes-=row.size;
                }
                function commit(){
                    if(entry&&(entry.token!==generation||!enabled()))return;
                    if(removals.size&&root.StorageBudget?.protected())return;
                    try{
                        for(const key of removals){meta.delete(key);data.delete(key);}
                        if(entry){
                            meta.put({key:entry.key,size,used:Date.now(),...entry.times});
                            data.put(entry.body,entry.key);
                        }
                        if(entry||removals.size)usage.put({count,bytes},'total');
                    }catch{tx.abort();}
                }
                for(const row of expired.result)discard(row);
                if(!over()){commit();return;}
                if(protectedData||root.StorageBudget?.protected())return;
                const oldest=meta.index('used').openCursor();
                oldest.onsuccess=()=>{
                    const cursor=oldest.result;
                    if(!cursor)return;
                    discard(cursor.value);
                    if(over())cursor.continue();else commit();
                };
            };
        });
    }
    async function write(key,body,times,token){
        if(!times||body.byteLength>MAX_ITEM||!body.byteLength||token!==generation||!enabled()||pendingWrites>=4)return;
        // MapLibre transfers/detaches the returned buffer in its worker. Copy
        // synchronously before awaiting IDB; at most four bounded copies exist.
        body=body.slice(0);pendingWrites++;
        try{const db=await database();if(token!==generation||!enabled())return;await update(db,{key,body,times,token});}
        catch{storageFailed=true;}finally{pendingWrites--;}
    }
    function slot(signal){return new Promise((resolve,reject)=>{
        const abort=()=>{const i=queue.indexOf(job);if(i>=0)queue.splice(i,1);reject(new DOMException('Aborted','AbortError'));};
        const job=()=>{signal?.removeEventListener('abort',abort);if(signal?.aborted){abort();return;}active++;resolve(()=>{active--;queue.shift()?.();});};
        if(signal?.aborted){abort();return;}if(active<4)job();else{queue.push(job);signal?.addEventListener('abort',abort,{once:true});}
    });}
    async function resource(url,signal){
        if(!allowed(url))throw Error('MAP_RESOURCE_NOT_ALLOWED');const token=generation,use=enabled(),cached=use?await read(url):null;
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        if(cached&&(cached.freshUntil>Date.now()||root.navigator?.onLine===false)){if(root.navigator?.onLine===false)setOffline(true);return cached.body;}
        const release=await slot(signal),controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(abort,8000);
        try{
            // Both allowlisted providers support CORS. Use WebView fetch directly
            // so AbortController cancels the actual tile transfer, not a native proxy.
            const fetcher=root.CapacitorWebFetch||root.fetch;
            if(signal?.aborted)abort();const response=await fetcher.call(root,url,{signal:controller.signal,credentials:'omit'});
            if(!response.ok){const error=Error('MAP_HTTP_'+response.status);error.status=response.status;throw error;}
            const body=await response.arrayBuffer();if(signal?.aborted)throw new DOMException('Aborted','AbortError');setOffline(false);
            if(use)void write(url,body,expiry(response.headers,Date.now()),token);return body;
        }catch(error){
            if(signal?.aborted)throw error;
            if(cached&&cached.expires>Date.now()&&(!error.status||error.status>=500||error.status===429)){setOffline(true);return cached.body;}
            throw error;
        }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);release();}
    }
    function configure(gl){
        if(installed||!gl?.addProtocol)return;installed=true;
        gl.addProtocol('solarless-map',async(params,controller)=>{
            const url=decodeURIComponent(params.url.slice('solarless-map://'.length)),body=await resource(url,controller.signal);
            return {data:params.type==='json'?JSON.parse(new TextDecoder().decode(body)):params.type==='string'?new TextDecoder().decode(body):body};
        });
    }
    function transformRequest(url){return {url:installed&&enabled()&&allowed(url)?'solarless-map://'+encodeURIComponent(url):url};}
    async function stats(){try{const db=await database();return await new Promise((resolve,reject)=>{const r=db.transaction('usage').objectStore('usage').get('total');r.onsuccess=()=>resolve({...r.result,maxBytes:byteLimit(),offline,storageFailed,native:native()});r.onerror=()=>reject(r.error);});}catch{return {bytes:0,count:0,maxBytes:byteLimit(),offline,storageFailed:true,native:native()};}}
    async function trim(){if(root.StorageBudget?.protected())return false;return update(await database());}
    async function clear(){if(root.StorageBudget?.protected())return false;root.StartupMap?.clear();generation++;try{const db=await database();if(root.StorageBudget?.protected())return false;await new Promise((resolve,reject)=>{const tx=db.transaction(STORES,'readwrite');tx.objectStore('meta').clear();tx.objectStore('data').clear();tx.objectStore('usage').put({count:0,bytes:0},'total');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});setOffline(false);storageFailed=false;return true;}catch{return false;}}
    // Terrain shares map eviction, opt-out, age and the user's clear-cache generation.
    function terrainStore(){
        if(!enabled())return null;
        const token=generation;
        // These reads already run beside the route fetch. Allow cold WebViews
        // to drain the startup queue without slowing normal map tile reads.
        return {get:async id=>(await read(id,2000))?.body,async put(id,bytes){
            // A burst of ordinary map tiles can fill every write slot. Give
            // terrain a short chance to persist, without exceeding four writes
            // or restoring anything after clear/disable.
            for(let i=0;i<10&&pendingWrites>=4;i++){
                if(token!==generation||!enabled())return;
                await new Promise(resolve=>setTimeout(resolve,35));
            }
            const expires=Date.now()+MAX_AGE;
            return write(id,bytes,{expires,freshUntil:expires},token);
        }};
    }
    return {terrainStore,MAX_BYTES,MAX_ENTRIES,MAX_AGE,allowed,expiry,eviction,configure,transformRequest,resource,stats,clear,trim,enabled,setDisabled(value){if(value)root.StartupMap?.clear();disabled=!!value;generation++;},status:()=>({offline,storageFailed})};
});
