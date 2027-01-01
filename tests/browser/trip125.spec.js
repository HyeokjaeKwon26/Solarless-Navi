const {test,expect}=require('@playwright/test');
const {setup,choose}=require('./route-preview-fixture');
test.setTimeout(35000);

// Feed repeatable fixes into the app's real watch and journey controller.
async function drive(page,{stop=false}={}) {
    await page.addInitScript(()=>{
        localStorage.setItem('solarless_driving_3d','false');
        const watchers=new Set();
        let elapsed=0;
        const now=Date.now.bind(Date);
        Date.now=()=>now()+elapsed;
        const coords={latitude:42.36,longitude:-71.07,speed:0,accuracy:5,heading:20};
        const fix=()=>({coords:{...coords},timestamp:Date.now()});
        Object.defineProperty(navigator,'geolocation',{value:{
            getCurrentPosition(fn){setTimeout(()=>fn(fix()),0);},
            watchPosition(fn){watchers.add(fn);return fn;},
            clearWatch(fn){watchers.delete(fn);}
        }});
        window.emitFix=(fraction=0,ms=0)=>{
            elapsed+=ms;
            Object.assign(coords,{latitude:42.36+.0006*fraction,longitude:-71.07+.0003*fraction,
                speed:fraction>0&&fraction<1?8:0});
            for(const fn of watchers)fn(fix());
        };
    });
    const state=await setup(page);
    await page.route('**/js/journey-controls.js',async route=>{
        const response=await route.fetch();
        await route.fulfill({response,body:await response.text()+`
            // Advance the periodic offer check without aging GPS fixes or
            // advancing unrelated guidance timers by five minutes.
            const createOffer=LiveAlternatives.create;
            window.offerElapsed=0;
            LiveAlternatives.create=api=>createOffer({...api,
                now:()=>api.now()+window.offerElapsed,
                state:()=>{const s=api.state();return {...s,fixAt:s.fixAt+window.offerElapsed};}
            });
            const createTrip=JourneyControls.create;
            JourneyControls.create=api=>{
                window.tripApi=api;
                return window.tripController=createTrip(api);
            };`});
    });
    await page.route('https://photon.komoot.io/**',route=>{
        const name=new URL(route.request().url()).searchParams.get('q');
        const coordinates=name==='Nearby'?[-71.0697,42.3606]:[-71.065,42.37];
        return route.fulfill({json:{features:[{geometry:{coordinates},properties:{name,city:'Boston'}}]}});
    });
    await page.route('**/route/v1/driving/**',route=>{
        const points=decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)).split(';').map(p=>p.split(',').map(Number));
        const start=points[0],end=points.at(-1);
        const coordinates=Array.from({length:41},(_,i)=>start.map((v,k)=>v+(end[k]-v)*i/40));
        const distance=end[1]<42.361?71:1200,duration=distance===71?12:360;
        const geometry={type:'LineString',coordinates};
        const steps=[{name:'Main Road',distance,duration,mode:'driving',geometry,
            maneuver:{type:'depart',location:start,bearing_after:20},intersections:[]},
            {name:'Main Road',distance:0,duration:0,mode:'driving',geometry:{type:'LineString',coordinates:[end,end]},
                maneuver:{type:'arrive',location:end,bearing_before:20},intersections:[]}];
        return route.fulfill({json:{code:'Ok',waypoints:[{location:start},{location:end}],
            routes:[{distance,duration,geometry,legs:[{distance,duration,steps}]}]}});
    });
    await page.reload();
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    if(stop){
        await page.locator('#quick-trip').click();
        await choose(page,'Nearby');
        await expect(page.locator('#bar-dest-text')).toContainText('Nearby');
        await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    }
    await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{
        emitFix();
        const s=tripApi.state();
        return s.live&&s.snapped&&!s.busy;
    })).toBe(true);
    return state;
}

test('arrival summary advances a completed waypoint to the final destination',async({page})=>{
    const state=await drive(page,{stop:true});
    await page.evaluate(()=>{for(const fraction of [.25,.5,.75,1])emitFix(fraction,2500);});
    await expect(page.locator('#hud-next-stop')).toContainText('Alpha');
    await page.locator('#btn-arrival-summary').click();
    await expect(page.locator('#arrival-dest-name')).toContainText('Nearby');
    await page.locator('#btn-arrival-next').click();
    await expect(page.locator('#arrival-modal')).toBeHidden();
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    await expect.poll(()=>page.evaluate(()=>{
        const s=tripApi.state();
        return [s.live,s.free,!!s.route,TripTools.get()];
    })).toEqual([true,false,true,null]);
    expect(state.errors).toEqual([]);
});

test('keeping a live alternative dismisses the offer without replacing the current route',async({page})=>{
    const state=await drive(page);
    await page.evaluate(async()=>{
        const controller=tripController.alternatives;
        window.originalRoute=tripApi.state().route;
        const other=structuredClone(originalRoute.raw);
        for(let i=15;i<40;i++)other.geometry.coordinates[i][0]-=.003*Math.sin(Math.PI*(i-15)/25);
        other.duration=other.legs[0].duration=other.legs[0].steps[0].duration=160;
        other.legs[0].steps[0].geometry=other.geometry;
        await controller.tick();
        window.offerElapsed=301000;
        const analyze=ShadowRouter.fetchAndAnalyzeRoutes;
        ShadowRouter.fetchAndAnalyzeRoutes=(a,b,c,d,options)=>analyze(a,b,c,d,{...options,candidates:[other]});
        try{await controller.tick();}finally{ShadowRouter.fetchAndAnalyzeRoutes=analyze;}
    });
    await expect(page.locator('#alternative-gain')).toContainText('faster');
    await expect(page.locator('.live-alternative-line')).toHaveCount(1);
    await page.locator('#alternative-keep').click();
    await expect(page.locator('#live-alternative')).toBeHidden();
    await expect(page.locator('.live-alternative-line')).toHaveCount(0);
    expect(await page.evaluate(()=>tripApi.state().live&&tripApi.state().route===originalRoute)).toBe(true);
    expect(state.errors).toEqual([]);
});
