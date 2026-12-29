const {test,expect}=require('@playwright/test');

test('two disconnected drives survive restart and the older district routes offline until opt-out',async({page})=>{
    test.setTimeout(40000);
    let calls=0;
    await page.route('**/road123.html',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Road job</title>'}));
    await page.route('https://**/*',r=>{
        const offset=calls++,id=offset*10;
        const elements=[0,1,2].map(i=>({type:'node',id:id+i+1,lon:-71.07+offset+.0025*i,lat:42.36+.005*i}));
        elements.push({type:'way',id:id+5,nodes:[id+1,id+2,id+3],tags:{highway:'residential',name:'Main Street'}});
        return r.fulfill({headers:{'access-control-allow-origin':'*'},json:{elements}});
    });
    async function open(){
        await page.goto('./road123.html');
        for(const file of ['road-network','journey-preparation','auto-roads','road-districts','road-pack'])
            await page.addScriptTag({url:'./js/'+file+'.js'});
        await page.evaluate(()=>RoadPack.init());
    }
    await open();
    for(const offset of [0,1]){
        await page.evaluate(offset=>{
            if(offset){
                const rows=JSON.parse(localStorage.solarless_road_transfers);
                rows[0].at-=50000;
                localStorage.solarless_road_transfers=JSON.stringify(rows);
            }
            RoadPack.auto.select([[-71.07,42.36],[-71.0675,42.365],[-71.065,42.37]].map(([x,y])=>[x+offset,y]));
        },offset);
        await expect.poll(()=>page.evaluate(()=>RoadPack.auto.state),{timeout:12000}).toBe('covered');
    }
    await open();
    const result=await page.evaluate(async()=>{
        Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
        const start={lng:-71.07,lat:42.36},end={lng:-71.065,lat:42.37};
        const plan=await RoadPack.devicePlan(start,end,{mode:'fastest',timeoutMs:2500});
        const stats=await RoadPack.storageStats();
        await RoadPack.setAuto(false);
        return {ready:!!plan?.routes?.[0]?.device,count:stats.count,cleared:(await RoadPack.storageStats()).count,roads:RoadPack.hasRoads};
    });
    expect(calls).toBe(2);
    expect(result).toEqual({ready:true,count:2,cleared:0,roads:false});
});
