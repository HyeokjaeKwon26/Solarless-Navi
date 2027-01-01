const { test, expect } = require('@playwright/test');

async function boot(page,mode='fine'){
    const base=new URL('./',test.info().project.use.baseURL);
    await page.route('**/launch-test',r=>r.fulfill({contentType:'text/html',body:'<div id="map"></div>'}));
    await page.goto(new URL('launch-test',base).href);
    const script=file=>page.addScriptTag({url:new URL('js/'+file+'.js',base).href});
    await script('startup-location');
    await page.evaluate(mode=>{
        const now=Date.now();
        const point={lat:42,lng:-71,timestamp:now,accuracy:85};
        localStorage.solarless_map_hint_v1=JSON.stringify(point);
        const image=document.createElement('canvas').toDataURL('image/webp');
        localStorage.solarless_start_roads_v1=JSON.stringify({...point,image,
            timestamp:mode==='expired'?now-43200001:now,lat:mode==='far'?41:42});
        if(mode==='disabled')localStorage.solarless_map_details='{"cache":false}';
        window.calls=[];
        window.MapProvider={createRoadLayers:()=>({vectorSupported:false})};
        window.Capacitor={getPlatform:()=> 'android',Plugins:{Pip:{
            getLocationPermissionState:async()=>({granted:mode!=='denied',fine:!['denied','coarse'].includes(mode),elapsedMs:750}),
            getMapHint:async()=>null
        }}};
        Object.defineProperty(navigator,'geolocation',{value:{
            getCurrentPosition:(ok,err,options)=>calls.push({ok,err,options})
        }});
    },mode);
    await script('startup-map');
    await script('launch-roads');
}

test('startup preview shares fresh requests, then discards the sketch on permission change',async({page})=>{
    await boot(page);
    await expect(page.locator('#launch-map-sketch')).toBeVisible();
    expect(await page.evaluate(async()=>{
        const before=StartupMap.stats.fix;
        calls[1].ok({timestamp:Date.now(),coords:{latitude:42.001,longitude:-71,accuracy:6}});
        await Promise.resolve();
        StartupMap.claim();
        const fix=await StartupMap.acquire(()=>{});
        const stamp=StartupMap.token();
        const cached=JSON.parse(localStorage.solarless_start_roads_v1);
        StartupMap.confirm({fine:false,granted:true});
        StartupMap.confirm({fine:true,granted:true});
        StartupMap.save(cached,stamp);
        return [before??null,calls.map(c=>c.options.enableHighAccuracy),fix.coords.latitude,
            StartupMap.stats.fix<=StartupMap.stats.app,!!localStorage.solarless_start_roads_v1];
    })).toEqual([null,[false,true],42.001,true,false]);
    await expect(page.locator('#launch-map-sketch')).toHaveCount(0);
});

for(const mode of ['denied','coarse','expired','far','disabled']){
    test('startup preview rejects '+mode+' cached roads',async({page})=>{
        await boot(page,mode);
        expect(await page.evaluate(()=>[calls.length,!!localStorage.solarless_start_roads_v1])).toEqual([mode==='denied'?0:2,false]);
        await expect(page.locator('#launch-map-badge')).toHaveCount(0);
    });
}

test('startup bridge refreshes stale fixes and never promotes a hint',async({page})=>{
    await boot(page);
    expect(await page.evaluate(async()=>{
        const now=Date.now;
        try{
            const t=now();
            calls[0].ok({timestamp:t,coords:{latitude:42,longitude:-71,accuracy:5}});
            Date.now=()=>t+3500;
            StartupMap.claim();
            const fresh=StartupMap.acquire(()=>{});
            await Promise.resolve();
            calls[2].ok({timestamp:Date.now(),coords:{latitude:42.002,longitude:-71,accuracy:4}});
            return [(await fresh).coords.latitude,calls.length];
        }finally{Date.now=now;}
    })).toEqual([42.002,4]);
});

test('startup roads use only base geometry and restore deferred layers',async({page})=>{
    await boot(page);
    expect(await page.evaluate(async()=>{
        const layers=['transportation','water','building','poi','route'].map((id,i)=>({
            id,source:i===4?'navigation':'openmaptiles','source-layer':id,type:['line','fill','fill','symbol','line'][i]
        }));
        let ids,load;
        const visibility=[];
        const gl={getZoom:()=>15,getStyle:()=>({layers}),getLayer:id=>layers.find(l=>l.id===id),
            setLayoutProperty:(id,k,v)=>visibility.push([id,v]),once:(k,f)=>{load=f;},
            project:([x,y])=>({x,y}),queryRenderedFeatures:(_,opts)=>{
                ids=opts.layers;
                return [0,1,2,3].map(y=>({layer:layers[0],properties:{class:'primary'},
                    geometry:{type:'LineString',coordinates:[[-50,y],[50,y]]}}));
            }};
        const image=LaunchRoads.draw(gl,{lat:0,lng:0},false);
        LaunchRoads.stage(gl,()=>true);
        load();await new Promise(requestAnimationFrame);
        return [ids,image.width,image.height,visibility];
    })).toEqual([['transportation','water'],512,768,[['building','none'],['poi','none'],['building',null],['poi',null]]]);
});
