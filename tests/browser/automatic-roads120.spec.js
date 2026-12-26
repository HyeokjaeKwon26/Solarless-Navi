const {test,expect}=require('@playwright/test');

test('a real road worker survives nearby replanning and failed index writes leave the last verified roads usable',async({page})=>{
    const errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    // Load the production scripts from the selected bundle. Only the map
    // provider is virtual. The dedicated workers and IndexedDB are real.
    await page.route('**/road120.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Road job</title>'}));
    const open=async()=>{
        await page.goto('./road120.html');
        for(const file of ['road-network','journey-preparation','auto-roads','road-pack'])
            await page.addScriptTag({url:'./js/'+file+'.js'});
        await page.evaluate(()=>RoadPack.init());
    };
    const first=Promise.withResolvers(),release=Promise.withResolvers();
    const nodes=[1,2,3,4].map(id=>({type:'node',id,lat:0,lon:(id-1)*.01}));
    const road=(id,nodes)=>({type:'way',id,nodes,tags:{highway:'residential',name:'Main'}});
    await page.route('https://**/*',async r=>{
        requests.push(r.request().url());
        const initial=requests.length===1;
        if(initial){first.resolve();await release.promise;}
        await r.fulfill({json:{elements:initial?[...nodes.slice(0,3),road(5,[1,2,3])]:[...nodes.slice(2),road(6,[3,4])]}});
    });
    await open();
    await page.evaluate(()=>RoadPack.auto.select([[0,0],[.01,0],[.02,0]]));
    await first.promise;
    await page.evaluate(()=>RoadPack.auto.select([[.001,0],[.012,.0001],[.02,0]]));
    release.resolve();
    const status=()=>page.evaluate(()=>RoadPack.auto.state);
    await expect.poll(status,{timeout:5000}).toBe('covered');
    const persisted=()=>page.evaluate(async()=>{
        const read=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
        const db=await read(indexedDB.open('solarless-road-pack',1));
        const store=db.transaction('packs').objectStore('packs');
        const [pack,index]=await Promise.all(['automatic','automatic-index'].map(key=>read(store.get(key))));
        db.close();return [pack?.sha256,index?.sha256];
    });
    const verified=await persisted();
    expect(verified[0]).toMatch(/^[\da-f]{64}$/);
    expect(verified[1]).toBe(verified[0]);
    await page.evaluate(()=>{
        const rows=JSON.parse(localStorage.solarless_road_transfers);
        rows[0].at-=50000;
        localStorage.solarless_road_transfers=JSON.stringify(rows);
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,key){
            if(key==='automatic-index')throw new DOMException('Injected write error','DataCloneError');
            return put.call(this,value,key);
        };
        RoadPack.auto.select([[.001,0],[.012,0],[.03,0]]);
    });
    await expect.poll(status,{timeout:9000}).toBe('failed');
    expect(await persisted()).toEqual(verified);
    await open();
    const local=await page.evaluate(async()=>{
        const answer=await RoadPack.devicePlan({lat:0,lng:.001},{lat:0,lng:.019},{mode:'fastest',timeoutMs:1500});
        return answer?.routes[0]?.device;
    });
    expect(local).toBe(true);
    expect(requests).toHaveLength(2);
    expect(errors).toEqual([]);
});
