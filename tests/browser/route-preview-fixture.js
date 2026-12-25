// Only local files and deterministic traffic. No requests reach map services.
async function setup(page) {
    const state={errors:[],typed:[],submitted:[],routes:[]};
    page.on('pageerror',e=>state.errors.push(e.message));
    page.on('dialog',d=>d.accept());
    await page.context().setGeolocation({latitude:42.36,longitude:-71.07,accuracy:5});
    await page.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.hostname==='127.0.0.1')return route.continue();
        const json=data=>route.fulfill({json:data});
        const name=url.searchParams.get('q');
        const point=name==='Beta'?[-71.06,42.375]:[-71.065,42.37];
        if(url.pathname==='/reverse')return json({display_name:'Test Road',address:{country_code:'us'}});
        if(url.hostname==='photon.komoot.io') {
            state.typed.push(name);
            if(name==='Slow' || name==='Unknown')return state.held=route;
            return json({features:[{geometry:{coordinates:point},properties:{name,city:'Boston'}}]});
        }
        if(url.pathname==='/search') {
            state.submitted.push(name);
            return json(name==='Unknown'?[]:[{name,display_name:name+', Boston',lon:point[0],lat:point[1]}]);
        }
        if(url.pathname.startsWith('/route/v1/driving/')) {
            const coords=decodeURIComponent(url.pathname.split('/').pop()).split(';').map(p=>p.split(',').map(Number));
            state.routes.push(coords);
            if(state.holdFirst && state.routes.length===1){state.pending=route;return;}
            const geometry={type:'LineString',coordinates:coords};
            const step=(type,location,distance)=>({name:'Test Road',mode:'driving',geometry,
                maneuver:{type,location,bearing_after:45},distance,duration:distance/10,intersections:[]});
            return json({code:'Ok',waypoints:coords.map(location=>({location})),routes:[
                {distance:1200,duration:120,geometry,legs:[{distance:1200,duration:120,steps:[
                    step('depart',coords[0],1200),step('arrive',coords.at(-1),0)]}]}]});
        }
        return route.abort();
    });
    await page.goto('./');
    return state;
}

async function choose(page,name) {
    await page.locator('#destination-input').fill(name);
    await page.locator('#destination-results [role=option]').first().click();
    await page.locator('#btn-review-confirm').click();
}

module.exports={setup,choose};
