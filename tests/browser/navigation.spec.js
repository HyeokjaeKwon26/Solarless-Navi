const { test, expect } = require('@playwright/test');
const { version: mapVersion } = require('maplibre-gl/package.json');

test('device-first route survives reload and verified local planning never sends OSRM coordinates',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    const bytes=require('node:zlib').gunzipSync(require('node:fs').readFileSync(require.resolve('../fixtures/dc-20261216.osm.json.gz')));
    await page.route('https://overpass.private.coffee/api/interpreter',r=>r.fulfill({body:bytes,contentType:'application/json'}));
    await page.goto('./');
    await page.evaluate(async()=>{await RoadPack.init();await RoadPack.save({lat:38.898,lng:-77.032},3);});
    await page.reload();
    const out=await page.evaluate(async()=>{
        await RoadPack.init();
        const a={lng:-77.02838425,lat:38.9037437}, b={lng:-77.0296245,lat:38.8958629};
        const options={preferredRouteRole:'glareFree',viaRequestBudget:2,detourLimit:t=>DetourPolicy.limit('auto',t),
            startHeading:90.39894,passageQuote:r=>({seconds:Math.round(r.durationSec+EtaProgress.departureReserve(r))}),
            disableWeatherRefinement:true,disableLiveSceneFallback:true};
        const events=[];
        const d=await ShadowRouter.fetchAndAnalyzeRoutes(a,b,new Date(Date.UTC(2026,1,16,13,30)),false,
            {...options,onProgress:x=>events.push(x.search?.source)});
        const route=d.routes.fastest;
        return {audit:d.search,source:route.raw.device,events,ends:route.routeSteps.map(x=>x.maneuver.type),
            comparison:d.routes.all.length,seconds:route.passage.durationSec,scored:route.analyzed.segments.length};
    });
    expect(out.audit).toMatchObject({source:'device',network:0,device:'accepted',deviceReason:'ready',
        deviceDecision:{stage:expect.any(String),attempts:expect.any(Number)}});
    expect(out.audit.deviceDecision.attempts).toBeLessThanOrEqual(3);
    expect(out.events.length).toBeGreaterThanOrEqual(2);
    expect(out.events.every(v=>v==='device')).toBe(true);
    expect(out.source).toBe(true);expect(out.comparison).toBeGreaterThan(0);
    expect(out.ends[0]).toBe('depart');expect(out.ends.at(-1)).toBe('arrive');
    expect(out.seconds).toBeGreaterThan(0);expect(out.scored).toBeGreaterThan(1);
    expect(state.routes).toEqual([]);
    const server=await page.evaluate(async()=>{
        const d=await ShadowRouter.fetchAndAnalyzeRoutes({lat:42.33,lng:-71.13},{lat:42.34,lng:-71.12},new Date(),false,
            {viaRequestBudget:0,disableWeatherRefinement:true,disableLiveSceneFallback:true});
        return d.search;
    });
    expect(server).toMatchObject({source:'osrm',device:'no-coverage',network:1,
        deviceEligibility:{eligible:false,reason:'outside-both',source:'none',boxes:0}});
    expect(state.routes).toHaveLength(1);expect(state.errors).toEqual([]);
});

test('requested alternatives compare profiles only during validation and never create an extra server request',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    const sample=await page.evaluate(async()=>{
        let enabled=false,calls=0;
        const events=[];
        FieldJournal.status=()=>({enabled});
        FieldJournal.trace=(op,name,data)=>{if(name==='route-comparison')events.push(data);};
        RoadPack.canPlanDevice=()=>true;
        RoadPack.devicePlan=async(a,b,opt)=>{
            calls++;
            if(!opt.observation)throw Error('Expected observation');
            opt.onDecision('ready');
            return {routes:[{duration:74,distance:421,legs:[{steps:[{},{}]}]}]};
        };
        const run=()=>ShadowRouter.fetchAndAnalyzeRoutes({lat:42.33,lng:-71.13},{lat:42.34,lng:-71.12},new Date(),false,
            {deviceFirst:false,allowCorridor:true,viaRequestBudget:0,reuseOsrmCache:false,disableWeatherRefinement:true,disableLiveSceneFallback:true});
        await run();
        const before=calls;
        enabled=true;
        const result=await run();
        return {before,calls,events,source:result.search.source};
    });
    expect(sample).toMatchObject({before:0,calls:1,source:'osrm'});
    expect(sample.events).toHaveLength(1);
    expect(sample.events[0]).toMatchObject({result:'ready',deviceMeters:421,deviceProfileSec:74});
    expect(Object.values(sample.events[0]).every(x=>typeof x==='number'||x==='ready')).toBeTruthy();
    expect(state.routes).toHaveLength(2);expect(state.errors).toEqual([]);
});

test('shared on-device choices leave one expandable ETA and a usable start on narrow phones',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await captureJourneyControls(page);
    await page.setViewportSize({width:320,height:740});
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.waitForFunction(()=>!journeyTestApi.state().busy);
    await page.evaluate(()=>{
        const r=structuredClone(journeyTestApi.state().route);r.raw.device=true;
        NaviUI.preview(r,{routes:{fastest:r,glareFree:r,shade:r,all:[r]}},'fastest',5,
            ()=>({seconds:400,scenario:{low:360,high:480}}));
    });
    const shared=page.locator('#quick-shared');
    await expect(shared).toContainText('On device');
    await expect(shared).toContainText('6–8 min');
    await expect(page.locator('#quick-fastest')).toBeHidden();
    await shared.click();
    await expect(shared).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('#quick-glareFree')).toBeVisible();
    await expect(page.locator('#quick-shade')).toBeVisible();
    expect(await page.locator('#quick-routes').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
    await shared.click();
    await expect(page.locator('#quick-fastest')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toBeInViewport();
    expect(state.errors).toEqual([]);
});

test('accepted route saves automatically, survives restart, works offline and respects the switch',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    const calls=[];
    await page.route('https://ovp.dresel.systems/api-na/interpreter',async r=>{
        const text=new URLSearchParams(r.request().postData()).get('data');
        if(!text?.includes('(_link)?'))return r.fulfill({json:{elements:[]}});
        calls.push(text);
        await r.fulfill({json:{elements:optionalAreaElements}});
    });
    await page.goto('./');
    await expect(page.locator('#auto-route-roads')).toBeChecked();
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect.poll(()=>page.evaluate(()=>RoadPack.auto.state),{timeout:12000}).toBe('covered');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('restriction');
    expect(calls[0]).not.toContain('Alpha');
    expect(await page.evaluate(()=>!!RoadPack.pack)).toBe(false);
    await page.reload();
    const restored=await page.evaluate(async()=>{
        await RoadPack.init();
        Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
        const start={lng:-71.07,lat:42.36},end={lng:-71.065,lat:42.37};
        const plan=await RoadPack.devicePlan(start,end,{mode:'fastest',timeoutMs:1500});
        const stats=await RoadPack.storageStats();
        return {ready:!!plan?.routes?.[0]?.device,bytes:stats.bytes,count:stats.count};
    });
    expect(restored.ready).toBe(true);
    expect(restored.bytes).toBeGreaterThan(0);
    expect(restored.count).toBe(1);
    await page.locator('#auto-route-roads').evaluate(el=>el.click());
    await expect.poll(()=>page.evaluate(async()=>(await RoadPack.storageStats()).count)).toBe(0);
    await page.reload();
    await expect(page.locator('#auto-route-roads')).not.toBeChecked();
    expect(calls).toHaveLength(1);
    expect(state.errors).toEqual([]);
});

test('automatic extension reuses old roads when a new destination is selected',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    const calls=[];
    await page.route('https://ovp.dresel.systems/api-na/interpreter',async r=>{
        const text=new URLSearchParams(r.request().postData()).get('data');
        if(!text?.includes('(_link)?'))return r.fulfill({json:{elements:[]}});
        calls.push(text);
        const extra=[optionalAreaElements[2],{type:'node',id:4,lat:42.38,lon:-71.06},
            {type:'way',id:11,nodes:[3,4],tags:{highway:'residential',name:'New Street'}}];
        await r.fulfill({json:{elements:calls.length===1?optionalAreaElements:extra}});
    });
    await page.goto('./');
    await selectDestination(page,'Alpha');
    const prepared=()=>expect.poll(()=>page.evaluate(()=>RoadPack.auto.state),{timeout:12000}).toBe('covered');
    await prepared();
    await page.evaluate(()=>{
        const rows=JSON.parse(localStorage.solarless_road_transfers);
        rows[0].at-=50000;
        localStorage.solarless_road_transfers=JSON.stringify(rows);
        RoadPack.auto.select([[-71.0675,42.365],[-71.065,42.37],[-71.06,42.38]]);
    });
    await prepared();
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toEqual(calls[1]);
    expect(await page.evaluate(async()=>{
        const result=await RoadPack.devicePlan({lng:-71.0675,lat:42.365},{lng:-71.06,lat:42.38},
            {mode:'fastest',timeoutMs:1500});
        return !!result?.routes?.[0]?.device;
    })).toBe(true);
    expect(state.errors).toEqual([]);
});

test('journey preparation saves bounded instructions and corridor roads across reload without broad downloads',async({page})=>{
    await page.addInitScript(()=>localStorage.setItem('solarless_auto_roads','false'));
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);let requests=[];
    await page.route('https://overpass.private.coffee/api/interpreter',route=>{requests.push(route.request().postData());return route.fulfill({json:{elements:optionalAreaElements}});});
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#mobile-toggle-panel').click();
    await page.locator('#journey-preparation summary').click();expect(requests.length).toBe(0);
    await page.locator('#btn-prepare-instructions').click();await expect(page.locator('#journey-coverage')).toContainText('Saved turns');expect(requests.length).toBe(0);
    await page.locator('#btn-prepare-corridor').click();await expect(page.locator('#journey-preparation-status')).toContainText('Saved.');await expect.poll(()=>page.evaluate(()=>!!RoadPack.graph)).toBe(true);expect(requests.length).toBe(1);
    const query=new URLSearchParams(requests[0]).get('data');expect(query.match(/way\[highway\]/g).length).toBeGreaterThan(1);expect(query).not.toContain('amenity');
    await page.setViewportSize({width:320,height:740});await page.locator('#journey-preparation summary').scrollIntoViewIfNeeded();await page.screenshot({path:test.info().outputPath('preparation-320.png')});
    const saved=await page.evaluate(()=>RoadPack.journey);await page.reload();await expect.poll(()=>page.evaluate(()=>!!RoadPack.journey)).toBe(true);
    const available=await page.evaluate(({saved})=>{const c=saved.raw.geometry.coordinates;return {same:!!RoadPack.savedRoute({lng:c[0][0],lat:c[0][1]},{lng:saved.destination[0],lat:saved.destination[1]}),other:RoadPack.savedRoute({lng:0,lat:0},{lng:saved.destination[0],lat:saved.destination[1]})};},{saved});
    expect(available.same).toBe(true);
    expect(available.other).toBeNull();
    const resumed = await page.evaluate(async () => {
        Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
        const original = RoadPack.journey.raw;
        const points = original.geometry.coordinates;
        const lng = (points[20][0]+points[21][0])/2;
        const lat = (points[20][1]+points[21][1])/2;
        const fix = {lat,lng,at:Date.now(),heading:RoadGraph.bearing(points[20],points[21]),speed:8,accuracy:3};
        const [endLng,endLat] = RoadPack.journey.destination;
        const result = await ShadowRouter.fetchAndAnalyzeRoutes({lat,lng,courseFix:fix},{lat:endLat,lng:endLng},new Date());
        const route = result.routes.fastest.raw;
        const [depart,turn,arrive] = original.legs[0].steps;
        const via = points[5];
        const inbound = {...depart,distance:depart.distance/2,duration:depart.duration/2,geometry:{coordinates:points.slice(0,6)}};
        const outbound = {...inbound,geometry:{coordinates:points.slice(5,11)},maneuver:{...depart.maneuver,location:via}};
        const marker = {...arrive,geometry:{coordinates:[via,via]},maneuver:{...arrive.maneuver,location:via}};
        const viaRoute = {...original,legs:[{steps:[inbound,marker]},{steps:[outbound,turn,arrive]}]};
        const guidance = await ShadowRouter.fetchAndAnalyzeRoutes({lat:points[0][1],lng:points[0][0]},
            {lat:endLat,lng:endLng},new Date(),false,{candidates:[viaRoute]});
        return {resumed:route.resumedJourney, turns:route.legs[0].steps.map(step=>step.maneuver.type),
            seconds:route.duration, viaTurns:guidance.routes.fastest.maneuvers.map(m=>m.type)};
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.turns).toEqual(['depart','arrive']);
    expect(resumed.viaTurns).toEqual(['turn','arrive']);
    expect(resumed.seconds).toBeGreaterThan(0);
    expect(resumed.seconds).toBeLessThan(saved.raw.duration);
    expect(state.errors).toEqual([]);
});

test('parking memory requires explicit stop confirmation and keeps destination separate on narrow screens',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.setViewportSize({width:320,height:740});await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);
    await page.evaluate(()=>{journeyTestApi.gps=async()=>({timestamp:Date.now(),coords:{latitude:42.369,longitude:-71.066,accuracy:5,speed:null}});journeyTestController.arrival();document.getElementById('arrival-modal').classList.remove('hidden');});
    await expect(page.locator('#btn-save-parking')).toBeDisabled();await page.locator('#parking-stopped').check();await page.locator('#btn-save-parking').click();
    await expect(page.locator('#arrival-parking-status')).toContainText('Parking location saved');await expect(page.locator('#arrival-parking-status')).toContainText('not a walking route');
    const saved=await page.evaluate(()=>ParkingMemory.get(localStorage));expect(saved.parked).not.toEqual(saved.destination);
    const box=await page.locator('#btn-save-parking').boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(321);
    await page.screenshot({path:test.info().outputPath('parking-320.png')});await page.reload();expect(await page.evaluate(()=>!!ParkingMemory.get(localStorage))).toBe(true);
    await page.locator('#mobile-toggle-panel').click();await page.locator('#parking-memory summary').click();await page.locator('#btn-clear-parking').click();await expect(page.locator('#parking-summary')).toContainText('No saved');expect(state.errors).toEqual([]);
});

test('search evidence appears without weakening exact address filters',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#destination-input').fill('Alpha');await expect(page.locator('#destination-results .search-match-evidence').first()).toContainText('Place result');expect(state.errors).toEqual([]);
});

test('an opened map tool menu stays open across automatic layout constraint changes',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();await page.locator('label.toggle-switch:has(#toggle-compact-controls)').click();await expect(page.locator('#toggle-compact-controls')).toBeChecked();await page.locator('#btn-open-search-modal').click();
    await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await establishReliableGuidance(page);
    await page.locator('#btn-map-tools').click();await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','true');
    await page.evaluate(()=>{DriveExperience.setConstrained(true);DriveExperience.setConstrained(false);DriveExperience.setConstrained(true);});
    await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','true');await page.locator('#btn-driving-view').click({trial:true});
    await page.keyboard.press('Escape');await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','false');await expect(page.locator('#btn-driving-view')).toBeHidden();expect(state.errors).toEqual([]);
});

test('truth reviewer labels a selected fix and exports the same evidence for version comparisons',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.setViewportSize({width:320,height:740});await page.goto('./');await page.locator('#mobile-toggle-panel').click();await openDiagnostics(page);await page.locator('#btn-drive-replay').click();
    const at=Date.now(),recording={version:2,samples:[0,1,2].map(i=>({timestamp:at+i*1000,receivedAt:at+i*1000,lat:42.36,lng:-71.07+i*.00005,accuracy:5,heading:90,speedKmh:20})),events:[{type:'route',recordedAt:at-1000,data:{coordinates:[[-71.07,42.36],[-71.06,42.36]],maneuvers:[]}}]};
    await page.locator('#replay-import').setInputFiles({name:'drive.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(recording))});
    await page.locator('#drive-truth-editor summary').click();await page.locator('#truth-progress').fill('0');await page.locator('#truth-on-route').click();
    await expect(page.locator('#truth-status')).toContainText('Fix labelled');await expect(page.locator('#replay-summary')).not.toContainText('fix errors —');
    await page.evaluate(()=>{window.savedTruth=[];window.Capacitor={Plugins:{Pip:{saveDriveRecording:async value=>{savedTruth.push(value);return {saved:true};}}}};});
    await page.locator('#truth-export-recording').click();await expect(page.locator('#truth-status')).toHaveText('File saved');await page.locator('#truth-export-report').click();
    await expect.poll(()=>page.evaluate(()=>savedTruth.length)).toBe(2);
    const saved=await page.evaluate(()=>savedTruth.map(v=>JSON.parse(v.json)));expect(saved[0].samples[0].expectedProgressMeters).toBe(0);expect(saved[1].metrics.labelledFixes).toBe(1);
    await page.locator('#truth-compare').setInputFiles({name:'baseline.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...saved[1],appVersion:'baseline'}))});
    await expect(page.locator('#truth-status')).toContainText('Fix errors: 0');
    await page.locator('#truth-off-route').click();await page.locator('#truth-compare').setInputFiles({name:'baseline.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved[1]))});
    await expect(page.locator('#truth-status')).toContainText('identical labelled recording');
    await page.screenshot({path:test.info().outputPath('truth-review-320.png')});expect(state.errors).toEqual([]);
});

test('resume adopts a same-destination native recovery candidate and runs normal solar analysis',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await establishReliableGuidance(page);
    await page.evaluate(()=>{
        const s=journeyTestApi.state(),route=structuredClone(s.route.raw);route.duration=260;
        window.recoveryFixture={route,destination:[s.end.lng,s.end.lat],revision:Date.now()*1000,recoveredAt:Date.now(),solarAnalysisPending:true};window.recoveryChecks=0;
        window.Capacitor={Plugins:{Pip:{getGuidanceRecovery:async()=>{recoveryChecks++;return recoveryFixture||{};},setGuidanceRoute:async()=>{recoveryFixture=null;},clearGuidanceRoute:async()=>{},setNavigationActive:async()=>({locationServiceStarted:true})}}};
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(()=>page.evaluate(()=>recoveryChecks)).toBeGreaterThan(0);
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().route?.raw?.duration),{timeout:15000}).toBe(260);
    expect(await page.evaluate(()=>journeyTestApi.state().route.analyzed.coordinates.length)).toBeGreaterThan(2);
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);expect(state.errors).toEqual([]);
});

test('junction presentation moves from exit sign to lanes to immediate arrow on a narrow phone',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.setViewportSize({width:320,height:740});await page.goto('./');
    const result=await page.evaluate(()=>{
        const turn={type:'off ramp',exits:'7',destinations:'Downtown',ref:'I-90',lanes:{total:3,valid:[2,3]},following:{distanceAfter:100}};
        return [800,250,15].map(distanceFromCar=>JunctionPresentation.present({...turn,distanceFromCar},60));
    });
    expect(result.map(v=>v.phase)).toEqual(['approach','prepare','execute']);expect(result[0].sign).toContain('Downtown');expect(result[1].lanes.valid).toEqual([2,3]);expect(result[2].lanes).toBeNull();expect(result[2].compact).toBe(true);expect(state.errors).toEqual([]);
});

test('drive replay imports locally, selects a point and persists explicit glare observations',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await openDiagnostics(page);await page.locator('#btn-drive-replay').click();await expect(page.locator('#drive-lab-modal')).toBeVisible();
    const at=Date.now(),recording={version:2,samples:[0,1,2].map(i=>({lat:42.36,lng:-71.07+i*.00005,accuracy:5,heading:90,reportedSpeedKmh:20,timestamp:at+i*1000,receivedAt:at+i*1000,
        glarePrediction:{risk:.8,uncertain:false,computedAt:at,weatherModel:'OPEN_METEO_FORECAST',occlusionRatio:0}})),events:[{type:'route',recordedAt:at-1000,data:{coordinates:[[-71.07,42.36],[-71.06,42.36]],maneuvers:[]}},
        {type:'native-location',recordedAt:at,data:{timestamp:at,lat:42.36,lng:-71.07,accuracy68:3,heading:90,speedMps:5}}]};
    await page.locator('#replay-import').setInputFiles({name:'drive.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(recording))});
    await expect(page.locator('#replay-summary')).toContainText('3 fixes');
    await expect(page.locator('#replay-frame')).toContainText('Estimate hidden');
    await expect(page.locator('#replay-frame')).not.toContainText('80%');
    await expect(page.locator('#btn-glare-no')).toBeEnabled();await page.locator('#btn-glare-no').click();
    await expect(page.locator('#replay-frame')).toContainText('No glare');
    await expect(page.locator('#replay-frame')).toContainText('80%');
    expect(await page.evaluate(()=>DriveLab.feedback()[0].blinded)).toBe(true);
    expect(await page.evaluate(()=>GlareFeedback.summarize(DriveLab.feedback()).falsePositive)).toBe(1);
    await page.locator('#replay-source').selectOption('native');await expect(page.locator('#replay-summary')).toContainText('1 fixes');await expect(page.locator('#btn-glare-no')).toBeDisabled();
    await page.locator('#replay-source').selectOption('foreground');await expect(page.locator('#replay-summary')).toContainText('3 fixes');
    await page.setViewportSize({width:320,height:740});await page.locator('#btn-lab-close').scrollIntoViewIfNeeded();
    const width=await page.locator('.drive-lab-card').evaluate(e=>({scroll:e.scrollWidth,client:e.clientWidth}));expect(width.scroll).toBeLessThanOrEqual(width.client+1);
    await page.screenshot({path:test.info().outputPath('drive-review-320.png')});await page.locator('#btn-lab-close').click();
    await page.reload();expect(await page.evaluate(()=>DriveLab.feedback().length)).toBe(1);expect(state.errors).toEqual([]);
});

test('scene repair presents source age and repairs only the selected tile',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await page.evaluate(()=>{window.repairs=[];SceneShadow.statusAt=async()=>[{region:'us-northeast',tileKey:'160:96',cacheState:'not-downloaded',source:'OSM fixture',extractTimestamp:'2026-10-27T21:23:59Z',releaseTag:'scene-fixture',pack:'one',downloadBytes:5242880,manifestCheckedAt:Date.now(),manifestStale:false}];SceneShadow.repairTile=async(...args)=>repairs.push(args);});
    await openDiagnostics(page);await page.locator('#btn-scene-status').click();await expect(page.locator('#scene-repair-list')).toContainText('2026-10-27');
    await page.locator('#scene-repair-list button').click();await expect(page.locator('#drive-lab-message')).toContainText('Repair complete');
    expect(await page.evaluate(()=>repairs)).toEqual([['us-northeast','160:96']]);expect(state.errors).toEqual([]);
});

test('vehicle entrance candidates change the reviewed pin without claiming user verification',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    await page.route('**/api/interpreter',route=>route.fulfill({json:{elements:[
        {type:'node',id:1,lon:-71.07,lat:42.36},{type:'node',id:2,lon:-71.069,lat:42.36,tags:{amenity:'parking_entrance',name:'Parking A'}},
        {type:'way',id:11,nodes:[1,2],tags:{highway:'service',oneway:'yes',name:'Driveway'}}]}}));
    await page.evaluate(()=>{DestinationReview.show({lat:42.36,lng:-71.0688},'Test destination',null).then(v=>window.entranceChoice=v);});
    await page.locator('#btn-find-entrances').click();await expect(page.locator('#entrance-results')).toContainText('Parking A');
    await page.locator('#entrance-results button').click();await expect(page.locator('#destination-entrance-confirmed')).not.toBeChecked();
    await expect(page.locator('#destination-review-position')).toContainText('-71.06900');await page.locator('#btn-review-confirm').click();
    expect(await page.evaluate(()=>entranceChoice)).toMatchObject({lat:42.36,lng:-71.069,entranceConfirmed:false,source:'user-pin'});expect(state.errors).toEqual([]);
});

test('live glare colors, banner and voice share forecast and uncertainty on unchanged geometry', async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:0});return journeyTestApi.state().snapped;})).toBe(true);
    // Same-position observations are deduplicated for 1500ms. Side glare
    // requires a second fix within 2500ms. Use one clock for the map and GPS.
    let tick=await page.evaluate(()=>Date.now());
    await page.clock.setFixedTime(tick);
    const observe=async(coords={heading:0})=>{
        tick+=1800;
        await page.clock.setFixedTime(tick);
        return page.evaluate(p=>{
            testGps.emit(p);
            return document.getElementById('sun-warning').textContent;
        },coords);
    };
    await page.evaluate(()=>{
        SunCalc.getPosition=()=>({azimuth:0,altitude:10});
        WeatherRadiation.interpolateAt=p=>({dni:p.dni,directRadiation:p.dni*.17,diffuseRadiation:0,shortwaveRadiation:p.dni*.17});
        // A second, geometry-only snap can pick the other pass at a crossing.
        // Make it return the wrong answer; live glare must still track the confirmed pass.
        const geometricSnap=ShadowRouter.snapPositionAndHeadingToRoad;
        ShadowRouter.snapPositionAndHeadingToRoad=(...args)=>({...geometricSnap(...args),isSnapped:false});
        window.glareVoiceCalls=0;TTSVoice.announceProactiveGlareWarning=()=>glareVoiceCalls++;
        window.setGlareFixture=(dni,occlusion)=>{
            const route=journeyTestApi.state().route,at=Date.now();
            route.analyzed={...route.analyzed,segments:route.analyzed.segments.map(s=>({...s,heading:0,passTime:new Date(at),occlusionAt:at,occlusionRatio:occlusion,confirmedShade:occlusion===1,shadeState:occlusion===1?'confirmed-shade':'confirmed-clear'}))};
            route.remainingForecast={analyzed:{weatherProfile:{dni,weatherRetrievedAt:at}}};
            window.glareVoiceCalls=0;
        };
        setGlareFixture(600,0);
    });
    await expect.poll(observe).toContain('Glare predicted');
    await expect(page.locator('#map path[stroke="#f59e0b"]').first()).toBeAttached();
    expect(await page.evaluate(()=>glareVoiceCalls)).toBeGreaterThan(0);
    await expect(page.locator('#sun-warning')).toBeVisible();
    await expect(page.locator('#banner-desc')).not.toContainText('Glare predicted');
    await page.evaluate(()=>{
        SunCalc.getPosition=()=>({azimuth:30,altitude:9});
        setGlareFixture(500,0);
    });
    await expect.poll(observe).toContain('possible side glare');
    await expect(page.locator('#map path[stroke="#eab308"][stroke-dasharray="7 7"]').first()).toBeAttached();
    expect(await page.evaluate(()=>glareVoiceCalls)).toBe(0);
    await page.evaluate(()=>{SunCalc.getPosition=()=>({azimuth:0,altitude:10});setGlareFixture(0,0);});
    await expect.poll(observe).not.toContain('Glare predicted');
    await expect(page.locator('#map path[stroke="#f59e0b"]')).toHaveCount(0);
    expect(await page.evaluate(()=>glareVoiceCalls)).toBe(0);
    await page.evaluate(()=>setGlareFixture(600,null));
    await expect.poll(observe).toContain('shade/weather unverified');
    await expect(page.locator('#map path[stroke="#eab308"][stroke-dasharray="7 7"]').first()).toBeAttached();
    expect(await page.evaluate(()=>glareVoiceCalls)).toBe(0);
    await page.screenshot({path:test.info().outputPath('glare-uncertain.png')});
    await page.evaluate(()=>setGlareFixture(600,1));
    await expect.poll(observe).not.toContain('Possible glare');
    await expect(page.locator('#map path[stroke="#7c3aed"]').first()).toBeAttached();
    expect(await page.evaluate(()=>glareVoiceCalls)).toBe(0);
    await expect.poll(async()=>{
        await observe({accuracy:150,latitude:42.3603});
        return page.locator('#glare-pct-val').textContent();
    }).toBe('—');
    await expect(page.locator('#glare-risk-badge')).toHaveText('CHECKING POSITION');
    expect(state.errors).toEqual([]);
});

async function sendInaccurateRoadFix(page){
    // An unchanged position in the 1.5 s provider deduplication window is
    // intentionally ignored. Supply a distinct fix, even on fast runners.
    await page.evaluate(()=>{
        const fix=testGps.snapshot();
        testGps.emit({latitude:fix.coords.latitude+.00009,accuracy:180},fix.timestamp+1);
    });
}

test('automatic city humps use a fixed request and survive reload with no setup on narrow screens',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});
    await page.setViewportSize({width:320,height:740});
    const urls=[];
    await page.route('https://services.arcgis.com/**',route=>{
        const url=route.request().url();urls.push(url);
        return route.fulfill({headers:{'access-control-allow-origin':'*'},json:url.includes('returnCountOnly')?{count:1}:
            {features:[{geometry:{coordinates:[-71.08,42.31]},properties:{Name:'123 Main St',OBJECTID:12}}]}});
    });
    await page.goto('./');
    await page.evaluate(async()=>{
        window.Capacitor={...window.Capacitor,isNativePlatform:()=>true};
        window.GradeTiles={load:async()=>null};
        const lines=[[[-71.08,42.309],[-71.08,42.311]]];
        await Promise.all([RoadControls.preload(lines),RoadControls.preload(lines)]);
    });
    await expect.poll(()=>page.evaluate(()=>SpeedHumps.count('Boston'))).toBe(1);
    await page.reload();
    expect(await page.evaluate(()=>RoadControls.match([[-71.08,42.309],[-71.08,42.311]],
        [{name:'Main Street',distance:222}]).map(h=>h.source))).toContain('Boston');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-alerts').click();
    const city=page.locator('#settings-alerts #city-humps');
    await city.locator('summary').click();
    await expect(city.locator('a')).toHaveCount(await page.evaluate(()=>Object.keys(SpeedHumps.cities).length+3));
    await expect(city.locator('a').filter({hasText:'Brookline'})).toHaveCount(1);
    await expect(city.locator('a').filter({hasText:'Licence – Toronto'})).toHaveCount(1);
    expect(await page.evaluate(()=>SpeedHumps.section(-71.132,42.334,'Tappan St'))).toBe('Brookline');
    await expect(city.locator('button,select')).toHaveCount(0);
    expect(await city.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
    await page.screenshot({path:test.info().outputPath('automatic-320.png')});
    expect(urls).toHaveLength(2);
    expect(urls.every(u=>!u.includes('geometry=')&&!u.includes('42.31'))).toBeTruthy();
    expect(state.errors).toEqual([]);
});

test('street-only hump area is visual, leaves point counts unchanged and clears on GPS loss',async({page})=>{
    const state=await fixtures(page,{holdWatchFix:true});
    await captureJourneyControls(page);await page.goto('./');
    await page.evaluate(()=>{
        const classify=SpeedHumps.section;
        SpeedHumps.section=()=>classify(-71.132,42.334,'Tappan St');
    });
    await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect.poll(()=>page.evaluate(()=>{
        testGps.emit({heading:20,speed:0});
        return document.querySelector('#road-control-hud').dataset.kind;
    })).toBe('section');
    await expect(page.locator('#road-control-hud')).toHaveText(/Possible humps|방지턱 가능 구간/);
    await expect(page.locator('.kind-bump')).toHaveCount(0);
    await sendInaccurateRoadFix(page);
    await expect(page.locator('#road-control-hud')).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('typed speed humps remain on the visible route before reaching the alert distance',async({page})=>{
    const state=await fixtures(page,{holdWatchFix:true});
    await captureJourneyControls(page); await page.goto('./');
    await page.evaluate(()=>SpeedHumps.register('-18_10',[[-71069750,42360500,4,20],[-71068000,42364000,1,20],[-71067000,42366000,3,20]]));
    await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect.poll(()=>page.evaluate(()=>{
        testGps.emit({heading:20,speed:0});
        return journeyTestApi.state().route.controls.filter(h=>h.kind==='bump').map(h=>h.type);
    })).toEqual(['crossing','hump','cushion']);
    await expect(page.locator('#map .kind-bump svg').first()).toBeVisible();
    await page.screenshot({path:test.info().outputPath('raised-crossing.png')});
    await sendInaccurateRoadFix(page);
    await expect(page.locator('.road-control-pin')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('temporary stop keeps navigation active without a destination change and resumes on verified movement',async({page})=>{
    const state=await fixtures(page,{holdWatchFix:true,initialSpeed:0});
    await captureJourneyControls(page);
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    const requests=state.routes.length;
    const outcome=await page.evaluate(()=>{
        const clock=Date.now;
        let now=clock();
        Date.now=()=>now;
        const emit=(north,east,speed)=>{
            now+=2000;
            testGps.emit({latitude:42.36+north/111195,longitude:-71.07+east/82200,accuracy:4,speed,heading:20});
        };
        emit(10,4,5);emit(20,8,5);emit(29,14,4);
        for(let i=0;i<20;i++)emit(32,29+i%2,0);
        const banner=document.getElementById('mobile-turn-banner');
        const held=banner.dataset.hold,live=journeyTestApi.state().live;
        emit(37,25,3);emit(42,22,4);emit(51,19,5);emit(60,22,5);emit(69,25,5);
        const resumed=journeyTestApi.state().snapped;
        Date.now=clock;
        return {held,live,resumed,after:banner.dataset.hold||''};
    });
    expect(outcome).toEqual({held:'stop',live:true,resumed:true,after:''});
    expect(state.routes.length).toBe(requests);
    expect(state.errors).toEqual([]);
});

test('directional road cue includes distant signals and STOP without distance badges, clears on GPS loss',async({page})=>{
    const state=await fixtures(page,{holdWatchFix:true});
    await captureJourneyControls(page);
    await page.goto('./');
    await page.evaluate(()=>RoadControls.register('-143_84',[[-71069750,42360500,0,20],[-71068000,42364000,0,20],[-71067000,42366000,1,20]]));
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect.poll(()=>page.evaluate(()=>{
        // The first preview can precede the route swap. Keep the simulated
        // receiver live through both the swap and the first rendered cue.
        testGps.emit({heading:20,speed:0});
        const state=journeyTestApi.state();
        return [state.busy,state.snapped,state.route.controls.length,
            !!document.querySelector('#map .kind-signal .signal-housing')];
    }),{timeout:15000}).toEqual([false,true,3,true]);
    const badge=page.locator('#road-control-hud');
    await expect(badge).toBeHidden();
    await expect(page.locator('#map .kind-signal .signal-housing').first()).toBeVisible();
    const colors=await page.locator('#map .kind-signal .signal-housing').first().locator('i').evaluateAll(els=>els.map(e=>getComputedStyle(e).backgroundColor));
    expect(colors).toEqual(['rgb(255, 72, 77)','rgb(255, 206, 41)','rgb(51, 223, 130)']);
    await sendInaccurateRoadFix(page);
    await expect(page.locator('#map .road-control-pin')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('rotary header reflects circulation and exit while 3D shows the approach beyond the first signal',async({page})=>{
    const state=await fixtures(page,{pitched:true,nearTurns:true,rotary:true,holdWatchFix:true});
    await captureDrivingMap(page);await captureJourneyControls(page);await page.goto('./');
    await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await expect(page.locator('#banner-turn-icon [data-flow="ccw"]')).toBeVisible();
    await expect(page.locator('#banner-desc')).toHaveText('Roundabout · exit 2');
    await page.evaluate(()=>{
        RoadControls.register('-143_84',[[-71069750,42360500,0,20],[-71068000,42364000,0,20],[-71067000,42366000,1,20]]);
        testGps.emit({heading:20,speed:0});
    });
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:20,speed:0});return drivingTestState.controls?.length;})).toBe(3);
    await page.evaluate(()=>{
        drivingTestMap.fire('dragstart');
        drivingTestMap.jumpTo({center:[-71.068,42.364],zoom:14,pitch:0,padding:{top:0,left:0,bottom:0,right:0}});
    });
    await expect(page.locator('#driving-map .kind-signal')).toHaveCount(2);
    await expect(page.locator('#driving-map .kind-stop')).toHaveText('STOP');
    await expect(page.locator('#road-control-hud')).toBeHidden();
    await sendInaccurateRoadFix(page);
    await expect(page.locator('#driving-map .road-control-pin')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('road-data outages stay in diagnostics and clear stale signs until recovery', async ({page})=>{
    const state = await fixtures(page,{brokenMap:true,holdWatchFix:true});
    await page.goto('./');
    await page.locator('#btn-start-free-drive').click();
    await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBeGreaterThan(0);
    await page.evaluate(()=>{
        const now=Date.now;
        window.shift=0; Date.now=()=>now()+shift;
        Geocoder.fetchCurrentRoadSpeedLimitAndRules=async()=>{
            if (window.outage==='throw') throw Error('offline');
            return {country:'US',countryCode:'us',speedLimitKmh:48,isStopSignAhead:true,errorCode:window.outage};
        };
    });
    for (const error of [null,'NETWORK',null,'throw',null]) {
        await page.evaluate(code=>{window.outage=code;window.shift+=31000;testGps.emit({speed:0});},error);
        const note=page.locator('#road-rule-status');
        await expect(note).toHaveJSProperty('hidden',!error);
        if(error) await expect(note).toContainText('Road data unavailable');
        for (const id of ['speed-limit-badge-us','us-stop-sign-badge']) {
            if (error) await expect(page.locator('#'+id)).toHaveClass(/hidden/);
            else await expect(page.locator('#'+id)).not.toHaveClass(/hidden/);
        }
        await expect(page.locator('#api-status-banner').filter({hasText:/road-rule data/i})).toHaveCount(0);
    }
    expect(state.errors).toEqual([]);
});

test('an old speed-limit response cannot restore a sign after GPS loses the road',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,holdWatchFix:true});
    await captureJourneyControls(page);
    await page.goto('./');
    await page.evaluate(()=>{
        const original=Geocoder.fetchCurrentRoadSpeedLimitAndRules;
        window.delayedRoadLookups=[];
        Geocoder.fetchCurrentRoadSpeedLimitAndRules=(lat,lng,options)=>{
            if (!options.roadContext.routeKey) return original(lat,lng,options);
            return new Promise(resolve=>delayedRoadLookups.push({signal:options.signal,resolve}));
        };
    });
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{journeyTestApi.state().start.timestamp=Date.now()-10000;});
    await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBeGreaterThan(0);
    // Only one real fix. Its road lookup must start when the new route arrives.
    await page.evaluate(()=>testGps.emit({latitude:42.36005,accuracy:5}));
    await expect.poll(()=>page.evaluate(()=>delayedRoadLookups.length),{timeout:15000}).toBeGreaterThan(0);
    await expect.poll(()=>page.evaluate(()=>{
        testGps.emit({latitude:42.3603,accuracy:150});
        return delayedRoadLookups.every(item=>item.signal.aborted);
    })).toBe(true);
    await page.evaluate(async()=>{
        for (const request of delayedRoadLookups) request.resolve({country:'US',countryCode:'us',speedLimitKmh:115});
        await new Promise(resolve=>setTimeout(resolve,0));
    });
    await expect(page.locator('#speed-limit-badge-us')).toBeHidden();
    await expect(page.locator('#speeding-warning-overlay')).toBeHidden();
    expect(state.errors).toEqual([]);
});

async function captureJourneyControls(page){
    await page.route('**/js/journey-controls.js',async route=>{
        const original=await route.fetch();
        await route.fulfill({response:original,body:await original.text()+`\nconst originalJourneyCreate=JourneyControls.create; JourneyControls.create=api=>{window.journeyTestApi=api;return window.journeyTestController=originalJourneyCreate(api);};`});
    });
}
async function waitForClosureGuidance(page){
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({speed:0});const s=journeyTestApi.state();return s.live&&s.snapped&&!s.busy&&Date.now()-s.fixAt<10000;}),{timeout:15000}).toBe(true);
}
async function installClosureFixture(page){
    await waitForClosureGuidance(page);
    await page.evaluate(async()=>{
        const s=journeyTestApi.state(),coords=s.route.analyzed.coordinates;
        const original=structuredClone(s.route.raw),candidate=structuredClone(s.route),now=Date.now();
        const feeds=[{source:'test',newest:now,status:'fresh',events:[{id:1,name:'Fixture Road',names:['Fixture Road'],direction:'northbound',impact:'all-lanes-closed',closureVerified:true,verified:true,start:now-1000,end:now+300000,points:coords.slice(15,26)}]}];
        const move=p=>{const t=(p[1]-coords[0][1])/(coords.at(-1)[1]-coords[0][1]);return [p[0]-.003*Math.sin(Math.PI*Math.max(0,Math.min(1,t))),p[1]];};
        candidate.id='closure-detour';candidate.durationSec+=120;candidate.raw.duration=candidate.durationSec;
        candidate.passage={durationSec:(s.displayedLegSeconds??300)+120};
        candidate.raw.geometry.coordinates=coords.map(move);
        for(const step of candidate.raw.legs.flatMap(l=>l.steps)){step.geometry.coordinates=step.geometry.coordinates.map(move);step.maneuver.location=move(step.maneuver.location);}
        candidate.analyzed=await ShadowRouter.analyzeRouteSegmentsAsync(candidate.raw.geometry.coordinates,new Date(),candidate.durationSec,candidate.raw.legs.flatMap(l=>l.steps));
        candidate.routeSteps=candidate.raw.legs.flatMap(l=>l.steps);
        window.closureFixture={feeds,traffic:PublicTraffic.evaluate(original,feeds),remaining:{duration:300,coordinates:coords,steps:original.legs.flatMap(l=>l.steps)},candidate};
        if(!closureFixture.traffic.blocked||PublicTraffic.evaluate(candidate.raw,feeds).blocked)throw Error('Closure fixture must block only original road');
        journeyTestApi.candidates=async()=>({routes:{fastest:candidate,glareFree:candidate,shade:candidate,all:[candidate]}});
        PublicTraffic.load=async()=>feeds;
    });
    // Candidate solar analysis may outlast GPS freshness on a busy CI runner.
    // Begin the proposal with a current fix and a completed route transition;
    // production correctly refuses stale positions and in-flight calculations.
    await waitForClosureGuidance(page);
}

test('glare weighting is adjustable, localized and survives reload without widening the panel', async({page})=>{
    await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:320,height:740});
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#mobile-toggle-panel').click();
    const slider=page.locator('#glare-weight');
    await expect(slider).toBeVisible();
    await expect(slider).toHaveValue('75');
    await slider.focus();await slider.press('ArrowRight');
    await expect(page.locator('#glare-weight-value')).toHaveText('76');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await slider.scrollIntoViewIfNeeded();
    expect(await slider.evaluate(el=>el.getBoundingClientRect().right<=innerWidth)).toBeTruthy();
    await expect(page.locator('#glare-weight-note')).toContainText('detour');
    await page.screenshot({path:test.info().outputPath('glare-setting96.png')});
    await page.reload();
    await expect(slider).toHaveValue('76');
    expect(await page.evaluate(()=>GlareContext.weight)).toBe(76);
});

test('route preference and detour budget persist and remain usable on a narrow screen',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#mobile-toggle-panel').click();
    await page.locator('#route-preference-simple').click();await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#route-budget-2').click();await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.setViewportSize({width:320,height:740});await page.locator('#route-preference-choices').scrollIntoViewIfNeeded();
    const box=await page.locator('#route-preference-simple').boundingBox();expect(box.x+box.width).toBeLessThanOrEqual(321);expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator('#route-preference-status')).toContainText('turns');
    await page.screenshot({path:test.info().outputPath('route-preference-320.png')});
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#route-preference')).toHaveValue('simple');await expect(page.locator('#route-budget')).toHaveValue('2');
    await expect(page.locator('#route-preference-simple')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#route-budget-2')).toHaveAttribute('aria-pressed','true');expect(state.errors).toEqual([]);
});

test('entire journey shows every leg and total, pins the final destination, and refuses moving leg transition',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.route('https://router.project-osrm.org/**',async route=>{
        const url=new URL(route.request().url());if(url.searchParams.get('alternatives')!=='false')return route.fallback();
        const coordinates=url.pathname.split('/').at(-1).split(';').map(p=>p.split(',').map(Number));
        await route.fulfill({json:{code:'Ok',waypoints:coordinates.map(location=>({location,distance:0})),routes:[{duration:120,distance:1000,geometry:{coordinates},legs:[{steps:[]}]}]}});
    });
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-add-stop').click();await selectDestination(page,'Bravo');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#trip-pill').click();await page.locator('#btn-trip-preview').click();
    await expect(page.locator('#trip-preview-legs li')).toHaveCount(2);await expect(page.locator('#trip-preview-status')).toContainText('Total driving ~7 min');
    await expect(page.locator('#trip-preview-map path.leaflet-interactive')).toHaveCount(2);
    await page.screenshot({path:test.info().outputPath('entire-journey.png')});await page.locator('#btn-close-trip-preview').click();
    const rows=page.locator('#trip-order-list .trip-order-row');
    await expect(rows.last()).toContainText('Alpha');
    await expect(rows.last().locator('button')).toHaveCount(0);
    await rows.first().locator('select').selectOption('15');
    expect((await page.evaluate(()=>TripTools.get())).current.dwell).toBe(15);
    await page.locator('#btn-trip-preview').click();
    await expect(page.locator('#trip-preview-status')).toContainText('15 min stopped');
    await expect(page.locator('#sum-duration')).toContainText('22 min');
    await expect(page.locator('#sum-time-lbl')).toContainText('Final ETA');
    await page.locator('#btn-close-trip-preview').click();
    await page.locator('#btn-next-stop').click();await expect(page.locator('#bar-dest-text')).toContainText('Bravo');
    expect((await page.evaluate(()=>TripTools.get())).current.name).toContain('Bravo');
    await page.evaluate(()=>testGps.emit({speed:0}));await page.locator('#btn-next-stop').click();
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');expect(await page.evaluate(()=>TripTools.get())).toBeNull();expect(state.errors).toEqual([]);
});

test('closure proposals wait for fresh GPS and finished route calculation',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await installClosureFixture(page);
    await page.evaluate(async()=>{
        const get=journeyTestApi.state,candidates=journeyTestApi.candidates;window.closureRequests=0;
        journeyTestApi.candidates=(...args)=>{closureRequests++;return candidates(...args);};
        journeyTestApi.state=()=>({...get(),fixAt:Date.now()-11000});
        await journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining);
        journeyTestApi.state=()=>({...get(),busy:true,fixAt:Date.now()});
        await journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining);
        journeyTestApi.state=get;
    });
    expect(await page.evaluate(()=>closureRequests)).toBe(0);await expect(page.locator('#closure-offer')).toBeHidden();
    await waitForClosureGuidance(page);
    await page.evaluate(()=>journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining));
    await expect(page.locator('#btn-closure-accept')).toBeVisible();expect(await page.evaluate(()=>closureRequests)).toBe(1);expect(state.errors).toEqual([]);
});

test('closure detour requires acceptance, commits through live guidance, and keeps destination',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    const before=await page.locator('#bar-dest-text').textContent();
    await installClosureFixture(page);
    await page.evaluate(async()=>{
        window.originalClosureRoute=EtaLearning.routeKey(journeyTestApi.state().route);window.closureCommits=0;
        const commit=journeyTestApi.commit;journeyTestApi.commit=data=>{closureCommits++;return commit(data);};
        await journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining);
    });
    await expect(page.locator('#closure-offer')).toBeVisible();await expect(page.locator('#closure-offer-text')).toContainText('+2 min');
    expect(await page.evaluate(()=>closureCommits)).toBe(0);await page.locator('#btn-closure-accept').click();
    await expect(page.locator('#closure-offer')).toBeHidden();expect(await page.evaluate(()=>closureCommits)).toBe(1);
    expect(await page.locator('#bar-dest-text').textContent()).toBe(before);await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    expect(await page.evaluate(()=>EtaLearning.routeKey(journeyTestApi.state().route)!==originalClosureRoute)).toBe(true);expect(state.errors).toEqual([]);
});

test('closure proposal expires after movement and dismissal cancels delayed candidates',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    await installClosureFixture(page);
    await page.evaluate(async()=>{
        window.closureCommits=0;journeyTestApi.commit=async()=>{closureCommits++;};
        await journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining);
        const get=journeyTestApi.state;journeyTestApi.state=()=>({...get(),start:{lat:43,lng:-71}});
    });
    await page.locator('#btn-closure-accept').click();await expect(page.locator('#closure-offer-text')).toContainText('expired');expect(await page.evaluate(()=>closureCommits)).toBe(0);
    await page.locator('#btn-closure-dismiss').click();await page.evaluate(()=>journeyTestApi.stop());
    await page.reload();await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    await waitForClosureGuidance(page);
    await page.evaluate(()=>{
        const data=journeyTestApi.state().data;
        journeyTestApi.candidates=()=>new Promise(resolve=>{window.releaseClosure=()=>resolve(data);});
        window.pendingClosure=journeyTestController.considerClosure({blocked:true,closures:[{source:'test',id:2,name:'Main'}]},{duration:300});
    });
    await expect(page.locator('#closure-offer')).toBeVisible();await page.locator('#btn-closure-dismiss').click();
    await page.evaluate(()=>{releaseClosure();return pendingClosure;});await expect(page.locator('#closure-offer')).toBeHidden();expect(state.errors).toEqual([]);
});

test('closure approval is refused if the feed expires after showing a proposal',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    await installClosureFixture(page);
    await page.evaluate(async()=>{
        window.closureCommits=0;journeyTestApi.commit=async()=>{closureCommits++;};
        await journeyTestController.considerClosure(closureFixture.traffic,closureFixture.remaining);
    });
    await expect(page.locator('#btn-closure-accept')).toBeVisible();
    await page.evaluate(()=>{closureFixture.feeds[0].newest=Date.now()-11*60000;});
    await page.locator('#btn-closure-accept').click();await expect(page.locator('#closure-offer-text')).toContainText('expired');expect(await page.evaluate(()=>closureCommits)).toBe(0);expect(state.errors).toEqual([]);
});

test('fresh start opens settings without free drive on narrow phones and actions share styling', async ({ page }) => {
    const state = await fixtures(page, {brokenMap:true});
    await page.goto('./');
    for (const width of [320,360,384,412]) {
        await page.setViewportSize({width,height:820});
        await page.locator('#btn-header-home').click();
        await expect(page.locator('#start-search-modal')).not.toHaveClass(/hidden/);
        const settings = page.locator('#mobile-toggle-panel');
        const rect = await settings.boundingBox();
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x+rect.width).toBeLessThanOrEqual(width);
        expect(rect.width).toBeGreaterThanOrEqual(44);
        await settings.click();
        await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
        await expect(page.locator('#sidebar-panel')).toHaveClass(/active/);
        await expect(page.locator('#live-gps-nav-btn')).not.toHaveClass(/active/);
        await openDiagnostics(page);
        for (const id of ['btn-check-update','btn-road-pack','btn-road-pack-clear','btn-drive-record','btn-drive-clear','btn-drive-export','btn-arrival-preview']) {
            const button=page.locator('#'+id);
            await button.scrollIntoViewIfNeeded();
            const style=await button.evaluate(el=>({height:el.getBoundingClientRect().height,radius:getComputedStyle(el).borderRadius,bg:getComputedStyle(el).backgroundColor,text:el.textContent}));
            expect(style.height).toBeGreaterThanOrEqual(44);
            expect(style.radius).toBe('10px');
            expect(style.bg).not.toBe('rgb(239, 239, 239)');
            expect(style.text).not.toMatch(/[가-힣]/);
        }
    }
    await page.locator('#btn-check-update').scrollIntoViewIfNeeded();
    await page.screenshot({path:test.info().outputPath('settings-actions.png')});
    await page.locator('#btn-check-update').click();
    await expect(page.locator('#update-modal')).not.toHaveClass(/hidden/);
    await expect(page.locator('#update-status')).toContainText('Android app');
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

async function openDiagnostics(page) {
    const group = page.locator('#settings-diagnostics');
    if (!await group.evaluate(el => el.open)) await group.locator('summary').click();
}

async function mockAvailableUpdate(page) {
    const config = require('../../app-release.json');
    const prefix='https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/app-v9.0.0/';
    await page.addInitScript(config=>{
        localStorage.setItem('solarless_update_checked_at',String(Date.now()));
        window.updateCalls={info:0,download:0,install:0};
        window.Capacitor={isNativePlatform:()=>true,Plugins:{App:{addListener:async(name,callback)=>{if(name==='backButton')window.androidBack=callback;return {remove:async()=>{}};}},AppUpdate:{
            getInstalledInfo:async()=>{window.updateCalls.info++;return {...config,sdkInt:34};},
            addListener:async()=>({remove:async()=>{}}),
            downloadUpdate:async()=>{window.updateCalls.download++;return {verified:true};},
            installUpdate:async()=>{window.updateCalls.install++;return {installerOpened:true};}
        }}};
    },config);
    await page.route('https://api.github.com/repos/**',route=>route.fulfill({json:route.request().url().includes('/git/matching-refs/') ? [{ref:'refs/tags/app-v9.0.0'}] : {tag_name:'app-v9.0.0',assets:[{name:'update.json',browser_download_url:prefix+'update.json'}]}}));
    await page.route(prefix+'update.json',route=>route.fulfill({json:{...config,versionName:'9.0.0',versionCode:900,schemaVersion:1,sizeBytes:400,sha256:'a'.repeat(64),apkUrl:prefix+'SolarLessNavi-9.0.0.apk',releaseNotes:'Address search and settings improvements.'}}));
}

for (const kind of ['free','route']) test('parked update keeps '+kind+' guidance until explicit install confirmation', async ({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true,holdWatchFix:true});
    await mockAvailableUpdate(page);
    await page.goto('./');
    await expect(page.locator('#update-info-msg')).toContainText('9.0.0');
    await page.locator('#btn-close-update-modal').click();
    if (kind==='free') await page.locator('#btn-start-free-drive').click();
    else { await selectDestination(page,'Alpha'); await page.locator('#btn-map-start-nav').click(); }
    await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBeGreaterThan(0);
    await page.evaluate(()=>{
        const now=Date.now;
        window.shift=0; Date.now=()=>now()+shift;
        window.tick=(s,speed)=>{window.shift+=s*1000;testGps.emit({speed,accuracy:5});};
        tick(2,12);
    });
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-update').click();
    await page.locator('#btn-check-update').click();
    const button=page.locator('#btn-download-update');
    await expect(button).toBeVisible();
    await expect(button).toBeDisabled();
    await page.evaluate(()=>{tick(2,0);tick(6,0);});
    await expect(button).toBeDisabled();
    await page.evaluate(()=>tick(5,0));
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state','ready');
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    await button.click();
    await expect(button).toContainText(kind==='free'?'End free drive':'Save trip');
    await page.locator('#btn-close-update-modal').click();
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    await page.locator('#btn-check-update').click();
    await expect(button).toContainText('Install update');
    await page.evaluate(()=>tick(2,1)); // Creeping traffic is not a stop.
    await expect(button).toBeDisabled();
    expect(await page.evaluate(()=>updateCalls.install)).toBe(0);
    await page.evaluate(()=>{tick(2,0);tick(11,0);});
    await expect(button).toBeEnabled();
    await button.click();
    await button.click();
    await expect(page.locator('#update-status')).toContainText('Android installer');
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    expect(await page.evaluate(()=>[updateCalls.download,updateCalls.install])).toEqual([1,1]);
    if (kind==='route') expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('solarless_active_navigation_session')).name)).toContain('Alpha');
    await page.locator('#btn-resume-after-update').click();
    await expect(page.locator('#update-modal')).toBeHidden();
    if (kind==='free') await expect(page.locator('body')).toHaveClass(/live-driving/);
    else {
        await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
        await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    }
    expect(state.errors).toEqual([]);
});

test('real app launch offers update before free drive and Continue returns to destination entry', async ({ page }) => {
    const state = await fixtures(page, {brokenMap:true,initialSpeed:0});
    await mockAvailableUpdate(page);
    await page.goto('./');
    await expect(page.locator('#update-modal')).not.toHaveClass(/hidden/);
    await expect(page.locator('#update-info-msg')).toContainText('9.0.0');
    await expect(page.locator('#btn-close-update-modal')).toContainText('Continue for now');
    await expect(page.locator('#update-modal')).toHaveCSS('opacity','1');
    await page.screenshot({path:test.info().outputPath('launch-update.png')});
    await page.locator('#btn-close-update-modal').click();
    await expect(page.locator('#start-search-modal')).not.toHaveClass(/hidden/);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-check-update').click();
    await expect(page.locator('#update-modal')).not.toHaveClass(/hidden/);
    await expect(page.locator('#update-info-msg')).toContainText('9.0.0');
    expect(await page.evaluate(()=>window.updateCalls)).toEqual({info:2,download:0,install:0});
    await page.evaluate(()=>window.androidBack());
    await expect(page.locator('#update-modal')).toHaveClass(/hidden/);
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('a moving launch defers the update prompt until the car stops', async ({page}) => {
    await fixtures(page, {brokenMap:true,initialSpeed:12});
    await mockAvailableUpdate(page);
    await page.goto('./');
    const modal=page.locator('#update-modal');
    await expect(modal).toHaveAttribute('data-update-state','available');
    await expect(modal).toBeHidden();
    const now=await page.evaluate(()=>Date.now());
    await page.clock.setFixedTime(new Date(now+1000));
    await page.evaluate(()=>testGps.emit({speed:0}));
    await expect(modal).toBeHidden();
    await page.clock.setFixedTime(new Date(now+12000));
    await page.evaluate(()=>testGps.emit({speed:0}));
    await expect(modal).toBeVisible();
    expect(await page.evaluate(()=>[updateCalls.download,updateCalls.install])).toEqual([0,0]);
});

const places = {
    Nearby: [-71.0697, 42.3606],
    Alpha: [-71.065, 42.37],
    Bravo: [-71.06, 42.375],
    Charlie: [-71.055, 42.38]
};

test('personal ETA consent persists, handles save failure and stays usable on small screens',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    const toggle=page.locator('#eta-learning-enabled');await expect(toggle).not.toBeChecked();await toggle.check();
    await expect(page.locator('#eta-learning-status')).toContainText('Learning on');
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(toggle).toBeChecked();
    for(const width of [320,640]){await page.setViewportSize({width,height:width===320?740:320});await page.locator('#btn-eta-clear').scrollIntoViewIfNeeded();
        const box=await page.locator('#btn-eta-clear').boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width+1);expect(box.height).toBeGreaterThanOrEqual(44);
        await page.locator('[aria-labelledby="eta-learning-title"]').screenshot({path:test.info().outputPath(`eta-settings-${width}.png`)});}
    await page.locator('#btn-eta-clear').click();await expect(page.locator('#eta-learning-status')).toContainText('0 saved trips');
    await page.evaluate(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===EtaLearning.KEY)throw Error('full');return set.call(this,k,v);};});
    await toggle.click();await expect(toggle).toBeChecked();await expect(page.locator('#eta-learning-status')).toContainText('Could not save');
    expect(state.errors).toEqual([]);
});

test('personal ETA uses validated history in cards and HUD then removes it when deleted',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    await page.evaluate(()=>{
        const coordinates=Array.from({length:41},(_,i)=>[-71.07+(-71.065+71.07)*i/40,42.36+(42.37-42.36)*i/40]);
        const r={durationSec:300,analyzed:{coordinates}},at=Date.now();
        localStorage.setItem(EtaLearning.KEY,JSON.stringify({enabled:true,records:Array.from({length:5},(_,i)=>({key:EtaLearning.routeKey(r),slot:EtaLearning.slot(at),at:at-(i+1)*7*86400000,base:300,actual:390}))}));
    });
    await page.reload();await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#eta-fastest')).toContainText('Personal estimate');
    await expect(page.locator('#eta-learning-badge')).toContainText('5 trips');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-compare-routes').click();
    await expect(page.locator('#route-compare-summary')).toContainText('Personal ETA vs baseline');
    await expect(page.locator('#compare-details')).toContainText('6 min 30 s (personal)');
    await page.keyboard.press('Escape');
    await page.locator('#btn-eta-clear').click();
    await expect(page.locator('#eta-fastest')).not.toContainText('Personal estimate');await expect(page.locator('#eta-learning-badge')).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('saved weekday trips personalize the actual route cards, comparison and HUD without five matching Mondays',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.clock.setFixedTime(new Date('2026-07-13T13:00:00Z'));
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{
        const route=journeyTestApi.state().route,records=[],d=new Date();
        while(records.length<8){
            d.setDate(d.getDate()-1);
            if(d.getDay()!==0&&d.getDay()!==6)records.push({key:EtaLearning.routeKey(route),
                slot:EtaLearning.slot(+d),at:+d,base:300,actual:360});
        }
        localStorage.setItem(EtaLearning.KEY,JSON.stringify({enabled:true,records}));
    });
    await page.reload();await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#eta-fastest')).toContainText('6 min');
    await expect(page.locator('#eta-learning-badge')).toHaveText('Based on weekday history');
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-compare-routes').click();
    await expect(page.locator('#compare-details')).toContainText('6 min (personal)');
    await page.keyboard.press('Escape');await page.locator('#btn-eta-clear').click();
    await expect(page.locator('#eta-fastest')).toContainText('5 min');
    await expect(page.locator('#eta-learning-badge')).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('moving recovery only commits verified forward geometry and holds on a failed probe',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    let via=0,fail=false;
    await page.route('**/route/v1/driving/**',async route=>{
        const url=new URL(route.request().url());
        const wp=decodeURIComponent(url.pathname.split('/').at(-1)).split(';').map(p=>p.split(',').map(Number));
        if(wp.length===3){
            via++;
            expect(wp[0]).toEqual([-71,42]);
            expect(wp[1][1]).toBeGreaterThan(42.0003);
            expect(url.searchParams.get('continue_straight')).toBe('true');
            if(fail)return route.fulfill({status:503,json:{code:'NoRoute'}});
        }
        const [from]=wp,to=wp.at(-1);
        const middle=wp.length===3?wp[1]:[-71,42.0001];
        const step=(type,a,b,distance)=>({name:'A',mode:'driving',distance,duration:distance/10,
            geometry:{type:'LineString',coordinates:[a,b]},intersections:[],
            maneuver:{type,location:a,modifier:type==='turn'?'right':undefined,bearing_before:0,bearing_after:0}});
        const legs=wp.length===3?
            [{distance:60,duration:6,steps:[step('depart',from,middle,60),step('arrive',middle,middle,0)]},
             {distance:440,duration:44,steps:[step('depart',middle,to,440),step('arrive',to,to,0)]}]:
            [{distance:500,duration:50,steps:[step('depart',from,middle,11),step('turn',middle,to,489),step('arrive',to,to,0)]}];
        return route.fulfill({json:{code:'Ok',waypoints:wp.map(location=>({location,distance:0})),
            routes:[{duration:50,distance:500,legs,geometry:{type:'LineString',coordinates:[from,middle,to]}}]}});
    });
    const run=()=>page.evaluate(async()=>{
        const context=MovingRecovery.create(),seen=[],shown=[];
        context.observe({lat:42,lng:-71,accuracy:4,heading:0,speed:36,at:Date.now()});
        const options={startHeading:0,moving:context.request(Date.now()),reuseOsrmCache:false,viaRequestBudget:0,
            onMoving:e=>seen.push(e.reason||e.phase),onProgress:p=>shown.push(p.routes.fastest.raw.recoveryProbe)};
        try{
            await ShadowRouter.fetchAndAnalyzeRoutes({lat:42,lng:-71},{lat:42.0045,lng:-71},new Date(),false,options);
        }catch(e){if(!e.movingHold)throw e;return {seen,shown,held:true};}
        return {seen,shown,held:false};
    });
    const first=await run();
    expect(first.seen).toContain('short-lead');
    expect(first.shown[0]).toBe('forward');expect(first.shown.every(v=>v==='forward')).toBeTruthy();
    fail=true;const second=await run();
    expect(second.held).toBe(true);expect(second.shown).toEqual([]);
    expect(via).toBe(2);expect(state.errors).toEqual([]);
});

test('starting guidance discards a delayed place quote from planning',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.route('https://overpass.private.coffee/api/interpreter',route=>route.fulfill({json:{elements:[{type:'node',id:991,lat:42.364,lon:-71.068,tags:{amenity:'fuel',name:'Late stop'}}]}}));
    let release;
    await page.route('https://router.project-osrm.org/route/v1/driving/**',async route=>{
        if(new URL(route.request().url()).searchParams.get('alternatives')!=='false')return route.fallback();
        await new Promise(resolve=>release=resolve);return route.fulfill({status:503,json:{}});
    });
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-route-fuel').click();
    await expect.poll(()=>!!release).toBe(true);await page.locator('#live-gps-nav-btn').click();release();
    await expect(page.locator('#route-place-results')).toContainText('changed');await expect(page.locator('#route-place-results button')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('along-route places mark the least added driving time without moving rows and require destination review',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.route('https://overpass.private.coffee/api/interpreter',route=>route.fulfill({json:{elements:[
        {type:'node',id:991,lat:42.364,lon:-71.068,tags:{amenity:'fuel',name:'Long detour'}},
        {type:'node',id:992,lat:42.366,lon:-71.067,tags:{amenity:'fuel',name:'Easy stop'}}]}}));
    let requests=0;
    await page.route('https://router.project-osrm.org/route/v1/driving/**',route=>{
        if(new URL(route.request().url()).searchParams.get('alternatives')!=='false')return route.fallback();
        requests++;const points=new URL(route.request().url()).pathname.split('/').at(-1).split(';').map(p=>p.split(',').map(Number));
        const duration=points.length===2?300:points[1][1]<42.365?600:360;
        return route.fulfill({json:{code:'Ok',waypoints:points.map(location=>({location,distance:0})),routes:[{duration,distance:duration*8,geometry:{coordinates:points},legs:points.slice(1).map(()=>({steps:[]}))}]}});
    });
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-route-fuel').click();
    const best=page.locator('#route-place-results button.best-detour');
    await expect(best).toContainText('Easy stop',{timeout:10000});
    await expect(page.locator('#route-place-results button').first()).toContainText('Long detour');
    await expect(best).toContainText('+1 min');expect(requests).toBe(3);
    await page.locator('#route-place-results').screenshot({path:test.info().outputPath('detour-results.png')});
    await best.click();await expect(page.locator('#destination-review-modal')).toBeVisible();
    expect(state.errors).toEqual([]);
});

const optionalAreaElements = [
    {type:'node',id:1,lat:42.36,lon:-71.07},
    {type:'node',id:2,lat:42.365,lon:-71.0675},
    {type:'node',id:3,lat:42.37,lon:-71.065,tags:{'addr:housenumber':'94','addr:street':'Gerry Road','addr:city':'Brookline'}},
    {type:'way',id:10,nodes:[1,2,3],tags:{highway:'residential',name:'Saved road'}}
];

test('optional area searches offline after reload and refuses oversized replacement or corrupted data',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});let downloads=0;
    await page.route('https://overpass.private.coffee/api/interpreter',route=>{downloads++;return route.fulfill({json:{elements:optionalAreaElements}});});
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    expect(downloads).toBe(0);
    await expect(page.locator('#offline-area-label')).toContainText('not bundled');
    await page.locator('#btn-road-pack').click();
    await expect(page.locator('#road-pack-status')).toContainText('places/addresses');
    await page.reload();
    await expect.poll(()=>page.evaluate(()=>!!RoadPack.graph)).toBe(true);
    const result=await page.evaluate(async()=>{
        Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
        const items=await Geocoder.searchPlaces('94 Gerry Rd',{lat:42.36,lng:-71.07});
        const route=await RoadPack.route({lat:42.36,lng:-71.07},{lat:42.37,lng:-71.065});
        return {items,route};
    });
    expect(result.items[0].houseNumber).toBe('94');expect(result.route.offline).toBe(true);
    await page.route('https://overpass.private.coffee/api/interpreter',route=>route.fulfill({body:' '.repeat(13*1024*1024)}));
    expect(await page.evaluate(()=>RoadPack.save({lat:42.365,lng:-71.0675}).catch(e=>e.message))).toBe('ROAD_PACK_TOO_LARGE');
    expect(await page.evaluate(()=>RoadPack.search('94 Gerry Rd').length)).toBe(1);
    await page.evaluate(async()=>{
        const db=await new Promise(resolve=>{const r=indexedDB.open('solarless-road-pack',1);r.onsuccess=()=>resolve(r.result);});
        await new Promise(resolve=>{const tx=db.transaction('packs','readwrite'),store=tx.objectStore('packs'),r=store.get('local');r.onsuccess=()=>{r.result.elements[2].tags['addr:housenumber']='95';store.put(r.result,'local');};tx.oncomplete=resolve;});db.close();
    });
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#road-pack-status')).toContainText('damaged');
    expect(await page.evaluate(()=>RoadPack.graph)).toBeNull();
    expect(state.errors).toEqual([]);
});

test('optional area deleted during download cannot return after completion or reload',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});let release;
    await page.route('https://overpass.private.coffee/api/interpreter',async route=>{await new Promise(resolve=>release=resolve);await route.fulfill({json:{elements:optionalAreaElements}});});
    await page.goto('./');await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-road-pack').click();
    await expect.poll(()=>!!release).toBe(true);
    await page.locator('#btn-road-pack-clear').click();release();
    await expect(page.locator('#btn-road-pack')).toBeEnabled();
    expect(await page.evaluate(()=>RoadPack.graph)).toBeNull();
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#road-pack-status')).toContainText('No offline road pack');
    expect(state.errors).toEqual([]);
});

test('destination microphone is centered with a full touch target and localized name at phone widths',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    const mic=page.locator('#btn-voice-destination');
    for(const language of ['en','ko']){
        if(language==='ko')await page.locator('#btn-toggle-lang').click();
        const label=language==='ko'?'음성으로 목적지 검색':'Search by voice';
        await expect(mic).toHaveAccessibleName(label);
        for(const width of [320,360,384,412]){
            await page.setViewportSize({width,height:800});
            await expect(mic.locator('svg')).toBeVisible();
            const metrics=await mic.evaluate(async button=>{
                await document.fonts.ready;
                const field=document.querySelector('#destination-input'),style=getComputedStyle(field);
                const area=field.getBoundingClientRect(),box=button.getBoundingClientRect(),icon=button.querySelector('svg').getBoundingClientRect();
                const cw=area.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
                const ctx=document.createElement('canvas').getContext('2d');
                ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
                return {dx:Math.abs(box.x+box.width/2-icon.x-icon.width/2),dy:Math.abs(box.y+box.height/2-icon.y-icon.height/2),
                    target:Math.min(box.height,box.width),gap:box.left-(area.right-parseFloat(style.paddingRight)),
                    fits:ctx.measureText(field.placeholder).width<=cw,hit:document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===button};
            });
            expect(metrics.dx).toBeLessThanOrEqual(0.5);
            expect(metrics.dy).toBeLessThanOrEqual(0.5);
            expect(metrics.target).toBeGreaterThanOrEqual(48);
            expect(metrics.gap).toBeGreaterThanOrEqual(8);
            expect(metrics.fits&&metrics.hit).toBe(true);
        }
        await page.setViewportSize({width:800,height:360});
        await expect(mic.locator('svg')).toBeHidden();
        await expect(mic.locator('span')).toBeVisible();
        await expect(mic).toHaveAccessibleName(label);
        await page.setViewportSize({width:384,height:800});
    }
    expect(state.errors).toEqual([]);
});

test('system voice destination requires address selection and remembers recognition language',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.addInitScript(()=>{window.voiceCalls=[];window.voiceResult={text:'Alpha'};window.Capacitor={Plugins:{VoiceInput:{recognize:async options=>{window.voiceCalls.push(options);return window.voiceResult;}}}};});
    await page.goto('./');await page.locator('#voice-search-language').selectOption('ko-KR');
    await page.locator('#btn-voice-destination').click();
    await expect(page.locator('#destination-input')).toHaveValue('Alpha');
    await expect(page.locator('#destination-results [role="option"]').first()).toBeVisible();
    expect(state.routes).toEqual([]);
    expect(await page.evaluate(()=>window.voiceCalls[0].language)).toBe('ko-KR');
    await page.locator('#destination-results [role="option"]').first().click();await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.reload();await expect(page.locator('#voice-search-language')).toHaveValue('ko-KR');
    await page.evaluate(()=>window.voiceResult={cancelled:true});await page.locator('#btn-voice-destination').click();
    await expect(page.locator('#voice-search-status')).toContainText('cancelled');
    await page.evaluate(()=>window.Capacitor.Plugins.VoiceInput.recognize=async()=>{throw Error('VOICE_UNAVAILABLE');});
    await page.locator('#btn-voice-destination').click();await expect(page.locator('#voice-search-status')).toContainText('unavailable');
    expect(state.errors).toEqual([]);
});

test('manual stops keep the final destination and comparison controls fit a narrow phone',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-compare-routes').click();await expect(page.locator('#route-compare-modal')).toBeVisible();
    await expect(page.locator('#route-compare-map .leaflet-overlay-pane path')).not.toHaveCount(0);
    await page.locator('#route-compare-close').click();
    await page.locator('#btn-add-stop').click();await selectDestination(page,'Bravo');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    const plan=await page.evaluate(()=>TripTools.get());expect(plan.current.name).toContain('Bravo');expect(plan.pending[0].name).toContain('Alpha');
    await page.locator('#mobile-toggle-panel').click();
    await page.setViewportSize({width:320,height:740});
    for(const id of ['btn-add-stop','btn-next-stop','btn-clear-stops','btn-route-fuel','btn-route-parking']){
        const el=page.locator('#'+id);await el.scrollIntoViewIfNeeded();const box=await el.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(321);expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({path:test.info().outputPath('trip-controls-320.png')});
    await page.evaluate(()=>window.testGps.emit({speed:0}));
    await page.locator('#btn-next-stop').click();await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    expect(await page.evaluate(()=>TripTools.get())).toBeNull();expect(state.errors).toEqual([]);
});

test('along-route fuel becomes a reviewed stop and retains the final destination',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.route('https://overpass.private.coffee/api/interpreter',route=>route.fulfill({json:{elements:[{type:'node',id:99,lat:42.365,lon:-71.0675,tags:{amenity:'fuel',name:'Route fuel'}}]}}));
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-route-fuel').click();
    await expect(page.locator('#route-place-results')).toContainText('unverified');
    await page.locator('#route-place-results button').click();
    expect(await page.evaluate(()=>TripTools.get())).toBeNull();
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#bar-dest-text')).toContainText('Route fuel');
    const plan=await page.evaluate(()=>TripTools.get());expect(plan.pending[0].name).toContain('Alpha');
    expect(state.errors).toEqual([]);
});

test('extra alternatives use four bounded via requests and a cooldown',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    // The preview enables Start while the initial, independent via search is in flight.
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy),{timeout:20000}).toBe(false);
    await page.locator('#mobile-toggle-panel').click();
    const urls=[];page.on('request',r=>{if(r.url().includes('/route/v1/driving/'))urls.push(r.url());});
    await page.locator('#btn-more-routes').click();await expect(page.locator('#btn-more-routes')).toBeEnabled({timeout:20000});
    const via=urls.filter(url=>new URL(url).pathname.split(';').length===3);
    expect(via.length).toBe(4);expect(new Set(via).size).toBe(4);
    const count=urls.length;await page.locator('#btn-more-routes').click();expect(urls.length).toBe(count);
    expect(state.errors).toEqual([]);
});

test('optional area server rate limit and missing offline catalog are explained',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.route('https://overpass.private.coffee/api/interpreter',route=>route.fulfill({status:429,body:'Rate limit'}));
    await page.goto('./');await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-road-pack').click();
    await expect(page.locator('#road-pack-status')).toContainText('rate limit');
    expect(await page.evaluate(()=>RoadPack.graph)).toBeNull();
    await page.locator('#btn-header-home').click();
    await page.evaluate(()=>Object.defineProperty(navigator,'onLine',{configurable:true,value:false}));
    await page.locator('#destination-input').fill('94 Gerry Road');
    await expect(page.locator('#destination-results')).toContainText('Save a local road/address area first');
    expect(state.errors).toEqual([]);
});

test('confirmed vehicle entrance survives favorite reuse and arrival preview fits narrow screens', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role="option"]').first().click();
    await page.locator('#destination-entrance-confirmed').check();
    await page.locator('#destination-save-favorite').check();
    await expect(page.locator('#destination-review-position')).toContainText('User-confirmed');
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    const favorite=await page.evaluate(()=>JSON.parse(localStorage.getItem('solaris_favorites')).at(-1));
    expect(favorite.coords.source).toBe('user-pin');expect(favorite.coords.entranceConfirmed).toBe(true);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-arrival-preview').click();
    await expect(page.locator('#destination-review-title')).toHaveText('Arrival approach preview');
    await expect(page.locator('#destination-review-modal')).toHaveCSS('opacity','1');
    await expect(page.locator('#destination-review-note')).toContainText('yellow: route endpoint');
    await expect(page.locator('#destination-access-options')).toBeHidden();
    for(const size of [{width:320,height:740},{width:640,height:320}]) {
        await page.setViewportSize(size);
        await page.locator('#btn-review-confirm').scrollIntoViewIfNeeded();
        const box=await page.locator('.destination-review-card').boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width+1);
        await expect.poll(()=>page.evaluate(()=>{
            const map=document.getElementById('destination-review-map').getBoundingClientRect();
            const pin=document.querySelector('#destination-review-map .destination-review-pin').getBoundingClientRect();
            return pin.top>=map.top && pin.bottom<=map.bottom && pin.left>=map.left && pin.right<=map.right;
        })).toBe(true);
        await page.screenshot({path:test.info().outputPath(`arrival-${size.width}.png`)});
    }
    await page.locator('#btn-review-confirm').click();
    await page.setViewportSize({width:412,height:915});
    await page.locator('#btn-header-home').click();
    await page.locator('.fav-chip-btn').filter({hasText:'Alpha'}).click();
    await expect(page.locator('#destination-entrance-confirmed')).toBeChecked();
    await expect(page.locator('#destination-review-position')).toContainText('User-confirmed');
    await page.locator('#btn-review-adjust').click();
    await page.locator('#destination-review-map').click({position:{x:200,y:65}});
    await expect(page.locator('#destination-entrance-confirmed')).not.toBeChecked();
    expect(state.errors).toEqual([]);
});

test('confirmed full closures prevent early route preview and final guidance candidates', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    const result=await page.evaluate(async()=>{
        const now=Date.now(),points=[[-71.07,42.36],[-71.065,42.37]];
        const feed=PublicTraffic.parseMA({feed_info:{update_date:new Date(now).toISOString()},features:[{
            id:'closed',geometry:{type:'LineString',coordinates:points},properties:{
                start_date:new Date(now-60000).toISOString(),end_date:new Date(now+60000).toISOString(),
                vehicle_impact:'all-lanes-closed',is_start_date_verified:true,is_end_date_verified:true,
                is_start_position_verified:true,is_end_position_verified:true,
                core_details:{road_names:['Fixture Road'],direction:'northbound'}}}]},now);
        PublicTraffic.load=async()=>[feed];
        let previews=0;
        try { await ShadowRouter.fetchAndAnalyzeRoutes({lat:42.36,lng:-71.07},{lat:42.37,lng:-71.065},new Date(),false,
            {onRoadPreview:()=>previews++,onProgress:()=>previews++,viaRequestBudget:0,disableWeatherRefinement:true});return {previews,code:'unexpected-success'}; }
        catch(error){return {previews,code:error.code,key:error.messageKey};}
    });
    expect(result).toEqual({previews:0,code:'CONFIRMED_CLOSURE',key:'routeClosureError'});
    expect(state.errors).toEqual([]);
});
const style = {
    version: 8,
    sources: { fixture: { type: 'geojson', data: {
        type: 'FeatureCollection', features: [{ type: 'Feature', properties: {},
            geometry: { type: 'Point', coordinates: [-71.07, 42.36] } }]
    } } },
    layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#dde6ed' } },
        { id: 'fixture', type: 'circle', source: 'fixture', paint: { 'circle-radius': 8, 'circle-color': '#2244cc' } }
    ]
};

async function fixtures(page, { brokenMap = false, holdBravo = false, chained = false, initialAccuracy = 5, holdWatchFix = false, pitched = false, initialSpeed = pitched ? 0 : 12, nearTurns = false, rotary = false, junctionExample = false, everydaySettings = false, coldHeading = false } = {}) {
    const state = { routes: [], errors: [], releaseBravo: null, bravoFinished: false };
    page.on('pageerror', error => state.errors.push(error.stack || error.message));
    page.on('dialog', dialog => dialog.accept().catch(error => {
        // Reload can emit an initialization dialog while Playwright tears down
        // the page. Keep real dialog errors; ignore only a closed test target.
        if(!page.isClosed()&&!/Test ended|Target page, context or browser has been closed/.test(error.message))state.errors.push(error.message);
    }));
    await page.addInitScript(({initialAccuracy, initialSpeed, holdWatchFix,pitched,everydaySettings,coldHeading}) => {
        // Legacy feature cases explicitly use the complete settings view.
        if(!everydaySettings && !localStorage.getItem('solarless_settings_view'))localStorage.setItem('solarless_settings_view','all');
        // Existing Leaflet interaction cases explicitly retain the 2D renderer.
        if(!localStorage.getItem('solarless_driving_3d'))localStorage.setItem('solarless_driving_3d',String(pitched));
        let nextId = 0;
        const watchers = new Map();
        // Pitched-map fixtures hold one coordinate; report a stationary vehicle.
        // Moving guidance is exercised with changing fixes in separate cases.
        let coords = { latitude: 42.36, longitude: -71.07, accuracy: initialAccuracy, heading: coldHeading?null:45, speed: initialSpeed,
            altitude: 0, altitudeAccuracy: 5 };
        const fix = () => ({ coords: { ...coords }, timestamp: Date.now() });
        Object.defineProperty(navigator, 'geolocation', { value: {
            getCurrentPosition(success) { setTimeout(() => success(fix()), 0); },
            watchPosition(success) {
                const id = ++nextId;
                watchers.set(id, success);
                setTimeout(() => { if (!holdWatchFix && watchers.has(id)) success(fix()); }, 0);
                return id;
            },
            clearWatch(id) { watchers.delete(id); }
        } });
        if(pitched&&!holdWatchFix)setInterval(()=>{for(const callback of watchers.values())callback(fix());},1000);
        window.testGps = {
            emit(update, timestamp = Date.now()) { coords = { ...coords, ...update }; for (const callback of watchers.values()) callback({...fix(),timestamp}); },
            snapshot: fix,
            watchers() { return watchers.size; }
        };
    }, {initialAccuracy, initialSpeed, holdWatchFix,pitched,everydaySettings,coldHeading});
    // No public routing, geocoding, weather or tile service is contacted.
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1') return route.continue();
        const json = data => route.fulfill({ json: data });
        if (url.hostname === 'tiles.openfreemap.org') {
            return brokenMap ? route.abort() : json(style);
        }
        if (url.hostname === 'tile.openstreetmap.org') {
            return route.fulfill({ contentType: 'image/png', body: Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
        }
        if (url.pathname === '/reverse') return json({ display_name: 'Fixture road, Boston', address: { country_code: 'us' } });
        if (url.hostname === 'photon.komoot.io' || url.pathname === '/search') {
            const name = url.searchParams.get('q');
            const coordinates = places[name];
            if (url.hostname === 'photon.komoot.io') return json({ features: coordinates ? [{
                geometry: { type: 'Point', coordinates }, properties: { name, city: 'Boston', country: 'United States' }
            }] : [] });
            return json(coordinates ? [{ name, display_name: `${name}, Boston`, lon: coordinates[0], lat: coordinates[1] }] : []);
        }
        if (url.pathname.startsWith('/route/v1/driving/')) {
            const points = decodeURIComponent(url.pathname.split('/').pop()).split(';').map(point => point.split(',').map(Number));
            const start = points[0];
            const end = points.at(-1);
            state.routes.push(end);
            if (holdBravo && Math.abs(end[1] - places.Bravo[1]) < 0.000001) {
                await new Promise(resolve => { state.releaseBravo = resolve; });
            }
            if (junctionExample) {
                // A left onto Boylston, then a right onto Lee. Each OSRM step begins at its maneuver.
                const meters = (east, north) => [start[0] + east / (111195 * Math.cos(start[1] * Math.PI / 180)), start[1] + north / 111195];
                const tight=junctionExample==='pair', gap=tight?14.6:95;
                const first = meters(0, 65), second = meters(-gap, 65), beyond = meters(-gap, tight?-80:150);
                const step = (name, coords, maneuver, distance, intersections = []) => ({
                    name, mode:'driving', distance, duration:distance / 10,
                    maneuver:{...maneuver,location:coords[0]}, intersections, geometry:{type:'LineString',coordinates:coords}
                });
                const branches = {location:first,bearings:[0,90,180,270],entry:[true,false,false,true],in:2,out:3};
                const steps = [step('Approach', [start,first], {type:'depart',bearing_after:0},65),
                    {...step(tight?'Bridge Road':'Boylston Street', [first,second], {type:junctionExample==='merge'?'merge':tight?'off ramp':'turn',modifier:'left',bearing_before:0,bearing_after:270},gap,[branches]),ref:tight?'':'MA 9'},
                    step(tight?'Oak Street':'Lee Street',[second,beyond,end],{type:'turn',modifier:tight?'left':'right',bearing_before:270,bearing_after:tight?180:0},700),
                    step(tight?'Oak Street':'Lee Street',[end,end],{type:'arrive'},0)];
                return json({code:'Ok',waypoints:[{location:start},{location:end}],routes:[{distance:860,duration:86,
                    geometry:{type:'LineString',coordinates:[start,first,second,beyond,end]},legs:[{distance:860,duration:86,steps}]}]});
            }
            const coordinates = Array.from({ length: 41 }, (_, i) => [
                start[0] + (end[0] - start[0]) * i / 40,
                start[1] + (end[1] - start[1]) * i / 40
            ]);
            const geometry = { type: 'LineString', coordinates };
            await json({ code: 'Ok', waypoints: [{ location: start }, { location: end }], routes: [{
                distance: 2400, duration: 300, geometry,
                legs: [{ distance: 2400, duration: 300, steps: [
                    { name: 'Fixture Road', distance: nearTurns ? 120 : 600, duration: 75, mode: 'driving',
                        geometry: { type: 'LineString', coordinates: coordinates.slice(0, 11) },
                        maneuver: { type: 'depart', location: start, bearing_after: 45 }, intersections: [] },
                    { name: coldHeading?'Boylston Street':'Fixture Road', ref:coldHeading?'MA 9':'', exits: coldHeading?'':'7', destinations: 'Downtown', distance: chained ? (nearTurns ? 180 : 240) : 1800, duration: chained ? 30 : 225, mode: 'driving',
                        geometry: { type: 'LineString', coordinates: coordinates.slice(10) },
                        driving_side: 'right',
                        maneuver: { type: rotary?'rotary':'turn', exit:rotary?2:undefined, modifier: 'slight right', location: coordinates[nearTurns ? 2 : 10], bearing_after: 45 },
                        intersections: [{ location: coordinates[10], lanes: [{ valid: false, indications:['left'] }, { valid: true, indications:['straight','slight right'] }, { valid: true, indications:['slight right'] }] }] },
                    ...(chained ? [{ name: 'Second Street', distance: 1560, duration: 195, mode: 'driving',
                        geometry: { type: 'LineString', coordinates: coordinates.slice(14) },
                        maneuver: { type: 'turn', modifier: 'left', location: coordinates[nearTurns ? 5 : 14], bearing_after: 315 }, intersections: [] }] : []),
                    { name: 'Fixture Road', distance: 0, duration: 0, mode: 'driving',
                        geometry: { type: 'LineString', coordinates: [end, end] },
                        maneuver: { type: 'arrive', location: end, bearing_before: 45 }, intersections: [] }
                ] }]
            }] });
            if (Math.abs(end[1] - places.Bravo[1]) < 0.000001) state.bravoFinished = true;
            return;
        }
        return route.fulfill({ status: 503, json: { error: 'Optional service unavailable in regression test' } });
    });
    return state;
}

async function selectDestination(page, name) {
    const navigating = await page.locator('#live-gps-nav-btn').evaluate(button => button.classList.contains('active'));
    await page.locator('#destination-input').fill(name);
    await page.locator('#destination-results [role="option"]').first().click();
    if (!navigating) {
        await expect(page.locator('#destination-review-modal')).toBeVisible();
        await page.locator('#btn-review-confirm').click();
    }
    await expect(page.locator('#bar-dest-text')).toContainText(name);
}

async function changeDestination(page, name) {
    // During guidance the turn banner occupies the top bar. Use the visible
    // settings drawer, as on a phone, rather than clicking through the banner.
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-open-search-modal').click();
    await selectDestination(page, name);
}

test('destination review can cancel and adjust the pin before requesting any route', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role="option"]').first().click();
    await expect(page.locator('#destination-review-modal')).toBeVisible();
    await expect(page.locator('#start-search-modal')).toBeHidden();
    await expect(page.locator('#destination-review-position')).toContainText('entrance unverified');
    expect(state.routes).toEqual([]);
    await page.locator('#btn-review-cancel').click();
    await expect(page.locator('#start-search-modal')).toBeVisible();
    expect(state.routes).toEqual([]);
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-input-search').click();
    await page.locator('#destination-results [role="option"]').first().click();
    await page.locator('#btn-review-adjust').click();
    await page.locator('#destination-review-map').click({position:{x:200,y:65}});
    await expect(page.locator('#destination-review-position')).toContainText('Adjusted pin');
    const selected=await page.locator('#destination-review-position').textContent();
    const [lat,lng]=selected.split(' · ')[0].split(', ').map(Number);
    await expect(page.locator('#destination-review-modal')).toHaveCSS('opacity','1');
    await page.screenshot({path:test.info().outputPath('destination-review.png')});
    await page.locator('#btn-review-confirm').click();
    await expect.poll(()=>state.routes.length).toBeGreaterThan(0);
    expect(state.routes[0][0]).toBeCloseTo(lng,4);expect(state.routes[0][1]).toBeCloseTo(lat,4);
    expect(state.errors).toEqual([]);
});

test('voice preview sends Korean and English segments to native speech and respects mute', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    await page.addInitScript(()=>{
        window.voiceRequests=[];
        window.Capacitor={Plugins:{Pip:{stopFocusedSpeech:async()=>{},speakFocused:async args=>{window.voiceRequests.push(args);return {accepted:true};}}}};
    });
    await page.goto('./');
    await page.evaluate(()=>window.TTSVoice.setLanguage('ko-KR'));
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-preview-voice').click();
    await expect.poll(()=>page.evaluate(()=>window.voiceRequests.length)).toBe(1);
    const plan=await page.evaluate(()=>window.voiceRequests[0].segments);
    expect(plan.map(p=>p.lang)).toEqual(['ko-KR','en-US','ko-KR','en-US','ko-KR']);
    expect(plan.filter(p=>p.lang==='en-US').map(p=>p.text)).toEqual(['Lee Street','Harvard Avenue']);
    await page.evaluate(()=>window.TTSVoice.toggleMute());
    await page.locator('#btn-preview-voice').click();
    expect(await page.evaluate(()=>window.voiceRequests.length)).toBe(1);
    expect(state.errors).toEqual([]);
});

async function speechSettingsFixture(page,{missing=false,delayed=false}={}) {
    const state=await fixtures(page,{brokenMap:true});
    await page.addInitScript(({missing,delayed})=>{
        window.speechRequests=[];window.speechReads=0;window.speechSaveFailure=false;
        window.speechCatalogue=[{id:'engine:ko1',name:'Korean installed voice',lang:'ko-KR',networkRequired:false},
            {id:'engine:en1',name:'English installed voice',lang:'en-US',networkRequired:false},
            {id:'engine:en2',name:'English online voice with a very long provider label',lang:'en-GB',networkRequired:true}];
        if(missing&&!localStorage.getItem('native-speech-fixture'))localStorage.setItem('native-speech-fixture',JSON.stringify({koVoice:'removed:ko',enVoice:'',rate:1,pitch:1}));
        const get=()=>({ready:!delayed||window.speechReads>1,voices:window.speechCatalogue,settings:JSON.parse(localStorage.getItem('native-speech-fixture')||'{"koVoice":"","enVoice":"","rate":1,"pitch":1}')});
        window.Capacitor={Plugins:{Pip:{
            getSpeechPlayback:async()=>{if(window.diagnosticFailure)throw Error('NO_REPORT');return {playback:{requested:3,started:2,completed:1,errors:0,expired:1,cancelled:1,events:[{event:'started',startDelayMs:240}]}};},
            compareSpeechPreview:async({useDefault})=>{
                const saved=get().settings;
                (window.comparisonRequests ||= []).push({useDefault,saved});
                if(window.compareFailure)throw Error('PREVIEW_UNAVAILABLE');
                return {accepted:true,engine:'fixture-engine',requestedVoice:useDefault?'':saved.koVoice,reportedVoices:[useDefault?'default-ko':saved.koVoice||'default-ko'],rate:saved.rate,pitch:saved.pitch};
            },
            getSpeechSettings:async()=>{window.speechReads++;return get();},
            setSpeechSettings:async({settings})=>{if(window.speechSaveFailure)throw Error('SAVE_FAILED');localStorage.setItem('native-speech-fixture',JSON.stringify(settings));return get();},
            stopFocusedSpeech:async()=>{},speakFocused:async request=>{window.speechRequests.push({...request,saved:get().settings,planned:NavigationGuidance.voicePlan(request.segments,request.lang,get().settings.unifiedVoice)});return {accepted:true};}
        }}};
    },{missing,delayed});
    return state;
}

test('voice settings persist separately by language and previews use the saved native settings',async({page})=>{
    const state=await speechSettingsFixture(page,{delayed:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await page.locator('#speech-voice-ko').selectOption('engine:ko1');await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await page.locator('#speech-voice-en').selectOption('engine:en1');await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    for(const [id,value] of [['speech-rate','0.8'],['speech-pitch','1.2']]){
        await page.locator('#'+id).fill(value);await page.locator('#'+id).dispatchEvent('change');await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    }
    await page.locator('#btn-preview-ko').click();await expect.poll(()=>page.evaluate(()=>window.speechRequests.length)).toBe(1);
    await page.locator('#btn-preview-en').click();await expect.poll(()=>page.evaluate(()=>window.speechRequests.length)).toBe(2);
    const requests=await page.evaluate(()=>window.speechRequests);
    expect(requests.map(r=>r.lang)).toEqual(['ko-KR','en-US']);
    for(const r of requests)expect(r.saved).toEqual({koVoice:'engine:ko1',enVoice:'engine:en1',rate:.8,pitch:1.2,unifiedVoice:true});
    expect(requests[0].planned.every(s=>s.lang==='ko-KR')).toBe(true);
    expect(requests[0].planned[0].text).toContain('Harvard Avenue');
    await page.locator('#btn-toggle-lang').click();await expect(page.locator('#speech-settings-title')).toHaveText('안내 목소리');
    await expect(page.locator('#speech-voice-en')).toHaveValue('engine:en1');
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await expect(page.locator('#speech-voice-ko')).toHaveValue('engine:ko1');await expect(page.locator('#speech-voice-en')).toHaveValue('engine:en1');
    await expect(page.locator('#speech-rate-value')).toHaveText('0.80×');await expect(page.locator('#speech-pitch-value')).toHaveText('1.20×');
    await page.locator('#btn-reset-voices').click();await expect(page.locator('#speech-rate-value')).toHaveText('1.00×');
    await expect(page.locator('#speech-voice-ko')).toHaveValue('');await expect(page.locator('#speech-voice-en')).toHaveValue('');expect(state.errors).toEqual([]);
});

test('voice comparison keeps saved settings and reports errors without interrupting guidance',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await page.locator('#speech-voice-ko').selectOption('engine:ko1');await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    const saved=await page.evaluate(()=>localStorage.getItem('native-speech-fixture'));
    await page.locator('#btn-compare-default').click();await expect(page.locator('#speech-settings-status')).toContainText('unchanged');
    await page.locator('#btn-compare-selected').click();await expect(page.locator('#speech-comparison-details')).toContainText('engine:ko1');
    expect(await page.evaluate(()=>comparisonRequests.map(r=>r.useDefault))).toEqual([true,false]);
    expect(await page.evaluate(()=>localStorage.getItem('native-speech-fixture'))).toBe(saved);
    await page.evaluate(()=>window.compareFailure=true);await page.locator('#btn-compare-selected').click();
    await expect(page.locator('#speech-settings-status')).toContainText('Could not start');
    await page.evaluate(()=>TTSVoice.toggleMute());await page.locator('#btn-compare-default').click();
    await expect(page.locator('#speech-settings-status')).toContainText('Enable voice');
    expect(await page.evaluate(()=>comparisonRequests.length)).toBe(3);
    await page.evaluate(()=>TTSVoice.toggleMute());
    await page.locator('#btn-open-search-modal').click();await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-compare-default').click();
    await expect(page.locator('#speech-settings-status')).toContainText('End guidance');
    expect(await page.evaluate(()=>comparisonRequests.length)).toBe(3);expect(state.errors).toEqual([]);
});

test('voice listening results are local, profile-specific and survive reload',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();await page.locator('#speech-voice-ko').selectOption('engine:ko1');
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await page.evaluate(()=>localStorage.setItem('solarless_voice_comparisons','[null,{},"bad"]'));
    await page.locator('#btn-compare-selected').click();await page.locator('#speech-comparison-rating').selectOption('good');
    await expect(page.locator('#speech-comparison-saved')).toContainText('saved');
    await page.locator('#btn-compare-default').click();await expect(page.locator('#speech-comparison-rating')).toHaveValue('unchecked');
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-compare-selected').click();await expect(page.locator('#speech-comparison-rating')).toHaveValue('good');
    await page.locator('#speech-rate').fill('0.8');await page.locator('#speech-rate').dispatchEvent('change');
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();await page.locator('#btn-compare-selected').click();
    await expect(page.locator('#speech-comparison-rating')).toHaveValue('unchecked');
    await page.evaluate(()=>window.compareFailure=true);await page.locator('#btn-compare-selected').click();
    await expect(page.locator('#speech-comparison-rating')).toBeDisabled();expect(state.errors).toEqual([]);
});

test('speech callback diagnostics are on demand and do not enqueue audio',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await page.locator('#speech-playback-title').click();await page.locator('#btn-speech-playback').click();
    await expect(page.locator('#speech-playback-status')).toContainText('240 ms');
    await expect(page.locator('#speech-playback-status')).toContainText('do not verify audible');
    expect(await page.evaluate(()=>speechRequests.length)).toBe(0);
    await page.evaluate(()=>window.diagnosticFailure=true);await page.locator('#btn-speech-playback').click();
    await expect(page.locator('#speech-playback-status')).toContainText('Could not read');expect(state.errors).toEqual([]);
});

test('everyday settings group common controls and preserve all tools without starting a drive',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#settings-basic')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#time-slider')).toBeHidden();await expect(page.locator('#btn-drive-record')).toBeHidden();
    await page.locator('#settings-go-route').click();await expect(page.locator('#route-preference-choices')).toBeVisible();
    await expect(page.locator('#toggle-toll-free')).toBeAttached();
    await page.locator('#settings-go-voice').click();await expect(page.locator('#speech-voice-ko')).toBeVisible();
    await expect(page.locator('#speech-pitch')).toBeHidden();
    await page.locator('#settings-go-update').click();await expect(page.locator('#btn-check-update')).toBeVisible();
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    await page.locator('#settings-all').click();await expect(page.locator('#time-slider')).toBeVisible();await expect(page.locator('#speech-pitch')).toBeVisible();
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#settings-all')).toHaveAttribute('aria-pressed','true');
    await page.locator('#settings-basic').click();await expect(page.locator('#settings-basic')).toBeFocused();
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#time-slider')).toBeHidden();
    await page.locator('#btn-toggle-lang').click();await expect(page.locator('#settings-basic')).toHaveText('기본');
    expect(state.errors).toEqual([]);
});

test('settings categories navigate the same controls and reset advanced selection on Basic',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});
    await page.setViewportSize({width:320,height:740});
    await page.goto('./'); await page.locator('#mobile-toggle-panel').click();
    const chips=page.locator('.settings-shortcut:visible');
    await expect(chips).toHaveCount(5);
    await page.locator('#settings-go-alerts').click();
    await expect(page.locator('#settings-alerts')).toBeFocused();
    await page.locator('#settings-alerts #alert-mode-glare').selectOption({index:1});
    await page.locator('#settings-all').click();
    await expect(chips).toHaveCount(7);
    for(const id of ['data','tools']){
        const button=page.locator('#settings-go-'+id);
        await button.click();
        await expect(button).toHaveAttribute('aria-current','location');
        const section=page.locator('#'+await button.getAttribute('aria-controls'));
        await expect(section).toBeFocused();
        expect((await section.boundingBox()).y).toBeGreaterThanOrEqual(await page.locator('#settings-navigation').evaluate(el=>el.getBoundingClientRect().bottom-1));
    }
    await expect(page.locator('#settings-diagnostics')).toHaveJSProperty('open',false);
    await page.locator('#settings-basic').click();
    await expect(chips).toHaveCount(5);
    await expect(page.locator('#settings-go-route')).toHaveAttribute('aria-current','location');
    await expect(page.locator('#alert-mode-glare')).toHaveJSProperty('selectedIndex',1);
    await expect(page.locator('#settings-version')).toContainText(require('../../app-release.json').versionName);
    expect(state.errors).toEqual([]);
});

test('everyday settings shortcuts fit narrow and landscape screens with usable touch targets',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    for(const size of [{width:320,height:740},{width:640,height:320}]){
        await page.setViewportSize(size);await page.locator('#settings-basic').scrollIntoViewIfNeeded();
        const bounds=await page.locator('#settings-navigation button:visible').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};}));
        for(const b of bounds){expect(b.left).toBeGreaterThanOrEqual(0);expect(b.right).toBeLessThanOrEqual(size.width);expect(b.height).toBeGreaterThanOrEqual(44);}
        await page.screenshot({path:test.info().outputPath(`everyday-${size.width}.png`)});
    }
    await page.setViewportSize({width:320,height:640});
    await page.addStyleTag({content:'#settings-title{font-size:38px}#sidebar-panel .settings-segment .nav-btn{font-size:26px}'});
    const close=page.locator('#btn-close-drawer');
    for(const id of ['settings-title','settings-basic','settings-all']){
        const a=await page.locator('#'+id).boundingBox(),b=await close.boundingBox();
        expect(a.x+a.width<=b.x || a.y>=b.y+b.height).toBeTruthy();
        expect(b.x+b.width).toBeLessThanOrEqual(320);
    }
    await close.click();
    await expect(page.locator('#sidebar-panel')).not.toHaveClass(/active/);
    expect(state.errors).toEqual([]);
});

test('easier driving selection explains verified tradeoffs and the fastest fallback',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#mobile-toggle-panel').click();await page.locator('#route-preference-simple').click();
    await expect(page.locator('#route-preference-status')).toContainText('No sufficiently simpler');
    await expect(page.locator('#route-preference-status')).toContainText('20%');
    await page.evaluate(()=>{
        const state=journeyTestApi.state(),base=structuredClone(state.route),alternative=structuredClone(base);
        base.durationSec=570;base.passage={durationSec:600};base.raw.legs=[{steps:[{distance:100,maneuver:{type:'turn',modifier:'uturn'}}]}];
        alternative.durationSec=600;alternative.passage={durationSec:660};alternative.raw.legs=[{steps:[{distance:100,maneuver:{type:'depart'}},{distance:0,maneuver:{type:'arrive'}}]}];
        const data=JourneyUpgrades.apply({routes:{fastest:base,all:[base,alternative]}},5);
        journeyTestApi.state=()=>({...state,data,route:data.routes.simple,mode:'simple',budget:5});journeyTestController.render();
    });
    await expect(page.locator('#route-preference-status')).toContainText('+1.0 min');
    await expect(page.locator('#route-preference-status')).toContainText('-1 U-turns');
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#route-preference')).toHaveValue('simple');
    expect(state.errors).toEqual([]);
});

test('online choices disappear and saved network voice migrates to its installed counterpart',async({page})=>{
    const state=await speechSettingsFixture(page);
    await page.addInitScript(()=>{
        speechCatalogue.push({id:'engine:ko-kr-x-koc-local',name:'ko-kr-x-koc-local',lang:'ko-KR',networkRequired:false},
            {id:'engine:ko-kr-x-koc-network',name:'ko-kr-x-koc-network',lang:'ko-KR',networkRequired:true});
        if(!localStorage.getItem('native-speech-fixture'))localStorage.setItem('native-speech-fixture',JSON.stringify({koVoice:'engine:ko-kr-x-koc-network',enVoice:'engine:en2',rate:.8,pitch:1.2,unifiedVoice:true}));
    });
    await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toHaveValue('engine:ko-kr-x-koc-local');
    await expect(page.locator('#speech-voice-en')).toHaveValue('');
    await expect(page.locator('#speech-voice-en option[value="engine:en2"]')).toHaveCount(0);
    await expect(page.locator('#speech-voice-ko')).not.toContainText('Online');
    await page.locator('#btn-preview-ko').click();await expect.poll(()=>page.evaluate(()=>speechRequests.length)).toBe(1);
    const saved=await page.evaluate(()=>speechRequests[0].saved);
    expect(saved).toEqual({koVoice:'engine:ko-kr-x-koc-local',enVoice:'',rate:.8,pitch:1.2,unifiedVoice:true});
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toHaveValue(saved.koVoice);
    await page.screenshot({path:test.info().outputPath('installed-voice-settings.png')});expect(state.errors).toEqual([]);
});

test('voice nicknames, tone notes and unified mixed guidance persist without exposing raw codes in choices',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await page.evaluate(()=>{speechCatalogue[0]={...speechCatalogue[0],name:'ko-kr-x-ism-local',quality:400,latency:200};speechCatalogue[1]={...speechCatalogue[1],name:'en-us-x-iob-local',quality:400,latency:200};});
    await page.locator('#btn-refresh-voices').click();await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await expect(page.locator('#speech-voice-ko option[value="engine:ko1"]')).toContainText('Garam');
    await expect(page.locator('#speech-voice-en option[value="engine:en1"]')).toContainText('Alex');
    await expect(page.locator('#speech-voice-ko')).not.toContainText('ko-kr-x-ism');
    await page.locator('#speech-voice-ko').selectOption('engine:ko1');await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await expect(page.locator('#speech-details-ko')).toContainText('High');await expect(page.locator('#speech-details-ko')).toContainText('Fast');
    await page.locator('#speech-note-ko').fill('Low male <test>');await page.locator('#speech-note-ko').dispatchEvent('change');
    await expect(page.locator('#speech-voice-ko option:checked')).toContainText('Low male <test>');
    await page.locator('#speech-voice-en').selectOption('engine:en1');await expect(page.locator('#speech-voice-en')).toBeEnabled();
    await page.locator('#btn-preview-ko').click();await expect.poll(()=>page.evaluate(()=>speechRequests.length)).toBe(1);
    expect(await page.evaluate(()=>speechRequests[0].planned.map(p=>p.lang))).toEqual(['ko-KR']);
    await page.evaluate(()=>{const prefs=JSON.parse(localStorage.getItem('native-speech-fixture'));prefs.unifiedVoice=false;localStorage.setItem('native-speech-fixture',JSON.stringify(prefs));});
    await page.reload();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-mode')).toHaveCount(0);
    await expect(page.locator('#speech-note-ko')).toHaveValue('Low male <test>');
    await page.locator('#btn-preview-ko').click();await expect.poll(()=>page.evaluate(()=>speechRequests.length)).toBe(1);
    expect(await page.evaluate(()=>speechRequests[0].planned.length)).toBe(1);expect(state.errors).toEqual([]);
});

test('missing voices and failed saves are explicit and refresh restores native truth',async({page})=>{
    const state=await speechSettingsFixture(page,{missing:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-settings-status')).toContainText('Unavailable');
    await expect(page.locator('#speech-voice-ko')).toHaveValue('removed:ko');
    await page.evaluate(()=>window.speechSaveFailure=true);await page.locator('#speech-voice-ko').selectOption('engine:ko1');
    await expect(page.locator('#speech-settings-status')).toContainText('Could not save');await expect(page.locator('#speech-voice-ko')).toBeDisabled();
    await page.evaluate(()=>window.speechSaveFailure=false);await page.locator('#btn-refresh-voices').click();await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    await expect(page.locator('#speech-voice-ko')).toHaveValue('removed:ko');
    await page.locator('#speech-voice-ko').selectOption('');await expect(page.locator('#speech-settings-status')).toContainText('save automatically');
    expect(state.errors).toEqual([]);
});

test('voice settings fit narrow and landscape screens and mute prevents previews',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    for(const size of [{width:320,height:740},{width:640,height:320}]){
        await page.setViewportSize(size);
        for(const id of ['speech-voice-ko','speech-voice-en','speech-note-ko','speech-note-en','speech-rate','speech-pitch','btn-preview-ko','btn-preview-en','btn-compare-default','btn-compare-selected','btn-reset-voices','btn-refresh-voices']){
            const control=page.locator('#'+id);await control.scrollIntoViewIfNeeded();const box=await control.boundingBox();
            expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width+1);expect(box.height).toBeGreaterThanOrEqual(44);
        }
        await page.locator('#speech-voice-en').scrollIntoViewIfNeeded();await page.screenshot({path:test.info().outputPath(`speech-settings-${size.width}.png`)});
    }
    await page.evaluate(()=>TTSVoice.toggleMute());await page.locator('#btn-preview-en').click();
    await expect(page.locator('#speech-settings-status')).toContainText('Enable voice');expect(await page.evaluate(()=>window.speechRequests.length)).toBe(0);
    expect(state.errors).toEqual([]);
});

test('voice preview cannot interrupt active guidance',async({page})=>{
    const state=await speechSettingsFixture(page);await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#speech-voice-ko')).toBeEnabled();
    const count=await page.evaluate(()=>window.speechRequests.length);
    await page.locator('#btn-preview-ko').click();await expect(page.locator('#speech-settings-status')).toContainText('End guidance');
    expect(await page.evaluate(()=>window.speechRequests.length)).toBe(count);expect(state.errors).toEqual([]);
});

test('registering Home requires choosing and confirming an address instead of saving the first hit', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    page.removeAllListeners('dialog'); page.on('dialog',dialog=>dialog.accept('Alpha'));
    await page.route('https://photon.komoot.io/**',route=>route.fulfill({json:{features:['Alpha','Bravo'].map(name=>({geometry:{coordinates:places[name]},properties:{name,city:'Boston',country:'United States'}}))}}));
    await page.goto('./');
    await page.locator('.fav-chip-btn').first().click();
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(2);
    expect(await page.evaluate(()=>localStorage.getItem('solaris_favorites'))).toBeNull();
    expect(state.routes).toEqual([]);
    await page.locator('#destination-results [role="option"]').nth(1).click();
    await expect(page.locator('#destination-review-address')).toContainText('Bravo');
    expect(await page.evaluate(()=>localStorage.getItem('solaris_favorites'))).toBeNull();
    await page.locator('#btn-review-confirm').click();
    const home=await page.evaluate(()=>JSON.parse(localStorage.getItem('solaris_favorites'))[0]);
    expect(home.address).toContain('Bravo'); expect(home.coords.lng).toBe(places.Bravo[0]);
    await expect.poll(()=>state.routes.length).toBeGreaterThan(0);
    expect(state.routes[0]).toEqual(places.Bravo); expect(state.errors).toEqual([]);
});

for (const country of ['us', 'gb', 'kr']) test(`navigation units stay consistent across speed, routes, turns and preferences in ${country}`, async ({page}) => {
    const state = await fixtures(page, {brokenMap:true});
    await page.route('**/reverse?**', route => route.fulfill({json:{display_name:'Unit fixture road',address:{country_code:country}}}));
    await page.route('https://overpass-api.de/api/interpreter?**', route => route.fulfill({json:{elements:[{type:'way',id:1,tags:{highway:'primary',maxspeed:'30 mph'},geometry:[{lat:42.36,lon:-71.07},{lat:42.37,lon:-71.065}]}]}}));
    await page.goto('./');
    await expect(page.locator('#origin-input')).toHaveValue(/Unit fixture road/);
    const imperial = country !== 'kr';
    await expect(page.locator('#speed-unit-val')).toHaveText(imperial ? 'mph' : 'km/h');
    await selectDestination(page,'Alpha');
    for (const id of ['eta-fastest','eta-glare','eta-shade']) await expect(page.locator('#'+id)).toHaveText(imperial ? '⏱️ 5 min (1.5 mi)' : '⏱️ 5 min (2.4 km)');
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect(page.locator('#speed-val')).toHaveText(imperial ? '27' : '43');
    await expect(page.locator(country === 'us' ? '#limit-val-us' : '#limit-val-kr')).toHaveText(imperial ? '30' : '48');
    await expect(page.locator('#banner-dist')).toHaveText(imperial ? /In [\d.]+ (mi|ft)/ : /In [\d.]+ (km|m)/);
    await expect(page.locator('#sum-dist')).toHaveText(imperial ? / mi$/ : / km$/);
    const rawRemaining = await page.locator('#sum-dist').getAttribute('data-distance-meters');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#navigation-units').selectOption(imperial ? 'metric' : 'imperial');
    await expect(page.locator('#speed-unit-val')).toHaveText(imperial ? 'km/h' : 'mph');
    await expect(page.locator('#speed-val')).toHaveText(imperial ? '43' : '27');
    await expect(page.locator('#sum-dist')).toHaveText(imperial ? / km$/ : / mi$/);
    await expect(page.locator('#sum-dist')).toHaveAttribute('data-distance-meters',rawRemaining);
    await expect(page.locator('#offline-area-size option[value="3"]')).toHaveText(imperial ? '3.0 km × 3.0 km' : '1.9 mi × 1.9 mi');
    await expect(page.locator('#offline-area-size option[value="6"]')).toHaveText(imperial ? '6.0 km × 6.0 km' : '3.7 mi × 3.7 mi');
    await page.locator('#btn-toggle-lang').click();
    await expect(page.locator('#navigation-units-label')).toHaveText('거리·속도 단위');
    await expect(page.locator('#speed-unit-val')).toHaveText(imperial ? 'km/h' : 'mph');
    await expect(page.locator('#eta-fastest')).toContainText('5분');
    await page.setViewportSize({width:320,height:740});
    const box=await page.locator('#navigation-units').boundingBox();
    expect(box.width).toBeGreaterThan(200);expect(box.x+box.width).toBeLessThanOrEqual(320);
    await page.screenshot({path:test.info().outputPath(`units-${country}.png`)});
    await page.reload();
    await expect(page.locator('#navigation-units')).toHaveValue(imperial ? 'metric' : 'imperial');
    await expect(page.locator('#speed-unit-val')).toHaveText(imperial ? 'km/h' : 'mph');
    expect(state.errors).toEqual([]);
});

test('delayed country correction updates speed number and all units without another GPS tick', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    let release; const pending=new Promise(resolve=>release=resolve);
    await page.route('**/reverse?**',async route=>{await pending;await route.fulfill({json:{display_name:'Corrected country',address:{country_code:'kr'}}});});
    await page.route('https://overpass-api.de/api/interpreter?**',route=>route.fulfill({json:{elements:[]}}));
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect(page.locator('#speed-val')).toHaveText('27');
    await expect(page.locator('#speed-unit-val')).toHaveText('mph');
    await page.evaluate(()=>{
        window.unitFrames=[];
        new MutationObserver(()=>window.unitFrames.push([document.getElementById('speed-val').textContent,document.getElementById('speed-unit-val').textContent])).observe(document.getElementById('speedometer-bottom-left'),{subtree:true,childList:true,characterData:true});
    });
    release();
    await expect(page.locator('#speed-unit-val')).toHaveText('km/h');
    await expect(page.locator('#speed-val')).toHaveText('43');
    await expect(page.locator('#eta-fastest')).toContainText('2.4 km');
    await expect(page.locator('#sum-dist')).toHaveText(/ km$/);
    await expect(page.locator('#banner-dist')).toHaveText(/In [\d.]+ (km|m)/);
    const frames=await page.evaluate(()=>window.unitFrames);
    expect(frames.length).toBeGreaterThan(0);
    for(const [value,unit] of frames) expect([value,unit]).toEqual(unit === 'mph' ? ['27','mph'] : ['43','km/h']);
    expect(state.errors).toEqual([]);
});

async function observePreviewMap(page) {
    await page.route('**/js/leaflet.js', async route => {
        const response = await route.fetch();
        await route.fulfill({response,body:(await response.text()) + '\nL.Map.addInitHook(function(){if(this.getContainer().id!=="destination-review-map")window.previewTestMap=this;});'});
    });
}

async function previewGeometry(page, start, end) {
    return page.evaluate(({start,end}) => {
        const map=window.previewTestMap;
        let paths=0;
        map.eachLayer(layer=>{if(layer instanceof L.Polyline && !(layer instanceof L.Polygon)) paths++;});
        const rect=map.getContainer().getBoundingClientRect();
        const top=document.getElementById('map-top-bar').getBoundingClientRect().bottom;
        const bottom=document.getElementById('map-bottom-overlay-stack').getBoundingClientRect().top;
        const endpoints=[start,end].map(point=>{
            const p=map.latLngToContainerPoint([point[1],point[0]]);
            return {visible:map.getBounds().contains([point[1],point[0]]),x:rect.left+p.x,y:rect.top+p.y};
        });
        return {paths,endpoints,top,bottom};
    },{start,end});
}

test('same-route enrichment preserves spoken turns and retires the static preview on a good fix', async ({page}) => {
    const state = await fixtures(page,{brokenMap:true});
    await observePreviewMap(page);
    await page.goto('./');
    await page.evaluate(()=>{
        const fetchRoutes = ShadowRouter.fetchAndAnalyzeRoutes;
        ShadowRouter.fetchAndAnalyzeRoutes = async (start,end,date,toll,options)=>{
            const progress = options.onProgress;
            return fetchRoutes(start,end,date,toll,{...options,onProgress:async result=>{
                if (result.analysisPhase === 'precision-final') {
                    await new Promise(resolve=>{window.finishAnalysis=resolve;});
                }
                await progress(result);
            }});
        };
    });
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{
        window.plannedLayers = [];
        previewTestMap.eachLayer(layer=>{
            if (layer instanceof L.Polyline && !(layer instanceof L.Polygon)) plannedLayers.push(layer);
        });
    });
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect.poll(()=>page.evaluate(()=>typeof finishAnalysis)).toBe('function');
    expect(await page.evaluate(()=>plannedLayers.length > 0 && plannedLayers.every(layer=>!previewTestMap.hasLayer(layer)))).toBe(true);
    await page.evaluate(()=>{
        const reset = TTSVoice.resetGuidance;
        window.turnResets=0;
        TTSVoice.resetGuidance=()=>{turnResets++;reset();};
        finishAnalysis();
    });
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false');
    expect(await page.evaluate(()=>turnResets)).toBe(0);
    await expect(page.locator('#banner-lanes')).toContainText('Use lane');
    expect(state.errors).toEqual([]);
});

test('road preview appears during solar analysis, stays non-navigable and clears on destination replacement', async ({page}) => {
    const state = await fixtures(page,{brokenMap:true,holdBravo:true});
    await observePreviewMap(page);
    let resume;
    const gate = new Promise(resolve=>{resume=resolve;});
    await page.route('**/js/solar-worker.js', async route => { await gate; await route.continue(); });
    await page.goto('./');
    const preview = page.locator('#map path[stroke-dasharray="10 9"]');
    try {
        await selectDestination(page,'Alpha');
        await expect(page.locator('#cached-preview-status')).toContainText('Checking glare and shade');
        await expect(preview).toHaveCount(1);
        await expect(page.locator('#btn-map-start-nav')).toBeDisabled();
        const geometry = await previewGeometry(page,[-71.07,42.36],places.Alpha);
        for (const point of geometry.endpoints) {
            expect(point.visible).toBe(true);
            expect(point.y).toBeGreaterThan(geometry.top);
            expect(point.y).toBeLessThan(geometry.bottom);
        }
        await changeDestination(page,'Bravo');
        await expect(preview).toHaveCount(0);
        await expect(page.locator('#cached-preview-status')).toBeHidden();
        await expect(page.locator('#btn-map-start-nav')).toBeDisabled();
        await expect.poll(()=>!!state.releaseBravo).toBe(true);
    } finally {
        resume();
        state.releaseBravo?.();
    }
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(preview).toHaveCount(0);
    await expect(page.locator('#cached-preview-status')).toBeHidden();
    await expect(page.locator('#bar-dest-text')).toContainText('Bravo');
    expect(state.errors).toEqual([]);
});

for (const originKind of ['stale GPS','selected address','coarse GPS']) {
    test(`route preview draws both endpoints with ${originKind} and waits for reliable live GPS`, async ({page})=>{
        const state=await fixtures(page,{brokenMap:true,initialAccuracy:originKind==='coarse GPS'?150:5,holdWatchFix:true});
        await observePreviewMap(page);
        await page.goto('./');
        await expect(page.locator('#origin-input')).toHaveValue(/Fixture road/);
        let start=[-71.07,42.36];
        if(originKind==='selected address'){
            await page.locator('#origin-input').fill('Bravo');
            await page.locator('#origin-input').press('Enter');
            await page.locator('#origin-results [role="option"]').first().click();
            start=places.Bravo;
        }else if(originKind==='stale GPS') await page.waitForTimeout(2200);
        await selectDestination(page,'Alpha');
        await expect(page.locator('#eta-fastest')).toContainText('5 min');
        await expect.poll(async()=> (await previewGeometry(page,start,places.Alpha)).paths).toBeGreaterThan(0);
        const preview=await previewGeometry(page,start,places.Alpha);
        for(const point of preview.endpoints){
            expect(point.visible).toBe(true);
            expect(point.y).toBeGreaterThan(preview.top);
            expect(point.y).toBeLessThan(preview.bottom);
        }
        await expect(page.locator('#route-preview-status')).toBeVisible();
        if(originKind==='selected address') await expect(page.locator('#route-preview-status')).toContainText('selected origin');
        await page.screenshot({path:test.info().outputPath('route-preview.png')});
        await page.locator('#btn-map-start-nav').click();
        // Wait for the health timer that used to overwrite the provisional
        // banner, rather than asserting only during its first frame.
        await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/);
        await expect(page.locator('#guidance-health')).toBeHidden();
        await expect(page.locator('#mobile-turn-banner')).toBeHidden();
        await page.evaluate(()=>NavigationUnits.setPreference('metric'));
        await page.locator('#btn-toggle-lang').click();
        await expect(page.locator('#btn-recenter-gps')).toHaveAttribute('aria-label', /GPS 수신 불안정/);
        await page.locator('#btn-toggle-lang').click();
        await expect(page.locator('#mobile-turn-banner')).toBeHidden();
        await expect(page.locator('#route-preview-status')).toBeHidden();
        expect((await previewGeometry(page,start,places.Alpha)).paths).toBe(0);
        await page.evaluate(()=>window.testGps.emit({accuracy:150}));
        expect((await previewGeometry(page,start,places.Alpha)).paths).toBe(0);
        await establishReliableGuidance(page);
        await expect.poll(async()=> (await previewGeometry(page,start,places.Alpha)).paths).toBeGreaterThan(0);
        expect(state.errors).toEqual([]);
    });
}

test('route colors legend is readable on narrow and landscape screens and closes without ending guidance',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await selectDestination(page,'Alpha');
    for(const viewport of [{width:320,height:740},{width:844,height:390}]){
        await page.setViewportSize(viewport);
        const trigger=page.locator('#btn-route-legend');
        await trigger.click();
        await expect(trigger).toHaveAttribute('aria-expanded','true');
        const dialog=page.getByRole('dialog',{name:'Route colors'});
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveCSS('opacity','1');
        await expect(dialog.locator('li')).toHaveCount(6);
        await expect(dialog).toContainText('do not show traffic congestion');
        await expect(dialog).toContainText('not field-verified shade');
        await expect(dialog).toContainText('grayscale');
        const colors=await dialog.locator('.route-legend-swatch').evaluateAll(items=>items.map(item=>getComputedStyle(item).borderTopColor));
        expect(colors).toEqual(['rgb(245, 158, 11)','rgb(234, 179, 8)','rgb(124, 58, 237)','rgb(14, 116, 144)','rgb(2, 132, 199)','rgb(100, 116, 139)']);
        const card=await dialog.locator('.route-legend-card').boundingBox();
        expect(card.x).toBeGreaterThanOrEqual(0);expect(card.x+card.width).toBeLessThanOrEqual(viewport.width);
        expect(card.y).toBeGreaterThanOrEqual(0);expect(card.y+card.height).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({path:test.info().outputPath(`legend-${viewport.width}.png`)});
        await expect(page.locator('#btn-close-route-legend')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('#route-legend-modal')).toHaveClass(/hidden/);
        await expect(trigger).toBeFocused();
    }
    await page.setViewportSize({width:412,height:915});
    await page.locator('#btn-toggle-lang').click();
    await page.locator('#btn-route-legend').click();
    await expect(page.getByRole('dialog',{name:'경로 색상 범례'})).toContainText('교통 정체 표시가 아닙니다');
    await page.getByRole('button',{name:'닫기',exact:true}).click();
    await page.locator('#btn-toggle-lang').click();
    await page.locator('#btn-map-start-nav').click();
    await page.locator('#btn-route-legend').click();
    await page.getByRole('button',{name:'Close',exact:true}).click();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await page.locator('#btn-route-legend').click();
    // Browser history and Android Back share the same app handler.
    await page.evaluate(()=>window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(page.locator('#route-legend-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    expect(state.errors).toEqual([]);
});

async function establishReliableGuidance(page) {
    // A route origin older than two seconds correctly starts provisionally.
    // Supply live fixes until its forward replacement and first turn are ready.
    await expect.poll(async () => {
        await page.evaluate(() => window.testGps.emit({ latitude: 42.36005, accuracy: 5 }));
        return page.locator('#banner-lanes').evaluate(el => !el.hidden && !document.getElementById('btn-recenter-gps').classList.contains('gps-unavailable') ? el.textContent : 'Waiting for accepted GPS');
    }, { timeout: 15000, intervals: [500] }).toContain('Use lane 2, 3 from left');
}

test('driving focus keeps three journey totals visible and exposes analysis separately on a small phone', async ({page}) => {
    const state=await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:320,height:740});
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect(page.locator('body')).toHaveClass(/driving-focus/);
    for(const id of ['sum-time','sum-duration','sum-dist']) {
        await expect(page.locator('#'+id)).toBeVisible();
        const rect=await page.locator('#'+id).boundingBox();
        expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(320);
    }
    await page.screenshot({path:test.info().outputPath('driving-focus-320.png')});
    for (const language of ['en','ko']) {
        if(language==='ko') await page.locator('#btn-toggle-lang').click();
        for (const [width,height] of [[640,320],[320,740]]) {
            await page.setViewportSize({width,height});
            const boxes=await page.locator('#sum-time,#sum-duration,#sum-dist').evaluateAll(els=>els.map(el=>{
                const r=el.getBoundingClientRect();return {left:r.left,right:r.right};
            }));
            for(const box of boxes){expect(box.left).toBeGreaterThanOrEqual(0);expect(box.right).toBeLessThanOrEqual(width);}
            for(let i=1;i<boxes.length;i++)expect(boxes[i-1].right).toBeLessThanOrEqual(boxes[i].left);
        }
    }
    await page.locator('#btn-toggle-lang').click();
    await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#desc-glare')).toBeHidden();
    await page.locator('#btn-route-analysis').click();
    await expect(page.locator('#journey-detail-body')).toContainText('Model prediction');
    await page.evaluate(()=>window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(page.locator('#journey-detail-modal')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await page.locator('#driving-focus-label').click();
    await expect(page.locator('#toggle-driving-focus')).not.toBeChecked();
    await expect(page.locator('body')).not.toHaveClass(/driving-focus/);
    // Duplicate route roles stay compact even outside focus mode; their full
    // explanation remains available in the analysis dialog checked above.
    await expect(page.locator('#desc-fastest')).toBeVisible();
    if(await page.locator('#desc-glare').evaluate(el=>!!el.closest('.shared-route-role')))await expect(page.locator('#desc-glare')).toBeHidden();
    else await expect(page.locator('#desc-glare')).toBeVisible();
    expect(await page.evaluate(()=>localStorage.getItem('solarless_driving_focus'))).toBe('false');
    expect(state.errors).toEqual([]);
});

test('restart shows saved dashed preview during route outage and clears it after a verified route',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    let unavailable=true;
    await page.route('**/route/v1/driving/**',route=>unavailable?route.fulfill({status:503,json:{code:'NoRoute'}}):route.fallback());
    await page.addInitScript(()=>localStorage.setItem('solarless_active_navigation_session',JSON.stringify({
        end:{lat:42.37,lng:-71.065,source:'user-pin'},name:'Saved Alpha',mode:'fastest',savedAt:Date.now(),
        preview:{version:1,savedAt:Date.now(),end:{lat:42.37,lng:-71.065},coordinates:[[-71.07,42.36],[-71.065,42.37]]}
    })));
    await page.goto('./');
    await expect(page.locator('#cached-preview-status')).toBeVisible();
    await expect(page.locator('#cached-preview-status')).toContainText('new verified route');
    await expect(page.locator('path[stroke-dasharray="8,8"]')).toHaveCount(1);
    await expect(page.locator('#btn-map-start-nav')).toBeDisabled();
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false',{timeout:20000});
    await expect(page.locator('#cached-preview-status')).toBeVisible();
    unavailable=false;
    await page.reload();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled({timeout:15000});
    await expect(page.locator('#cached-preview-status')).toBeHidden();
    await expect(page.locator('path[stroke-dasharray="8,8"]')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('drive report and export include recorded journey events without claiming measured solar benefits',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    await openDiagnostics(page);await page.locator('#btn-drive-record').click();
    await page.locator('#btn-open-search-modal').click();
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await page.locator('#mobile-toggle-panel').click();
    await expect.poll(async()=>{
        await page.evaluate(()=>window.testGps.emit({accuracy:5}));
        return page.evaluate(async()=>JSON.parse(await DriveArchive.exportRecording({samples:[]})).events.some(e=>e.type==='match'));
    },{intervals:[500]}).toBe(true);
    await page.locator('#btn-drive-report').click();
    await expect(page.locator('#journey-detail-body')).toContainText('Completed trips: 0');
    await expect(page.locator('#journey-detail-body')).toContainText('actual benefit is unmeasured');
    await page.locator('#btn-close-journey-detail').click();
    const saved=await page.evaluate(async()=>JSON.parse(await DriveArchive.exportRecording({samples:[]})));
    expect(saved.events.some(e=>e.type==='trip-start'&&e.data.predictedDurationSec>0)).toBe(true);
    expect(saved.events.some(e=>e.type==='match')).toBe(true);
    const pending=page.waitForEvent('download');await page.locator('#btn-drive-export').click();
    const download=await pending;
    const exported=JSON.parse(require('node:fs').readFileSync(await download.path(),'utf8'));
    expect(exported.review.solarPredictions.length).toBe(1);
    expect(exported.review.fieldSolarBenefit).toBeNull();
    expect(exported.review.samples).toBeGreaterThan(0);
    expect(state.errors).toEqual([]);
});

test('GPS recovery pauses turns until two consistent new fixes and preference changes cannot revive old guidance',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();await establishReliableGuidance(page);
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false');
    await page.evaluate(()=>{
        const original=Date.now;window.testTimeOffset=20000;Date.now=()=>original()+window.testTimeOffset;
        window.testGps.emit({latitude:42.3601,accuracy:5});
    });
    await expect(page.locator('#banner-desc')).toContainText('Checking road position');
    await expect(page.locator('#banner-lanes')).toBeHidden();
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#navigation-units').selectOption('metric');
    await expect(page.locator('#banner-desc')).toContainText('Checking road position');
    await page.evaluate(()=>{window.testTimeOffset+=1000;window.testGps.emit({latitude:42.36015,accuracy:5});});
    await expect(page.locator('#banner-desc')).toHaveText('Bear right');
    await expect(page.locator('#banner-road')).toBeVisible();
    await expect(page.locator('#banner-road')).toHaveText('Fixture Road');
    expect(state.errors).toEqual([]);
});

test('diagnostic opt-in survives reload, exports persisted events and deletes them', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    await openDiagnostics(page);await page.locator('#btn-drive-record').click();
    await page.evaluate(() => DriveArchive.record('sample', { lat: 42.36, lng: -71.07, timestamp: 123, accuracy: 5 }));
    await page.reload();
    await page.locator('#mobile-toggle-panel').click();
    await openDiagnostics(page);
    await expect(page.locator('#btn-drive-record')).toContainText('Stop recording');
    const saved = await page.evaluate(async () => JSON.parse(await DriveArchive.exportRecording({ samples: [] })));
    expect(saved.version).toBe(2);
    expect(saved.samples.some(s => s.timestamp === 123)).toBe(true);
    await page.locator('#btn-drive-clear').click();
    await expect(page.locator('#btn-drive-record')).toContainText('Record drive');
    expect(await page.evaluate(async () => JSON.parse(await DriveArchive.exportRecording({})).samples.length)).toBe(0);
    expect(state.errors).toEqual([]);
});

test('saved OSM roads survive reload and route in a worker without routing service', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    const elements = [
        { type: 'node', id: 1, lat: 42.36, lon: -71.07 },
        { type: 'node', id: 2, lat: 42.365, lon: -71.0675 },
        { type: 'node', id: 3, lat: 42.37, lon: -71.065 },
        { type: 'way', id: 10, nodes: [1, 2, 3], tags: { highway: 'residential', name: 'Saved road' } }
    ];
    await page.route('https://overpass.private.coffee/api/interpreter', route => route.fulfill({ json: { elements } }));
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-road-pack').click();
    await expect(page.locator('#road-pack-status')).toContainText('valid 7 days');
    await page.reload();
    await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#road-pack-status')).toContainText('valid 7 days');
    await page.route('**/route/v1/driving/**', route => route.abort());
    const route = await page.evaluate(async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        const result = await ShadowRouter.fetchAndAnalyzeRoutes({lat:42.36,lng:-71.07},{lat:42.37,lng:-71.065},new Date(),false,{disableWeatherRefinement:true});
        return result.routes.fastest;
    });
    expect(route.offline).toBe(true);
    expect(route.maneuvers.at(-1).type).toBe('arrive');
    expect(route.raw.geometry.coordinates).toEqual([[-71.07,42.36],[-71.0675,42.365],[-71.065,42.37]]);
    await page.locator('#btn-road-pack-clear').click();
    await expect(page.locator('#road-pack-status')).toContainText('No offline road pack');
    expect(state.errors).toEqual([]);
});

test('MapLibre renders a GeoJSON source using the shipped local module worker', async ({ page, baseURL }) => {
    const requests = [];
    page.on('response', response => { if (response.ok()) requests.push(response.url()); });
    const state = await fixtures(page);
    await page.route(`${baseURL}worker-smoke.html`, route => route.fulfill({ contentType: 'text/html', body:
        '<html><head><link rel="stylesheet" href="css/maplibre-gl.css"></head><body><div id="fixture-map" style="width:400px;height:400px"></div><script src="js/maplibre-gl.js"></script><script src="js/map-provider.js"></script></body></html>' }));
    await page.goto('worker-smoke.html');
    await page.evaluate(style => {
        MapProvider.configureMapLibreRuntime(maplibregl);
        window.fixtureMap = new maplibregl.Map({ container: 'fixture-map', center: [-71.07, 42.36], zoom: 14, style });
    }, style);
    await expect.poll(() => page.evaluate(() => window.fixtureMap.queryRenderedFeatures({ layers: ['fixture'] }).length)).toBeGreaterThan(0);
    expect(await page.evaluate(() => maplibregl.getVersion())).toBe(mapVersion);
    expect(requests.some(url => url.endsWith('/js/maplibre-gl-worker.mjs'))).toBe(true);
    // 6.15 ships a self-contained worker; its shared.mjs is an empty upstream
    // compatibility asset and is no longer requested by the worker.
    expect(state.errors).toEqual([]);
});

test('failed vector styles switch the app to raster fallback', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    await page.goto('./');
    // A single startup failure waits for the production 12-second deadline.
    await expect(page.locator('#map-attribution-text')).not.toContainText('OpenFreeMap', {timeout:15000});
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('#map-credit-required')).toBeVisible();
    await expect(page.locator('#map-credit-required a')).toHaveText('OpenStreetMap contributors');
    await expect(page.locator('#map .leaflet-tile-loaded').first()).toBeAttached();
    expect(state.errors).toEqual([]);
});

test('free drive keeps north-up through GPS updates and resumes after visibility changes', async ({ page }) => {
    const state = await fixtures(page);
    await page.goto('./');
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await expect(page.locator('#map-perspective-wrapper')).toHaveClass(/heading-up-active/);
    await page.locator('#btn-toggle-compass').click();
    await expect(page.locator('#map-perspective-wrapper')).not.toHaveClass(/heading-up-active/);
    await page.evaluate(() => window.testGps.emit({ heading: 120 }));
    await expect(page.locator('#map-perspective-wrapper')).not.toHaveClass(/heading-up-active/);
    await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => page.evaluate(() => window.testGps.watchers())).toBeGreaterThan(0);
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await expect(page.locator('#map-perspective-wrapper')).not.toHaveClass(/heading-up-active/);
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#btn-map-start-nav')).not.toHaveClass(/active/);
    expect(state.routes).toHaveLength(0);
    expect(state.errors).toEqual([]);
});

test('a delayed destination response cannot replace newer live guidance', async ({ page }) => {
    const state = await fixtures(page, { holdBravo: true });
    await page.goto('./');
    await selectDestination(page, 'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await changeDestination(page, 'Bravo');
    await expect.poll(() => !!state.releaseBravo).toBe(true);
    await changeDestination(page, 'Charlie');
    try {
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('solarless_active_navigation_session') || '{}').name)).toContain('Charlie');
    } finally {
        state.releaseBravo?.();
    }
    await expect.poll(() => state.bravoFinished).toBe(true);
    await expect(page.locator('#bar-dest-text')).toContainText('Charlie');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('solarless_active_navigation_session') || '{}').name)).toContain('Charlie');
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    expect(state.errors).toEqual([]);
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy', 'false');
});

test('uncertain GPS preserves guidance and local recording exports the sample', async ({ page }) => {
    const state = await fixtures(page);
    await captureDrivingMap(page);
    await page.goto('./');
    await selectDestination(page, 'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    // Finish the initial accepted-GPS replacement before measuring whether a
    // later rejected fix starts any new routing request.
    await establishReliableGuidance(page);
    await page.locator('#mobile-toggle-panel').click();
    await openDiagnostics(page);await page.locator('#btn-drive-record').click();
    await page.waitForTimeout(300);
    await expect.poll(()=>page.evaluate(()=>drivingTestState.reliable)).toBe(true);
    // Fast guidance can be ready while optional alternatives are still loading.
    // Only count requests after that initial analysis has finished.
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy', 'false');
    const before = state.routes.length;
    await page.evaluate(() => window.testGps.emit({ latitude: 42.365, longitude: -71.06, accuracy: 180 }));
    // Assert the rejected guidance state independently of transient notices.
    await expect.poll(()=>page.evaluate(()=>drivingTestState.reliable)).toBe(false);
    expect(state.routes.length).toBe(before);
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#btn-drive-export').click();
    const download = await downloadPromise;
    const fs = require('node:fs');
    const recording = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    expect(recording.samples.some(sample => sample.accuracy === 180)).toBe(true);
    expect(recording.type).toBe('solarless-drive-quality');
    expect(state.errors).toEqual([]);
});

test('offline deviation pauses old turns and reconnect reroutes from the current position', async ({ page }) => {
    const state = await fixtures(page);
    await page.goto('./');
    await page.evaluate(()=>FieldJournal.setEnabled(true));
    await selectDestination(page, 'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    // Let optional analysis complete before measuring route requests.
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy', 'false');
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
        window.dispatchEvent(new Event('offline'));
    });
    await page.waitForTimeout(2400);
    const before = state.routes.length;
    for (let i = 0; i < 3; i++) {
        await page.evaluate(index => window.testGps.emit({ latitude: 42.36 + index * 0.00005,
            longitude: -71.0686, accuracy: 5, speed: 12 }), i);
        await page.waitForTimeout(1100);
    }
    await expect(page.locator('#guidance-health')).toContainText('Offline');
    await expect(page.locator('#banner-dist')).toHaveText('No network');
    await expect(page.locator('#banner-desc')).toHaveText('Will reroute when online');
    await expect(page.locator('#pip-mini-next')).toHaveText('No network');
    expect(state.routes.length).toBe(before);
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
        window.dispatchEvent(new Event('online'));
    });
    await expect.poll(() => state.routes.length).toBeGreaterThan(before);
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false');
    await expect.poll(()=>page.evaluate(()=>FieldJournal.trace('stats')?.events)).toBeGreaterThan(3);
    const log=await page.evaluate(async()=>{
        const id=FieldJournal.status().started;
        FieldJournal.finish('test');
        return (await FieldJournal.load(id)).trip.guidance;
    });
    expect(log.errors).toBe(0);
    const reroute=log.events.find(e=>e.kind==='reroute-ready');
    expect(reroute?.path).toBeTruthy();
    const events=log.events.filter(e=>e.request===reroute.request);
    expect(events.map(e=>e.kind)).toEqual(expect.arrayContaining(['reroute-start','candidates','reroute-ready']));
    expect(events[0].at).toBeLessThanOrEqual(reroute.at);
    expect(state.errors).toEqual([]);
});

test('lane guidance renders and GPS silence is reported until a reliable fix returns', async ({ page }) => {
    const state = await fixtures(page);
    await page.goto('./');
    await selectDestination(page, 'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect(page.locator('#banner-lanes')).toContainText('Use lane 2, 3 from left');
    await expect(page.locator('#banner-lanes')).toBeVisible();
    await expect(page.locator('#guidance-health')).toBeHidden();
    await page.screenshot({ path: `.codex-remote-attachments/lanes-${test.info().project.name}.png` });
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/, { timeout: 13000 });
    await expect(page.locator('#guidance-health')).toBeHidden();
    await page.evaluate(()=>NavigationUnits.setPreference('metric'));
    await expect(page.locator('#mobile-turn-banner')).toBeVisible();
    await expect(page.locator('#mobile-turn-banner')).toHaveAttribute('data-hold',/reference|position/);
    await expect(page.locator('#banner-lanes')).toBeHidden();
    await expect(page.locator('#banner-dist')).not.toHaveText(/\d/);
    await expect(page.locator('#btn-recenter-gps i')).toHaveClass(/fa-satellite-dish/);
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect(page.locator('#btn-recenter-gps')).toHaveCSS('animation-name','none');
    await page.locator('#btn-recenter-gps').click();
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/);
    await page.evaluate(() => window.testGps.emit({ latitude: 42.3601 }));
    await expect(page.locator('#btn-recenter-gps')).not.toHaveClass(/gps-unavailable/);
    await expect(page.locator('#btn-recenter-gps i')).toHaveClass(/fa-location-crosshairs/);
    await expect(page.locator('#mobile-turn-banner')).toBeVisible();
    await expect(page.locator('#guidance-health')).toBeHidden();
    expect(state.errors).toEqual([]);
});


test('chained turns and exit details clear when heading contradicts the selected road', async ({ page }) => {
    const state = await fixtures(page, { chained: true });
    await page.goto('./');
    await selectDestination(page, 'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();
    await establishReliableGuidance(page);
    await expect(page.locator('#mobile-turn-banner')).toContainText('Exit 7');
    await expect(page.locator('#banner-following')).toContainText('Then in');
    await expect(page.locator('#banner-following')).toBeVisible();
    await expect(page.locator('#banner-following')).toContainText('Second Street');
    await expect(page.locator('#banner-lanes')).toContainText('current lane not detected');
    await expect(page.locator('.lane-chips .lane-valid').first()).toHaveText('↑↗');
    await page.waitForTimeout(1600);
    await page.evaluate(() => window.testGps.emit({ latitude: 42.36015, heading: 225 }));
    await expect(page.locator('#banner-desc')).toContainText('Checking road position');
    await expect(page.locator('#banner-lanes')).toBeHidden();
    await expect(page.locator('#banner-following')).toBeHidden();
    await page.waitForTimeout(1600);
    await page.evaluate(() => window.testGps.emit({ latitude: 42.3602, heading: 20 }));
    await expect(page.locator('#mobile-turn-banner')).toContainText('Exit 7');
    expect(state.errors).toEqual([]);
});

test('restart restores the saved destination and toll preference through a fresh route', async ({ page }) => {
    test.setTimeout(60000);
    const state = await fixtures(page);
    await page.addInitScript(() => localStorage.setItem('solarless_active_navigation_session', JSON.stringify({
        end: { lat: 42.37, lng: -71.065 }, name: 'Saved Alpha', mode: 'fastest', tollFree: true, savedAt: Date.now()
    })));
    await page.goto('./');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled({ timeout: 15000 });
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#btn-map-start-nav')).toHaveClass(/active/);
    await expect(page.locator('#toggle-toll-free')).toBeChecked();
    await expect(page.locator('#bar-dest-text')).toContainText('Saved Alpha');
    await establishReliableGuidance(page);
    expect(state.routes.length).toBeGreaterThan(0);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('solarless_active_navigation_session')));
    expect(saved.tollFree).toBe(true);
    expect(saved.mode).toBe('fastest');
    expect(state.errors).toEqual([]);
});

async function batteryFixture(page, health) {
    const state = await fixtures(page, { brokenMap: true });
    await page.addInitScript(initial => {
        const callbacks = new Map();
        window.healthTest = {
            health: initial, calls: 0, deferNext: false,
            emit(next) { this.health = { ...this.health, ...next }; callbacks.get('runtimeHealthChanged')?.(); }
        };
        window.Capacitor = { isNativePlatform: () => false, Plugins: { Pip: {
            addListener: async (name, callback) => {
                callbacks.set(name, callback);
                return { remove: async () => callbacks.delete(name) };
            },
            getRuntimeHealth: async () => {
                window.healthTest.calls++;
                const snapshot = { ...window.healthTest.health };
                if (window.healthTest.deferNext) {
                    window.healthTest.deferNext = false;
                    return new Promise(resolve => { window.healthTest.finishRead = () => resolve(snapshot); });
                }
                return snapshot;
            }
        } } };
    }, health);
    await page.goto('./');
    await expect.poll(() => page.evaluate(() => window.healthTest.calls)).toBeGreaterThan(0);
    return state;
}

test('charging heat tiers preserve the map at moderate heat and record cause and recovery in validation',async({page})=>{
    const state=await batteryFixture(page,{thermalStatus:1,batteryPercent:82,externalPowerConnected:true,charging:true,powerSaveMode:false});
    await page.evaluate(async()=>{
        window.cameraReads=[];
        window.Capacitor.Plugins.FieldValidation={enableRear:async()=>({granted:true}),
            read:async o=>{cameraReads.push(o.camera);return {cameraState:o.camera?'active':'off'};},stop:async()=>{}};
        FieldJournal.setEnabled(true);await FieldJournal.setCamera(true);
    });
    await page.locator('#btn-start-free-drive').click();
    await expect.poll(()=>page.evaluate(()=>FieldJournal.running())).toBe(true);
    const button=page.locator('#btn-toggle-battery-saver');
    const emit=async thermalStatus=>page.evaluate(thermalStatus=>healthTest.emit({thermalStatus}),thermalStatus);
    await emit(2);
    await expect(page.locator('body')).toHaveClass(/thermal-reduced/);
    await expect(button).toHaveAttribute('aria-pressed','false');
    await page.evaluate(()=>FieldJournal.sample({at:Date.now()+1100,lat:42,lng:-71,accuracy:4,heading:90,speed:24}));
    await expect.poll(()=>page.evaluate(()=>cameraReads.at(-1))).toBe(false);
    await emit(3);
    await expect(button).toHaveAttribute('aria-pressed','true');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed','true');
    await emit(1);
    await expect(button).toHaveAttribute('aria-pressed','false');
    const log=await page.evaluate(async()=>{
        const id=FieldJournal.status().started;
        FieldJournal.finish('stopped');
        return (await FieldJournal.load(id)).trip.guidance.events.filter(e=>e.kind==='power');
    });
    expect(log.some(e=>e.reason==='thermal'&&e.mode==='reduced'&&e.plugged&&e.percent===82)).toBeTruthy();
    expect(log.some(e=>e.reason==='thermal-high'&&e.mode==='saver')).toBeTruthy();
    expect(log.at(-1).mode).toBe('normal');
    expect(state.errors).toEqual([]);
});
test('automatic saver can be turned off and later health checks respect normal mode', async ({ page }) => {
    const state = await batteryFixture(page, { batteryPercent: 10, charging: false, powerSaveMode: true, thermalStatus: 2 });
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await page.locator('#btn-start-free-drive').click();
    const button = page.locator('#btn-toggle-battery-saver');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    expect(await page.evaluate(() => localStorage.getItem('solarless_battery_saver'))).toBe('false');
    const before = await page.evaluate(() => window.healthTest.calls);
    await page.clock.setFixedTime(new Date(Date.now() + 31000));
    await expect.poll(() => page.evaluate(() => window.healthTest.calls)).toBeGreaterThan(before);
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    await expect(page.locator('#guidance-health')).not.toContainText('Automatic battery saver active');
    await page.evaluate(() => window.healthTest.emit({ charging: true, externalPowerConnected: true }));
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    expect(state.errors).toEqual([]);
});

test('charging and resume update automatic saver even before navigation starts', async ({ page }) => {
    const state = await batteryFixture(page, { batteryPercent: 10, charging: false });
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await page.evaluate(() => window.healthTest.emit({ externalPowerConnected: true }));
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    await page.evaluate(() => window.healthTest.emit({ externalPowerConnected: false }));
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await page.evaluate(() => {
        window.healthTest.health.charging = true;
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('charging event supersedes an in-flight device reading', async ({ page }) => {
    const state = await batteryFixture(page, { batteryPercent: 10, charging: true });
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    await page.evaluate(() => {
        window.healthTest.deferNext = true;
        window.healthTest.emit({ charging: false });
    });
    await expect.poll(() => page.evaluate(() => typeof window.healthTest.finishRead)).toBe('function');
    const before = await page.evaluate(() => window.healthTest.calls);
    await page.evaluate(() => {
        window.healthTest.emit({ charging: true });
        window.healthTest.finishRead();
    });
    await expect.poll(() => page.evaluate(() => window.healthTest.calls)).toBeGreaterThan(before);
    await expect(page.locator('body')).not.toHaveClass(/battery-saver-active/);
    expect(state.errors).toEqual([]);
});

test('manual saver remains on when plugged in and can still be switched off', async ({ page }) => {
    const state = await batteryFixture(page, { batteryPercent: 90, charging: false });
    await page.locator('#btn-start-free-drive').click();
    const button = page.locator('#btn-toggle-battery-saver');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => window.healthTest.emit({ charging: true, externalPowerConnected: true }));
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await page.locator('#btn-start-free-drive').click();
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(state.errors).toEqual([]);
});

test('manual battery saver persists across a page restart', async ({ page }) => {
    const state = await fixtures(page);
    await page.goto('./');
    await page.locator('#btn-start-free-drive').click();
    await page.locator('#btn-toggle-battery-saver').click();
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/battery-saver-active/);
    await expect(page.locator('#btn-toggle-battery-saver')).toHaveAttribute('aria-pressed', 'true');
    expect(state.errors).toEqual([]);
});

test('numbered address search hides fuzzy suggestions and requires choosing the full address', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    let submits = 0;
    await page.route('https://photon.komoot.io/**', route => route.fulfill({json:{features:[{
        geometry:{coordinates:[-79.183,42.219]}, properties:{name:'East Side Overland Hiking Trail - Gerry Rd',street:'Gerry-Ellington Road',housenumber:'1985'}
    }]}}));
    await page.route('https://nominatim.openstreetmap.org/search?**', route => {
        submits++;
        return route.fulfill({json:[
            {lat:'42.3006881',lon:'-71.1570098',display_name:'94, Gerry Road, Brookline, Massachusetts, 02467',address:{house_number:'94',road:'Gerry Road'}},
            {lat:'42.5261573',lon:'-71.0308517',display_name:'94, Gerry Road, Lynnfield, Massachusetts, 01940',address:{house_number:'94',road:'Gerry Road'}}
        ]});
    });
    await page.goto('./');
    await expect(page.locator('#btn-close-start-search')).toHaveCount(0);
    await page.locator('#destination-input').fill('94 gerry rd');
    await expect(page.locator('#destination-results')).toContainText('This address may still be available');
    expect(submits).toBe(0);
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(0);
    await page.getByRole('button', {name:'Search this address: 94 gerry rd', exact:true}).click();
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(2);
    expect(submits).toBe(1);
    expect(state.routes.length).toBe(0);
    await expect(page.locator('#start-search-modal')).not.toHaveClass(/hidden/);
    await expect(page.locator('#destination-results')).toContainText('Brookline');
    await expect(page.locator('#destination-results')).toContainText('Lynnfield');
    await page.screenshot({path: test.info().outputPath('address-candidates.png')});
    await page.locator('#destination-results [role="option"]').first().click();
    await expect(page.locator('#destination-review-address')).toContainText('Brookline');
    expect(state.routes).toEqual([]);
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#bar-dest-text')).toContainText('Brookline');
    await expect.poll(() => state.routes.length).toBeGreaterThan(0);
    expect(state.routes[0]).toEqual([-71.1570098,42.3006881]);
    await expect(page.locator('#desc-glare')).toContainText('Same as fastest');
    await expect(page.locator('#desc-shade')).toContainText('Same as fastest');
    await expect(page.locator('#desc-glare')).not.toContainText('No meaningful alternative');
    expect(state.errors).toEqual([]);
});

test('failed address lookup offers retry and recovers without restarting', async ({ page }) => {
    const state = await fixtures(page, {brokenMap:true});
    let offline = true;
    await page.route('https://photon.komoot.io/**', route => route.fulfill({json:{features:[]}}));
    await page.route('https://nominatim.openstreetmap.org/search?**', route => offline
        ? route.fulfill({status:503,body:'unavailable'})
        : route.fulfill({json:[{lat:'42.3006881',lon:'-71.1570098',
            display_name:'94, Gerry Road, Brookline, Massachusetts, 02467',
            address:{house_number:'94',road:'Gerry Road'}}]}));
    await page.goto('./');
    await page.locator('#destination-input').fill('94 gerry road');
    await page.locator('#destination-input').press('Enter');
    await expect(page.locator('#destination-results')).toContainText('Search unavailable');
    await expect(page.locator('#destination-results')).not.toContainText('No matching address');
    offline = false;
    const retry = page.getByRole('button', {name:'Search this address: 94 gerry road',exact:true});
    await page.setViewportSize({width:320,height:820});
    await retry.scrollIntoViewIfNeeded();
    const bounds = await retry.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    await retry.click();
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(1);
    await expect(page.locator('#destination-results')).toContainText('Brookline');
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Enter and search button show choices, editing clears stale options and origin can be searched', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    await page.goto('./');
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-input').press('Enter');
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(1);
    expect(state.routes.length).toBe(0);
    await page.locator('#destination-input').fill('Unknown');
    await expect(page.locator('#destination-results [role="option"]')).toHaveCount(0);
    await page.locator('#btn-confirm-destination').click();
    await expect(page.locator('#destination-results')).toContainText('No matching address');
    expect(state.routes.length).toBe(0);
    await page.locator('#origin-input').fill('Bravo');
    await page.locator('#origin-input-search').click();
    await expect(page.locator('#origin-results [role="option"]')).toHaveCount(1);
    await page.locator('#origin-results [role="option"]').first().click();
    await selectDestination(page, 'Alpha');
    await expect.poll(() => state.routes.length).toBeGreaterThan(0);
    expect(state.errors).toEqual([]);
});

test('settings remain accessible from search and option labels cannot shrink switches', async ({ page }) => {
    const state = await fixtures(page, { brokenMap: true });
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
    for (const width of [320,360,384,412]) {
        await page.setViewportSize({width,height:820});
        const toggle = page.locator('#toggle-toll-free');
        await toggle.locator('..').scrollIntoViewIfNeeded();
        for (const checked of [true,false]) {
            if (await toggle.isChecked() !== checked) await toggle.locator('..').click();
            await expect(toggle).toBeChecked({checked});
            // Wait for the CSS knob transition before measuring containment.
            await page.waitForTimeout(350);
            const bounds = await toggle.evaluate(input => {
                const control = input.parentElement;
                const row = control.closest('.option-row');
                const text = row.querySelector('.option-label-group');
                const slider = control.querySelector('.slider');
                const knob = getComputedStyle(slider,'::before');
                const rect = control.getBoundingClientRect();
                const translation = new DOMMatrix(knob.transform === 'none' ? undefined : knob.transform).m41;
                return {width:rect.width, right:rect.right, rowRight:row.getBoundingClientRect().right,
                    textRight:text.getBoundingClientRect().right, left:rect.left,
                    knobRight:parseFloat(knob.left)+parseFloat(knob.width)+translation};
            });
            expect(bounds.width).toBe(44);
            expect(bounds.right).toBeLessThanOrEqual(bounds.rowRight+0.5);
            expect(bounds.textRight).toBeLessThan(bounds.left);
            expect(bounds.knobRight).toBeLessThanOrEqual(bounds.width);
        }
    }
    await page.screenshot({path:test.info().outputPath('settings-switches.png')});
    expect(state.errors).toEqual([]);
});

async function captureDrivingMap(page){
    await page.route('**/js/map-provider.js',async route=>{
        const response=await route.fetch({maxRetries:2});await route.fulfill({response,body:await response.text()+`\nconst createDrivingRoads=MapProvider.createRoadLayers;MapProvider.createRoadLayers=(...args)=>window.drivingRoadLayers=createDrivingRoads(...args);`});
    });
    await page.route('**/js/driving-view.js',async route=>{
        const response=await route.fetch({maxRetries:2});await route.fulfill({response,body:await response.text()+`\nconst createDrivingView=DrivingView.create;DrivingView.create=options=>{const NativeMap=options.library.Map; options.library={...options.library,Map:class extends NativeMap{constructor(config){super(config);window.drivingTestMap=this;window.drivingMapErrors=[];this.on('error',e=>drivingMapErrors.push(String(e.error?.message||e.error)));}}};const controller=createDrivingView(options);window.drivingTestController=controller;const update=controller.update;controller.update=s=>{window.drivingTestState=s;return update(s);};return controller;};`});
    });
}
test('queued vector resize cannot access a removed or replaced Leaflet map',async({page})=>{
    const state=await fixtures(page);await captureDrivingMap(page);await page.goto('./');
    await expect.poll(()=>page.evaluate(()=>Object.values(drivingRoadLayers.primary).some(l=>l._map&&l._glMap))).toBe(true);
    await page.evaluate(()=>{
        const layer=Object.values(drivingRoadLayers.primary).find(l=>l._map&&l._glMap),map=layer._map;
        layer._transitionEnd();layer.remove();
        window.restoreVectorFixture=()=>{layer.addTo(map);layer._transitionEnd();layer.remove();layer.addTo(map);};
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    expect(state.errors).toEqual([]);
    await page.evaluate(()=>restoreVectorFixture());
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    expect(state.errors).toEqual([]);
});
async function establishMapFix(page){
    try{await expect.poll(()=>page.evaluate(()=>{testGps.emit({speed:0,heading:20});return journeyTestApi.state().snapped;})).toBe(true);}
    catch(error){
        console.log('Map fixture readiness',await page.evaluate(()=>{
            const s=journeyTestApi.state(),fix=testGps.snapshot();return {live:s.live,ready:s.ready,busy:s.busy,snapped:s.snapped,fixAge:Date.now()-s.fixAt,speed:s.speed,heading:s.heading,gps:fix,viewReady:document.getElementById('driving-map').className};
        }));throw error;
    }
}
async function startTilted(page,options={}){
    const state=await fixtures(page,{pitched:true,...options});await captureDrivingMap(page);await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#driving-map')).not.toHaveClass(/ready/);
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    try{await expect(page.locator('#driving-map')).toHaveClass(/ready/);}catch(e){console.log(await page.evaluate(()=>({...drivingTestState,segments:drivingTestState?.segments?.length,failed:drivingTestController.failed()})));throw e;}
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);return state;
}

test('a stationary 3D approach keeps its fitted zoom and clears the landscape exit arrow on departure',async({page})=>{
    await page.setViewportSize({width:390,height:800});
    const state=await startTilted(page,{junctionExample:true});
    await expect(page.locator('#banner-road')).toHaveText('Boylston Street');
    const idle=await page.evaluate(()=>{
        const map=drivingTestMap,controller=drivingTestController;
        const base={...drivingTestState,reliable:true,panning:false,reducedMotion:true,
            autoZoom:true,heading:0,bearing:0,speed:0};
        const now=Date.now,jump=map.jumpTo;
        let clock=now(),jumps=0;
        Date.now=()=>clock;
        try{
            const tick=()=>{clock+=1000;controller.update(base);};
            tick();controller.recenter();tick();
            const zoom=map.getZoom();
            map.jumpTo=function(...args){jumps++;return jump.apply(this,args);};
            for(let n=0;n<15;n++)tick();
            const held={zoom,jumps,after:map.getZoom(),requested:DrivingView.policy(base).zoom};
            controller.resize();
            const repair=jumps;
            const next=[base.position[0],base.position[1]+1/111195];
            clock+=1000;controller.update({...base,position:next,speed:3.6});
            const error=Math.abs(map.getCenter().lat-next[1])*111195;
            return {...held,repair,firstMove:jumps-repair,error};
        }finally{Date.now=now;map.jumpTo=jump;}
    });
    expect(idle.zoom).toBeLessThan(idle.requested);
    expect(idle.after).toBe(idle.zoom);
    expect(idle.jumps).toBe(0);
    expect(idle.repair).toBeGreaterThan(0);
    expect(idle.firstMove).toBeGreaterThan(0);
    expect(idle.error).toBeLessThan(.2);
    await page.setViewportSize({width:844,height:390});
    for(const meters of [0,9,18]){
        await page.evaluate(d=>testGps.emit({latitude:42.36+d/111195,speed:9,heading:0}),meters);
        await page.waitForTimeout(950);
    }
    await expect.poll(()=>page.evaluate(()=>{
        const m=drivingTestState.maneuver;
        if(m?.name!=='Boylston Street'||!journeyTestApi.state().snapped)return -1;
        const map=drivingTestMap,rect=map.getContainer().getBoundingClientRect();
        const banner=document.getElementById('mobile-turn-banner').getBoundingClientRect();
        const points=NavigationMap.slice(drivingTestState.model,m.progressMeters,m.progressMeters+35);
        if(points.length<2)return -1;
        return Math.min(...points.map(c=>map.project(c).x+rect.left-banner.right));
    })).toBeGreaterThan(4);
    expect(state.errors).toEqual([]);
});

test('last approach fits the turn before the pin and recovers close zoom as distance falls',async({page})=>{
    const state=await startTilted(page,{holdWatchFix:true});
    const samples=await page.evaluate(()=>{
        const base={...drivingTestState,autoZoom:true,panning:false,reducedMotion:true,heading:0,bearing:0,
            speed:25,reliable:true,model:null,details:{...drivingTestState.details,arrival:true}};
        const [x,y]=base.position, dir=m=>[x,y+m/111195];
        const end=[x+.002,dir(35)[1]];
        const clock=Date.now;
        let time=clock();
        Date.now=()=>time;
        const sample=(position,remaining,maneuver=null,autoZoom=true)=>{
            time+=1000;
            drivingTestController.update({...base,position,remaining,end,destination:end,maneuver,autoZoom});
            return {zoom:drivingTestMap.getZoom(),pitch:drivingTestMap.getPitch()};
        };
        const first=sample(dir(-120),320,{type:'turn',distanceFromCar:155,location:dir(35)});
        const turn=sample(dir(0),200,{type:'turn',distanceFromCar:35,location:dir(35)});
        base.bearing=90;
        const far=sample(dir(35),165);
        const near=sample([x+.0013,dir(35)[1]],57,{type:'arrive',distanceFromCar:57});
        const manual=sample(dir(35),165,null,false);
        Date.now=clock;
        return {first,turn,far,near,manual};
    });
    expect(samples.turn.zoom).toBeGreaterThan(17.4);
    expect(samples.near.zoom).toBeGreaterThan(samples.far.zoom);
    expect(samples.near.zoom).toBeGreaterThan(18);
    expect(samples.near.pitch).toBeLessThan(30);
    expect(samples.manual.zoom).toBe(samples.near.zoom);
    expect(state.errors).toEqual([]);
});

async function expectFollowVehicle(page, selector) {
    await expect.poll(() => page.evaluate(sel => {
        const car = document.querySelector(sel)?.getBoundingClientRect();
        const map = document.getElementById('map-perspective-wrapper').getBoundingClientRect();
        if (!car?.width) return Infinity;
        const landscape=matchMedia('(orientation:landscape) and (max-height:540px)').matches;
        const banner=document.querySelector('#mobile-turn-banner').getBoundingClientRect();
        const top=Math.max(0,landscape?62:banner.bottom-map.top);
        const bottom=Math.min(map.height,document.querySelector('#map-bottom-overlay-stack').getBoundingClientRect().top-map.top);
        const turn=window.drivingTestState?.maneuver?.distanceFromCar;
        const close=Number.isFinite(turn)?turn>=0&&turn<Math.max(150,(window.drivingTestState?.speed||0)/3.6*12):document.getElementById('mobile-turn-banner').classList.contains('junction-close');
        const atStop=!document.getElementById('btn-arrival-summary').hidden;
        const space=bottom-top;
        const turnRatio=Math.min(.85,Math.max(.80,1-72/space));
        const ratio=space<240?.66:landscape?(close?.62:.68):atStop?.78:close?turnRatio:.85;
        const expected=Math.max(top+Math.min(140,space/2),Math.min(bottom-Math.min(36,space/2),top+space*ratio));
        return Math.max(Math.abs(car.left + car.width / 2 - map.left - map.width / 2),
            Math.abs(car.top + car.height / 2 - map.top - expected));
    }, selector)).toBeLessThan(3);
}

async function driveToNearbyStop(page) {
    await page.evaluate(()=>{
        window.initialWatch=window.__solarlessProcessNavigationPosition;
        const now=Date.now.bind(Date);
        let elapsed=0;
        Date.now=()=>now()+elapsed;
        window.moveToFix=(fraction,speed=0)=>{
            elapsed+=2500;
            testGps.emit({latitude:42.36+.0006*fraction,longitude:-71.07+.0003*fraction,speed,heading:20});
        };
        moveToFix(.25,8);moveToFix(.5,8);moveToFix(.75,8);
    });
    await expect(page.locator('body')).not.toHaveClass(/free-drive-active/);
    await page.evaluate(()=>moveToFix(1));
}

test('3D arrival clears the old route and accepts a new destination in the same drive', async ({page}) => {
    const state=await fixtures(page,{pitched:true});
    await captureJourneyControls(page);
    await captureDrivingMap(page);
    await page.goto('./');
    await selectDestination(page,'Nearby');
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await driveToNearbyStop(page);
    await expect(page.locator('#btn-arrival-summary')).toBeVisible();
    await expectFollowVehicle(page,'.driving-vehicle');
    await expect.poll(()=>page.evaluate(async()=> (await drivingTestMap.getSource('driving-route').getData()).features.length)).toBe(0);
    await expect(page.locator('.driving-end')).toBeHidden();
    await changeDestination(page,'Bravo');
    await expect(page.locator('#btn-arrival-summary')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toContainText('Stop Nav');
    expect(await page.evaluate(()=>{
        const s=journeyTestApi.state();
        return [s.live,s.free,!!s.route,s.completedStop,testGps.watchers(),initialWatch===window.__solarlessProcessNavigationPosition];
    })).toEqual([true,false,true,null,1,true]);
    expect(state.errors).toEqual([]);
});

test('arrival keeps the same GPS watch and screen lock until the driver stops free drive', async ({page}) => {
    const state = await fixtures(page, {brokenMap:true});
    await captureJourneyControls(page);
    await page.addInitScript(() => {
        window.locks = {requested:0, released:0};
        Object.defineProperty(navigator, 'wakeLock', {value:{async request(){
            locks.requested++;
            return {released:false, addEventListener(){}, async release(){ this.released=true; locks.released++; }};
        }}});
    });
    await page.goto('./');
    await page.evaluate(() => {
        window.activeChanges=[];
        PipController.setNavigationActive=async active => { activeChanges.push(active); return {locationServiceStarted:active}; };
    });
    await selectDestination(page,'Nearby');
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await driveToNearbyStop(page);
    await expect(page.locator('#btn-arrival-summary')).toBeVisible();
    await expect(page.locator('#arrival-modal')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toContainText('Stop free drive');
    await expect(page.locator('#arrival-pin-note')).toBeHidden();
    await expectFollowVehicle(page,'.vehicle-marker-core');
    expect(await page.evaluate(()=>{
        const s=journeyTestApi.state();
        return [s.live,s.free,s.end,s.route,localStorage.getItem('solarless_active_navigation_session'),
            testGps.watchers(),initialWatch===window.__solarlessProcessNavigationPosition,locks,activeChanges];
    })).toEqual([true,true,null,null,null,1,true,{requested:1,released:0},[true]]);
    await page.locator('#btn-arrival-summary').click();
    await expect(page.locator('#arrival-dest-name')).toContainText('Nearby');
    await expect(page.locator('#arrival-val-mode')).not.toContainText('Glare-Free');
    // A legacy !important gradient must not sit underneath daylight text.
    expect(await page.locator('#arrival-modal .arrival-card').evaluate(card=>{
        const original=document.body.className;
        try {
            return ['', 'night-ui', 'battery-saver-active'].map(theme=>{
                document.body.classList.remove('night-ui','battery-saver-active');
                if(theme)document.body.classList.add(theme);
                const surface=getComputedStyle(card);
                return [surface.backgroundImage,surface.backgroundColor,getComputedStyle(card.querySelector('h2')).color];
            });
        } finally {document.body.className=original;}
    })).toEqual([
        ['none','rgb(255, 255, 255)','rgb(15, 29, 50)'],
        ['none','rgb(16, 32, 51)','rgb(243, 247, 255)'],
        ['none','rgb(0, 0, 0)','rgb(243, 247, 255)']
    ]);
    await expect(page.locator('#arrival-reason')).toContainText('Actual glare was not measured');
    await expect(page.locator('#arrival-val-score')).toHaveText(/\d+ (s|min)/);
    await page.locator('#parking-stopped').check();
    await page.locator('#btn-save-parking').click();
    await expect(page.locator('#arrival-parking-status')).toContainText('Parking location saved');
    await page.locator('#btn-close-arrival-modal').click();
    await page.evaluate(()=>moveToFix(1.25,7));
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().start.lat)).toBeCloseTo(42.36075,5);
    await expectFollowVehicle(page,'.vehicle-marker-core');
    await page.setViewportSize({width:740,height:360});
    await expectFollowVehicle(page,'.vehicle-marker-core');
    await page.setViewportSize({width:360,height:780});
    await expectFollowVehicle(page,'.vehicle-marker-core');
    await page.screenshot({path:test.info().outputPath('arrival-free-drive.png'),animations:'disabled'});
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    await expect(page.locator('#btn-arrival-summary')).toBeHidden();
    expect(await page.evaluate(()=>[testGps.watchers(),locks.released,activeChanges])).toEqual([0,1,[true,false]]);
    expect(state.errors).toEqual([]);
});


async function startTestItinerary(page,destination,remaining){
    await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,destination);
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(names=>{
        const targets=names.map(([name,[lng,lat]])=>({name,coords:{lng,lat}}));
        TripTools.set(TripTools.planFor(targets));
        journeyTestApi.renderTrip();
    },[destination,...remaining].map(name=>[name,places[name]]));
    await page.locator('#btn-map-start-nav').click();await establishMapFix(page);
}

test('waypoint arrival offers the next named leg on the map and retries without losing stops',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await startTestItinerary(page,'Nearby',['Bravo','Alpha']);
    await expect(page.locator('#hud-next-stop')).toBeHidden();
    await driveToNearbyStop(page);
    const next=page.locator('#hud-next-stop');
    await expect(next).toBeVisible();await expect(next).toContainText('Bravo');
    await expect(page.locator('#arrived-stop-heading')).toContainText('Nearby');
    await expect(page.locator('#arrival-modal')).toBeHidden();
    await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{value:false,configurable:true});});
    await next.click();
    await expect(next).toContainText('Retry');
    await expect(page.locator('#leg-status')).toContainText('route');
    expect(await page.evaluate(()=>TripTools.get().current.name)).toBe('Nearby');
    await page.evaluate(()=>{delete navigator.onLine;});
    await next.dblclick();
    await expect.poll(()=>page.evaluate(()=>TripTools.get()?.current.name)).toBe('Bravo');
    expect(await page.evaluate(()=>[journeyTestApi.state().free,testGps.watchers(),TripTools.get().pending.map(p=>p.name)])).toEqual([false,1,['Alpha']]);
    await expect(next).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('multi-stop End offers skip, keep and end; Back cancels an in-flight leg',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,holdBravo:true});
    await startTestItinerary(page,'Alpha',['Bravo','Charlie']);
    const end=page.locator('#btn-map-start-nav'),sheet=page.locator('#stop-choice');
    await end.click();await expect(sheet).toBeVisible();await expect(page.locator('#stop-choice-title')).toBeFocused();
    await expect(page.locator('#stop-choice-next')).toContainText('Bravo');await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();await expect(end).toBeFocused();
    await end.click();await page.locator('#stop-choice-keep').click();
    await expect(sheet).toBeHidden();await end.click();await page.locator('#stop-choice-next').click();
    try{
        await expect.poll(()=>!!state.releaseBravo).toBe(true);
        await expect(page.locator('#stop-choice-next')).toBeDisabled();await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().name)).toContain('Alpha');
    }finally{state.releaseBravo?.();}
    expect(await page.evaluate(()=>TripTools.get().current.name)).toBe('Alpha');
    await end.click();await page.locator('#stop-choice-end').click();
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    await expect.poll(()=>page.evaluate(()=>[
        TripTools.get(), window.__solarlessProcessNavigationPosition, testGps.watchers()
    ])).toEqual([null,null,1]);
    expect(state.errors).toEqual([]);
});

test('moving driver can skip to the final stop and both guidance panels follow daylight, night and OLED',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await startTestItinerary(page,'Alpha',['Charlie']);
    await page.evaluate(()=>testGps.emit({speed:12,heading:20}));
    const panels=await page.evaluate(()=>{
        const orig=document.body.className;
        try{return ['','night-ui','battery-saver-active'].map(theme=>{
            document.body.classList.remove('night-ui','battery-saver-active');if(theme)document.body.classList.add(theme);
            return ['mobile-turn-banner','route-summary-box','banner-dist'].map((id,i)=>getComputedStyle(document.getElementById(id))[i===2?'color':'backgroundColor']);
        });}finally{document.body.className=orig;}
    });
    expect(panels).toEqual([['rgb(0, 77, 73)','rgb(0, 77, 73)','rgb(223, 255, 137)'],
        ['rgb(10, 48, 47)','rgb(10, 48, 47)','rgb(202, 242, 134)'],['rgb(0, 0, 0)','rgb(0, 0, 0)','rgb(202, 242, 134)']]);
    await page.locator('#btn-map-start-nav').click();await page.locator('#stop-choice-next').click();
    await expect(page.locator('#stop-choice')).toBeHidden();
    expect(await page.evaluate(()=>[journeyTestApi.state().name,TripTools.get(),testGps.watchers()])).toEqual(['Charlie',null,1]);
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    await expect(page.locator('#stop-choice')).toBeHidden();expect(state.errors).toEqual([]);
});

async function pullSearch(page,dy,dx=0,cancel=false,selector='#search-grip'){
    const handle=page.locator(selector);
    await expect(handle).toBeVisible();
    const rect=await handle.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    const cdp=await page.context().newCDPSession(page);
    try{
        for(let i=0;i<=5;i++)await cdp.send('Input.dispatchTouchEvent',{
            type:i?'touchMove':'touchStart',touchPoints:[{x:x+i*dx/5,y:y+i*dy/5}]
        });
        await cdp.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});
    }finally{await cdp.detach();}
    await expect(page.locator('#start-search-modal .start-search-card')).not.toHaveClass(/pulling/);
    await page.evaluate(()=>Promise.all(document.querySelector('#start-search-modal .start-search-card').getAnimations().map(a=>a.finished.catch(()=>{}))));
}
test.describe('destination sheet',()=>{
    test.use({hasTouch:true});
    test('landscape grip opens the map without starting a drive',async({page})=>{
        const state=await fixtures(page);
        await page.setViewportSize({width:844,height:390});await page.goto('./');
        await pullSearch(page,116);
        await expect(page.locator('#browse-search')).toBeVisible();
        await expect(page.locator('body')).not.toHaveClass(/live-driving/);
        expect(state.routes).toHaveLength(0);expect(state.errors).toEqual([]);
    });
    test('short, sideways, cancelled and input drags stay put; browsing and free drive are separate',async({page})=>{
        const state=await fixtures(page);await captureJourneyControls(page);await page.goto('./');
        await expect(page.locator('#search-grip')).toHaveAccessibleName('Browse map');
        await pullSearch(page,24);await pullSearch(page,108,145);await pullSearch(page,132,0,true);
        await pullSearch(page,115,0,false,'#destination-input');
        await expect(page.locator('body')).not.toHaveClass(/live-driving/);
        await page.locator('#destination-input').fill('Al');
        await expect(page.locator('#search-grip')).toBeHidden();
        await page.locator('#search-return').click();
        await page.locator('#destination-input').evaluate(el=>el.blur());
        await pullSearch(page,135);
        await expect(page.locator('#browse-search')).toBeVisible();
        await expect(page.locator('#route-summary-box')).toBeHidden();
        await expect(page.locator('#speedometer-bottom-left')).toBeHidden();
        await expect(page.locator('body')).not.toHaveClass(/live-driving/);
        await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
        await page.locator('#browse-free-drive').click();
        await expect(page.locator('body')).toHaveClass(/free-drive-active/);
        await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
        await page.locator('#free-destination').click();
        await expect(page.locator('#search-grip')).toHaveAccessibleName('Browse map');
        await pullSearch(page,143);
        await expect(page.locator('#start-search-modal')).toBeHidden();
        expect(await page.evaluate(()=>[journeyTestApi.state().free,testGps.watchers()])).toEqual([true,1]);
        expect(state.routes).toHaveLength(0);expect(state.errors).toEqual([]);
    });
    test('dragging down over a route preview or guidance never replaces the destination',async({page})=>{
        const state=await fixtures(page);await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
        await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
        await page.locator('#btn-header-home').click();await pullSearch(page,130);
        await expect(page.locator('#start-search-modal')).toBeHidden();
        await page.locator('#btn-map-start-nav').click();await establishMapFix(page);
        await page.evaluate(()=>document.getElementById('btn-header-home').click());
        await pullSearch(page,135);
        await expect(page.locator('#start-search-modal')).toBeHidden();
        expect(await page.evaluate(()=>{const s=journeyTestApi.state();return [s.live,s.free,!!s.end,testGps.watchers()]})).toEqual([true,false,true,1]);
        expect(state.errors).toEqual([]);
    });
});
async function imageryFixture(page,fail=false){
    const requests=[];
    const tile=Buffer.from(await page.evaluate(()=>{
        const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#526948';ctx.fillRect(0,0,256,256);
        return canvas.toDataURL('image/jpeg').split(',')[1];
    }),'base64');
    await page.route('https://server.arcgisonline.com/**',r=>{
        requests.push(r.request().url());
        return fail?r.fulfill({status:503,body:'unavailable'}):r.fulfill({contentType:'image/jpeg',headers:{'access-control-allow-origin':'*'},body:tile});
    });
    await page.evaluate(()=>document.getElementById('toggle-satellite-view').click());
    return requests;
}
async function expectPhoto(page){
    await expect.poll(()=>page.evaluate(()=>!!drivingTestMap.getSource('imagery')&&drivingTestMap.isSourceLoaded('imagery')&&
        drivingTestMap.getPitch()>30&&!!drivingTestMap.getLayer('driving-route-solid')&&drivingTestMap.queryRenderedFeatures({layers:['driving-route-solid','driving-route-uncertain']}).length>0
        ||drivingMapErrors.slice(0,2)),{timeout:12000}).toBe(true);
    await expect(page.locator('#map-attribution-text')).toContainText('Esri');
    await expect(page.locator('#map img[src*="World_Imagery"]')).toHaveCount(0);
}
test('satellite guidance uses a single bounded raster source and keeps route, position and GPS through 2D and PiP',async({page})=>{
    test.setTimeout(60000);
    const state=await startTilted(page);const requests=await imageryFixture(page);
    await expectPhoto(page);await expectFollowVehicle(page,'.driving-vehicle');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(u=>Number(u.split('/').at(-3))<=17)).toBe(true);
    expect(await page.evaluate(()=>[!!drivingTestMap.getSource('nav-dem'),drivingTestMap.getPixelRatio()<=1.25,testGps.watchers()])).toEqual([false,true,1]);
    await page.locator('#btn-driving-view').click();
    await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await expect(page.locator('#map img[src*="World_Imagery"]').first()).toBeAttached();
    await page.locator('#btn-driving-view').click();await expectPhoto(page);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:true}})));
    await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await expect(page.locator('#map-attribution-text')).not.toContainText('Esri');
    await expect(page.locator('#pip-route')).toBeVisible();
    await expect(page.locator('#map-attribution')).toBeHidden();
    await expect(page.locator('#map-credit-toggle')).toBeHidden();
    await expect.poll(()=>page.evaluate(()=>{
        const c=document.getElementById('pip-route'),ctx=c.getContext('2d');
        const pixels=ctx.getImageData(0,0,c.width,c.height).data;
        let white=0,cyan=0;
        for(let i=0;i<pixels.length;i+=4){
            if(pixels[i]>230&&pixels[i+1]>230&&pixels[i+2]>230)white++;
            if(pixels[i]<90&&pixels[i+1]>180&&pixels[i+2]>245)cyan++;
        }
        return white>8&&cyan>8;
    })).toBe(true);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:false}})));
    await expect(page.locator('#pip-route')).toBeHidden();
    await expect(page.locator('#map-attribution')).toBeVisible();
    await expectPhoto(page);
    await page.locator('#btn-toggle-battery-saver').click();
    await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await expect(page.locator('#map img[src*="World_Imagery"]')).toHaveCount(0);
    await page.locator('#btn-toggle-battery-saver').click();await expectPhoto(page);
    await page.evaluate(()=>document.getElementById('toggle-satellite-view').click());
    await expect(page.locator('#map-attribution-text')).not.toContainText('Esri');
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    expect(await page.evaluate(()=>[journeyTestApi.state().live,testGps.watchers(),!!drivingTestMap.getSource('imagery')])).toEqual([true,1,false]);
    expect(state.errors).toEqual([]);
});
test('satellite guidance falls back to roads on repeated imagery errors without resetting guidance',async({page})=>{
    const state=await startTilted(page);const requests=await imageryFixture(page,true);
    await expect.poll(()=>requests.length).toBeGreaterThan(1);
    await expect(page.locator('#toggle-satellite-view')).not.toBeChecked({timeout:12000});
    await expect(page.locator('#map-attribution-text')).not.toContainText('Esri');
    await expect(page.locator('#map')).toBeVisible();
    expect(await page.evaluate(()=>[journeyTestApi.state().live,!!journeyTestApi.state().route,testGps.watchers()])).toEqual([true,true,1]);
    expect(state.errors).toEqual([]);
});
test('satellite preview failure restores a road layer before guidance starts',async({page})=>{
    const state=await fixtures(page);await page.goto('./');
    const requests=await imageryFixture(page,true);
    await expect.poll(()=>requests.length).toBeGreaterThanOrEqual(6);
    await expect(page.locator('#toggle-satellite-view')).not.toBeChecked();
    await expect(page.locator('#map-attribution-text')).not.toContainText('Esri');
    await expect(page.locator('#map img[src*="World_Imagery"]')).toHaveCount(0);
    await expect(page.locator('#start-search-modal')).toBeVisible();
    expect(state.errors).toEqual([]);
});
test('satellite free drive respects data saver and resumes imagery after it is disabled',async({page})=>{
    const state=await fixtures(page,{pitched:true});await captureDrivingMap(page);
    await page.addInitScript(()=>Object.defineProperty(navigator.connection,'saveData',{value:true,configurable:true}));
    await page.goto('./');await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    const requests=await imageryFixture(page);
    expect(requests).toEqual([]);
    await expect(page.locator('#map-attribution-text')).not.toContainText('Esri');
    await page.evaluate(()=>{Object.defineProperty(navigator.connection,'saveData',{value:false});navigator.connection.dispatchEvent(new Event('change'));});
    await expect(page.locator('#map-attribution-text')).toContainText('Esri',{timeout:12000});
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    expect(requests.length).toBeGreaterThan(0);
    expect(state.routes).toHaveLength(0);expect(state.errors).toEqual([]);
});
test('tilted renderer caps pixel ratio under thermal pressure and keeps the live route',async({page})=>{
    const state=await startTilted(page);
    await page.evaluate(()=>Object.defineProperty(window,'devicePixelRatio',{value:2,configurable:true}));
    await expect.poll(()=>page.evaluate(()=>{drivingTestController.update({...drivingTestState,thermalStatus:2});return drivingTestMap.getPixelRatio();})).toBe(1);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    expect(await page.evaluate(()=>!!drivingTestMap.getSource('driving-route'))).toBe(true);expect(state.errors).toEqual([]);
});
test('tilted driving projects the route and vehicle together, explores and returns to persisted 2D',async({page})=>{
    const state=await startTilted(page);
    await expect(page.locator('#btn-driving-view')).toHaveText('3D');
    await expect.poll(()=>page.evaluate(()=>drivingTestMap.queryRenderedFeatures({layers:['driving-route-solid','driving-route-uncertain']}).length)).toBeGreaterThan(0);
    const result=await page.evaluate(async()=>{
        const map=drivingTestMap,vehicle=document.querySelector('.driving-vehicle').getBoundingClientRect(),canvas=map.getContainer().getBoundingClientRect();
        const coord=(await map.getSource('driving-route').getData()).features[0].geometry.coordinates[0],p=map.project(coord);
        return {pitch:map.getPitch(),dx:Math.abs(vehicle.x+vehicle.width/2-canvas.x-p.x),dy:Math.abs(vehicle.y+vehicle.height/2-canvas.y-p.y),count:(await map.getSource('driving-route').getData()).features.length,centerY:p.y,height:canvas.height};
    });
    expect(result.pitch).toBeGreaterThan(30);expect(result.count).toBeGreaterThan(0);expect(result.dx).toBeLessThan(5);expect(result.dy).toBeLessThan(8);
    await expectFollowVehicle(page,'.driving-vehicle');
    await page.screenshot({path:test.info().outputPath('tilted-drive.png')});
    const rect=await page.locator('#driving-map').boundingBox();await page.mouse.move(rect.x+100,rect.y+rect.height*.5);await page.mouse.down();await page.mouse.move(rect.x+170,rect.y+rect.height*.5,{steps:10});await page.mouse.up();
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/panned/);
    await expect.poll(()=>page.evaluate(()=>drivingTestMap.isMoving())).toBe(false);
    const explored=await page.evaluate(()=>drivingTestMap.getCenter().toArray());await page.evaluate(()=>testGps.emit({heading:30}));
    expect(await page.evaluate(()=>drivingTestMap.getCenter().toArray())).toEqual(explored);
    await page.locator('#btn-recenter-gps').click();await expect(page.locator('#btn-recenter-gps')).not.toHaveClass(/panned/);
    await expectFollowVehicle(page,'.driving-vehicle');
    await page.locator('#btn-driving-view').click();await expect(page.locator('#driving-map')).not.toHaveClass(/ready/);await expect(page.locator('#map')).toBeVisible();
    await expectFollowVehicle(page,'.vehicle-marker-core');
    expect(await page.evaluate(()=>localStorage.getItem('solarless_driving_3d'))).toBe('false');
    await page.reload();expect(await page.evaluate(()=>localStorage.getItem('solarless_driving_3d'))).toBe('false');expect(state.errors).toEqual([]);
});
test('arrival gap notice wraps inside the map in both languages without displacing Stop',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,junctionExample:true,initialSpeed:10});
    await page.clock.setFixedTime(new Date('2026-12-11T17:15:00Z'));
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    // Keep the fix fresh during the 20 layout checks even on a busy software
    // renderer. A running wall clock can switch to GPS-gap mode mid-measurement.
    await page.clock.setFixedTime(new Date('2026-12-11T17:15:02Z'));
    await page.evaluate(()=>testGps.emit({heading:0,speed:10,accuracy:5}));
    const notice=page.locator('#map-detail-status');
    for (const lang of ['en','ko']) {
        await page.evaluate(lang=>{
            if(!I18n.getLanguage().startsWith(lang))document.getElementById('btn-toggle-lang').click();
            DriveExperience.arrival(true,90,{lat:42,lng:-71.002},{analyzed:{coordinates:[[-71,42],[-71.001,42]]}});
            JourneyUI.etaEvidence(600,null,21,true);
        },lang);
        for(const [width,height] of [[320,640],[360,695],[412,915],[640,320],[915,412]]){
            await page.setViewportSize({width,height});
            for(const font of [12,24]){
                const geometry=await notice.evaluate(async(el,font)=>{
                    const stop=document.getElementById('btn-map-start-nav');
                    const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                    MapDetailSettings.status({});
                    await settle();
                    const before=stop.getBoundingClientRect().top;
                    MapDetailSettings.status({arrival:true,gap:80});
                    el.style.fontSize=font+'px';
                    await settle();
                    const box=el.getBoundingClientRect(),range=document.createRange();
                    range.selectNodeContents(el);
                    const lines=Array.from(range.getClientRects());
                    return {visible:box.height>0&&lines.length>0,inside:box.left>=11&&box.right<=innerWidth-11&&
                        lines.every(r=>r.left>=box.left-1&&r.right<=box.right+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1),
                        stable:Math.abs(before-stop.getBoundingClientRect().top)<1,stop:stop.getBoundingClientRect().bottom<=innerHeight+1};
                },font);
                expect(geometry,JSON.stringify({lang,width,height,font})).toEqual({visible:true,inside:true,stable:true,stop:true});
            }
        }
        await expect(notice).toContainText(lang==='ko'?'점선':'not a driving route');
        await expect(page.locator('#eta-evidence')).toBeHidden();
    }
    await page.setViewportSize({width:320,height:640});
    await page.addStyleTag({content:'#route-summary-box :is(#sum-duration,#sum-dist,#sum-time){font-size:32px}#route-summary-box .stat-lbl{font-size:24px!important}'});
    await expect.poll(()=>page.locator('#route-summary-box .summary-stat:visible > div').evaluateAll(nodes=>
        nodes.length===3 && nodes.every(el=>{
            const cell=el.parentElement.getBoundingClientRect(),text=el.getBoundingClientRect();
            return text.left>=cell.left-1 && text.right<=cell.right+1;
        }))).toBe(true);
    await page.evaluate(async()=>{
        window.Capacitor={Plugins:{Pip:{isPipSupported:async()=>({supported:true,inPip:true})}}};
        await PipController.refresh();
    });
    await expect(page.locator('body')).toHaveClass(/pip-mode/);
    await expect(page.locator('#drive-status-layer')).toBeHidden();
    await expect(page.locator('#mobile-turn-banner')).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('GPS gap pauses repeat and ETA until two distinct stationary fixes restore guidance', async ({page})=>{
    const state=await fixtures(page,{brokenMap:true,junctionExample:true,initialSpeed:10});
    await page.clock.setFixedTime(new Date('2026-12-11T17:15:00Z'));
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await page.evaluate(()=>{
        window.baseFixTime=Date.now()+2000;
        window.gpsTime=baseFixTime;
        Date.now=()=>gpsTime;
        testGps.emit({heading:0,speed:10,accuracy:5});
        window.spoken=[];
        window.Capacitor={Plugins:{VoiceInput:{recognize:async()=>({text:window.voiceCommand})}}};
        TTSVoice.announceTurnManeuver=()=>spoken.push('turn');
        TTSVoice.speak=text=>{spoken.push(text);return true;};
    });
    const banner=page.locator('#mobile-turn-banner');
    await expect(page.locator('#banner-road')).toContainText('Boylston');
    await page.evaluate(()=>{window.gpsTime=baseFixTime+5100;});
    await expect(banner).toHaveAttribute('data-hold','reference');
    await expect(page.locator('#route-summary-box')).toHaveAttribute('data-totals','last');
    for(const command of ['repeat','eta']){
        await page.evaluate(c=>{window.voiceCommand=c;document.getElementById('drive-mic').click();},command);
        await expect.poll(()=>page.evaluate(()=>spoken.at(-1))).toMatch(command==='repeat'?/No current turn/:/Checking your arrival/);
    }
    expect(await page.evaluate(()=>spoken)).not.toContain('turn');
    await page.evaluate(()=>{window.gpsTime=baseFixTime+11000;});
    await expect(banner).toHaveAttribute('data-hold','position');
    await expect(page.locator('#route-summary-box')).toHaveAttribute('data-totals','last');
    await expect(page.locator('#sum-time')).toHaveText(/\d/);
    const fix=dt=>page.evaluate(dt=>{
        window.gpsTime=baseFixTime+dt;
        testGps.emit({speed:0,heading:0,accuracy:5});
    },dt);
    await fix(12000);
    await expect(banner).toHaveAttribute('data-reacquiring','');
    await fix(12040);
    await expect(banner).toHaveAttribute('data-hold','position');
    await fix(13000);
    await expect(banner).not.toHaveAttribute('data-hold',/.+/);
    await expect(page.locator('#sum-time')).toHaveText(/\d/);
    await page.evaluate(()=>testGps.emit({latitude:42.36012,speed:8,accuracy:5},gpsTime-300));
    await expect(page.locator('#banner-road')).toContainText('Boylston');
    await expect(page.locator('#route-summary-box')).not.toHaveAttribute('data-totals',/.+/);
    expect(state.errors).toEqual([]);
});

test('GPS gap near destination cannot end navigation on one isolated reading', async ({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.clock.setFixedTime(new Date('2026-12-11T17:15:00Z'));
    await page.goto('./');
    await selectDestination(page,'Nearby');
    await page.locator('#btn-map-start-nav').click();
    await page.evaluate(()=>{
        window.gpsTime=Date.now()+2000;
        Date.now=()=>gpsTime;
        testGps.emit({heading:20,speed:0,accuracy:5});
        // Approach normally so the isolated reading is inside the motion
        // envelope. A larger jump is already rejected by the speed check.
        window.gpsTime+=3000;
        testGps.emit({latitude:42.36024,longitude:-71.06988,speed:8,heading:20,accuracy:5});
        window.atPin=()=>testGps.emit({latitude:42.36056,longitude:-71.06972,speed:0,heading:20,accuracy:5});
        window.gpsTime+=11000;
        atPin();
    });
    await expect(page.locator('#mobile-turn-banner')).toHaveAttribute('data-reacquiring','');
    await expect(page.locator('#btn-arrival-summary')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toContainText('Stop Nav');
    await page.evaluate(()=>{window.gpsTime+=1000;atPin();});
    await expect(page.locator('#btn-arrival-summary')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    expect(state.errors).toEqual([]);
});

test('GPS jump keeps the verified 3D path and last turn, expires the arrow, then reacquires',async({page})=>{
    const state=await startTilted(page,{chained:true,nearTurns:true});
    await page.evaluate(()=>testGps.emit({heading:20,speed:0}));
    await expect(page.locator('#banner-road')).toHaveText('Fixture Road');
    const line=()=>page.evaluate(async()=>(await drivingTestMap.getSource('driving-route').getData()).features[0]?.geometry.coordinates[0]);
    await expect.poll(line).toBeTruthy();
    const anchor=await line(), requests=state.routes.length;
    await page.evaluate(()=>{
        window.gpsPrompts=[];
        addEventListener('solarless:voice',e=>{if(e.detail.status==='requested')gpsPrompts.push(e.detail.text);});
        const now=Date.now.bind(Date);
        window.gpsOffset=1000;Date.now=()=>now()+gpsOffset;
        testGps.emit({accuracy:220,latitude:42.365});
    });
    const banner=page.locator('#mobile-turn-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-hold','reference');
    await expect(page.locator('#banner-dist')).toHaveText('—');
    await expect(page.locator('#speed-val')).toHaveText('—');
    await expect(page.locator('#banner-road')).toHaveText('Fixture Road');
    await expect(page.locator('#banner-desc')).toHaveText('Last guidance');
    await expect(page.locator('#pip-mini-next')).toHaveText('Last guidance');
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/);
    for(const id of ['banner-lanes','banner-following','banner-sign','junction-schematic'])await expect(page.locator('#'+id)).toBeHidden();
    await expect.poll(line).toEqual(anchor);
    await expect(page.locator('.driving-vehicle')).toHaveClass(/uncertain/);
    await page.evaluate(()=>{gpsOffset+=7000;testGps.emit({accuracy:250,latitude:42.366});});
    await expect(banner).toHaveAttribute('data-hold','position');
    await expect(page.locator('#banner-turn-icon .fa-circle-dot')).toBeVisible();
    await expect(page.locator('#banner-road')).toBeHidden();
    expect(await line()).toEqual(anchor);
    expect(await page.evaluate(()=>gpsPrompts.filter(t=>/turn (left|right)|Exit 7|Fixture Road/i.test(t)))).toEqual([]);
    expect(state.routes.length).toBe(requests);
    await page.evaluate(()=>{gpsOffset+=1000;testGps.emit({latitude:42.36,accuracy:5,heading:20});gpsOffset+=1000;testGps.emit({latitude:42.36});});
    await expect(banner).not.toHaveAttribute('data-hold',/.+/);
    await expect(page.locator('#banner-road')).toBeVisible();
    await expect(page.locator('#speed-val')).toHaveText(/^\d+$/);
    await expect(page.locator('.driving-vehicle')).not.toHaveClass(/uncertain/);
    expect(state.errors).toEqual([]);
});

test('tilted junction camera fits consecutive turns and changes geometry colors on the live map',async({page})=>{
    const state=await startTilted(page,{chained:true,nearTurns:true});
    await page.evaluate(()=>testGps.emit({speed:0,heading:20}));
    await expect(page.locator('#banner-sign')).toBeVisible();
    await expect(page.locator('#banner-sign')).toHaveText('Exit 7');
    await expect(page.locator('#banner-road')).toHaveText('Fixture Road');
    await expect(page.locator('#banner-following')).toContainText('Second Street');
    await page.evaluate(()=>{
        // Supply deterministic analysis at the camera boundary. Mutating one
        // route's forecast races the worker's initial GPS route replacement,
        // especially when the runner's timezone differs from the GPS country.
        // Forecast/solar physics are exercised separately above and in units.
        const refresh=ShadowRouter.refreshGlareSegments;
        ShadowRouter.refreshGlareSegments=(...args)=>refresh(...args).map(s=>({...s,glareRisk:.8,occlusionRatio:null}));
        journeyTestApi.state().route.glareSnapshot=null;
        testGps.emit({speed:0,heading:20});
    });
    await expect.poll(()=>page.evaluate(async()=>(await drivingTestMap.getSource('driving-route').getData()).features.some(f=>f.properties.uncertain&&f.properties.color==='#eab308'))).toBe(true);
    await expect.poll(()=>page.evaluate(()=>Math.round(drivingTestMap.getPitch()))).toBe(32);
    // Pitch readiness does not mean the asynchronous HUD resize has reached
    // the camera yet. Keep the same spatial bounds and wait for convergence.
    await expect(async()=>{
        const result=await page.evaluate(async()=>{
        const map=drivingTestMap,points=(await map.getSource('driving-junctions').getData()).features.map(f=>map.project(f.geometry.coordinates)),r=map.getContainer().getBoundingClientRect();
        return {points:points.map(p=>({x:p.x,y:p.y})),width:r.width,height:r.height,top:document.getElementById('mobile-turn-banner').getBoundingClientRect().bottom-r.top,bottom:document.getElementById('map-bottom-overlay-stack').getBoundingClientRect().top-r.top};
    });
        expect(result.points.length).toBe(2);for(const p of result.points){expect(p.x).toBeGreaterThan(10);expect(p.x).toBeLessThan(result.width-10);expect(p.y).toBeGreaterThan(result.top);expect(p.y).toBeLessThan(result.bottom);}
    }).toPass({timeout:5000});
    await page.screenshot({path:test.info().outputPath('tilted-junction.png')});
    for(const size of [{width:320,height:740},{width:640,height:320}]){
        await page.setViewportSize(size);
        if(size.width===320){
            // A narrow, chained maneuver must keep the road clear even with
            // no road-data banner. 3D remains reachable through More.
            await expect(page.locator('#api-status-banner').filter({hasText:/road-rule data/i})).toHaveCount(0);
            await expect(page.locator('#btn-map-tools')).toBeVisible();
            await page.locator('#btn-map-tools').click();
            await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','true');
        }
        await expect(page.locator('#btn-driving-view')).toBeVisible();
        await page.locator('#btn-driving-view').click({trial:true});
        expect(await page.locator('#map-perspective-wrapper').evaluate(el=>[el.scrollLeft,el.scrollTop])).toEqual([0,0]);
        expect(await page.evaluate(()=>[scrollX,scrollY])).toEqual([0,0]);
        const box=await page.locator('#btn-driving-view').boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width);expect(box.height).toBeGreaterThanOrEqual(44);
        if(size.width===640){
            await expectFollowVehicle(page,'.driving-vehicle');
            const boxes=await page.locator('#mobile-turn-banner,#route-summary-box').evaluateAll(els=>els.map(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};}));
            expect(boxes[0].right).toBeLessThan(boxes[1].left);
            for(const rect of boxes){expect(rect.top).toBeGreaterThanOrEqual(44);expect(rect.bottom).toBeLessThanOrEqual(size.height);}
            const credit=await page.locator('#map-attribution').boundingBox();
            if(credit){
                expect(credit.x+credit.width).toBeLessThan(boxes[1].left);
                expect(credit.y).toBeGreaterThan(boxes[0].bottom);
            }else await expect(page.locator('#map-credit-required')).toBeHidden();
            await expect.poll(()=>page.evaluate(()=>document.querySelector('.driving-vehicle').getBoundingClientRect().bottom-document.getElementById('route-summary-box').getBoundingClientRect().top)).toBeLessThan(0);
        }
        await page.screenshot({path:test.info().outputPath(`tilted-junction-${size.width}.png`)});
    }
    await page.evaluate(()=>testGps.emit({accuracy:120}));await expect.poll(()=>page.evaluate(async()=>(await drivingTestMap.getSource('driving-junctions').getData()).features.length)).toBe(0);
    await expect(page.locator('#mobile-turn-banner')).toHaveAttribute('data-hold','reference');
    await expect(page.locator('#banner-road')).toHaveText('Fixture Road');
    await expect(page.locator('#banner-sign')).toBeHidden();
    await expect(page.locator('#banner-following')).toBeHidden();
    expect(state.errors).toEqual([]);
});
test('tilted view releases its renderer for saver and PiP, resumes and recovers context loss to 2D',async({page})=>{
    const state=await startTilted(page);
    await page.locator('#btn-toggle-battery-saver').click();await expect(page.locator('#driving-map canvas')).toHaveCount(0);await expect(page.locator('#map')).toBeVisible();
    await page.locator('#btn-driving-view').click();
    expect(await page.evaluate(()=>localStorage.getItem('solarless_driving_3d'))).toBe('true');
    await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await page.locator('#btn-toggle-battery-saver').click();await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:true}})));await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:false}})));await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await page.evaluate(()=>{window.drivingVisibility='hidden';Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.drivingVisibility});document.dispatchEvent(new Event('visibilitychange'));});
    await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await page.evaluate(()=>{window.drivingVisibility='visible';document.dispatchEvent(new Event('visibilitychange'));});await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await page.evaluate(()=>drivingTestMap.getCanvas().dispatchEvent(new Event('webglcontextlost',{cancelable:true})));await expect(page.locator('#driving-map canvas')).toHaveCount(0);await expect(page.locator('#map')).toBeVisible();
    await page.evaluate(()=>testGps.emit({heading:20}));await expect(page.locator('#driving-map canvas')).toHaveCount(0);
    await page.locator('#btn-driving-view').click();await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await page.locator('#btn-map-start-nav').click();await expect(page.locator('#driving-map canvas')).toHaveCount(0);expect(state.errors).toEqual([]);
});
test('tilted view style failure keeps the usable 2D route and navigation',async({page})=>{
    const state=await fixtures(page,{pitched:true});await captureDrivingMap(page);
    let requested=0;await page.route('https://failed-style.test/**',route=>{requested++;return route.fulfill({status:503,body:'Unavailable'});});
    await page.route('**/js/driving-view.js',async route=>{const response=await route.fetch();await route.fulfill({response,body:(await response.text()).replace('style:theme,center:',"style:'https://failed-style.test/style.json',center:")});});
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>requested).toBeGreaterThan(0);
    await expect(page.locator('#driving-map canvas')).toHaveCount(0,{timeout:12000});await expect(page.locator('#map')).toBeVisible();await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);expect(state.errors).toEqual([]);
});


test('map controls stay on the right edge and GPS uncertainty leaves the map clear', async ({page}) => {
    const state = await fixtures(page,{initialAccuracy:150,holdWatchFix:true});
    await page.goto('./');await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/);
    await expect(page.locator('#btn-recenter-gps')).toHaveCSS('animation-name','gps-signal-pulse');
    await expect(page.locator('#api-status-banner').filter({hasText:'GPS accuracy is low'})).toHaveCount(0);
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    await expect(page.locator('.sidebar-panel')).not.toHaveClass(/active/);
    for(const viewport of [{width:412,height:915},{width:320,height:740},{width:640,height:320}]) {
        await page.setViewportSize(viewport);
        await expect(page.locator('#mobile-turn-banner')).toBeHidden();
        await expect(page.locator('#guidance-health')).toBeHidden();
        await expect.poll(async()=>page.locator('#btn-driving-view').evaluate(el=>el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(44);
        const boxes=await page.locator('.map-controls-group .map-floating-btn').evaluateAll(els=>els.filter(e=>e.getBoundingClientRect().width).map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width};}));
        expect(boxes).toHaveLength(5);
        for(const b of boxes) {expect(b.x).toBeGreaterThanOrEqual(0);expect(b.y).toBeGreaterThanOrEqual(44);expect(b.right).toBeLessThanOrEqual(viewport.width);expect(b.bottom).toBeLessThan(viewport.height);expect(b.width).toBeGreaterThanOrEqual(44);}
        if(viewport.height>viewport.width) {
            expect(Math.max(...boxes.map(b=>b.right))-Math.min(...boxes.map(b=>b.right))).toBeLessThan(1);
            for(let i=1;i<boxes.length;i++)expect(boxes[i].y).toBeGreaterThan(boxes[i-1].bottom);
        }
        await page.screenshot({path:test.info().outputPath('gps-controls-'+viewport.width+'.png')});
    }
    await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'));});
    await expect(page.locator('#guidance-health')).toContainText('Offline');
    await expect(page.locator('#btn-recenter-gps')).toHaveClass(/gps-unavailable/);
    expect(state.errors).toEqual([]);
});


test('long tilted routes upload the far geometry once while the near chunk moves',async({page})=>{
    const state=await startTilted(page);
    const result=await page.evaluate(()=>{
        const map=drivingTestMap,controller=drivingTestController,base={...drivingTestState};
        const segments=Array.from({length:5000},(_,i)=>({p1:[42.36+i*.00001,-71.07],p2:[42.36+(i+1)*.00001,-71.07],glareRisk:0}));
        const uploads={ahead:0,near:0,maxNearPoints:0};
        for(const [name,key] of [['driving-route-ahead','ahead'],['driving-route','near']]){
            const src=map.getSource(name),set=src.setData.bind(src);src.setData=data=>{uploads[key]++;if(key==='near')uploads.maxNearPoints=Math.max(uploads.maxNearPoints,data.features.reduce((n,f)=>n+f.geometry.coordinates.length,0));return set(data);};
        }
        const now=Date.now;let clock=now();Date.now=()=>clock;
        try{for(let i=0;i<120;i++){clock+=501;controller.update({...base,reliable:true,segments,index:i,position:[-71.07,42.36+i*.00001],maneuver:null});}
            controller.update({...base,reliable:false,segments,index:119});
        }finally{Date.now=now;}
        return {...uploads,filter:map.getFilter('driving-ahead-casing')};
    });
    expect(result.ahead).toBe(1);expect(result.near).toBeGreaterThanOrEqual(120);expect(result.maxNearPoints).toBeLessThanOrEqual(128);
    expect(JSON.stringify(result.filter)).toContain('false');expect(await page.evaluate(()=>drivingMapErrors.filter(x=>x.includes('filter')))).toEqual([]);expect(state.errors).toEqual([]);
});


test('native GPS handover removes only duplicate web subscriptions and restores fallback on loss',async({page})=>{
 const state=await fixtures(page,{brokenMap:true});
 await page.addInitScript(()=>{window.nativeEvents={};window.Capacitor={Plugins:{Pip:{
  addListener:async(name,fn)=>{nativeEvents[name]=fn;return {remove:async()=>{}};},
  isPipSupported:async()=>({supported:true,allowed:true,inPip:false}),
  setNavigationActive:async()=>({locationServiceStarted:true}),updatePipParams:async()=>({})
 }}};});
 await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();await establishReliableGuidance(page);
 const emit=()=>page.evaluate(async()=>{for(let i=0;i<4;i++){nativeEvents.locationUpdate({lat:42.36005,lng:-71.07,accuracy:5,speed:0,heading:0,timestamp:Date.now(),source:'gps'});await new Promise(r=>setTimeout(r,250));}});
 await emit();await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(0);
 await expect.poll(()=>page.evaluate(()=>testGps.watchers()),{timeout:2500}).toBe(1);
 await emit();await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(0);
 await page.evaluate(()=>nativeEvents.locationUpdate({lat:42.36005,lng:-71.07,accuracy:150,speed:0,heading:0,timestamp:Date.now(),source:'gps'}));
 await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
 await emit();await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(0);
 await page.evaluate(()=>nativeEvents.pipDebug({reason:'LOCATION_SERVICE_STOPPED'}));await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
 expect(state.errors).toEqual([]);
});


test('recording batches samples and flushes before export and deletion',async({page})=>{
 const state=await fixtures(page,{brokenMap:true});await page.goto('./');
 const result=await page.evaluate(async()=>{
  await DriveArchive.setActive(true);
  await DriveArchive.record('ready',{});
  const original=IDBDatabase.prototype.transaction;let writes=0;
  // Cache cleanup may run at startup. Count only the journal under test.
  IDBDatabase.prototype.transaction=function(...args){if(this.name==='solarless-drive-journal'&&args[1]==='readwrite')writes++;return original.apply(this,args);};
  try{
   const saved=Array.from({length:40},(_,i)=>DriveArchive.record('sample',{lat:42.36,lng:-71.07,sequence:i,timestamp:Date.now()}));
   const before=writes;const [json]=await Promise.all([DriveArchive.exportRecording({}),MapCache.trim()]);const exported=JSON.parse(json);await Promise.all(saved);
   const after=writes;await DriveArchive.clear();const cleared=JSON.parse(await DriveArchive.exportRecording({}));
   return {before,after,sequences:exported.samples.map(x=>x.sequence),remaining:cleared.samples.length+cleared.events.length};
  }finally{IDBDatabase.prototype.transaction=original;}
 });
 expect(result).toEqual({before:0,after:1,sequences:Array.from({length:40},(_,i)=>i),remaining:0});expect(state.errors).toEqual([]);
});

test('compact controls persist, expand accessibly and retain recenter on narrow driving screens',async({page})=>{
    const state=await startTilted(page);
    await page.locator('#mobile-toggle-panel').click();await page.locator('label.toggle-switch:has(#toggle-compact-controls)').click();await expect(page.locator('#toggle-compact-controls')).toBeChecked();await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#btn-recenter-gps')).toBeVisible();await expect(page.locator('#btn-driving-view')).toBeHidden();await expect(page.locator('#btn-map-tools')).toBeVisible();
    await page.locator('#btn-map-tools').click();await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','true');await expect(page.locator('#btn-driving-view')).toBeVisible();
    await page.locator('#btn-map-tools').press('Escape');await expect(page.locator('#btn-driving-view')).toBeHidden();await expect(page.locator('#btn-map-tools')).toBeFocused();
    await page.setViewportSize({width:320,height:740});await page.screenshot({path:test.info().outputPath('compact-driving-320.png')});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await expect.poll(()=>page.evaluate(()=>drivingTestController.metrics().samples)).toBeGreaterThan(0);
    const cadence=await page.evaluate(()=>{drivingTestController.update({...drivingTestState,speed:0});return drivingTestController.metrics().interval;});expect(cadence).toBe(200);
    await page.reload();expect(await page.evaluate(()=>document.body.classList.contains('compact-controls'))).toBe(true);expect(state.errors).toEqual([]);
});

test('confirmed entrance is offered on repeat search, never silently selected, and can be deleted',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    await page.evaluate(()=>{DestinationReview.show({lat:42.36,lng:-71.07},'84 Gerry Road, Brookline',null).then(v=>window.chosenEntrance=v);});
    await page.locator('#destination-entrance-confirmed').check();await page.locator('#btn-review-confirm').click();
    await page.reload();
    await page.evaluate(()=>{DestinationReview.show({lat:42.36,lng:-71.07},'84 Gerry Road, Brookline',null).then(v=>window.chosenEntrance=v);});
    await expect(page.locator('#remembered-entrance button')).toBeVisible();await expect(page.locator('#destination-entrance-confirmed')).not.toBeChecked();
    await page.locator('#remembered-entrance button').click();await expect(page.locator('#destination-entrance-confirmed')).toBeChecked();await page.locator('#btn-review-confirm').click();
    expect(await page.evaluate(()=>chosenEntrance)).toMatchObject({source:'user-pin',entranceConfirmed:true});
    await page.evaluate(()=>{DestinationReview.show({lat:42.36,lng:-71.07},'94 Gerry Road, Brookline',null);});await expect(page.locator('#remembered-entrance button')).toHaveCount(0);await page.locator('#btn-review-cancel').click();
    await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-clear-entrances').click();expect(await page.evaluate(()=>EntranceMemory.read(localStorage).length)).toBe(0);expect(state.errors).toEqual([]);
});

test('route choices group identical geometry and disclose unavailable comparison data',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{const r=journeyTestApi.state().route;window.presentationFixture=r;DriveExperience.routeSummary({routes:{fastest:r,glareFree:{...r},shade:{...r},all:[r]},preferenceBudgetMinutes:5});});
    await expect(page.locator('.route-choice-group')).toHaveCount(1);await expect(page.locator('.shared-route-role')).toHaveCount(2);await expect(page.locator('.route-choice-summary')).toContainText('Same route');
    await page.evaluate(()=>{const a=presentationFixture,b={...a,id:'other',durationSec:a.durationSec+120,passage:{durationSec:JourneyUpgrades.seconds(a)+120},analysisMode:'unknown',analyzed:{...a.analyzed,coordinates:a.analyzed.coordinates.map(([x,y],i)=>[x+(i===1?.0001:0),y])}};DriveExperience.routeSummary({routes:{fastest:a,glareFree:b,shade:b,all:[a,b]},preferenceBudgetMinutes:5});});
    await expect(page.locator('.route-choice-group')).toHaveCount(2);await expect(page.locator('.route-choice-summary').last()).toContainText('+2 min');await expect(page.locator('.route-choice-summary').last()).toContainText('Insufficient comparable sun data');
    await page.locator('#mobile-toggle-panel').click();await page.locator('.route-choice-group').last().scrollIntoViewIfNeeded();await page.screenshot({path:test.info().outputPath('grouped-routes.png')});expect(state.errors).toEqual([]);
});

test('alert modes persist and mute only selected warning speech while preserving turns',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await page.locator('#alert-mode-glare').selectOption('off');await page.locator('#alert-mode-speeding').selectOption('visual');await page.reload();
    expect(await page.evaluate(()=>AlertSettings.get())).toEqual({glare:'off',speeding:'visual',road:'both'});
    const result=await page.evaluate(async()=>{
        window.spokenAlerts=[];window.Capacitor={Plugins:{Pip:{stopFocusedSpeech:async()=>{},speakFocused:async a=>{spokenAlerts.push(a.text);return {accepted:true};}}}};
        if(TTSVoice.isMuted())TTSVoice.toggleMute();TTSVoice.resetGuidance();
        const disabled=await TTSVoice.speak('Glare off',true,'glare');const visual=await TTSVoice.speak('Speed visual',true,'speeding');
        await TTSVoice.speak('Turn right now',true,null,2);const blocked=await TTSVoice.speak('Road status',true,null,0,[],{alertType:'road'});
        return {disabled,visual,blocked,spoken:spokenAlerts};
    });
    expect(result).toEqual({disabled:false,visual:true,blocked:false,spoken:['Turn right now']});expect(state.errors).toEqual([]);
});

test('arrival pin note discloses access uncertainty and endpoint gap without changing route',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    const text=await page.evaluate(()=>{const route={analyzed:{coordinates:[[-71,42],[-71.001,42]]}};DriveExperience.arrival(true,200,{lat:42,lng:-71.002,entranceConfirmed:false},route);return document.getElementById('arrival-pin-note').textContent;});
    expect(text).toContain('vehicle entrance unverified');expect(text).toContain('from pin');
    await page.evaluate(()=>DriveExperience.arrival(false,100,null,null));await expect(page.locator('#arrival-pin-note')).toBeHidden();
    await expect(page.locator('#search-model-details')).not.toHaveAttribute('open');await page.locator('#search-model-heading').click();await expect(page.locator('#search-modal-sub')).toBeVisible();expect(state.errors).toEqual([]);
});


test('reliability search recovery keeps area input usable and confirms map pins',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.setViewportSize({width:320,height:740});await page.goto('./');
    await page.evaluate(()=>{window.recoveryQueries=[];Geocoder.searchPlaces=async q=>{recoveryQueries.push(q);throw Error('network');};});
    await page.locator('#destination-input').fill('94 Gerry Road');await page.locator('#destination-input-search').click();
    await expect(page.locator('.search-recovery-actions')).toBeVisible();
    await page.locator('.search-recovery-actions input').fill('Brookline, MA');
    await page.getByRole('button',{name:'Search with area',exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>recoveryQueries.at(-1))).toContain('Brookline, MA');
    await expect(page.locator('.search-recovery-actions')).toBeVisible();
    const box=await page.locator('.search-recovery-actions').boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(320);
    await page.getByRole('button',{name:'Choose arrival pin on map',exact:true}).click();
    await expect(page.locator('#destination-review-modal')).toBeVisible();
    await expect(page.locator('#destination-entrance-confirmed')).not.toBeChecked();
    await expect(page.locator('#destination-review-address')).toContainText('Arrival pin selected on map');
    await page.locator('#btn-review-cancel').click();expect(state.routes).toHaveLength(0);expect(state.errors).toEqual([]);
});

test('MA 9 signed merge uses the full direction arrow and anchored driver dot',async({page},info)=>{
    await page.setViewportSize({width:390,height:844});
    const state=await fixtures(page,{brokenMap:true,junctionExample:'merge'});
    await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    const arrow=page.locator('#banner-turn-icon svg[data-maneuver="left"]');
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:0});return !!document.querySelector('#banner-turn-icon svg');})).toBe(true);
    await expect(arrow).toBeVisible();
    expect((await arrow.boundingBox()).width).toBeGreaterThanOrEqual(42);
    const dot=page.locator('#junction-schematic .junction-vehicle');
    await expect(dot).toBeVisible();
    for(const night of [true,false]){
        await page.evaluate(night=>document.body.classList.toggle('night-ui',night),night);
        await expect(dot).toHaveCSS('fill','rgb(255, 255, 255)');
        await page.locator('#mobile-turn-banner').screenshot({path:info.outputPath(night?'night.png':'day.png')});
    }
    expect(state.errors).toEqual([]);
});

test('junction diagram follows two signed turns, preserves map space and yields to the road name',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,junctionExample:true});
    await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:0});return journeyTestApi.state().snapped;})).toBe(true);
    const diagram=page.locator('#junction-schematic');
    await expect(diagram).toBeVisible();
    await expect(diagram.getByRole('img')).toHaveAccessibleName(/successive|연속/);
    await expect(diagram.locator('.junction-arm')).toHaveCount(1);
    await expect(diagram.locator('.junction-next')).toHaveCount(2);
    const banner=page.locator('#mobile-turn-banner'), day=await banner.boundingBox();
    const marker=diagram.locator('.junction-vehicle');
    await expect(marker).toBeVisible();
    const progress=await page.evaluate(()=>{
        const route=journeyTestApi.state().route;
        const first=NavigationGuidance.next(route,{progressMeters:0,isSnapped:true});
        const positions=[];
        for(const distanceFromCar of [44,25,10]){
            JourneyUI.junction(route,{...first,distanceFromCar},true);
            const dot=document.querySelector('.junction-vehicle');
            if(dot)positions.push([dot.getAttribute('cx'),dot.getAttribute('cy'),getComputedStyle(dot).fill]);
        }
        return positions;
    });
    expect(progress).toHaveLength(3);
    expect(progress[0][2]).toBe('rgb(255, 255, 255)');
    expect(progress[0]).not.toEqual(progress[2]);
    const [active,night]=await page.evaluate(()=>{
        const path=document.querySelector('.junction-primary');
        document.body.classList.remove('night-ui');
        const day=getComputedStyle(path).stroke;
        document.body.classList.add('night-ui'); return [day,getComputedStyle(path).stroke];
    });
    expect(active).toBe('rgb(11, 87, 208)');expect(night).toBe('rgb(47, 149, 255)');
    await expect(diagram.locator('.junction-outline')).toHaveCount(2);
    await page.evaluate(()=>{const box=document.querySelector('#junction-schematic');box.hidden=true;});
    expect((await banner.boundingBox()).height).toBe(day.height);
    await page.setViewportSize({width:320,height:740});await expect(diagram).toBeHidden();
    await page.setViewportSize({width:412,height:915});await expect(diagram).toBeVisible();
    await page.evaluate(()=>{document.querySelector('#banner-road').textContent='A very long destination road name that needs the available space';});
    await expect(page.locator('#banner-road')).toBeVisible();
    const roadFits = await page.evaluate(()=>{
        const tile=document.querySelector('#junction-schematic'), box=tile.getBoundingClientRect();
        const range=document.createRange();range.selectNodeContents(document.querySelector('#banner-road'));
        return tile.hidden || [...range.getClientRects()].every(r=>r.top>=box.bottom || r.right<=box.left);
    });
    expect(roadFits).toBe(true);
    await page.locator('#banner-dist').evaluate(el=>{el.style.fontSize='68px';});
    await expect(diagram).toBeHidden();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({accuracy:200});return document.getElementById('junction-schematic').hidden;})).toBe(true);
    expect(state.errors).toEqual([]);
});

test('repeat guidance speaks decimal miles in the chosen language from the current route',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await captureJourneyControls(page);
    await page.route('**/route/v1/driving/**',async r=>{
        const [start,end]=decodeURIComponent(new URL(r.request().url()).pathname).split('/').pop().split(';').map(s=>s.split(',').map(Number));
        const turn=[start[0],start[1]+965.6064/111195],geometry=coordinates=>({type:'LineString',coordinates});
        const step=(type,name,points,distance,modifier)=>({name,mode:'driving',distance,duration:distance/10,geometry:geometry(points),
            maneuver:{type,modifier,location:points[0]},intersections:[]});
        const steps=[step('depart','Main Street',[start,turn],966),step('turn','Lee St.',[turn,end],450,'right'),step('arrive','Lee St.',[end,end],0)];
        await r.fulfill({json:{code:'Ok',waypoints:[{location:start},{location:end}],routes:[{distance:1416,duration:142,
            geometry:geometry([start,turn,end]),legs:[{distance:1416,duration:142,steps}]}]}});
    });
    await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:0});return journeyTestApi.state().snapped;})).toBe(true);
    await page.evaluate(()=>{
        window.repeated=[];
        NavigationUnits.setPreference('imperial');
        window.Capacitor={Plugins:{VoiceInput:{recognize:async()=>({text:'안내 다시'})},
            Pip:{speakFocused:async req=>{repeated.push(req);return {accepted:true};}}}};
    });
    for(const [language,expected] of [['ko-KR','영 점 육 마일'],['en-US','zero point six miles']]){
        await page.evaluate(lang=>{TTSVoice.setLanguage(lang);testGps.emit({heading:0});},language);
        await page.locator('#drive-mic').click();
        await expect.poll(()=>page.evaluate(()=>repeated.at(-1)?.text)).toContain(expected);
        expect(await page.evaluate(()=>repeated.at(-1).segments.map(s=>s.text).join(''))).toContain('Lee Street');
    }
    expect(state.errors).toEqual([]);
});

for(const gapMs of [0,490,520,4200,11000])test('taking the unselected fork interrupts optional analysis and checks the '+(gapMs>=4000?'stale ': 'fresh ')+gapMs+' ms fix before resuming',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,junctionExample:true,initialSpeed:10});
    await captureJourneyControls(page);
    await page.goto('./');
    await page.evaluate(()=>{
        const fetch=ShadowRouter.fetchAndAnalyzeRoutes;
        window.prompts=[];
        addEventListener('solarless:voice',e=>{if(e.detail.status==='requested') prompts.push(e.detail.text);});
        ShadowRouter.fetchAndAnalyzeRoutes=async (a,b,c,d,options)=>{
            ShadowRouter.fetchAndAnalyzeRoutes=fetch;
            const result=await fetch(a,b,c,d,options);
            // A verified route is already usable. Simulate optional analysis that
            // won't finish before we reach the first junction.
            window.optionalAnalysis='pending';
            if(!options.signal.aborted) await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));
            window.optionalAnalysis='cancelled';
            return result;
        };
    });
    await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({heading:0});return journeyTestApi.state().snapped;})).toBe(true);
    await expect.poll(()=>page.evaluate(()=>window.optionalAnalysis)).toBe('pending');
    const requested=[];
    let finish;
    const gate=new Promise(resolve=>{finish=resolve;});
    await page.route('**/route/v1/driving/**',async route=>{
        requested.push(decodeURIComponent(new URL(route.request().url()).pathname).split('/').pop().split(';')[0]);
        await gate;
        await route.fallback();
    });
    try{
        await page.evaluate(()=>{
            // The response initially leaves 45 m for a turn requiring 40 m.
            // At 10 m/s a slow CI renderer could spend the remaining 500 ms
            // just inspecting the banner. Advance the GPS clock explicitly.
            const epoch=Date.now();
            let elapsed=0;
            Date.now=()=>epoch+elapsed;
            window.ageFix=gap=>{elapsed+=gap;};
            window.northFix=north=>{
                elapsed+=1000;
                testGps.emit({latitude:42.36+north/111195,longitude:-71.07,heading:0,speed:10,accuracy:5});
            };
        });
        // The route turns left at 65 m. Continue north on its permitted straight arm.
        for(const north of [10,20,30,40,50,60,70,80,90,100])await page.evaluate(n=>northFix(n),north);
        await expect.poll(()=>requested.length).toBeGreaterThan(0);
        const lat=Number(requested[0].split(',')[1]);
        expect((lat-42.36)*111195-65).toBeLessThan(45);
        expect((lat-42.36)*111195-65).toBeGreaterThan(9);
        await page.evaluate(()=>northFix(110));
        await expect(page.locator('#junction-schematic')).toBeHidden();
        await expect(page.locator('#banner-dist')).toHaveText('Rerouting…');
        await expect(page.locator('#banner-desc')).toHaveText('Calculating new route');
        await expect(page.locator('#banner-turn-icon .fa-arrows-rotate')).toBeVisible();
        await expect(page.locator('#pip-mini-next')).toHaveText('Rerouting…');
        for(const id of ['banner-sign','banner-road','banner-lanes','banner-following'])await expect(page.locator('#'+id)).toBeHidden();
        expect(await page.evaluate(()=>optionalAnalysis)).toBe('cancelled');
        if(gapMs)await page.evaluate(gap=>ageFix(gap),gapMs);
    }finally{finish();}
    if(gapMs>=4000){
        await expect(page.locator('#mobile-turn-banner')).toHaveAttribute('data-hold','position');
        await expect(page.locator('#banner-road')).toBeHidden();
        expect(await page.evaluate(()=>prompts.some(t=>/New route\./.test(t)))).toBe(false);
        await page.evaluate(()=>northFix(120));
        // The stale request origin cannot confirm a new route after a gap
        // without GPS. Only fresh, corroborating points release the turn.
        await expect(page.locator('#banner-road')).toBeHidden();
        expect(await page.evaluate(()=>prompts.some(t=>/New route\./.test(t)))).toBe(false);
        await page.evaluate(()=>northFix(130));
    }
    // In the fresh case we emit no further GPS. Match the last fix to the replacement.
    await expect(page.locator('#banner-road')).toHaveText('Boylston Street');
    await expect(page.locator('#banner-road')).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>prompts.filter(t=>/New route\. .*Boylston/.test(t)).length)).toBe(1);
    if(gapMs===520){
        // 39.8 m is too short. The forward probe has no usable second leg
        // in this fixture, so the single retry must start at the latest fix.
        expect(requested).toHaveLength(3);
        for(const origin of requested.slice(1)){
            expect(Math.abs((Number(origin.split(',')[1])-42.36)*111195-110)).toBeLessThan(.1);
        }
    }else expect(requested).toHaveLength(1);
    expect(state.errors).toEqual([]);
});

test('straight geometry stays hidden across fixes and the narrow phone keeps map controls usable',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,chained:true,nearTurns:true});await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit();return journeyTestApi.state().snapped;})).toBe(true);
    for(let i=0;i<3;i++) {
        await page.evaluate(()=>testGps.emit());
        await expect(page.locator('#junction-schematic')).toHaveJSProperty('hidden',true);
    }
    await page.setViewportSize({width:320,height:740});
    await expect(page.locator('#junction-schematic')).toBeHidden();
    const b=await page.locator('#mobile-turn-banner').boundingBox();expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(320);
    // The shorter two-column banner may now leave room for the full rail.
    const tools=page.locator('.map-controls-group .map-floating-btn:visible');
    await expect(tools.first()).toBeVisible();
    const firstY=await tools.evaluateAll(nodes=>Math.min(...nodes.map(el=>el.getBoundingClientRect().top)));
    expect(firstY).toBeGreaterThanOrEqual(b.y+b.height);
    await expect(page.locator('#btn-recenter-gps')).toBeVisible();
    await page.screenshot({path:'.codex-remote-attachments/junction-1.3.24-'+test.info().project.name+'.png'});
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({accuracy:200});return document.getElementById('junction-schematic').hidden;})).toBe(true);await expect(page.locator('#junction-schematic')).toBeHidden();expect(state.errors).toEqual([]);
});

test('reliability evidence review reports missing calibration and rejects charged performance comparison',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await page.locator('#mobile-toggle-panel').click();await openDiagnostics(page);await page.locator('#btn-drive-replay').click();
    const at=Date.now(),recording={version:2,samples:[],events:Array.from({length:61},(_,i)=>({type:'performance-sample',recordedAt:at+i*30000,data:{version:'1.3.24',device:'test-phone',brightness:100,brightnessMode:0,visible:true,pip:false,map3d:true,live:true,saver:false,charging:false,externalPowerConnected:false,batteryPercent:80-i/10,batteryTemperatureC:32,renderLatencyMs:12}}))};
    await page.locator('#replay-import').setInputFiles({name:'drive.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(recording))});
    await page.locator('#drive-evidence-details summary').click();await expect(page.locator('#drive-evidence-report')).toContainText('12.0');
    await expect(page.locator('#drive-evidence-report')).toContainText('Calibration evidence insufficient');
    const charged=structuredClone(recording);charged.events[2].data.charging=true;
    await page.locator('#performance-compare-file').setInputFiles({name:'prior.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(charged))});
    await expect(page.locator('#performance-comparison')).toContainText('Insufficient comparison');expect(state.errors).toEqual([]);
});

test('reliability ETA evidence and reroute status keep totals and label uncertainty',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    // This is a renderer contract with synthetic history. Read its output in
    // the same task: a real route refresh correctly replaces that history with
    // the fixture's empty history between separate asynchronous assertions.
    const shown=await page.evaluate(()=>{
        const total=document.getElementById('sum-duration').textContent;
        JourneyUI.etaEvidence(600,{range:{lowFactor:.9,highFactor:1.3,count:5}},25,true);JourneyUI.requestState('ready','forward-recovery');
        const eta=document.getElementById('eta-evidence'),status=document.getElementById('journey-request-status');
        return {eta:eta.textContent,hidden:eta.hidden,status:status.textContent,statusHidden:status.hidden,total,after:document.getElementById('sum-duration').textContent};
    });
    expect(shown.eta).toContain('9–13 min');expect(shown.eta).toContain('not a live traffic forecast');expect(shown.hidden).toBe(false);
    expect(shown.status).toContain('avoiding an early U-turn');expect(shown.statusHidden).toBe(false);
    expect(shown.total).not.toBe('');expect(shown.after).toBe(shown.total);expect(state.errors).toEqual([]);
});

test('reliability native guidance retries failures with bounded backoff and clears on stop',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    const result=await page.evaluate(async()=>{
        let now=1000,calls=0,clears=0;ServiceHealth.shared=ServiceHealth.create(()=>now);
        window.Capacitor={Plugins:{Pip:{setGuidanceRoute:async()=>{calls++;throw Error('bridge busy');},clearGuidanceRoute:async()=>{clears++;}}}};
        const route={analyzed:{coordinates:[[-71,42],[-71.01,42]]},maneuvers:[]};
        NativeNavigation.invalidate();NativeNavigation.sync(route);await new Promise(r=>setTimeout(r,0));NativeNavigation.sync(route);await new Promise(r=>setTimeout(r,0));
        NativeNavigation.sync(route);const bounded=calls;now+=2001;NativeNavigation.sync(route);await new Promise(r=>setTimeout(r,0));NativeNavigation.clear(true);
        return {bounded,calls,clears};
    });
    expect(result).toEqual({bounded:2,calls:3,clears:1});expect(state.errors).toEqual([]);
});

async function detailedMapFixture(page,{waitForTurn=false}={}){
    const state=await fixtures(page,{pitched:true});await captureDrivingMap(page);await captureJourneyControls(page);
    const {GeoJSONVT}=await import('@maplibre/geojson-vt'),{fromGeojsonVt}=await import('@maplibre/vt-pbf');
    const features=[[-71.0678,42.3607],[-71.07,42.3602]].map(([x,y],i)=>({type:'Feature',id:i+1,properties:{render_height:20},geometry:{type:'Polygon',coordinates:[[[x,y],[x+.00012,y],[x+.00012,y+.00012],[x,y+.00012],[x,y]]]}}));
    const index=new GeoJSONVT({type:'FeatureCollection',features});let resources=0,blocked=false;
    await page.route('https://tiles.openfreemap.org/**',async route=>{
        resources++;if(blocked)return route.abort();const url=new URL(route.request().url()),tile=url.pathname.match(/\/test\/(\d+)\/(\d+)\/(\d+)\.pbf/);
        if(tile){const [z,x,y]=tile.slice(1).map(Number),data=index.getTile(z,x,y)||{features:[]};return route.fulfill({body:Buffer.from(fromGeojsonVt({building:data})),contentType:'application/x-protobuf',headers:{'Cache-Control':'max-age=3600'}});}
        return route.fulfill({json:{version:8,sources:{buildings:{type:'vector',tiles:['https://tiles.openfreemap.org/test/{z}/{x}/{y}.pbf'],maxzoom:14}},layers:[{id:'background',type:'background',paint:{'background-color':'#e2e8f0'}},{id:'building',type:'fill',source:'buildings','source-layer':'building',paint:{'fill-color':'#94a3b8'}}]},headers:{'Cache-Control':'max-age=3600'}});
    });
    await page.goto('./');
    await page.evaluate(()=>{window.Capacitor={...(window.Capacitor||{}),isNativePlatform:()=>true};});
    await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);
    // Deterministic renderer inputs after the normal startup path. GPS/routing
    // integration remains exercised by the unmodified driving tests above.
    // The map can be ready one frame before guidance supplies the maneuver.
    // Capture the eligible frame atomically. If it never arrives, report the
    // missing guidance input separately from failures of the arrow renderer.
    await expect.poll(()=>page.evaluate(requireTurn=>{
        const s=window.drivingTestState,m=s?.maneuver;
        if(requireTurn&&(!s?.reliable||!m||m.type==='arrive'||!Number.isFinite(m.progressMeters)||
            !(m.distanceFromCar>=0&&m.distanceFromCar<=500)))return false;
        window.mapDetailBase={...s};
        window.mapDetailUpdate=drivingTestController.update.bind(drivingTestController);
        drivingTestController.update=()=>{};
        return true;
    },waitForTurn),{message:'Expected a live map frame with the required guidance input'}).toBe(true);
    return {...state,count:()=>resources,block:()=>{blocked=true;}};
}

test('map upgrade settings fit 320px, keep heavy detail optional and persist',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.setViewportSize({width:320,height:740});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#map-detail-terrain')).not.toBeChecked();await expect(page.locator('#map-detail-shade')).not.toBeChecked();
    for(const key of ['style','arrows','buildings','arrival','cache','shade','terrain']){
        const input=page.locator('#map-detail-'+key);await input.locator('..').scrollIntoViewIfNeeded();
        const row=await input.evaluate(el=>({switch:el.parentElement.getBoundingClientRect().toJSON(),row:el.closest('.option-row').getBoundingClientRect().toJSON()}));
        expect(row.switch.width).toBe(44);expect(row.switch.right).toBeLessThanOrEqual(row.row.right+.5);
    }
    await page.locator('#map-detail-buildings').locator('..').click();
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#map-detail-buildings')).not.toBeChecked();expect(state.errors).toEqual([]);
});

test('map upgrades render bounded buildings, route arrows, shade and arrival without changing geometry',async({page})=>{
    const state=await detailedMapFixture(page,{waitForTurn:true});
    await expect.poll(()=>page.evaluate(()=>drivingTestMap.querySourceFeatures('buildings',{'sourceLayer':'building'}).length)).toBeGreaterThan(0);
    // Building tiles and route overlays finish independently.
    await page.evaluate(()=>mapDetailUpdate({...mapDetailBase,reliable:true}));
    await expect.poll(()=>page.evaluate(async()=>
        (await drivingTestMap.getSource('nav-arrows').getData()).features.length)).toBeGreaterThan(0);
    const result=await page.evaluate(async()=>{
        const base=drivingTestMap.getSource('driving-route');const coords=JSON.stringify((await base.getData()).features.map(f=>f.geometry.coordinates));
        return {height:drivingTestMap.getPaintProperty('nav-buildings','fill-extrusion-height'),filter:drivingTestMap.getFilter('nav-buildings'),coords,errors:drivingMapErrors};
    });
    expect(JSON.stringify(result.height)).toContain('60');expect(JSON.stringify(result.filter)).toContain('within');expect(result.errors).toEqual([]);
    await expect.poll(()=>page.evaluate(async()=>{
        const s=mapDetailBase,segments=s.segments.map(x=>({...x,sunAltitude:12,sunAzimuth:110,heading:112,glareRisk:.8,irradiance:{model:'OPEN_METEO_FORECAST',dni:450},shadeBoundary:false,peripheralGlare:false,occlusionRatio:0,shadeState:'confirmed-clear',occlusionAt:new Date().toISOString()}));
        mapDetailUpdate({...s,details:{...s.details,shade:true},segments});return (await drivingTestMap.getSource('nav-shade').getData()).features.length;
    })).toBeGreaterThan(0);
    expect(await page.evaluate(async()=>JSON.stringify((await drivingTestMap.getSource('driving-route').getData()).features.map(f=>f.geometry.coordinates)))).toBe(result.coords);
    await expect.poll(()=>page.evaluate(async()=>{mapDetailUpdate({...mapDetailBase,reliable:false});return (await drivingTestMap.getSource('nav-arrows').getData()).features.length;})).toBe(0);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await expect.poll(()=>page.evaluate(async()=>{
        const s=mapDetailBase,end=s.end;mapDetailUpdate({...s,reliable:true,position:end,remaining:40,destination:[end[0]+.0002,end[1]],entranceConfirmed:false,maneuver:null});
        return (await drivingTestMap.getSource('nav-arrival').getData()).features.map(f=>f.properties.kind).join(',');
    })).toBe('end,pin,gap');
    await expect(page.locator('#map-detail-status')).toContainText('not a driving route');
    expect(await page.evaluate(()=>drivingTestMap.getLayoutProperty('nav-buildings','visibility'))).toBe('none');
    await page.screenshot({path:test.info().outputPath('map-arrival.png')});expect(state.errors).toEqual([]);
});

test('map cache serves real vector resources offline and can be cleared',async({page})=>{
    const state=await detailedMapFixture(page);
    await expect.poll(()=>page.evaluate(async()=>(await MapCache.stats()).count)).toBeGreaterThan(1);
    // Auto-night mode can load /dark. Reading an unrelated /liberty URL after
    // cutting the network tests an uncached resource, not offline cache reuse.
    const style=await page.evaluate(()=>mapDetailBase.theme);
    expect(style).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\/(liberty|dark)$/);
    await expect.poll(()=>page.evaluate(url=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('solarless-map-cache-v1');
        open.onerror=()=>reject(open.error);open.onsuccess=()=>{
            const db=open.result,tx=db.transaction('data'),read=tx.objectStore('data').get(url);
            let exists=false;read.onsuccess=()=>{exists=!!read.result;};
            tx.oncomplete=()=>{db.close();resolve(exists);};tx.onerror=()=>{db.close();reject(tx.error);};
        };
    }),style)).toBe(true);
    const before=state.count();state.block();
    const result=await page.evaluate(async url=>{
        const first=await MapCache.resource(url,new AbortController().signal);
        const json=JSON.parse(new TextDecoder().decode(first));return {version:json.version,bytes:(await MapCache.stats()).bytes};
    },style);
    expect(result.version).toBe(8);expect(result.bytes).toBeLessThanOrEqual(32*1048576);expect(state.count()).toBe(before);
    expect(await page.evaluate(()=>MapCache.clear())).toBe(false);
    await page.evaluate(()=>journeyTestApi.stop());
    await page.evaluate(async()=>{if(!await MapCache.clear())throw Error('clear failed');});expect(await page.evaluate(async()=>(await MapCache.stats()).count)).toBe(0);expect(state.errors).toEqual([]);
});

test('optional terrain renders from DEM and is removed under heat while the route survives',async({page})=>{
    const state=await detailedMapFixture(page);const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d');ctx.fillStyle='rgb(128,0,0)';ctx.fillRect(0,0,512,512);return c.toDataURL().split(',')[1];});
    let demRequests=0;await page.route('https://tiles.mapterhorn.com/**',route=>{demRequests++;return route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64'),headers:{'Cache-Control':'max-age=3600'}});});
    await expect.poll(()=>page.evaluate(()=>{mapDetailUpdate({...mapDetailBase,maneuver:null,details:{...mapDetailBase.details,terrain:true}});return drivingTestMap.getTerrain()?.source;})).toBe('nav-dem');
    await expect.poll(()=>demRequests).toBeGreaterThan(0);
    await expect.poll(()=>page.evaluate(()=>drivingTestMap.isSourceLoaded('nav-dem'))).toBe(true);
    expect(await page.evaluate(()=>drivingTestMap.getStyle().sources['nav-dem'].maxzoom)).toBe(12);
    await expect.poll(()=>page.evaluate(()=>{mapDetailUpdate({...mapDetailBase,maneuver:null,thermalStatus:2,details:{...mapDetailBase.details,terrain:true}});return drivingTestMap.getTerrain();})).toBeNull();
    expect(await page.evaluate(()=>!!drivingTestMap.getSource('nav-dem'))).toBe(false);expect(await page.evaluate(()=>!!drivingTestMap.getSource('driving-route'))).toBe(true);expect(await page.evaluate(()=>drivingMapErrors)).toEqual([]);expect(state.errors).toEqual([]);
});

test('map cache persists across reload, honors no-store and survives storage failure',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});let requests=0;
    await page.route('https://tiles.openfreemap.org/cache-test/**',route=>{requests++;return route.fulfill({body:'cached map payload',headers:{'Cache-Control':route.request().url().endsWith('private')?'no-store':'max-age=0'}});});
    await page.goto('./');await page.evaluate(async()=>{window.Capacitor={isNativePlatform:()=>true};await MapCache.clear();await MapCache.resource('https://tiles.openfreemap.org/cache-test/stale');});
    await expect.poll(()=>page.evaluate(async()=>(await MapCache.stats()).count)).toBe(1);
    await page.reload();const before=requests;
    const cached=await page.evaluate(async()=>{window.Capacitor={isNativePlatform:()=>true};Object.defineProperty(navigator,'onLine',{configurable:true,value:false});return new TextDecoder().decode(await MapCache.resource('https://tiles.openfreemap.org/cache-test/stale'));});
    expect(cached).toBe('cached map payload');expect(requests).toBe(before);await expect(page.locator('#map-detail-status')).toContainText('Using cached map');
    await page.evaluate(async()=>{Object.defineProperty(navigator,'onLine',{configurable:true,value:true});await MapCache.resource('https://tiles.openfreemap.org/cache-test/private');});
    expect(await page.evaluate(async()=>(await MapCache.stats()).count)).toBe(1);
    expect(await page.evaluate(async()=>{
        const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='data')throw new DOMException('Quota exceeded','QuotaExceededError');return original.apply(this,args);};
        return new TextDecoder().decode(await MapCache.resource('https://tiles.openfreemap.org/cache-test/quota'));
    })).toBe('cached map payload');
    await expect.poll(()=>page.evaluate(()=>MapCache.status().storageFailed)).toBe(true);expect(state.errors).toEqual([]);
});

test('map tile fetch is cancellable and limited to four concurrent transfers',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    // Use the shipped cache and browser storage, but no live map competing for the same four slots.
    await page.route('**/tile-queue-test.html',route=>route.fulfill({
        contentType:'text/html',body:'<!doctype html><script src="./js/map-cache.js"></script>'
    }));
    await page.goto('./tile-queue-test.html');
    await page.evaluate(()=>{
        window.Capacitor={isNativePlatform:()=>true};window.cacheTransfers={active:0,max:0,calls:0};window.tileControllers=[];
        window.CapacitorWebFetch=(_url,{signal})=>new Promise((_resolve,reject)=>{
            const t=cacheTransfers;t.active++;t.calls++;t.max=Math.max(t.max,t.active);
            const abort=()=>{t.active--;reject(new DOMException('Aborted','AbortError'));};if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
        });
        window.tileResults=Promise.allSettled(Array.from({length:8},(_,i)=>{const c=new AbortController();tileControllers.push(c);return MapCache.resource('https://tiles.openfreemap.org/cancel/'+i,c.signal);}));
    });
    await expect.poll(()=>page.evaluate(()=>cacheTransfers.active)).toBe(4);
    const result=await page.evaluate(async()=>{tileControllers.forEach(c=>c.abort());const outcomes=await tileResults;return {...cacheTransfers,errors:outcomes.map(x=>x.reason?.name)};});
    expect(result).toEqual({active:0,max:4,calls:4,errors:Array(8).fill('AbortError')});expect(state.errors).toEqual([]);
});

test('terrain request failure leaves the base map and guidance alive',async({page})=>{
    const state=await detailedMapFixture(page);
    await page.route('https://tiles.mapterhorn.com/**',route=>route.fulfill({status:503,body:'Terrain unavailable'}));
    await page.evaluate(()=>mapDetailUpdate({...mapDetailBase,maneuver:null,details:{...mapDetailBase.details,terrain:true}}));
    await expect(page.locator('#map-detail-status')).toContainText('Terrain unavailable');
    expect(await page.evaluate(()=>drivingTestMap.getTerrain())).toBeNull();
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    expect(await page.evaluate(()=>!!drivingTestMap.getSource('driving-route'))).toBe(true);expect(state.errors).toEqual([]);
});

test('refinement presets and managed budget persist without changing guidance preferences',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.setViewportSize({width:320,height:740});await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await page.locator('#map-detail-preset').selectOption('detailed');await expect(page.locator('#map-detail-terrain')).toBeChecked();await expect(page.locator('#map-detail-shade')).toBeChecked();
    await page.locator('#map-detail-preset').selectOption('low');await expect(page.locator('#map-detail-buildings')).not.toBeChecked();await expect(page.locator('#map-detail-arrows')).toBeChecked();
    await page.locator('#storage-limit').selectOption('160');await expect(page.locator('#storage-message')).toContainText('Done');
    await page.reload();await page.locator('#mobile-toggle-panel').click();await expect(page.locator('#map-detail-preset')).toHaveValue('low');await expect(page.locator('#storage-limit')).toHaveValue('160');
    await page.locator('#storage-refresh').click();await expect(page.locator('#storage-summary')).toContainText('Known total');
    await openDiagnostics(page);await page.locator('#btn-drive-record').click();await expect(page.locator('#btn-drive-record')).toHaveAttribute('data-recording','true');
    await page.locator('#storage-clear-recordings').click();await expect(page.locator('#btn-drive-record')).toHaveAttribute('data-recording','false');
    const box=await page.locator('#storage-settings').evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth}));expect(box.scroll).toBeLessThanOrEqual(box.width+1);
    await page.screenshot({path:test.info().outputPath('storage-presets-320.png')});expect(state.errors).toEqual([]);
});

test('refinement scene budget trims LRU metadata while active sessions protect every category',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');
    const result=await page.evaluate(async()=>{
        await SceneShadow.storageStats();
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('solarless-scene-cache',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        await new Promise((resolve,reject)=>{const tx=db.transaction('tiles','readwrite');for(const [key,used]of [['old',1],['new',2]])tx.objectStore('tiles').put({value:'{}',bytes:20*1048576,lastAccess:used},key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
        let busy=true;StorageBudget.init(()=>busy);const protectedResults=await Promise.all(['map','scene','roads','recordings'].map(kind=>StorageBudget.clear(kind).then(()=>false,e=>e.message==='STORAGE_IN_USE')));
        const setting=await StorageBudget.set(160).then(()=>false,e=>e.message==='STORAGE_IN_USE');const before=await SceneShadow.storageStats();busy=false;await StorageBudget.set(160);const after=await SceneShadow.storageStats();
        const keys=await new Promise(resolve=>{const r=db.transaction('tiles').objectStore('tiles').getAllKeys();r.onsuccess=()=>resolve(r.result);});
        await StorageBudget.clear('scene');const cleared=await SceneShadow.storageStats();db.close();return {protectedResults,setting,before,after,keys,cleared};
    });
    expect(result.protectedResults).toEqual([true,true,true,true]);expect(result.setting).toBe(true);expect(result.before.bytes).toBe(40*1048576);expect(result.after.bytes).toBe(20*1048576);expect(result.keys).toEqual(['new']);expect(result.cleared.bytes).toBe(0);expect(state.errors).toEqual([]);
});

test('refinement road labels stay bounded and disappear with uncertain GPS',async({page})=>{
    const state=await detailedMapFixture(page);
    await expect.poll(()=>page.evaluate(()=>{
        const s=mapDetailBase;mapDetailUpdate({...s,reliable:true,progress:0,model:{...s.model,maneuvers:[{name:'Current road',progressMeters:0}]},maneuver:{...s.maneuver,name:'Next road',distanceFromCar:200}});
        return [...document.querySelectorAll('.driving-road-label')].filter(e=>!e.hidden).length;
    })).toBeGreaterThan(0);
    expect(await page.locator('.driving-road-label').count()).toBeLessThanOrEqual(2);
    await page.screenshot({path:test.info().outputPath('road-labels.png')});
    await page.evaluate(()=>mapDetailUpdate({...mapDetailBase,reliable:false}));await expect(page.locator('.driving-road-label:visible')).toHaveCount(0);expect(state.errors).toEqual([]);
});

test('glare timeline seeks a road, preserves progress on refinement and never changes the planned route',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await captureJourneyControls(page);
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);
    await page.evaluate(()=>{
        const route=window.beforeReview=journeyTestApi.state().route;
        const segments=route.analyzed.segments.map((s,i)=>({...s,segmentDurationSec:10,
            glareRisk:i>=10&&i<20 ? .8 : 0,occlusionRatio:i<15?0:null,irradiance:{model:'OPEN_METEO_FORECAST'}}));
        const candidate=window.reviewCandidate={...route,analyzed:{...route.analyzed,segments}};
        RouteCompareView.show([candidate],candidate,candidate);
    });
    await expect(page.locator('#glare-total')).toContainText('1 min 40 s');
    await expect(page.locator('#glare-total')).toContainText('Limited data for 50 s');
    await expect(page.locator('#route-compare-map [stroke="#eab308"][stroke-dasharray="7 7"]')).toHaveCount(1);
    await expect(page.locator('#route-compare-map [stroke="#f59e0b"]')).toHaveCount(1);
    const slider=page.locator('#glare-scrubber');
    await page.locator('#glare-longest').click();
    await expect(slider).toHaveValue('100');
    await expect(page.locator('#glare-position')).toContainText('Fixture Road');
    await expect(slider).toHaveAttribute('aria-valuetext',/Strong glare predicted/);
    await slider.evaluate(el=>{el.value=160;el.dispatchEvent(new Event('input'));});
    await expect(page.locator('#glare-position')).toContainText('Possible glare');
    await page.evaluate(()=>RouteCompareView.refresh([reviewCandidate],reviewCandidate,reviewCandidate));
    await expect(slider).toHaveValue('160');
    await page.locator('#glare-overview').click();
    await page.screenshot({path:test.info().outputPath('glare-review.png')});
    await page.setViewportSize({width:320,height:740});
    expect(await page.locator('.map-review-card').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('#route-compare-modal')).toHaveCount(0);
    expect(await page.evaluate(()=>journeyTestApi.state().route===beforeReview)).toBe(true);
    expect(state.errors).toEqual([]);
});

test('route comparison keeps the selected route and start button visible on a short landscape screen',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:390,height:844});
    await page.goto('./');
    const actionColor=await page.locator('#btn-start-free-drive').evaluate(el=>getComputedStyle(el).backgroundColor);
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false',{timeout:15000});
    await page.locator('#quick-compare').click();
    const start=page.locator('#compare-start'),map=page.locator('#route-compare-map');
    const choice=page.locator('#compare-cards [aria-pressed=true]');
    await expect(start).toHaveCSS('background-color',actionColor);
    await expect(page.locator('#route-tab')).toHaveAttribute('aria-pressed','true');
    await expect(choice).toHaveCount(1);
    for(const size of [{width:320,height:640},{width:640,height:320}]){
        await page.setViewportSize(size);
        await expect(start).toBeInViewport({ratio:1});
        await expect(choice).toBeInViewport({ratio:1});
        await expect(map).toBeInViewport({ratio:1});
        expect(await page.locator('.map-review-card').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    }
    const bounds=await map.boundingBox();
    expect(bounds.x+bounds.width).toBeLessThanOrEqual((await choice.boundingBox()).x);
    await page.locator('#glare-overview').click();
    await expect(map).toBeInViewport({ratio:1});
    await page.locator('#departure-toggle').click();
    await expect(page.locator('#departure-toggle')).toHaveAttribute('aria-pressed','true');
    await expect(start).toBeInViewport({ratio:1});
    await page.locator('#route-tab').click();
    await expect(choice).toHaveCount(1);
    await page.locator('#route-compare-close').click();
    expect(state.errors).toEqual([]);
});

test('Korean glare review switches between real Chicago itineraries without changing the detour limit',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.locator('#btn-toggle-lang').click();
    const {times,held,check,index}=await page.evaluate(async candidates=>{
        const c=candidates[0].geometry.coordinates, point=([lng,lat])=>({lat,lng});
        const result=await ShadowRouter.fetchAndAnalyzeRoutes(point(c[0]),point(c.at(-1)),
            new Date('2026-12-21T15:00:00Z'),false,{candidates,disableWeatherRefinement:true,disableLiveSceneFallback:true,
                preferredRouteRole:'glareFree',maxExtraSeconds:120});
        const {all,fastest,glareFree}=JourneyUpgrades.apply(result,2).routes;
        RouteCompareView.show(all,fastest,glareFree);
        const alternative=all.find(r=>r.durationSec===1094);
        return {held:glareFree===fastest,check:alternative.tradeoff.glareCheck,
            index:RouteComparison.groups(all).findIndex(g=>g.route===alternative),
            times:[fastest,alternative].map(r=>[Math.round(r.baseDurationSec),Math.round(r.timeBreakdown.turnSec),r.durationSec])};
    },require('../../docs/data/us-route-candidates.json').routes['MW-S']);
    // The alternate includes a 124 m left-to-right transfer across two lanes.
    const steps=require('../../docs/data/us-route-candidates.json').routes['MW-S'].find(r=>r.duration===1057.8).legs.flatMap(l=>l.steps);
    const i=steps.findIndex(s=>s.distance===124&&s.maneuver.modifier==='left');
    expect(require('../../js/turn-effort').assess(steps[i],steps[i+1])).toMatchObject({weave:true,span:2});
    expect(times).toEqual([[972,8,980],[1058,36,1094]]);
    expect(times[1][2]-times[0][2]).toBeLessThanOrEqual(120);
    expect(held).toBe(true);
    expect(check.status).toBe('reversal');
    expect(check.worstSec).toBeLessThan(-10);
    await expect(page.locator('#compare-cards .fastest-card')).toHaveAttribute('aria-pressed','true');
    await page.locator('#compare-cards button[value="'+index+'"]').click();
    await expect(page.locator('#route-compare-title')).toContainText('경로별 눈부심 비교');
    await expect(page.locator('#route-compare-summary')).toContainText('+1분 54초');
    await expect(page.locator('#compare-details')).toContainText('참고용 · 모의 조건에서 역광이 최대');
    await expect(page.locator('#compare-details')).toContainText('강한 역광 예상 9분 → 1분 36초 (−7분 24초)');
    await expect(page.locator('#compare-details')).toContainText('최장 연속 역광 3분 35초 → 1분 4초 (−2분 31초)');
    await expect(page.locator('#glare-total')).toContainText('1분 36초 · −7분 24초');
    await expect(page.locator('#glare-longest')).toContainText('1분 4초');
    await expect(page.locator('#compare-details')).toContainText('반대편 차로로 이동할 수 있는 구간 1곳');
    await page.screenshot({path:test.info().outputPath('chicago-detour-ko.png')});
    const fastest=await page.locator('#route-compare-select option').filter({hasText:'최단시간'}).getAttribute('value');
    await page.locator('#compare-cards button[value="'+fastest+'"]').click();
    await expect(page.locator('#glare-total')).toContainText('9분');
    await expect(page.locator('#glare-longest')).toContainText('3분 35초');
    await page.locator('#glare-longest').click();
    await expect(page.locator('#glare-position')).toContainText('눈부심 가능');
    await page.locator('#route-compare-close').click();
    expect(state.errors).toEqual([]);
});

test('departure shortcut stops analysis when closed and rejects late results from another trip',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#route-summary-box')).toHaveAttribute('aria-busy','false',{timeout:15000});
    await page.locator('#mobile-toggle-panel').click();
    await page.evaluate(()=>{
        const NativeWorker=window.Worker;
        window.pendingDepartures=[];
        window.Worker=class {
            constructor(url,opts) {
                if(!url.endsWith('departure-window.js')) return new NativeWorker(url,opts);
                pendingDepartures.push(this);
            }
            postMessage(input){ this.input=input; }
            terminate(){ this.closed=true; }
        };
    });
    const button=page.locator('#btn-departures');
    await button.click();
    await expect(page.locator('#departure-status')).toContainText('Comparing departure');
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    expect(await page.evaluate(()=>pendingDepartures.every(w=>w.closed))).toBe(true);
    await button.click();
    await page.evaluate(()=>{
        pendingDepartures[0].onmessage({data:{failed:true}});
        const current=pendingDepartures.at(-1);
        current.onmessage({data:{result:DepartureWindow.compare(current.input)}});
    });
    await expect(page.locator('#departure-results')).toBeVisible();
    await expect(page.locator('#departure-status')).toHaveText('');
    await page.keyboard.press('Escape');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expect(state.errors).toEqual([]);
});

test('joint departure planner previews an exact time and road under a combined arrival limit without changing guidance',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.setViewportSize({width:320,height:740});
    await page.locator('#btn-toggle-lang').click();
    await page.evaluate(raws=>{
        const date=new Date('2026-12-21T20:00:00Z');
        const routes=window.planRoutes=raws.map((raw,i)=>{
            const durationSec=Math.round(raw.duration);
            const analyzed=ShadowRouter.analyzeRouteSegments(raw.geometry.coordinates,date,durationSec,raw.legs.flatMap(l=>l.steps));
            return {id:'boston'+i,raw,durationSec,distanceMeters:raw.distance,analysisMode:'heuristic',analyzed};
        });
        window.originalAnalysis=JSON.stringify(routes.map(r=>r.analyzed.segments.map(s=>s.glareRisk)));
        RouteCompareView.show(routes,routes[0],routes[0],true,5);
    },require('../../docs/data/us-route-candidates.json').routes['NE-S']);
    await page.locator('#plan-open').click();
    await page.locator('#plan-limits [value="60"]').click();
    const first=page.locator('.plan-card.recommended');
    await expect(first).toBeVisible({timeout:15000});
    await expect(first.locator('.plan-road')).toContainText('경유');
    await expect(page.locator('#plan-method')).toContainText('49개 조합');
    expect(await page.locator('.map-review-card').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    const picked=await first.locator('.plan-time').innerText();
    const glare=(await first.locator('.plan-glare').innerText()).replace('눈부심 ','');
    await first.click();
    await expect(page.locator('#departure-time')).toContainText(picked.split(' → ')[0]);
    await expect(page.locator('#departure-arrival')).toContainText(picked.split(' → ')[1]);
    await expect(page.locator('#glare-total')).toContainText(glare);
    await expect(page.locator('#departure-benefit')).toContainText('최단시간 대비');
    await expect(page.locator('#route-compare-map')).toBeVisible();
    await page.locator('#plan-open').click();
    await page.locator('#plan-limits [value="5"]').click();
    await expect(page.locator('#plan-method')).toContainText('5개 조합');
    await page.evaluate(()=>RouteCompareView.refresh(planRoutes,planRoutes[0],planRoutes[0],0));
    await expect(page.locator('#plan-status')).toContainText('부족');
    await expect(page.locator('.plan-card')).toHaveCount(0);
    await page.locator('#plan-back').click();
    await page.keyboard.press('Escape');
    expect(await page.evaluate(()=>originalAnalysis===JSON.stringify(planRoutes.map(r=>r.analyzed.segments.map(s=>s.glareRisk))))).toBe(true);
    expect(state.errors).toEqual([]);
});

test('departure planner discards a late route after refresh or close and shares the first result',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.evaluate(raws=>{
        const date=new Date('2026-12-21T15:00:00Z');
        const routes=window.planRoutes=raws.map((raw,i)=>{
            const durationSec=Math.round(raw.duration);
            const analyzed=ShadowRouter.analyzeRouteSegments(raw.geometry.coordinates,date,durationSec,raw.legs.flatMap(l=>l.steps));
            return {id:'chicago'+i,raw,durationSec,distanceMeters:raw.distance,analysisMode:'heuristic',analyzed};
        });
        const RealWorker=window.Worker;
        window.tasks=[];
        window.Worker=class {
            constructor(url,options) {
                if(!url.endsWith('departure-window.js')) return new RealWorker(url,options);
                tasks.push(this);
            }
            postMessage(input){ this.input=input; }
            terminate(){ this.closed=true; }
            finish(){ this.onmessage({data:{result:DepartureWindow.compare(this.input)}}); }
        };
        RouteCompareView.show(routes,routes[0],routes[0],true,5);
        tasks[0].finish();
    },require('../../docs/data/us-route-candidates.json').routes['MW-S']);
    await page.locator('#plan-open').click();
    await expect(page.locator('#plan-status')).toContainText('2 / 3');
    expect(await page.evaluate(()=>tasks.length)).toBe(2);
    await page.evaluate(()=>{
        RouteCompareView.refresh(planRoutes,planRoutes[0],planRoutes[0],2);
        tasks[1].finish();
    });
    await expect(page.locator('#plan-status')).toContainText('2 / 2');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(()=>{tasks[2].finish();return tasks.every(t=>t.closed);})).toBe(true);
    await expect(page.locator('#route-compare-modal')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

test('departure worker screens with saved buildings, then ignores expired, wrong-version and malformed data',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.setViewportSize({width:320,height:740});
    await page.evaluate(async()=>{
        await SceneShadow.storageStats();
        const db=await new Promise((resolve,reject)=>{
            const r=indexedDB.open('solarless-scene-cache',2);
            r.onsuccess=()=>resolve(r.result);
            r.onerror=()=>reject(r.error);
        });
        const date=new Date('2026-12-21T13:30:00Z'),origin={lat:42,lng:-71};
        const sun=SolarPhysics.spaPosition(date,origin.lat,origin.lng),theta=sun.azimuth*Math.PI/180;
        const x=100*Math.sin(theta),y=100*Math.cos(theta);
        const polygon=[[-10,-10],[10,-10],[10,10],[-10,10]].map(([u,v])=>{
            const p=SceneShadow.unprojectPoint(x+u,y+v,origin);
            return [p.lat,p.lng];
        });
        const group={grid:{latOrigin:41.99,lngOrigin:-71.01,cosLat:.74},tileSizeM:5000,
            files:{'0:0':'0_0.json'},identity:'test',errorM:2};
        const tile={key:'0:0',schema:3,tileSizeM:5000,grid:group.grid,terrain:[[42,-71,0]],
            buildings:[{ground:0,heightLower:60,heightUpper:60,minHeightLower:0,minHeightUpper:0,polygon}]};
        const target=SceneShadow.unprojectPoint(3*x,3*y,origin);
        const analyzed=ShadowRouter.analyzeRouteSegments([[-71,42],[target.lng,target.lat]],date,60);
        const r={id:'saved',durationSec:60,distanceMeters:300,analysisMode:'heuristic',analyzed,raw:{},departureTiles:[group]};
        window.originalGlare=analyzed.segments[0].glareRisk;
        window.reopen=async (patch={})=>{
            RouteCompareView.close();
            await new Promise((resolve,reject)=>{
                const tx=db.transaction('tiles','readwrite');
                tx.objectStore('tiles').put({value:JSON.stringify(tile),manifestIdentity:group.identity,
                    expiresAt:Date.now()+60000,...patch},group.identity+':tile:0_0.json');
                tx.oncomplete=resolve;
                tx.onerror=()=>reject(tx.error);
            });
            RouteCompareView.show([r],r,r,true);
            return analyzed.segments[0].glareRisk;
        };
        await window.reopen();
    });
    const shade=page.locator('#glare-screened');
    await expect(shade).toBeVisible();
    await expect(page.locator('#departure-coverage')).toContainText('1 min → 0 s');
    await expect(page.locator('#route-compare-map path[stroke="#0d9488"]')).toHaveCount(1);
    await shade.click();
    await expect(page.locator('#glare-position')).toContainText('Building shade likely');
    expect(await page.locator('.map-review-card').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    for(const patch of [{expiresAt:0},{manifestIdentity:'other'},{value:'{'}]) {
        expect(await page.evaluate(async p=>(await reopen(p))===originalGlare,patch)).toBe(true);
        await expect(page.locator('#departure-results')).toBeVisible();
        await expect(page.locator('#departure-status')).toBeEmpty();
        await expect(page.locator('#glare-total')).toContainText('1 min');
        await expect(shade).toBeHidden();
        await expect(page.locator('#departure-method')).toContainText('No building or terrain shade');
    }
    expect(state.errors).toEqual([]);
});

test('departure window calculates offline, switches time and restores the original route on a narrow phone',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    await page.locator('#btn-toggle-lang').click();
    await page.evaluate(raw=>{
        const analyzed=ShadowRouter.analyzeRouteSegments(raw.geometry.coordinates,new Date('2026-12-21T14:45:00Z'),
            Math.round(raw.duration),raw.legs.flatMap(l=>l.steps));
        const r=window.realTrip={id:'west',durationSec:Math.round(raw.duration),distanceMeters:raw.distance,
            analysisMode:'heuristic',analyzed,raw};
        window.initialRisks=analyzed.segments.map(s=>s.glareRisk);
        RouteCompareView.show([r],r,r);
    },require('../../docs/data/us-route-candidates.json').routes['WE-L'][0]);
    const toggle=page.locator('#departure-toggle'), pick=page.locator('#departure-pick');
    const total=page.locator('#glare-total');
    const original=await total.innerText();
    await toggle.click();
    await expect(pick).toBeVisible({timeout:10000});
    await expect(page.locator('#departure-bars span')).toHaveCount(13);
    await expect(page.locator('#departure-method')).toContainText('맑은 하늘');
    await expect(total).toContainText('2분 52초');
    await page.locator('#departure-suggest').click();
    await expect(pick).toHaveValue('2');
    await expect(total).toContainText('2분 21초');
    await expect(page.locator('#departure-time')).toContainText('오후 2:55');
    await page.screenshot({path:test.info().outputPath('departure-compare.png')});
    await page.setViewportSize({width:320,height:740});
    await page.locator('#departure-limit').selectOption('60');
    await pick.focus();
    await page.keyboard.press('End');
    await expect(page.locator('#departure-time')).toContainText('오후 3:45');
    await expect(total).toContainText('2분 46초');
    await expect(page.locator('#departure-arrival')).toContainText('오후 5:32');
    await page.evaluate(()=>RouteCompareView.refresh([realTrip],realTrip,realTrip));
    await expect(pick).toHaveValue('12');
    await page.locator('#glare-longest').click();
    await expect(page.locator('#glare-position')).toContainText('눈부심 가능');
    expect(await page.locator('.map-review-card').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:test.info().outputPath('departure-320.png')});
    await toggle.click();
    await expect(total).toHaveText(original);
    expect(await page.evaluate(()=>realTrip.analyzed.segments.every((s,i)=>s.glareRisk===initialRisks[i]))).toBe(true);
    await page.keyboard.press('Escape');
    expect(state.errors).toEqual([]);
});

test('public ETA scenarios stay legible on a small phone and do not claim live traffic',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:320,height:740});
    await page.goto('./');
    await page.evaluate(()=>{
        const plan=RoadTiming.plan;
        RoadTiming.plan=(...args)=>{
            const result=plan(...args);
            result.breakdown={...result.breakdown,signals:6,volumeCoverage:.6,priorSec:42,uncertaintySec:130};
            return result;
        };
    });
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#quick-fastest small')).toContainText('–');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-compare-routes').click();
    await expect(page.locator('#compare-cards .route-eta-span').first()).toContainText('Est. range');
    await expect(page.locator('#compare-details')).toContainText('No live traffic');
    for(const size of [{width:320,height:740},{width:740,height:320}]){
        await page.setViewportSize(size);
        await expect.poll(()=>page.locator('.map-review-card').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({path:test.info().outputPath('eta-public-'+size.width+'.png')});
    }
    await page.keyboard.press('Escape');
    expect(state.errors).toEqual([]);
});

test('refinement visual comparison groups identical geometry and closes without changing selection',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-compare-routes').click();await expect(page.locator('#route-compare-modal')).toBeVisible();await expect(page.locator('#route-compare-summary')).toContainText('Time vs baseline');
    await page.setViewportSize({width:320,height:740});const size=await page.locator('.map-review-card').evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth}));expect(size.scroll).toBeLessThanOrEqual(size.client+1);
    await page.screenshot({path:test.info().outputPath('route-differences-320.png')});await page.keyboard.press('Escape');await expect(page.locator('#route-compare-modal')).toHaveCount(0);
    await page.locator('#btn-compare-routes').click();await page.evaluate(()=>window.dispatchEvent(new PopStateEvent('popstate')));await expect(page.locator('#route-compare-modal')).toHaveCount(0);await expect(page.locator('#btn-compare-routes')).toBeFocused();expect(state.errors).toEqual([]);
});

test('cold compass changes in 3D rebuild the 2D canvas and separate the sign from the road',async({page})=>{
    test.setTimeout(60000);
    await page.setViewportSize({width:390,height:844});
    const state=await fixtures(page,{pitched:true,nearTurns:true,coldHeading:true});
    await captureDrivingMap(page);await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await expect.poll(()=>page.evaluate(()=>{testGps.emit({speed:0,heading:null});return journeyTestApi.state().snapped;})).toBe(true);
    await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await expect(page.locator('#btn-toggle-compass')).not.toHaveClass(/heading-up/);
    await page.evaluate(()=>testGps.emit({heading:20,speed:7,latitude:42.36007,longitude:-71.06997}));
    await expect(page.locator('#btn-toggle-compass')).toHaveClass(/heading-up/);
    await page.evaluate(()=>testGps.emit({heading:20,speed:0,latitude:42.36015,longitude:-71.06995}));
    await page.evaluate(()=>document.getElementById('btn-driving-view').click());
    await expect.poll(()=>page.evaluate(()=>{
        const l=Object.values(drivingRoadLayers.primary).find(l=>l._map&&l._glMap);
        if(!l?._glMap.loaded())return Infinity;
        const b=l._glMap.getCanvas().getBoundingClientRect(),c=document.querySelector('#map-perspective-wrapper').getBoundingClientRect();
        return Math.max(Math.abs(l._container.offsetWidth-l.getSize().x),Math.abs(l._container.offsetHeight-l.getSize().y),
            Math.abs(b.x+b.width/2-c.x-c.width/2),Math.abs(b.y+b.height/2-c.y-c.height/2));
    }),{timeout:12000}).toBeLessThan(2);
    await expect(page.locator('#banner-sign')).toHaveText('MA 9');
    await expect(page.locator('#banner-road')).toHaveText('Boylston Street');
    expect(state.errors).toEqual([]);
});

for(const input of ['button','voice'])test('live alternative compares the remaining leg, overlays both renderers and commits only on Switch via '+input,async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{pitched:true});await captureDrivingMap(page);await captureJourneyControls(page);
    await page.route('**/js/live-alternatives.js',async route=>{
        const response=await route.fetch();
        await route.fulfill({response,body:await response.text()+'\nconst realCreate=LiveAlternatives.create;LiveAlternatives.create=api=>realCreate({...api,now:()=>Date.now()+(window.probeTime||0)});'});
    });
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{
        const original=journeyTestApi.state().route;
        const coords=structuredClone(original.raw.geometry.coordinates);
        for(let i=12;i<40;i++)coords[i][0]-=.003*Math.sin(Math.PI*(i-12)/28);
        const alternative={durationSec:240,analyzed:{coordinates:coords}},now=Date.now();
        const records=[[original,300,390],[alternative,240,216]].flatMap(([route,base,actual])=>
            Array.from({length:5},(_,i)=>({key:EtaLearning.routeKey(route),slot:EtaLearning.slot(now),
                at:now-(i+1)*7*86400000,base,actual})));
        localStorage.setItem(EtaLearning.KEY,JSON.stringify({enabled:true,records}));
    });
    await page.reload();await page.evaluate(()=>FieldJournal.setEnabled(true));
    await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await waitForClosureGuidance(page);
    const report=await page.evaluate(async()=>{
        const api=journeyTestApi,ctrl=journeyTestController.alternatives;
        const get=api.state,driving=api.driving,original=get().route;
        const raw=structuredClone(original.raw);
        const coords=raw.geometry.coordinates;
        for(let i=12;i<40;i++)coords[i][0]-=.003*Math.sin(Math.PI*(i-12)/28);
        raw.duration=240;
        raw.legs[0].steps.forEach((step,i)=>{step.geometry.coordinates=i?coords.slice(10):coords.slice(0,11);step.duration*=.8;});
        window.advisories=0;window.commits=0;
        const commit=api.commit;
        api.commit=(...args)=>{commits++;return commit(...args);};
        TTSVoice.speak=()=>{advisories++;};
        api.state=()=>({...get(),fixAt:Date.now()+(window.probeTime||0)});
        api.driving=()=>({...driving(),turn:800});
        await ctrl.tick();
        window.probeTime=301000;
        const fetch=ShadowRouter.fetchAndAnalyzeRoutes;
        ShadowRouter.fetchAndAnalyzeRoutes=(a,b,c,d,options)=>fetch(a,b,c,d,{...options,candidates:[raw]});
        await ctrl.tick();
        ShadowRouter.fetchAndAnalyzeRoutes=fetch;
        return {advisories,commits,unchanged:original===get().route,live:get().live};
    });
    expect(report).toEqual({advisories:1,commits:0,unchanged:true,live:true});
    await expect(page.locator('#live-alternative')).toBeVisible();
    await expect(page.locator('#alternative-gain')).toContainText('faster');
    await expect(page.locator('#alternative-context')).toContainText('Personal ETA');
    await expect(page.locator('#alternative-path')).toHaveAttribute('d',/^M.*L/);
    await expect.poll(()=>page.evaluate(async()=>(await drivingTestMap.getSource('driving-alternative')?.getData())?.geometry?.type)).toBe('MultiLineString');
    expect(await page.evaluate(()=>drivingTestMap.getPaintProperty('driving-alternative','line-color'))).toBe('#87daff');
    await expect(page.locator('#alternative-bubble')).toBeVisible();
    await expect(page.locator('#alternative-bubble b')).toContainText('faster');
    await expect.poll(()=>page.evaluate(()=>document.querySelector('.driving-vehicle').getBoundingClientRect().bottom<=document.getElementById('live-alternative').getBoundingClientRect().top)).toBe(true);
    await page.evaluate(()=>drivingTestController.zoom(-2));
    await expect.poll(()=>page.evaluate(()=>{
        const bubble=document.getElementById('alternative-bubble');
        if(!bubble.classList.contains('on-route')||bubble.hidden)return false;
        const b=bubble.getBoundingClientRect();
        return Array.from(document.querySelectorAll('.driving-road-label:not([hidden]),.driving-vehicle,.driving-end')).every(el=>{
            const r=el.getBoundingClientRect();
            return b.right<=r.left||b.left>=r.right||b.bottom<=r.top||b.top>=r.bottom;
        });
    })).toBe(true);
    await page.screenshot({path:test.info().outputPath('alternative-3d.png')});
    await page.evaluate(()=>document.getElementById('btn-driving-view').click());
    await expect(page.locator('#driving-map')).not.toHaveClass(/ready/);
    await expect(page.locator('.live-alternative-line')).toHaveCount(1);
    await expect(page.locator('#live-alternative')).toBeVisible();
    await page.screenshot({path:test.info().outputPath('alternative-2d.png')});
    if(input==='voice'){
        await page.locator('#btn-toggle-lang').click();
        await expect(page.locator('#alternative-switch')).toHaveText('변경');
        await expect(page.locator('#alternative-keep')).toHaveText('유지');
        await expect(page.locator('#alternative-bubble b')).toContainText('단축');
        await expect(page.locator('#alternative-context')).toContainText('내 기록');
        await page.evaluate(()=>{window.Capacitor={Plugins:{VoiceInput:{recognize:async options=>{
            window.speechOptions=options;return {text:'변경해 줘.'};
        }}}};});
        await page.locator('#drive-mic').click();
        expect(await page.evaluate(()=>speechOptions)).toMatchObject({language:'ko-KR',command:true});
    }else await page.locator('#alternative-switch').click();
    await expect(page.locator('#live-alternative')).toBeHidden();
    await expect.poll(()=>page.evaluate(()=>[commits,journeyTestApi.state().route.durationSec])).toEqual([1,240]);
    const trace=await page.evaluate(async()=>{
        const id=FieldJournal.status().started;
        FieldJournal.finish('test');
        return (await FieldJournal.load(id)).trip.guidance;
    });
    expect(trace.errors).toBe(0);
    const decision=trace.events.find(e=>e.stage==='live-offer');
    expect(decision.rows.find(r=>r.chosen).reason).toBe('time');
    expect(trace.events.some(e=>e.kind==='map'&&e.path&&e.engine==='3d')).toBe(true);
    expect(trace.events.some(e=>e.kind==='map'&&e.alternate===decision.suggested&&e.engine==='2d')).toBe(true);
    expect(trace.events.find(e=>e.kind==='offer-accepted')).toMatchObject({path:decision.suggested,method:input});
    expect(trace.events.find(e=>e.kind==='offer-decision')?.decision).toBe('accepted');
    expect(trace.events.find(e=>e.kind==='offer-outcome')).toMatchObject({actualSec:null,reason:'test'});
    expect(trace.events.some(e=>e.kind==='reroute-ready'&&e.path===decision.suggested)).toBe(true);
    await expect(page.locator('#eta-learning-badge')).toContainText(input==='voice'?'5회':'5 trips');
    expect(state.errors).toEqual([]);
});

test('instant place suggestions handle a typo before network, keep keyboard choice and require destination review',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});
    await page.addInitScript(()=>localStorage.setItem('solaris_dest_history',JSON.stringify([{
        name:'Mass General Brigham, 399 Revolution Drive, Somerville, MA',coords:{lat:42.39153,lng:-71.07888}
    }])));
    let calls=0,submitted=0;
    await page.route('https://photon.komoot.io/**',r=>{
        calls++;
        return r.fulfill({json:{features:[{geometry:{coordinates:[-71.06,42.36]},
            properties:{name:'Mass General Brighma',street:'Another Street',city:'Somerville'}}]}});
    });
    await page.route('https://nominatim.openstreetmap.org/search?**',r=>{submitted++;return r.fulfill({json:[]});});
    await page.setViewportSize({width:320,height:680});
    await page.goto('./');
    const input=page.locator('#destination-input'),list=page.locator('#destination-results');
    await input.focus();
    await expect(list.getByRole('option').first()).toContainText('Recent');
    const local=await input.evaluate(el=>{
        el.value='Mass general Brighma somerville';
        el.dispatchEvent(new Event('input',{bubbles:true}));
        const text=document.querySelector('#destination-results').textContent;
        el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
        return text;
    });
    expect(local).toContain('Similar spelling');
    await expect.poll(()=>calls).toBe(1);
    await expect(list).toHaveAttribute('aria-busy','false');
    const chosen=list.locator('[aria-selected=true]');
    await expect(chosen).toContainText('399 Revolution Drive');
    expect(submitted).toBe(0);
    const rect=await chosen.boundingBox(), field=await input.boundingBox();
    expect(rect.y).toBeGreaterThanOrEqual(field.y+field.height-2);
    expect(rect.x+rect.width).toBeLessThanOrEqual(320);
    await input.press('Enter');
    await expect(page.locator('#destination-review-address')).toContainText('399 Revolution Drive');
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('place suggestions wait for IME, ignore stale replies and close on Escape in landscape',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});
    const calls=[];
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route('https://photon.komoot.io/**',async r=>{
        const name=new URL(r.request().url()).searchParams.get('q');
        calls.push(name);
        if(name==='서울시청')await gate;
        await r.fulfill({json:{features:[{geometry:{coordinates:[127,37.56]},properties:{name,city:'서울'}}]}});
    });
    await page.setViewportSize({width:740,height:360});
    await page.goto('./');
    await page.evaluate(()=>document.body.classList.add('night-ui'));
    const input=page.locator('#destination-input'),list=page.locator('#destination-results');
    await input.focus();
    await input.dispatchEvent('compositionstart');
    await input.fill('서울시청');
    await page.waitForTimeout(400);
    expect(calls).toEqual([]);
    await input.dispatchEvent('compositionend');
    await expect.poll(()=>calls.length).toBe(1);
    await input.fill('남산공원');
    await expect(list.getByRole('option')).toContainText('남산공원');
    release();
    await page.waitForTimeout(100);
    await expect(list).not.toContainText('서울시청');
    await expect(list.getByRole('option')).toBeInViewport();
    await input.press('Escape');
    await expect(list).not.toBeVisible();
    await expect(input).toHaveAttribute('aria-expanded','false');
    expect(calls).toEqual(['서울시청','남산공원']);
    expect(state.errors).toEqual([]);
});

test('search-only area is opt-in, usable offline after restart, and independent of the road pack',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    let sent=0;
    await page.route('https://overpass.private.coffee/api/interpreter',route=>{
        sent++;
        const query=new URLSearchParams(route.request().postData()).get('data');
        expect(query).toContain('out center;');
        expect(query).not.toContain('way[highway]');
        const box=query.match(/\(([-\d.,]+)\)/)[1].split(',').map(Number);
        return route.fulfill({json:{elements:[{type:'way',id:88,center:{lat:(box[0]+box[2])/2,lon:(box[1]+box[3])/2},
            tags:{name:'Lantern Bakery','addr:housenumber':'36','addr:street':'Lake Road','addr:city':'Salem'}}]}});
    });
    await page.goto('./');
    await page.locator('#mobile-toggle-panel').click();
    expect(sent).toBe(0);
    await page.locator('#save-places').click();
    await expect(page.locator('#place-status')).toContainText('places · 1');
    await page.locator('#btn-road-pack-clear').click();
    await page.reload();
    await page.evaluate(async()=>{await RoadPack.init();Object.defineProperty(navigator,'onLine',{value:false,configurable:true});});
    expect(await page.evaluate(()=>!!RoadPack.graph)).toBe(false);
    await page.locator('#destination-input').fill('Lantern Bakrey Salem');
    await expect(page.locator('#destination-results [role=option]')).toContainText('36 Lake Road');
    await page.locator('#destination-input').press('Escape');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#delete-places').click();
    await expect(page.locator('#place-status')).toContainText('places · 0');
    expect(sent).toBe(1);
    expect(state.errors).toEqual([]);
});

test('submitted results are instantly reusable after reload and disabling the cache removes them',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    const input=page.locator('#destination-input');
    await input.fill('Alpha');
    await input.press('Enter');
    await expect.poll(()=>page.evaluate(()=>PlaceLibrary.stats().cached)).toBeGreaterThan(0);
    await page.reload();
    await input.fill('Alph');
    await expect(page.locator('#destination-results [role=option]').first()).toContainText('Saved result');
    await input.press('Escape');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#remember-places').uncheck();
    await page.reload();
    expect(await page.evaluate(()=>[PlaceLibrary.enabled(),PlaceLibrary.stats().cached,Geocoder.instantPlaces('Alph').length])).toEqual([false,0,0]);
    expect(state.errors).toEqual([]);
});

test('heading-up follows below center in both renderers and north-up restores the midpoint',async({page})=>{
    const state=await startTilted(page);
    const compass=page.locator('#btn-toggle-compass');
    for(const mode of ['3D','2D']){
        const sel=mode==='3D'?'.driving-vehicle':'.vehicle-marker-core';
        if(mode==='2D'){
            await page.locator('#btn-driving-view').evaluate(b=>b.click());
            await expect(page.locator('#driving-map')).not.toHaveClass(/ready/);
        }
        await expectFollowVehicle(page,sel);
        await compass.evaluate(b=>b.click());
        await expect.poll(()=>page.evaluate(sel=>{
            const car=document.querySelector(sel).getBoundingClientRect();
            const map=document.querySelector('#map-perspective-wrapper').getBoundingClientRect();
            return Math.hypot(car.left+car.width/2-map.left-map.width/2,car.top+car.height/2-map.top-map.height/2);
        },sel)).toBeLessThan(3);
        await compass.evaluate(b=>b.click());
        await expectFollowVehicle(page,sel);
    }
    expect(state.errors).toEqual([]);
});

test('loaded map names survive a provider outage without silent replacement or invented addresses',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    let downloads=0;
    await page.route('https://overpass.private.coffee/api/interpreter',route=>{
        downloads++;
        return route.fulfill({contentType:'text/html',body:'<html>Service temporarily unavailable</html>'});
    });
    await page.goto('./');
    const saved=await page.evaluate(async()=>{
        const features=()=>[{properties:{name:'Harbor Library'},geometry:{type:'Point',coordinates:[-71.07,42.36]}}];
        await RoadPack.savePlaces({lat:42.36,lng:-71.07},1,features);
        const stats=PlaceLibrary.stats();
        const local=await RoadPack.savePlaces({lat:42.36,lng:-71.07},'loaded',features);
        return {stats,local};
    });
    expect(saved.stats.partial).toBe(true);
    expect(saved.local).toBe(1);
    expect(downloads).toBe(1);
    await page.reload();
    await page.evaluate(async()=>{await RoadPack.init();Object.defineProperty(navigator,'onLine',{value:false,configurable:true});});
    await page.locator('#destination-input').fill('Harbor Libray Boston');
    await expect(page.locator('#destination-results [role=option]')).toContainText('verify address');
    await page.locator('#destination-input').fill('123 Harbor Road');
    await expect(page.locator('#destination-results [role=option]')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});

for(const language of ['en','ko'])test('itinerary editor 360 '+language+' saves, pins, reorders and restores',async({page},testInfo)=>{
    const state=await fixtures(page,{brokenMap:true,everydaySettings:true});
    await page.setViewportSize({width:360,height:640});
    await page.goto('./');
    if(language==='ko')await page.locator('#btn-toggle-lang').click();
    await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    // The route can be ready before the review sheet's fade has completed.
    // Exercise both the middle and the right edge, where the tool rail used to overlap.
    const change=page.locator('#btn-top-bar-change');
    await change.click({trial:true});
    const bounds=await change.boundingBox();
    await change.click({trial:true,position:{x:bounds.width-8,y:bounds.height/2}});
    await page.screenshot({path:testInfo.outputPath(language+'-route.png')});
    await page.locator('#quick-trip').click();await selectDestination(page,'Bravo');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#trip-pill').click();
    await page.locator('#btn-add-stop').click();await selectDestination(page,'Charlie');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();await page.locator('#trip-pill').click();
    const rows=page.locator('#trip-order-list .trip-order-row');
    await expect(rows).toHaveCount(3);
    await rows.first().locator('select').selectOption('15');
    await rows.first().getByText('↓').click();
    await expect(rows.first()).toContainText('Bravo');await expect(rows.last()).toContainText('Alpha');
    await expect(rows.nth(1).locator('select')).toHaveValue('15');
    await page.locator('#trip-save').click();
    await page.locator('#trip-order-list').evaluate(e=>e.scrollIntoView({block:'center'}));
    await page.waitForTimeout(350);await page.screenshot({path:testInfo.outputPath(language+'-editor.png')});
    expect(await rows.evaluateAll(rs=>rs.every(r=>r.getBoundingClientRect().right<=innerWidth))).toBe(true);
    await rows.first().getByText('×').click();await expect(rows).toHaveCount(2);
    await page.locator('#btn-clear-stops').click();
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    expect(await page.evaluate(()=>TripTools.get())).toBeNull();
    await page.reload();await page.locator('#search-trip').click();
    await expect(page.locator('#bar-dest-text')).toContainText('Bravo');
    expect((await page.evaluate(()=>TripTools.get())).pending.at(-1).name).toContain('Alpha');
    expect(state.errors).toEqual([]);
});
for(const rollback of [false,true])test(rollback?'failed live stop restores previous directions and keeps one GPS watch':'live stop stays pending until Insert, cancel keeps route, then confirmed stop retains final',async({page},testInfo)=>{
    test.setTimeout(50000);
    const state=await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:360,height:640});
    await page.route('https://router.project-osrm.org/**',async r=>{
        const u=new URL(r.request().url());if(u.searchParams.get('alternatives')!=='false')return r.fallback();
        const coordinates=decodeURIComponent(u.pathname.split('/').at(-1)).split(';').map(p=>p.split(',').map(Number));
        const legs=coordinates.slice(1).map(()=>({steps:[]}));
        return r.fulfill({json:{code:'Ok',waypoints:coordinates.map(location=>({location,distance:0})),routes:[{duration:120*legs.length,distance:1000*legs.length,geometry:{coordinates},legs}]}});
    });
    await page.goto('./');await selectDestination(page,'Alpha');await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();await establishReliableGuidance(page);
    await page.screenshot({path:testInfo.outputPath('en-live.png')});
    await page.evaluate(()=>{
        window.Capacitor={Plugins:{VoiceInput:{recognize:async o=>({text:o.command?(TTSVoice.isMuted()?'unmute':'음소거'):''})}}};
    });
    const muted=await page.evaluate(()=>TTSVoice.isMuted());
    for(const expected of [!muted,muted]){
        await page.locator('#drive-mic').click();
        await expect.poll(()=>page.evaluate(()=>TTSVoice.isMuted())).toBe(expected);
    }
    let failures=0;
    for(const action of rollback?['insert']:['keep','insert']){
        await page.locator('#mobile-toggle-panel').click();await page.locator('#btn-add-stop').click();
        await page.locator('#destination-input').fill('Bravo');await page.locator('#destination-results [role=option]').first().click();
        await page.locator('#btn-review-confirm').click();await page.evaluate(()=>testGps.emit({speed:0}));
        await expect(page.locator('#stop-insert')).toBeEnabled({timeout:9000});
        expect(await page.evaluate(()=>TripTools.get())).toBeNull();
        await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
        await page.screenshot({path:testInfo.outputPath('en-detour.png')});
        if(rollback)await page.route('https://router.project-osrm.org/**',r=>{
            failures++;return r.fulfill({status:503,json:{code:'ServerError'}});
        });
        await page.locator('#stop-'+action).click();
    }
    if(rollback){
        await expect.poll(()=>failures).toBeGreaterThan(0);
        await expect(page.locator('#bar-dest-text')).toContainText('Alpha',{timeout:16000});
        await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
        expect(await page.evaluate(()=>TripTools.get())).toBeNull();
        expect(await page.evaluate(()=>testGps.watchers())).toBe(1);
        expect(state.errors).toEqual([]);
        return;
    }
    await expect.poll(()=>page.evaluate(()=>TripTools.get()?.pending[0].name),{timeout:8000}).toContain('Alpha');
    await expect(page.locator('#bar-dest-text')).toContainText('Bravo');
    expect(state.errors).toEqual([]);
});

test('regional canopy queries require separate consent and list source credits on a narrow screen',async({page})=>{
    await page.setViewportSize({width:320,height:700});
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    const opt=page.locator('#profile-city-canopy');
    await expect(opt).not.toBeChecked();
    expect(await page.evaluate(()=>CityCanopy.enabled())).toBe(false);
    await opt.evaluate(b=>b.click());
    await page.reload();
    await expect(opt).toBeChecked();
    expect(await page.evaluate(()=>DriverProfile.get().on)).toBe(false);
    await page.locator('#btn-toggle-lang').evaluate(el=>el.click());
    await expect(page.locator('#glare-profile')).toContainText('330');
    await opt.evaluate(b=>b.click());
    await page.reload();
    expect(await page.evaluate(()=>CityCanopy.enabled())).toBe(false);
    await validationPanel(page);
    const credits=page.locator('#shade-credits');
    await credits.locator('..').locator('summary').click();
    await expect(credits).toBeVisible();
    await expect(credits).toContainText('swisstopo');
    await expect(credits).toContainText('Open Government Licence');
    expect(await credits.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1)).toBe(true);
    expect(state.errors).toEqual([]);
});

test('glare profile requires opt-in and persists locally until reset',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.goto('./');
    expect(await page.evaluate(()=>DriverProfile.get().on)).toBe(false);
    await page.evaluate(()=>{
        document.getElementById('profile-enable').click();
        const v=document.getElementById('profile-vehicle');v.value='suv';v.dispatchEvent(new Event('change'));
        const seat=document.getElementById('profile-seat');seat.value='right';seat.dispatchEvent(new Event('change'));
    });
    await page.reload();
    expect(await page.evaluate(()=>DriverProfile.get())).toMatchObject({on:true,vehicle:'suv',eye:1.55,seat:'right'});
    expect(await page.locator('#profile-seat').inputValue()).toBe('right');
    await page.locator('#glare-profile button').last().evaluate(b=>b.click());
    await expect(page.locator('#profile-seat')).toBeDisabled();
    expect(await page.locator('#profile-seat').inputValue()).toBe('unknown');
    expect(await page.evaluate(()=>DriverProfile.get())).toMatchObject({on:false,eye:1.5});
    expect(state.errors).toEqual([]);
});

test('previous parking only appears for the correct destination and requires review',async({page})=>{
 const state=await fixtures(page,{brokenMap:true});
 await page.goto('./');
 await page.evaluate(()=>ParkingMemory.save(localStorage,{lat:42.3703,lng:-71.0651,timestamp:Date.now(),accuracy:10,speed:0,stationaryConfirmed:true},{lat:42.37,lng:-71.065},'Alpha'));
 await page.locator('#destination-input').fill('Alpha');
 await page.locator('#destination-results [role=option]').first().click();
 await page.locator('#use-previous-parking').click();
 await expect(page.locator('#destination-entrance-confirmed')).not.toBeChecked();
 await page.reload();
 await page.locator('#destination-input').fill('Bravo');
 await page.locator('#destination-results [role=option]').first().click();
 await expect(page.locator('#destination-review-modal')).toBeVisible();
 await expect(page.locator('#use-previous-parking')).toHaveCount(0);
 expect(state.errors).toEqual([]);
});

async function departFromPreview(page, offset=0) {
    await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
    await page.evaluate(offset=>{
        const now = Date.now();
        testGps.emit({accuracy:140},now-3550);
        for (const [i,meters] of [0,16,32].entries()) {
            testGps.emit({accuracy:5,heading:0,speed:9,latitude:42.36+(offset+meters)/111195},now-3400+i*1700);
        }
    },offset);
}
async function openDeparturePreview(page) {
    await fixtures(page,{brokenMap:true});
    await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
}
test('departure countdown starts selected guidance exactly once with fresh vehicle motion',async({page})=>{
    await openDeparturePreview(page);
    await departFromPreview(page,500);
    await expect(page.locator('#departure-countdown')).toBeHidden();
    await departFromPreview(page);
    await expect(page.locator('#departure-countdown')).toBeVisible();
    await expect(page.locator('#departure-place')).toContainText('Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeHidden();
    const watching=setInterval(()=>page.evaluate(()=>testGps.emit({latitude:testGps.snapshot().coords.latitude+.00007})).catch(()=>{}),1000);
    try { await expect(page.locator('body')).toHaveClass(/live-driving/,{timeout:8500}); }
    finally {clearInterval(watching);}
    expect(await page.evaluate(()=>{const s=journeyTestApi.state();return [s.free,!!s.end,testGps.watchers()];})).toEqual([false,true,1]);
});
test('canceling auto-start leaves the chosen preview and its manual start available',async({page})=>{
    await openDeparturePreview(page);await departFromPreview(page);
    await expect(page.locator('#departure-countdown')).toBeVisible();
    await page.locator('#departure-cancel').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{for(let i=0;i<4;i++)testGps.emit({latitude:42.3604+i*.0001});});
    await expect(page.locator('#departure-countdown')).toBeHidden();
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('body')).toHaveClass(/live-driving/);
});
test('departure countdown abandons stale fixes and stays idle after the preview is panned',async({page})=>{
    await openDeparturePreview(page);await departFromPreview(page);
    await expect(page.locator('#departure-countdown')).toBeVisible();
    await expect(page.locator('#departure-countdown')).toBeHidden({timeout:7000});
    await expect(page.locator('body')).not.toHaveClass(/live-driving/);
    await departFromPreview(page);await expect(page.locator('#departure-countdown')).toBeVisible();
    const map=page.locator('#map');const box=await map.boundingBox();
    await page.mouse.move(box.x+box.width*.4,box.y+box.height*.45);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.45,{steps:6});await page.mouse.up();
    await expect(page.locator('#departure-countdown')).toBeHidden();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
});

test('searching for a place does not arm route guidance; motion without a destination starts free drive',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.goto('./');
    await page.locator('#destination-input').fill('Alpha');
    await expect(page.locator('#destination-results [role="option"]').first()).toBeVisible();
    await expect(page.locator('#departure-countdown')).toBeHidden();
    expect(await page.evaluate(()=>journeyTestApi.state().end)).toBeFalsy();
    await page.locator('#search-return').click();
    await page.locator('#destination-input').evaluate(el=>el.blur());
    await page.locator('#search-grip').focus();await page.keyboard.press('Enter');
    await expect(page.locator('#browse-search')).toBeFocused();
    // The search-editing grace period protects someone who is still using the keyboard.
    await expect.poll(()=>page.evaluate(()=>testGps.watchers())).toBe(1);
    await page.waitForTimeout(8100);
    await departFromPreview(page);
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    expect(state.routes.length).toBe(0);
});
test('both departure modes remain automatic after upgrading a phone with both settings off',async({page})=>{
    await fixtures(page,{brokenMap:true});await captureJourneyControls(page);
    await page.addInitScript(()=>{
        localStorage.setItem('solarless_auto_free_drive_enabled','false');
        localStorage.setItem('solarless_auto_route','false');
    });
    await page.goto('./');await page.locator('#mobile-toggle-panel').click();
    await expect(page.locator('#toggle-auto-route,#toggle-auto-free-drive')).toHaveCount(0);
    await page.locator('#mobile-toggle-panel').click();
    await departFromPreview(page);
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    await page.reload();await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await departFromPreview(page);
    await expect(page.locator('#departure-countdown')).toBeVisible();
    await page.locator('#departure-cancel').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
});

test('compact departure row keeps manual start within reach and supports reduced motion',async({page})=>{
    await page.setViewportSize({width:320,height:740});
    await page.emulateMedia({reducedMotion:'reduce'});
    await openDeparturePreview(page);
    const card=page.locator('#route-summary-box'),manual=page.locator('#btn-map-start-nav');
    const before=await card.boundingBox(), startBox=await manual.boundingBox();
    await departFromPreview(page);
    const row=page.locator('#departure-countdown');await expect(row).toBeVisible();
    await expect(row.locator('progress')).toBeHidden();
    const box=await row.boundingBox();
    const after=await card.boundingBox();
    expect(Math.abs((box.y-after.y)-(startBox.y-before.y))).toBeLessThanOrEqual(3);
    expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(321);
    expect(Math.abs(after.height-before.height)).toBeLessThanOrEqual(3);
    for(const id of ['departure-cancel','departure-now']){
        const target=await page.locator('#'+id).boundingBox();expect(target.height).toBeGreaterThanOrEqual(48);
    }
    await row.screenshot({path:test.info().outputPath('departure-320.png')});
    await page.locator('#departure-now').click();
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    await expect(manual).toBeVisible();
    expect(await page.evaluate(()=>testGps.watchers())).toBe(1);
});

test('the centered sheet handle has no visible label or box in either language or orientation',async({page})=>{
    await fixtures(page,{brokenMap:true});await page.goto('./');
    const grip=page.locator('#search-grip');
    for(const [width,height] of [[320,740],[412,915],[844,390],[1080,840]]) {
        await page.setViewportSize({width,height});
        await expect(grip).toBeVisible();
        const size=await grip.evaluate(el=>{
            const rect=el.getBoundingClientRect(),sheet=el.parentElement.getBoundingClientRect();
            const style=getComputedStyle(el),bar=getComputedStyle(el,'::before');
            return {centering:Math.abs((rect.left+rect.right-sheet.left-sheet.right)/2),bg:style.backgroundColor,
                border:style.borderTopWidth,shadow:style.boxShadow,bar:[bar.width,bar.height],target:[rect.width,rect.height]};
        });
        expect(size.centering).toBeLessThanOrEqual(1);expect(size.bg).toBe('rgba(0, 0, 0, 0)');
        expect(size.border).toBe('0px');expect(size.shadow).toBe('none');
        expect(size.bar).toEqual(['36px','4px']);expect(size.target).toEqual([72,44]);await expect(grip).toHaveText('');
    }
    await expect(grip).toHaveAccessibleName('Browse map');
    await page.locator('#btn-toggle-lang').evaluate(el=>el.click());
    await expect(grip).toHaveAccessibleName('지도 둘러보기');
    await expect(grip).toHaveText('');
    await grip.focus();await page.keyboard.press('Space');
    await expect(page.locator('#browse-search')).toBeFocused();
});

test('driving notices and credit disclosure leave the HUD and camera clearance in place',async({page})=>{
    await fixtures(page);await captureJourneyControls(page);await page.goto('./');await selectDestination(page,'Alpha');
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    await establishMapFix(page);
    await expect(page.locator('#map-credit-toggle')).toHaveCount(0);
    await expect(page.locator('#map-attribution')).toBeHidden();
    await page.evaluate(()=>document.getElementById('btn-route-legend').click());
    await expect(page.locator('#legend-map-sources')).toBeVisible();
    await expect(page.locator('#legend-map-sources')).toContainText('OpenStreetMap');
    await page.locator('#btn-close-route-legend').click();
    await expect(page.locator('#map-credit-required')).toBeHidden();
    // A slow software renderer can spend the entire fix TTL in the legend.
    // The stale-GPS state intentionally suppresses glare notifications.
    await establishMapFix(page);
    await expect(page.locator('body')).not.toHaveClass(/position-uncertain/);
    const geometry=()=>page.evaluate(()=>Object.fromEntries(['mobile-turn-banner','map-bottom-overlay-stack','route-summary-box','btn-map-start-nav'].map(id=>{
        const r=document.getElementById(id).getBoundingClientRect();return [id,[r.x,r.y,r.width,r.height].map(Math.round)];
    })));
    const before=await geometry();
    await page.evaluate(()=>{journeyTestApi.notice('Solar estimates are older than five minutes.');JourneyUI.requestState('ready');NaviUI.warning(.8,{},false);});
    await expect(page.locator('#api-status-banner')).toBeVisible();
    await expect(page.locator('#journey-request-status')).toBeVisible();
    await expect(page.locator('#sun-warning')).toBeVisible();expect(await geometry()).toEqual(before);
    await page.evaluate(()=>{JourneyUI.requestState(null);NaviUI.warning(0,{},false);});
    await expect(page.locator('#api-status-banner')).toBeHidden({timeout:6000});
    expect(await geometry()).toEqual(before);
});

test('narrow fork shows the selected arm even if there is no space for the diagram',async({page})=>{
    await page.setViewportSize({width:412,height:915});
    const state=await fixtures(page,{brokenMap:true,junctionExample:true});
    await page.clock.setFixedTime(new Date('2026-12-11T17:15:00Z'));
    await page.route('**/route/v1/driving/**',async r=>{
        const [start,end]=decodeURIComponent(new URL(r.request().url()).pathname).split('/').pop().split(';').map(p=>p.split(',').map(Number));
        const at=(x,y)=>[start[0]+x/(111195*Math.cos(start[1]*Math.PI/180)),start[1]+y/111195];
        const j=at(0,75),mid=at(68,400);
        const step=(type,name,poly,dist,details)=>({name,distance:dist,duration:dist/10,mode:'driving',geometry:{type:'LineString',coordinates:poly},maneuver:{type,location:poly[0],...details},intersections:[]});
        const steps=[step('depart','Park Road',[start,j],75,{bearing_after:0}),step('fork','Main Street',[j,mid,end],900,{modifier:'slight right',bearing_before:0,bearing_after:12}),step('arrive','Main Street',[end,end],0,{})];
        steps[1].intersections=[{location:j,bearings:[0,12,180],entry:[true,true,false],in:2,out:1}];
        await r.fulfill({json:{code:'Ok',waypoints:[{location:start},{location:end}],routes:[{distance:975,duration:97.5,geometry:{type:'LineString',coordinates:[start,j,mid,end]},legs:[{steps,distance:975,duration:97.5}]}]}});
    });
    await page.goto('./');await selectDestination(page,'Alpha');await page.locator('#btn-map-start-nav').click();
    await page.clock.setSystemTime(new Date('2026-12-11T17:15:02Z'));
    await page.evaluate(()=>testGps.emit({heading:0,speed:10}));
    const card=page.locator('#junction-schematic'),banner=page.locator('#mobile-turn-banner');
    await expect(banner).toContainText('Main Street');
    await expect(banner).toHaveAttribute('data-junction-phase','prepare');
    await expect(card).toBeVisible();
    await expect(card.locator('.simple-fork')).toBeVisible();
    await expect(page.locator('#banner-turn-icon .fork-right')).toBeVisible();
    await expect(page.locator('#pip-mini-icon .fork-right')).toHaveCount(1);
    await page.setViewportSize({width:320,height:740});
    await expect(card).toBeHidden();
    await expect(page.locator('#banner-turn-icon .fork-right')).toBeVisible();
    expect(state.errors).toEqual([]);
});

async function validationPanel(page) {
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-update').click();
    await page.locator('#btn-about-app').click();
    await expect(page.locator('#about-app-version')).toBeVisible();
}
async function unlockValidation(page) {
    await validationPanel(page);
    const version=page.locator('#about-app-version');
    for(let i=0;i<6;i++)await version.click();
    await expect(page.locator('#field-panel')).toBeHidden();
    await version.click();
    await expect(page.locator('#field-panel')).toBeVisible();
    await expect(page.locator('#field-enable')).toHaveAttribute('aria-pressed','false');
    await page.locator('#field-enable').click();
    await expect(page.locator('#field-enable')).toHaveAttribute('aria-pressed','true');
}
test('field validation previews only with consent, stores an angle without restoring camera access and cancels on PiP',async({page},testInfo)=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    await page.evaluate(()=>{
        window.cameraTest={calls:[],cancel:0};
        window.Capacitor={Plugins:{FieldValidation:{
            enableRear:async()=>({granted:true}),
            previewRear:async p=>{
                cameraTest.calls.push(p);
                if(cameraTest.calls.length===1)return {reason:'applied',yaw:-7};
                if(cameraTest.calls.length===2)return {reason:'paused'};
                return new Promise(resolve=>cameraTest.finish=resolve);
            },
            cancelPreview:async()=>{cameraTest.cancel++;cameraTest.finish({reason:'applied',yaw:12});}
        }}};
    });
    await unlockValidation(page);
    const button=page.locator('#field-preview');
    await expect(button).toBeHidden();
    await page.locator('#field-camera').check();
    await expect(button).toBeVisible();
    expect(await page.evaluate(()=>cameraTest.calls)).toEqual([]);
    await button.click();
    await expect(page.locator('#field-yaw')).toHaveValue('-7');
    await expect(page.locator('#field-preview-result')).toContainText('Angle saved');
    expect(await page.evaluate(()=>cameraTest.calls[0])).toMatchObject({parked:true,yaw:0,ko:false});
    for(const [w,h] of [[320,684],[740,340]]){
        await page.setViewportSize({width:w,height:h});
        await button.scrollIntoViewIfNeeded();
        expect(await page.locator('#field-panel').evaluate(p=>p.scrollWidth-p.clientWidth)).toBeLessThanOrEqual(1);
        expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator('#field-aim').screenshot({path:testInfo.outputPath('alignment.png')});
    await button.click();
    await expect(page.locator('#field-preview-result')).toContainText('Preview paused');
    await expect(page.locator('#field-yaw')).toHaveValue('-7');
    await button.click();
    await expect(button).toBeDisabled();
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:true}})));
    await expect.poll(()=>page.evaluate(()=>cameraTest.cancel)).toBe(1);
    expect(await page.evaluate(()=>FieldJournal.status().yaw)).toBe(-7);
    await page.reload();
    expect(await page.evaluate(()=>FieldJournal.status())).toMatchObject({yaw:-7,camera:false,preview:false});
    expect(state.errors).toEqual([]);
});
test('field validation records a real navigation session, labels and exports only opted-in GPS',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await captureJourneyControls(page);
    await page.goto('./');
    await page.evaluate(()=>{
        window.sense={reads:0,stops:0,exports:[]};
        window.Capacitor={Plugins:{FieldValidation:{
            enableRear:async()=>({granted:true}),
            read:async({camera})=>{
                sense.reads++;
                return {lightAvailable:true,light:{at:Date.now(),lux:1000},cameraState:camera?'active':'off',
                    image:camera?{at:Date.now(),centerBright:.15,brightFraction:.1,meanY:134}:undefined};
            },
            stop:async()=>{sense.stops++;},
            saveZip:async payload=>{
                sense.exports.push(payload);
                return {saved:true,verified:true,bytes:payload.bytes,sha256:payload.sha256};
            }
        }}};
    });
    await unlockValidation(page);
    await page.locator('#field-camera').check();
    await expect(page.locator('#field-camera')).toBeChecked();
    expect(await page.evaluate(()=>sense.reads)).toBe(0);
    await page.locator('#btn-close-about-modal').click();
    await page.locator('#btn-open-search-modal').click();
    await selectDestination(page,'Nearby');
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#field-chip')).toBeVisible();
    await establishMapFix(page);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('solarless:voice',{detail:{
        utteranceId:'web-123-0',text:'Turn onto Test Street',timestamp:Date.now(),status:'requested'
    }})));
    await driveToNearbyStop(page);
    await expect(page.locator('#btn-arrival-summary')).toBeVisible();
    await expect(page.locator('#field-chip')).toBeHidden();
    await validationPanel(page);
    await page.locator('#field-open').click();
    await expect(page.locator('#field-result')).toBeVisible();
    await page.locator('#field-yes').click();
    await expect(page.locator('#field-message')).toContainText('Observation saved');
    await expect(page.locator('#field-choose')).toHaveCount(0);
    await expect(page.locator('#field-strength')).toBeVisible();
    await page.locator('#field-mild').click();
    await expect(page.locator('#field-mild')).toHaveAttribute('aria-pressed','true');
    await page.locator('#field-strong').click();
    await expect(page.locator('#field-strong')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#field-export')).toHaveText('Save as…');
    await page.locator('#field-export').click();
    await expect(page.locator('#field-receipt')).toContainText('ZIP saved and verified');
    await expect(page.locator('#field-receipt')).not.toContainText('Download/');
    await page.locator('#field-precise').check();
    await page.locator('#field-export').click();
    await expect.poll(()=>page.evaluate(()=>sense.exports.length)).toBe(2);
    const {exports,reads,stops}=await page.evaluate(()=>sense);
    expect(stops).toBeGreaterThan(0);expect(reads).toBeGreaterThan(1);
    for(const payload of exports)expect(Object.keys(payload).sort()).toEqual(['base64','bytes','sha256']);
    const [minimal,full]=exports.map(({base64,bytes,sha256})=>{
        const data=Buffer.from(base64,'base64');
        expect(data.length).toBe(bytes);
        expect(require('node:crypto').createHash('sha256').update(data).digest('hex')).toBe(sha256);
        const files=require('fflate').unzipSync(data);
        expect(Object.keys(files).sort()).toEqual(['routes.json','samples.json','session.json','timeline.csv']);
        return ['session','routes','samples'].map(k=>JSON.parse(Buffer.from(files[k+'.json']).toString()));
    });
    expect(minimal[0].precise).toBe(false);
    expect(JSON.stringify(minimal)).not.toMatch(/"(lat|lng|coordinates|street)":/);
    expect(full[1][0].coordinates.length).toBeGreaterThan(1);
    expect(full[1][0].initialSec).toBeGreaterThan(0);
    const log=full[0].guidance;
    expect(log.errors).toBe(0);
    expect(log.dropped).toBe(0);
    expect(log.events.map(e=>e.seq)).toEqual(log.events.map((_,i)=>i));
    expect(log.events.map(e=>e.kind)).toEqual(expect.arrayContaining(['path','selected','candidates','banner','map','voice']));
    expect(log.events.some(e=>e.kind==='map'&&e.path&&e.engine==='2d')).toBeTruthy();
    expect(log.events.some(e=>e.kind==='voice'&&e.detail?.text==='Turn onto Test Street')).toBeTruthy();
    const departure=log.events.find(e=>e.kind==='candidates'&&e.request==='departure');
    expect(departure.rows.some(r=>r.chosen&&r.etaSec>0&&r.reason)).toBeTruthy();
    expect(log.events.some(e=>e.kind==='path'&&e.path===departure.suggested&&e.detail.coordinates.length>1)).toBeTruthy();
    expect(JSON.stringify(minimal[0].guidance)).not.toMatch(/"detail"|Test Street|coordinates/);
    expect(minimal[0].guidance.events).toHaveLength(log.events.length);
    expect(full[2].some(p=>p.valid&&p.eta?.hudSec>0)).toBeTruthy();
    expect(full[0].reason).toBe('arrived');
    expect(full[0].summary.labels).toBe(1);
    expect(full[0].reviewErrors.strong).toBe(1);
    expect(minimal[2].some(p=>p.glareStrength==='strong'&&p.glare)).toBeTruthy();
    expect(full[0].summary.cameraFrames).toBeGreaterThan(0);
    expect(full[2].some(p=>p.planned&&p.live&&p.at===p.live.passAt&&p.lat&&p.lng)).toBeTruthy();
    await page.reload();
    await validationPanel(page);await page.locator('#field-open').click();
    await expect(page.locator('#field-camera')).not.toBeChecked();
    await expect(page.locator('#field-yes')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#field-strong')).toHaveAttribute('aria-pressed','true');
    await page.locator('#field-no').click();
    await expect(page.locator('#field-strength')).toBeHidden();
    await page.locator('#field-delete').click();
    await expect(page.locator('#field-result')).toBeHidden();
    await page.locator('#field-hide').click();
    await expect(page.locator('#field-open')).toBeHidden();
    expect(await page.evaluate(()=>FieldJournal.list())).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('field validation stays dormant by default, tolerates denied camera and pauses in PiP',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    await page.evaluate(()=>{
        window.senseCalls=0;
        window.Capacitor={Plugins:{FieldValidation:{enableRear:async()=>({granted:false}),
            read:async()=>{senseCalls++;return {cameraState:'off'};},stop:async()=>{}}}};
        FieldJournal.begin(null,'free');
    });
    expect(await page.evaluate(()=>[senseCalls,FieldJournal.running()])).toEqual([0,false]);
    await unlockValidation(page);
    await page.locator('#field-camera-line').click();
    await expect(page.locator('#field-message')).toContainText('Camera unavailable');
    await expect(page.locator('#field-camera')).not.toBeChecked();
    for(const [width,height] of [[320,640],[640,320],[412,915]]){
        await page.setViewportSize({width,height});
        expect(await page.locator('#field-panel').evaluate(p=>p.scrollWidth<=p.clientWidth+1)).toBeTruthy();
    }
    await page.evaluate(()=>{
        FieldJournal.begin(null,'free');
        dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:true}}));
        FieldJournal.sample({at:Date.now(),lat:42,lng:-71,heading:0,accuracy:4,speed:0});
    });
    expect(await page.evaluate(()=>[senseCalls,FieldJournal.status().count])).toEqual([1,0]);
    await page.evaluate(()=>{FieldJournal.setEnabled(false);});
    expect(await page.evaluate(()=>FieldJournal.running())).toBe(false);
    expect(state.errors).toEqual([]);
});
test('field validation keeps a fresh forecast after the history limit and does not repurpose old samples',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    const outcome=await page.evaluate(async()=>{
        FieldJournal.setEnabled(true);
        const start=Date.now(), path=[[-71,42],[-71.001,42]];
        const make=(index,sec)=>{
            const line=path.map(([x,y])=>[x,y+index/1000]);
            const a=ShadowRouter.analyzeRouteSegments(line,new Date(start),sec);
            const base={...a.segments[0],roadPitch:null,lightSpan:null};
            a.segments=Array.from({length:501},(_,i)=>({...base,geometryIndex:i}));
            return {durationSec:sec,analyzed:a};
        };
        const first=make(0,30);
        FieldJournal.begin(first,'glare');
        const id=FieldJournal.status().started;
        const sample=(route,n)=>FieldJournal.sample({at:start+n*1000,lat:42,lng:-71,accuracy:5,speed:15,heading:270,
            route,snap:{isSnapped:true,segmentIndex:0,t:.5,progressMeters:5,distMeters:1},mode:'glare'});
        sample(first,0);
        sample(make(0,60),1);
        for(let i=1;i<=25;i++)FieldJournal.select(make(i,30),'glare');
        sample(make(26,60),2);
        for(let i=27;i<=65;i++)FieldJournal.select(make(i,30),'glare');
        sample(make(66,40),3);
        FieldJournal.finish('stopped');
        const {rows,trip}=await FieldJournal.load(id);
        return {matched:rows.map(x=>!!x.matched),snapshots:trip.routes.length,
            cost:trip.routes.reduce((a,p)=>a+p.segments.length,0),ref:trip.routes[1].geometryFrom,
            times:rows.map(x=>x.planned?.passAt),last:rows.at(-1).route};
    });
    expect(outcome.matched).toEqual([true,true,true,true]);
    expect(outcome.cost).toBe(12000);
    expect(outcome.snapshots).toBe(64);
    expect(outcome.ref).toBe(0);
    expect(outcome.times[0]).not.toBe(outcome.times[1]);
    expect(outcome.last).toBe(-1);
    expect(state.errors).toEqual([]);
});
async function seedFieldTrial(page) {
    return page.evaluate(async()=>{
        const real=Date.now;
        const base=Date.UTC(2026,8,20,21,35);
        let time=base;
        Date.now=()=>time;
        const times=[base-1000,base+360000],cloud=[0,0];
        const node={requestedLat:42.35,requestedLng:-71.1,
            radiation:{times,dni:[650,650],direct:[130,130],diffuse:[110,110],shortwave:[240,240]},
            cloud:{times,total:cloud,low:cloud,mid:cloud,high:cloud}};
        const path=[[-71.1,42.35],[-71.104,42.35],[-71.105,42.3528],[-71.109,42.3535],[-71.1085,42.3564],
            [-71.112,42.357],[-71.113,42.3595],[-71.116,42.36],[-71.117,42.3575]];
        const analyzed=ShadowRouter.analyzeRouteSegments(path,new Date(base),240,null,null,{weatherRetrievedAt:base,locations:[node]});
        const route={analyzed};
        for(const [i,s] of analyzed.segments.entries()){
            s.lightSpan={length:300,parts:[
                {from:0,to:100,ratio:0,pitch:0,at:base+30000*i+5000,source:'scene'},
                {from:100,to:190,ratio:1,pitch:0,at:base+30000*i+14000,source:'scene'},
                {from:190,to:300,ratio:0,pitch:0,at:base+30000*i+24000,source:'scene'}]};
            s.occlusionRatio=null;s.shadeBoundary=true;
        }
        try{
            FieldJournal.begin(route,'glare');
            for(let i=0;i<240;i++){
                time=base+i*1000;
                const j=Math.floor(i/30),t=(i%30+.5)/30;
                const [x,y]=path[j],[x1,y1]=path[j+1];
                const snap={isSnapped:true,segmentIndex:j,t,progressMeters:i*10,distMeters:1};
                FieldJournal.sample({at:time,lat:y+t*(y1-y),lng:x+t*(x1-x),speed:36,accuracy:4,heading:270,route,snap,mode:'glare',blocked:i>=85&&i<90});
                await Promise.resolve();await Promise.resolve();await Promise.resolve();
            }
            FieldJournal.finish('arrived');
            const {rows}=await FieldJournal.load(base);
            return {paired:rows.filter(r=>r.matched).length,valid:rows.filter(r=>r.valid).length,
                scored:rows.filter(r=>r.matched?.evidence).length,passage:rows.filter(r=>r.live?.evidence).length,
                midpoint:rows.filter(r=>r.planned?.evidence).length};
        }finally{Date.now=real;}
    });
}
test('field validation keeps sunlight separate from glare on phone screens',async({page},info)=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.setViewportSize({width:440,height:1060});
    await page.goto('./');
    await unlockValidation(page);
    await page.locator('#field-back').click();
    await seedFieldTrial(page);
    await page.locator('#field-open').click();
    const at=page.locator('#field-point');
    await expect(at).toHaveAttribute('max','234');
    const seq=Number(await at.inputValue());
    await page.locator('#field-partial').click();
    await expect(page.locator('#field-partial')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#field-judgement')).toBeHidden();
    await page.locator('#field-no').click();
    await expect(page.locator('#field-no')).toHaveAttribute('aria-pressed','true');
    const record=await page.evaluate(async seq=>{
        const [trip]=await FieldJournal.list();
        const {rows}=await FieldJournal.load(trip.started);
        const r=rows.filter(p=>p.valid)[seq];
        return [r.glare,r.sunLabel,r.sunSample];
    },seq);
    expect(record.slice(0,2)).toEqual([false,'partial']);
    expect(['random','interval','quiet','alert']).toContain(record[2]);
    for(const lang of ['en','ko']){
        if(lang==='ko')await page.evaluate(()=>document.getElementById('btn-toggle-lang').click());
        const review=page.locator('#field-review');
        await expect(page.locator('#map-attribution')).toBeHidden();
        await expect(page.locator('#map-attribution-text')).toBeHidden();
        expect(await page.locator('a[href*="openfreemap.org"]:visible').count()).toBe(0);
        await expect(page.locator('#field-glare-question')).toContainText(lang==='ko'?'눈이':'glare');
        await review.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
        await page.waitForTimeout(200);
        const b=await review.boundingBox();
        await page.screenshot({path:info.outputPath('sun-review-'+lang+'.png'),
            clip:{x:b.x-15,y:b.y-7,width:b.width+30,height:b.height+14}});
    }
    for(const size of [{width:320,height:640},{width:812,height:375}]){
        await page.setViewportSize(size);
        expect(await page.locator('#field-panel').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
        expect(await page.locator('#field-shade button').evaluateAll(els=>els.every(e=>e.clientHeight>=44))).toBe(true);
    }
    expect(state.errors).toEqual([]);
});
test('field validation reviews a full trace without revealing forecasts before a rating',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    await unlockValidation(page);
    await page.locator('#field-back').click();
    const result=await seedFieldTrial(page);
    expect(result.paired).toBe(235);
    expect(result.scored).toBeGreaterThan(100);
    expect(result.midpoint).toBe(0);
    await page.locator('#field-open').click();
    const scrub=page.locator('#field-point'),judgement=page.locator('#field-judgement');
    await expect(scrub).toHaveAttribute('max','234');
    await expect(judgement).toBeHidden();
    const first=Number(await scrub.inputValue());
    await page.locator('#field-next').click();
    expect(Number(await scrub.inputValue())).toBe(first+10);
    await page.locator('#field-prev').click();
    expect(Number(await scrub.inputValue())).toBe(first);
    await page.locator('#field-prompt').click();
    expect(Number(await scrub.inputValue())).toBeGreaterThan(first);
    await page.locator('#field-no').click();
    await expect(judgement).toContainText('Rate sunlight');
    await expect(judgement).not.toContainText('At passage');
    await page.locator('#field-unknown').click();
    await expect(judgement).toContainText('At passage');
    await page.locator('#field-next').click();
    await expect(judgement).toBeHidden();
    await expect(page.locator('#field-skip')).toHaveAttribute('aria-pressed','false');
    await page.locator('#field-skip').click();
    await expect(judgement).toContainText('Unsure');
    await expect(judgement).not.toContainText('At passage');
    await scrub.press('End');
    expect(await scrub.inputValue()).toBe('234');
    const pos=await page.evaluate(async()=>{
        const {rows}=await FieldJournal.load((await FieldJournal.list())[0].started);
        const canvas=document.querySelector('#field-sketch');
        const trace=FieldReview.project(rows.filter(r=>r.valid));
        const p=FieldReview.layout(trace,canvas.clientWidth,canvas.clientHeight)[5];
        return {x:p.x,y:p.y};
    });
    await page.locator('#field-sketch').click({position:pos});
    expect(Number(await scrub.inputValue())).toBeLessThan(10);
    expect(state.errors).toEqual([]);
});
test('field validation marks a moving fix with one tap and reopens it at the end of guidance',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await captureJourneyControls(page);
    await page.goto('./');
    const mark=page.locator('#field-mark');
    await expect(mark).toBeHidden();
    await unlockValidation(page);
    await page.locator('#btn-close-about-modal').click();
    await page.locator('#btn-open-search-modal').click();
    await selectDestination(page,'Nearby');
    await page.locator('#btn-map-start-nav').click();
    await establishMapFix(page);
    await page.evaluate(()=>{
        const base=Date.now();Date.now=()=>base+2300;
        testGps.emit({latitude:42.36012,longitude:-71.06994,speed:8,accuracy:4,heading:20});
    });
    await expect(mark).toBeVisible();
    // A language change must render both controls even while sensor events are paused.
    await page.evaluate(()=>{
        window.freezeField=e=>e.stopImmediatePropagation();
        window.addEventListener('field-status',window.freezeField,true);
    });
    const language=page.locator('#btn-toggle-lang'),chip=page.locator('#field-chip');
    await language.click();
    expect(await mark.textContent()).toContain('눈부심 기록');
    expect(await chip.textContent()).toContain('검증 중');
    await language.click();
    expect(await mark.textContent()).toContain('Glare');
    expect(await chip.textContent()).toContain('Logging');
    await page.evaluate(()=>window.removeEventListener('field-status',window.freezeField,true));
    for(const size of [{width:320,height:640},{width:640,height:320},{width:412,height:915}]){
        await page.setViewportSize(size);
        if(size.width>size.height){
            for(const id of ['btn-toggle-voice','drive-mic','btn-toggle-lang']){
                const control=page.locator('#'+id);
                await control.click({trial:true,timeout:3000});
                const box=await control.boundingBox();
                expect(box.width).toBeGreaterThanOrEqual(44);
                expect(box.height).toBeGreaterThanOrEqual(44);
                expect(box.y).toBeGreaterThanOrEqual(0);
            }
        }
        for(const id of ['field-mark','field-chip','btn-map-start-nav','btn-recenter-gps']){
            await page.locator('#'+id).click({trial:true,timeout:3000});
        }
    }
    await page.evaluate(()=>testGps.emit({latitude:42.36012,longitude:-71.06994,speed:8,accuracy:4,heading:20}));
    await mark.click();
    await expect(mark).toHaveText(/Saved/);
    await mark.click();
    const marked=await page.evaluate(async()=>{
        const trip=(await FieldJournal.list())[0],data=await FieldJournal.load(trip.started);
        const row=data.rows[trip.marks[0].seq];
        return [trip.marks.length,row.reviewMethod,row.glare,row.speed>0,FieldJournal.running(),journeyTestApi.state().live];
    });
    expect(marked).toEqual([1,'live',true,true,true,true]);
    await driveToNearbyStop(page);
    await expect(page.locator('#btn-arrival-summary')).toBeVisible();
    await expect(mark).toBeHidden();
    await validationPanel(page);await page.locator('#field-open').click();
    await expect(page.locator('#field-mark-select')).toHaveValue('0');
    const entry=page.locator('#field-events button').first();
    await expect(entry).toHaveAttribute('aria-pressed','true');
    await expect(entry.locator('time')).toHaveText(/^\d\d:\d\d:\d\d$/);
    await expect(page.locator('#field-timeline .current')).toHaveCount(1);
    await expect(page.locator('#field-yes')).toHaveAttribute('aria-pressed','true');
    await page.locator('#field-no').click();
    await expect(page.locator('#field-no')).toHaveAttribute('aria-pressed','true');
    await expect(entry).toContainText('No glare');
    expect(state.errors).toEqual([]);
});
test('field validation retains time-only marks, debounces taps, preserves checkpoints and rejects stale fixes',async({page})=>{
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    const data=await page.evaluate(async()=>{
        const j=FieldJournal,base=Date.now(),real=Date.now;
        let t=0;Date.now=()=>base+t;
        const disabled=await j.markGlare();
        j.setEnabled(true);j.begin(null,'free');
        const first=await j.markGlare(),duplicate=await j.markGlare();
        function fix(i,accuracy){t=i*1000;j.sample({at:base+t,lat:42,lng:-71,accuracy,speed:45,heading:45,route:null});}
        for(let i=1;i<=10;i++){fix(i,4);await new Promise(resolve=>setTimeout(resolve,1));}
        t+=120;const linked=await j.markGlare();
        t+=2700;const stale=await j.markGlare();
        fix(15,20);const uncertain=await j.markGlare();
        dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:true}}));
        const pip=await j.markGlare();
        dispatchEvent(new CustomEvent('solarless:pipmode',{detail:{inPip:false}}));
        t+=3000;const resumed=await j.markGlare();
        j.finish('stopped');Date.now=real;
        const {trip,rows}=await j.load(base);
        return {statuses:[disabled,first,duplicate,linked,stale,uncertain,pip,resumed],marks:trip.marks.map(m=>m.seq),
            labels:rows.filter(r=>r.glare).map(r=>r.seq),age:trip.marks[1].ageMs};
    });
    expect(data).toEqual({statuses:['inactive','time-only','duplicate','saved','time-only','time-only','inactive','time-only'],
        marks:[null,9,null,null,null],labels:[9],age:120});
    expect(state.errors).toEqual([]);
});

test('failed, cancelled and retried ZIP exports preserve pre-update drives and live marks',async({page})=>{
    test.setTimeout(60000);
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0});
    await page.goto('./');
    await unlockValidation(page);
    const original=await page.evaluate(async()=>{
        const j=FieldJournal,now=Date.now;
        const id=window.protectedId=now()-200000;
        Date.now=()=>id;
        j.begin(null,'free');
        for(let i=0;i<3;i++){
            Date.now=()=>id+i*4000;
            j.sample({at:Date.now(),lat:42,lng:-71,accuracy:5,speed:32,heading:42,route:null});
            await j.markGlare();
        }
        j.finish('stopped');Date.now=now;
        const [item]=await j.list();
        const db=await new Promise(resolve=>{
            const request=indexedDB.open('solarless-field-1',1);
            request.onsuccess=()=>resolve(request.result);
        });
        const write=db.transaction('trips','readwrite');
        write.objectStore('trips').put({...item,code:77,version:'1.3.73'});
        await new Promise((resolve,reject)=>{write.oncomplete=resolve;write.onabort=reject;});db.close();
        const before=await j.load(id);
        for(let i=1;i<=7;i++){
            Date.now=()=>id+i*10000;
            j.begin(null,'free');j.finish('stopped');
        }
        Date.now=now;
        return {before,total:(await j.list()).length};
    });
    expect(original.before.trip.marks).toHaveLength(3);
    expect(original.total).toBe(6);
    await page.reload();
    await page.evaluate(()=>{
        window.Capacitor={Plugins:{FieldValidation:{
            saveZip:async ({bytes,sha256})=>{
                const result={saved:true,bytes,sha256,verified:true};
                switch(window.fault){
                    case 'rejected': throw Error('ZIP_NOT_VERIFIED');
                    case 'cancel': return {saved:false};
                    case 'empty': return {...result,bytes:0};
                    case 'mismatch': return {...result,sha256:'wrong'};
                    case 'unverified': return {saved:true};
                    case 'delayed': return new Promise(r=>window.completeExport=()=>r(result));
                    default: throw Error('unexpected call');
                }
            }
        }}};
    });
    await page.setViewportSize({width:320,height:640});
    await validationPanel(page);await page.locator('#field-open').click();
    const trips=page.locator('#field-trips');
    await trips.selectOption(String(original.before.trip.started));
    await expect(trips.locator('option:checked')).toContainText('Protected');
    await expect(page.locator('#field-mark-title')).toContainText('Live marks · 3');
    const save=page.locator('#field-export'),receipt=page.locator('#field-receipt');
    for(const fault of ['rejected','empty','mismatch','unverified','cancel','delayed']){
        await page.evaluate(v=>window.fault=v,fault);
        await page.locator('#field-precise').check();
        await save.click();
        if(fault==='delayed'){
            await expect(page.locator('#field-delete')).toBeDisabled();
            await expect(save).toBeDisabled();
            await expect(trips).toBeDisabled();
            await page.waitForFunction(()=>typeof window.completeExport==='function');
            await page.evaluate(()=>window.completeExport());
        }
        await expect(receipt).toContainText(fault==='cancel'?'Save cancelled':fault==='delayed'?'ZIP saved and verified':'could not be verified');
        await expect(page.locator('#field-precise')).not.toBeChecked();
        await expect(save).toBeEnabled();
        expect(await page.evaluate(id=>FieldJournal.load(id),original.before.trip.started)).toEqual(original.before);
    }
    // A web preview must not silently switch to an automatic download either.
    await page.evaluate(()=>{
        window.Capacitor=undefined;
        window.showSaveFilePicker=undefined;
        window.zipOptions=[];
    });
    await save.click();
    await expect(receipt).toContainText('Save as is unavailable');
    await page.evaluate(()=>{
        window.showSaveFilePicker=async options=>{
            zipOptions.push(options.suggestedName);
            if(zipOptions.length===1)throw new DOMException('Cancelled','AbortError');
            let copy;
            return {
                createWritable:async()=>({
                    write:async data=>{copy=data.slice();},
                    close:async()=>{if(zipOptions.length===2)copy[0]^=1;}
                }),
                getFile:async()=>new Blob([copy])
            };
        };
    });
    for(const status of ['Save cancelled','could not be verified','ZIP saved and verified']){
        await save.click();
        await expect(receipt).toContainText(status);
    }
    expect(await page.evaluate(()=>window.zipOptions)).toEqual(Array(3).fill('SolarLess-Validation-'+original.before.trip.started+'.zip'));
    expect(await page.evaluate(id=>FieldJournal.load(id),original.before.trip.started)).toEqual(original.before);
    expect(await page.locator('#field-panel').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(state.errors).toEqual([]);
});

test('saved route stops appear before the network, stay in place and cancel on a category switch',async({page})=>{
    const state=await fixtures(page,{brokenMap:true});
    await page.setViewportSize({width:360,height:760});
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{
        const local=OfflineCatalog.build({elements:[{type:'node',id:987,lat:42.366,lon:-71.067,
            tags:{amenity:'fuel',name:'Elm Street Fuel'}}]});
        RoadPack.along=(coords,kind,progress)=>OfflineCatalog.along(local,coords,kind,progress);
        const real=window.fetch;
        window.fetch=(url,opts)=>{
            if(!String(url).includes('overpass.private.coffee')||!String(opts?.body).includes('fuel'))return real(url,opts);
            window.searchActive=true;
            return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>{
                window.searchAborted=true;reject(new DOMException('Cancel','AbortError'));
            }));
        };
    });
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-route-fuel').click();
    const list=page.locator('#route-place-results'),local=list.locator('button').first();
    await expect(local).toContainText('Elm Street Fuel');
    await expect(local).toBeDisabled();
    await expect(list).toHaveAttribute('aria-busy','true');
    expect(await page.evaluate(()=>window.searchActive)).toBe(true);
    await page.locator('#btn-route-parking').click();
    await expect(list.locator('button')).toHaveCount(0);
    await expect(list).toHaveAttribute('aria-busy','false');
    expect(await page.evaluate(()=>window.searchAborted)).toBe(true);
    expect(await page.evaluate(()=>ServiceHealth.shared.status('along-route').cancelled)).toBe(1);
    expect(state.errors).toEqual([]);
});

for(const motion of ['reduce','no-preference'])for(const pitched of [false,true])test('same-fix turn overlay after GPS recovery in '+(pitched?'3D':'2D')+' '+motion,async({page})=>{
    await page.emulateMedia({reducedMotion:motion});
    const state=await fixtures(page,{pitched,holdWatchFix:true,initialSpeed:0,junctionExample:true});
    await captureDrivingMap(page);await captureJourneyControls(page);
    await page.goto('./');await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();await establishMapFix(page);
    if(pitched)await expect(page.locator('#driving-map')).toHaveClass(/ready/);
    await expect(page.locator('#banner-road')).toHaveText('Boylston Street');
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);
    if(pitched)await expect.poll(()=>page.evaluate(async()=>(await drivingTestMap.getSource('nav-arrows')?.getData())?.features.length||0)).toBeGreaterThan(0);
    // Read each frame in the same JS task, before animation frames or periodic refresh can mask stale guidance.
    const rows=await page.evaluate(tilted=>{
        const now=Date.now;let offset=0;Date.now=()=>now()+offset;
        const rows=[],source=tilted?drivingTestMap.getSource('nav-arrows'):null,write=source?.setData;
        let count=null;
        if(source)source.setData=function(data,...args){count=data.features.length;return write.call(this,data,...args);};
        try{
            const emit=accuracy=>{
                offset+=2500;testGps.emit({accuracy,speed:0,heading:0});
                const v=drivingTestState;
                const arrows=tilted?count:document.querySelectorAll('.leaflet-turnArrows-pane path').length;
                rows.push({hold:document.querySelector('#mobile-turn-banner').dataset.hold||'',
                    banner:document.querySelector('#banner-road').innerText,turn:v?.maneuver?.name??null,
                    reliable:v?.reliable,arrows});
            };
            for(let i=0;i<3;i++){emit(220);emit(5);emit(5);}
            return rows;
        }finally{if(source)source.setData=write;Date.now=now;}
    },pitched);
    expect(rows).toHaveLength(9);
    for(let i=0;i<rows.length;i+=3){
        for(const held of rows.slice(i,i+2)){
            expect(held).toMatchObject({turn:null,reliable:false,arrows:0});
        }
        const recovered=rows[i+2];
        expect(recovered).toMatchObject({hold:'',reliable:true,banner:'Boylston Street',turn:'Boylston Street'});
        expect(recovered.arrows).toBeGreaterThan(0);
    }
    if(pitched)await expect.poll(()=>page.evaluate(async()=>(await drivingTestMap.getSource('nav-arrows').getData()).features.length)).toBeGreaterThan(0);
    expect(state.errors).toEqual([]);
});

test.describe('two-finger focus',()=>{
 test.use({hasTouch:true,isMobile:true});
 for(const [drive,weak,wide] of [[false,true],[true,true],[false,false],[false,true,true]])test('stays under pinch '+(drive?'driving':'browsing')+(weak?' weak':' good')+(wide?' landscape':''),async({page})=>{
    test.setTimeout(90000);
    if(wide)await page.setViewportSize({width:915,height:412});
    const state=await fixtures(page,{initialSpeed:0,brokenMap:true,initialAccuracy:drive||!weak?6:155});
    await page.route('**/js/leaflet.js',async r=>{const res=await r.fetch();await r.fulfill({response:res,body:await res.text()+'\n;L.Map.addInitHook(function(){if(this.getContainer().id==="map")window.flatTestMap=this;});'});});
    await page.goto('./');
    if(drive)await page.locator('#btn-start-free-drive').click();
    else await page.locator('#search-grip').click();
    await page.waitForTimeout(1300);
    await page.evaluate(()=>{
      let m=window.flatTestMap;
      window.pinchPoint=(x,y)=>{
        const el=m.getContainer(),r=el.getBoundingClientRect(),t=new DOMMatrix(getComputedStyle(el).transform==='none'?undefined:getComputedStyle(el).transform).inverse();
        const delta=t.transformPoint(new DOMPoint(x-r.left-r.width/2,y-r.top-r.height/2));
        return L.point(el.clientWidth/2+delta.x,el.clientHeight/2+delta.y)
      };
    });
    const cdp=await page.context().newCDPSession(page);
    const results=[];
    try{
     for(const [from,to,angle,mixed] of [[50,100,0],[100,50,0],[45,90,13],[90,45,-17],...(wide?[[50,82,0,true]]:[]),[50,82,0]]){
        const x=wide?(mixed?410:584):146,y=wide?206:353;
        const inside=await page.evaluate(({x,y,from})=>[-1,1].map(s=>flatTestMap.getContainer().contains(document.elementFromPoint(x+s*from,y))),{x,y,from});
        expect(inside).toEqual([!mixed,true]);
        const anchor=await page.evaluate(([x,y])=>{const m=flatTestMap; return {ll:m.containerPointToLatLng(pinchPoint(x,y)),z:m.getZoom()}},[x,y]);
        for(let i=0;i<=10;i++){
          const a=i*angle*Math.PI/1800,len=from+(to-from)*i/10;
          await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[-1,1].map((s,id)=>({id,x:x+s*len*Math.cos(a),y:y+s*len*Math.sin(a)}))});
          if(i===4)await page.evaluate(weak=>testGps.emit(weak?{accuracy:180,speed:0,heading:135,latitude:42.36045,longitude:-71.0694}:{accuracy:5,speed:0,heading:45}),weak);
          await page.waitForTimeout(25);
        }
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await page.waitForTimeout(460);
        const result=await page.evaluate(({anchor,x,y})=>{let m=flatTestMap;return {start:anchor.z,end:m.getZoom(),error:+m.latLngToContainerPoint(anchor.ll).distanceTo(pinchPoint(x,y)).toFixed(1)}}, {anchor,x,y});
        if(mixed)expect(result.end).toBe(result.start);
        else results.push(result);
        expect(result.error).toBeLessThanOrEqual(3);
     }
    }finally{await cdp.detach()}
    expect(results.filter(v=>Math.abs(v.start-v.end)!==1 || v.error>3)).toEqual([]);
    expect(state.errors).toEqual([]);
 });
});

test('14.6m consecutive turns share the primary cue and diagram',async({page})=>{
    await page.clock.install({time:new Date('2027-01-01T16:30:00Z')});
    await page.emulateMedia({reducedMotion:'reduce'});
    const state=await fixtures(page,{pitched:false,holdWatchFix:true,initialSpeed:0,junctionExample:'pair'});
    await captureDrivingMap(page);await captureJourneyControls(page);
    await page.goto('./');
    await page.locator('#btn-toggle-lang').click();
    await selectDestination(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-map-start-nav').click();await establishMapFix(page);
    await expect(page.locator('#banner-road')).toHaveText('Bridge Road');
    await expect.poll(()=>page.evaluate(()=>journeyTestApi.state().busy)).toBe(false);

    for(const north of [8,16,24,32,40]){
        await page.clock.fastForward(1000);
        await page.evaluate(n=>testGps.emit({latitude:42.36+n/111195,longitude:-71.07,speed:8,heading:0,accuracy:4}),north);
    }
    await expect(page.locator('#banner-desc')).toContainText('바로');
    await expect(page.locator('#banner-road')).toHaveText('Bridge Road');
    await expect(page.locator('#banner-following')).toContainText('Oak Street');
    await expect(page.locator('#junction-schematic')).toBeVisible();
    await expect(page.locator('#junction-schematic .junction-next')).toHaveCount(2);
    expect(state.errors).toEqual([]);
});

// Hold the two providers independently to test the camera before the route is ready.
async function holdStartup(page,mode='none'){
    const state=await fixtures(page,{brokenMap:true,initialSpeed:0,holdWatchFix:true});
    await page.route('**/js/app.js',async route=>{
        const response=await route.fetch();
        const body=(await response.text()).replace('    initMap();',`
            window.cameraState=()=>({lat:map.getCenter().lat,lng:map.getCenter().lng,
                zoom:map.getZoom(),origin:currentStart?.lat??null,waiting:waitingForMap});
            const mode='${mode}';
            const saved={lat:42.361,lng:-71.072,accuracy:90,timestamp:Date.now()-600000};
            if(mode!=='none')localStorage.setItem('solarless_map_hint_v1',JSON.stringify(saved));
            if(mode==='native'){
                PipController.getLocationPermissionState=async()=>({granted:true,fine:true});
                PipController.getMapHint=()=>new Promise(resolve=>{
                    window.systemHint=()=>resolve({...saved,lat:42.37,timestamp:Date.now()-1000});
                });
            }
            window.fixes={};
            navigator.geolocation.getCurrentPosition=(ok,fail,opts)=>{
                const kind=opts.enableHighAccuracy?'fine':'quick';
                window.fixes[kind]=(accuracy,lat=42.36)=>ok({timestamp:Date.now(),coords:{
                    latitude:lat,longitude:-71.07,accuracy,heading:null,speed:0}});
            };
            initMap();`);
        await route.fulfill({response,body});
    });
    await page.goto('./');
    if(mode!=='denied')await page.waitForFunction(()=>window.fixes?.fine && window.fixes?.quick);
    return state;
}
test('startup location shows approximate then precise before reverse lookup finishes',async({page})=>{
    let finish;
    const pending=new Promise(resolve=>{finish=resolve});
    const state=await holdStartup(page);
    await page.route('**/reverse?*',async route=>{await pending;await route.fulfill({json:{display_name:'Test road'}})});
    await page.locator('#search-grip').click();
    expect(await page.evaluate(()=>cameraState().waiting)).toBe(true);
    await page.evaluate(()=>fixes.quick(150));
    await expect(page.locator('.startup-map-label')).toContainText('Approximate');
    expect(await page.evaluate(()=>cameraState())).toMatchObject({origin:null,zoom:14,waiting:false});
    await page.evaluate(()=>fixes.fine(5,42.36047));
    await expect.poll(()=>page.evaluate(()=>cameraState().zoom)).toBe(16);
    await expect(page.locator('.startup-map-label')).toHaveCount(0);
    expect(await page.evaluate(()=>cameraState().origin)).toBe(42.36047);
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('solarless_map_hint_v1')).lat)).toBe(42.36);
    finish();
    expect(state.errors).toEqual([]);
});
test('startup location never routes from a cached hint or recenters after user drag',async({page})=>{
    const state=await holdStartup(page,'native');
    await page.locator('#search-grip').click();
    await expect(page.locator('.startup-map-label')).toContainText('Last known');
    expect(await page.evaluate(()=>cameraState().origin)).toBeNull();
    await page.evaluate(()=>systemHint());
    await expect.poll(()=>page.evaluate(()=>Math.abs(cameraState().lat-42.37))).toBeLessThan(.0001);
    await page.mouse.move(130,386);
    await page.mouse.down();
    await page.mouse.move(257,454,{steps:14});
    await page.mouse.up();
    await page.waitForTimeout(750);
    const target=await page.evaluate(()=>cameraState());
    expect(Math.abs(target.lng+71.072)).toBeGreaterThan(.0001);
    await page.evaluate(()=>{fixes.quick(120);fixes.fine(5)});
    await page.waitForTimeout(500);
    const actual=await page.evaluate(()=>cameraState());
    expect(actual.origin).toBe(42.36);
    expect(actual.lat).toBeCloseTo(target.lat,5);
    expect(actual.lng).toBeCloseTo(target.lng,5);
    await page.locator('#btn-recenter-gps').click();
    await expect.poll(()=>page.evaluate(()=>Math.abs(cameraState().lat-42.36))).toBeLessThan(.0001);
    expect(state.errors).toEqual([]);
});
test('startup location ignores late provider hints when precise GPS wins',async({page})=>{
    const state=await holdStartup(page,'native');
    await page.evaluate(()=>fixes.fine(6));
    await page.evaluate(()=>{fixes.quick(180,40);systemHint()});
    await expect.poll(()=>page.evaluate(()=>cameraState().zoom)).toBe(16);
    await expect.poll(()=>page.evaluate(()=>Math.abs(cameraState().lat-42.36))).toBeLessThan(.0001);
    await expect(page.locator('.startup-map-label')).toHaveCount(0);
    expect(state.errors).toEqual([]);
});
test('startup location suppresses saved coordinates without permission',async({page,context})=>{
    await context.clearPermissions();
    await page.addInitScript(()=>Object.defineProperty(navigator,'permissions',{value:{query:async()=>({state:'denied'})}}));
    const state=await holdStartup(page,'denied');
    await expect.poll(()=>page.evaluate(()=>localStorage.getItem('solarless_map_hint_v1'))).toBeNull();
    await expect(page.locator('.startup-map-label')).toHaveCount(0);
    expect(await page.evaluate(()=>Object.keys(window.fixes))).toEqual([]);
    expect(state.errors).toEqual([]);
});
