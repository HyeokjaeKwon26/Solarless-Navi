const {test,expect}=require('@playwright/test');

// A synthetic grid. The accepted route turns left at 90 m, but the fixes
// continue east toward a slower road connecting to the same destination.
const lat=42.36,lng=-71.07,scale=111195*Math.cos(lat*Math.PI/180);
const point=(x,y)=>[lng+x/scale,lat+y/111195];
const node=(id,x,y)=>({type:'node',id,lon:point(x,y)[0],lat:point(x,y)[1]});
const way=(id,nodes,maxspeed='50')=>({type:'way',id,nodes,
    tags:{name:'Street '+id,highway:'residential',maxspeed}});
const destination=point(560,520);
const elements=[node(1,-50,0),node(2,90,0),node(3,415,0),node(4,90,520),node(5,415,520),node(6,640,520),
    way(10,[1,2]),way(20,[2,4]),way(30,[2,3],'20'),way(40,[3,5]),way(50,[4,5,6])];

test('the live GPS loop prepares a missed turn and recovers on the actual forward road without OSRM',async({page})=>{
    const errors=[],routes=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.hostname==='127.0.0.1')return route.continue();
        const json=data=>route.fulfill({json:data});
        if(url.hostname==='overpass.private.coffee')return json({elements});
        if(url.hostname==='photon.komoot.io')return json({features:[{geometry:{type:'Point',coordinates:destination},
            properties:{name:'Alpha',city:'Boston',country:'United States'}}]});
        if(url.pathname==='/search')return json([{name:'Alpha',display_name:'Alpha, Boston',lon:destination[0],lat:destination[1]}]);
        if(url.pathname==='/reverse')return json({display_name:'Test St, Boston',address:{country_code:'us'}});
        if(url.pathname.startsWith('/route/v1/driving/'))routes.push(url.pathname);
        return route.abort();
    });
    await page.addInitScript(({lat,lng,scale})=>{
        localStorage.setItem('solarless_last_route_mode','fastest');
        localStorage.setItem('solarless_driving_3d','false');
        let id=0,x=0;
        const watches=new Map();
        const fix=()=>({timestamp:Date.now(),coords:{latitude:lat,longitude:lng+x/scale,accuracy:3,heading:90,
            speed:x?20:0,altitude:0,altitudeAccuracy:5}});
        Object.defineProperty(navigator,'geolocation',{value:{
            getCurrentPosition(success){setTimeout(()=>success(fix()),0);},
            watchPosition(success){const i=++id;watches.set(i,success);setTimeout(()=>watches.get(i)?.(fix()),0);return i;},
            clearWatch(i){watches.delete(i);}
        }});
        window.drive=meters=>{x=meters;for(const cb of watches.values())cb(fix());};
    },{lat,lng,scale});
    await page.goto('./');
    await page.evaluate(async({lat,lng})=>{
        await RoadPack.init();
        await RoadPack.save({lat,lng},3);
        const prepare=RoadPack.prepareBranches,plan=RoadPack.devicePlan;
        window.observed={probes:[],recoveries:[]};
        RoadPack.prepareBranches=async(a,b,options)=>{
            const stats=await prepare(a,b,options);
            observed.probes.push({key:options.branchKey,lng:a.lng,count:stats.count,reason:stats.reason});
            return stats;
        };
        RoadPack.devicePlan=async(a,b,options)=>{
            const result=await plan(a,b,options);
            if(options.recovery)observed.recoveries.push({key:options.branchKey,lng:a.lng,
                origin:result?.waypoints[0].location[0],hit:result?.search?.branchHit});
            return result;
        };
    },{lat,lng});
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role="option"]').first().click();
    await page.locator('#btn-review-confirm').click();
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false');
    // Actual cadence also exercises GPS age checks in the background worker.
    for(let m=15;m<=255;m+=15){
        await page.waitForTimeout(750);
        const recovered=await page.evaluate(x=>{drive(x);return observed.recoveries.length;},m);
        if(recovered)break;
    }
    const {probes,recoveries}=await page.evaluate(()=>observed);
    const branch=probes.find(p=>p.count&&p.lng<point(90,0)[0]);
    expect(branch,JSON.stringify({errors,routes,probes,recoveries})).toBeTruthy();
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({key:branch.key,hit:true});
    expect(recoveries[0].lng).toBeGreaterThan(point(90,0)[0]);
    expect(recoveries[0].origin).toBeCloseTo(recoveries[0].lng,6);
    expect(routes).toEqual([]);
    expect(errors).toEqual([]);
});
