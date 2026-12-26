const {test,expect}=require('@playwright/test');

// A fresh browser context per test, with the application's real IndexedDB and no live map.
test.beforeEach(async({page})=>{
    await page.route('**/cache120.html',r=>r.fulfill({
        contentType:'text/html',body:'<!doctype html><script src="./js/map-cache.js"></script>'
    }));
    await page.goto('./cache120.html');
    await page.evaluate(()=>{
        window.Capacitor={isNativePlatform:()=>true};
        window.MapDetailSettings={get:()=>({cache:true})};
        window.control={protected:false,limit:32*1024*1024};
        window.StorageBudget={protected:()=>control.protected,limit:()=>control.limit};
        window.seedLegacy=async(count,expired=0)=>{
            const db=await new Promise((resolve,reject)=>{
                const r=indexedDB.open('solarless-map-cache-v1',1);
                r.onupgradeneeded=()=>{
                    r.result.createObjectStore('meta',{keyPath:'key'});
                    r.result.createObjectStore('data');
                };
                r.onsuccess=()=>resolve(r.result);
                r.onerror=()=>reject(r.error);
            });
            await new Promise((resolve,reject)=>{
                const tx=db.transaction(['meta','data'],'readwrite'),now=Date.now();
                for(let i=0;i<count;i++){
                    const key='old-'+i,expires=i<expired?now-100:now+600000;
                    tx.objectStore('meta').put({key,used:now-count+i,expires,freshUntil:expires,size:4096});
                    tx.objectStore('data').put(new ArrayBuffer(4096),key);
                }
                tx.oncomplete=resolve;
                tx.onabort=()=>reject(tx.error);
            });
            db.close();
        };
    });
});

test('full legacy map cache keeps its tiles and makes space without a scan for each write',async({page})=>{
    const result=await page.evaluate(async()=>{
        await seedLegacy(1500);
        const before=await MapCache.stats(),store=MapCache.terrainStore();
        const preserved=(await store.get('old-0'))?.byteLength;
        let rows=0,cursors=0,gets=0;
        const patch=(proto,key,count)=>{
            const fn=proto[key];
            proto[key]=function(...args){
                const r=fn.apply(this,args);
                if((this.objectStore||this).name==='meta')r.addEventListener('success',()=>count(r.result));
                return r;
            };
            return ()=>{proto[key]=fn;};
        };
        const restore=[IDBObjectStore.prototype,IDBIndex.prototype].flatMap(proto=>[
            patch(proto,'getAll',r=>rows+=r.length),
            patch(proto,'openCursor',r=>cursors+=Number(!!r)),
            patch(proto,'get',()=>gets++)
        ]);
        const ms=[];
        try{
            // Same writer as vector tiles, awaited so we measure through commit, not fetch.
            for(let i=0;i<35;i++){
                const start=performance.now();
                await store.put('tile-'+i,new ArrayBuffer(4096));
                if(i>=5)ms.push(performance.now()-start);
                if(i===4)rows=cursors=gets=0;
            }
        }finally{restore.forEach(fn=>fn());}
        ms.sort((a,b)=>a-b);
        const after=await MapCache.stats();
        return {before,after,preserved,rows,cursors,gets,median:ms[14],p95:ms[28],
            touched:!!await store.get('old-0'),evicted:!await store.get('old-1'),
            last:(await store.get('tile-34'))?.byteLength};
    });
    const {rows,cursors,gets,median,p95}=result;
    console.log('30 map writes with 1,500 cached entries',JSON.stringify({rows,cursors,gets,median,p95}));
    for(const stats of [result.before,result.after])expect(stats).toMatchObject({count:1500,bytes:6144000,storageFailed:false});
    expect(result).toMatchObject({preserved:4096,touched:true,evicted:true,last:4096,rows:0});
    expect(cursors+gets).toBeLessThanOrEqual(150);
});

test('expiry, concurrent replacement, trim, protection and failed writes keep the same byte ledger as tile data',async({page})=>{
    const data=await page.evaluate(async()=>{
        await seedLegacy(3,1);
        const store=MapCache.terrainStore();
        await store.get('old-0');
        const expired=await MapCache.stats();
        await Promise.all([store.put('old-1',new ArrayBuffer(100)),store.put('old-1',new ArrayBuffer(200))]);
        const replaced=await MapCache.stats();
        control.limit=500;
        control.protected=true;
        const trimmed=await MapCache.trim();
        await store.put('protected',new ArrayBuffer(500));
        const during=await MapCache.stats();
        control.protected=false;
        await MapCache.trim();
        const after=await MapCache.stats();
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){
            if(this.name==='data')throw new DOMException('Storage full','QuotaExceededError');
            return put.apply(this,args);
        };
        try{await store.put('failed',new ArrayBuffer(500));}
        finally{IDBObjectStore.prototype.put=put;}
        return {expired,replaced,trimmed,during,after,failed:await MapCache.stats(),
            old:(await store.get('old-1'))?.byteLength,rejected:!await store.get('failed')};
    });
    expect(data.expired).toMatchObject({bytes:8192,count:2});
    expect(data.replaced).toMatchObject({bytes:4296,count:2});
    expect(data.trimmed).toBe(false);
    expect(data.during).toMatchObject({bytes:4296,count:2});
    expect(data.after).toMatchObject({bytes:200,count:1});
    expect(data.failed).toMatchObject({bytes:200,count:1,storageFailed:true});
    expect(data.old).toBe(200);
    expect(data.rejected).toBe(true);
});

test('clear rejects older tile responses, old terrain handles and non-cacheable resources',async({page})=>{
    const stats=await page.evaluate(async()=>{
        const store=MapCache.terrainStore();
        await store.put('before',new ArrayBuffer(100));
        let resume,ready;
        const started=new Promise(resolve=>ready=resolve);
        window.CapacitorWebFetch=()=>new Promise(resolve=>{
            resume=()=>resolve(new Response('late'));ready();
        });
        const url='https://tiles.openfreemap.org/test/';
        const pending=MapCache.resource(url+'late');
        await started;
        await MapCache.clear();
        resume();await pending;
        await store.put('stale',new ArrayBuffer(500));
        window.CapacitorWebFetch=async()=>new Response('private',{headers:{'cache-control':'no-store'}});
        await MapCache.resource(url+'private');
        await MapCache.terrainStore().put('new',new ArrayBuffer(85));
        return MapCache.stats();
    });
    expect(stats).toMatchObject({count:1,bytes:85,storageFailed:false});
});

test('expiry before LRU, changed limits, and a rolled back write leave counters correct after reload',async({page})=>{
    const state=await page.evaluate(async()=>{
        await seedLegacy(4,1);
        const store=MapCache.terrainStore();
        control.limit=8192;
        await store.put('latest',new ArrayBuffer(4096));
        const newest=await store.get('old-3');
        const freed=[await store.get('old-1'),await store.get('old-2')].every(x=>!x);
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){
            const request=put.apply(this,args);
            if(this.name==='data')request.onsuccess=()=>this.transaction.abort();
            return request;
        };
        try{await store.put('rejected',new ArrayBuffer(8192));}
        finally{IDBObjectStore.prototype.put=put;}
        return {newest:newest?.byteLength,freed,stats:await MapCache.stats()};
    });
    expect(state).toMatchObject({newest:4096,freed:true,stats:{count:2,bytes:8192,storageFailed:true}});
    await page.reload();
    expect(await page.evaluate(async()=>{
        window.Capacitor={isNativePlatform:()=>true};
        window.MapDetailSettings={get:()=>({cache:true})};
        const store=MapCache.terrainStore();
        return {stats:await MapCache.stats(),old:(await store.get('old-3'))?.byteLength,
            last:(await store.get('latest'))?.byteLength,rejected:!!await store.get('rejected')};
    })).toMatchObject({stats:{count:2,bytes:8192,storageFailed:false},old:4096,last:4096,rejected:false});
});

test('a protected cache full of expired entries is not rescanned or evicted in a drive',async({page})=>{
    const state=await page.evaluate(async()=>{
        await seedLegacy(100,100);
        control.protected=true;
        await MapCache.stats();
        let rows=0;
        const getAll=IDBIndex.prototype.getAll;
        IDBIndex.prototype.getAll=function(...args){
            const r=getAll.apply(this,args);
            r.addEventListener('success',()=>rows+=r.result.length);
            return r;
        };
        try{await MapCache.terrainStore().put('protected',new ArrayBuffer(8192));}
        finally{IDBIndex.prototype.getAll=getAll;}
        const during=await MapCache.stats();
        control.protected=false;
        await MapCache.trim();
        return {rows,during,trimmed:await MapCache.stats()};
    });
    expect(state.rows).toBeLessThanOrEqual(2);
    expect(state.during).toMatchObject({count:100,bytes:409600});
    expect(state.trimmed).toMatchObject({count:0,bytes:0});
});
