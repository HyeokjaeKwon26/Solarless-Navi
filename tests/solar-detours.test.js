const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const exploration = require('../js/solar-exploration');

const line = Array.from({length:11}, (_,i) => [i / 1000, 0]);
const interval = {start:.1, end:.6};
function intersection(i) {
    return {location:line[i], bearings:[0,90,270], in:2, out:1, entry:[true,true,false]};
}
function leg(points, name, intersections = []) {
    return {steps:[{name, distance:400, duration:50, intersections,
        maneuver:{type:'depart',location:points[0]}, geometry:{type:'LineString',coordinates:points}}]};
}
function baseline() {
    return {duration:150, distance:1112, geometry:{type:'LineString',coordinates:line},
        legs:[leg(line, 'Main', [intersection(1), intersection(6)])]};
}
function bypass(probe) {
    const via = [probe.lng,probe.lat], second = probe.rejoin.point;
    const paths = [[line[0],probe.junction,via],
        [via,[probe.lng,.0015],[second[0],.0015],second],
        [second,probe.rejoin.junction,line.at(-1)]];
    const points = [line[0],via,second,line.at(-1)];
    return {route:{duration:180, distance:1450, geometry:{type:'LineString',coordinates:paths.flat()},
        legs:paths.map((p,i)=>leg(p, 'Road '+i))}, waypoints:points.map(location=>({location,distance:0}))};
}
test('junction probes use permitted exits and a downstream return on the same side', () => {
    const base = baseline();
    const [probe] = exploration.junctions(base, interval);
    assert.deepEqual(probe.junction,line[1]);
    assert.deepEqual(probe.rejoin.junction,line[6]);
    const {route,waypoints} = bypass(probe);
    assert.ok(exploration.followsJunction(route,probe,waypoints));
    base.legs[0].steps[0].intersections[0].entry[0] = false;
    assert.deepEqual(exploration.junctions(base,interval),[]);
    assert.deepEqual(exploration.junctions(base,{start:0,end:NaN}),[]);
});
test('reject wrong snaps, returning to the same junction, missing the bypass and U-turns', () => {
    const [probe] = exploration.junctions(baseline(),interval);
    for (const modify of [
        (r,w)=>{w[1].distance=26;}, (r,w)=>{w[2].location=line[6];},
        r=>{r.legs[1].steps[0].geometry.coordinates.splice(1,0,probe.junction);},
        r=>{r.legs[1].steps[0].geometry.coordinates.splice(2,0,...line.slice(2,6));},
        r=>{r.legs[1].steps[0].maneuver.modifier='uturn';},
        r=>{r.legs.pop();}
    ]) {
        const {route,waypoints} = bypass(probe);
        modify(route,waypoints);
        assert.equal(exploration.followsJunction(route,probe,waypoints),false);
    }
});
function app() {
    const ctx = vm.createContext({Date,AbortController,setTimeout,clearTimeout,console,URL});
    ctx.self=ctx.window=ctx;
    for(const name of ['nrel-spa','solar-physics','suncalc','road-network','solar-exploration','shadow-router']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname,'../js',name+'.js'),'utf8'),ctx,{filename:name});
    }
    return ctx;
}
test('a rejected unnamed-link option can be compared, within the user budget and with no U-turn', () => {
    const router=app().ShadowRouter, main=baseline();
    const [probe] = exploration.junctions(main,interval);
    const {route}=bypass(probe);
    route.legs[1].steps.unshift({...leg([probe.junction,[probe.lng,probe.lat]],'').steps[0],distance:30});
    const retained=router.filterDrivingCandidates([main, route]);
    assert.equal(retained.length,1);
    const reserve = () => router.solarReserve([main,route],retained,main,30);
    assert.equal(reserve(),route);
    assert.equal(router.solarReserve([main,route],retained,main,29),undefined);
    route.traffic={blocked:true};
    assert.equal(reserve(),undefined);
    delete route.traffic;
    route.legs[0].steps[0].maneuver.modifier='uturn';
    assert.equal(reserve(),undefined);
});
test('ordinary route search verifies a paired detour with one via request and preserves the starting bearing',async()=>{
    const ctx=app(), base=baseline(), requests=[];
    ctx.fetch=async url=>{
        const u=new URL(url), locations=u.pathname.split('/').at(-1).split(';');
        requests.push(u);
        let data;
        if (locations.length===2) {
            data={routes:[base],waypoints:[line[0],line.at(-1)].map(location=>({location}))};
        } else {
            assert.equal(locations.length,4);
            assert.equal(u.searchParams.get('bearings'),'90,60;;;');
            const [probe]=exploration.junctions(base,{start:0,end:1});
            const {route,waypoints}=bypass(probe);
            data={routes:[route],waypoints};
        }
        return {ok:true,json:async()=>data};
    };
    const result=await ctx.ShadowRouter.fetchAndAnalyzeRoutes({lng:0,lat:0},{lng:.01,lat:0},
        new Date('2026-03-20T07:00:00Z'),false,{preferredRouteRole:'glareFree',viaRequestBudget:1,
            startHeading:90,disableWeatherRefinement:true,disableLiveSceneFallback:true});
    assert.equal(requests.length,2);
    assert.equal(result.routes.all.length,2);
    assert.equal(result.routes.fastest.raw.distance,base.distance);
});
test('an urban probe without sunlight requires a legal branch and rejects restricted links',()=>{
    const base=baseline(),lights=[{kind:'signal',at:300},{kind:'signal',at:550}];
    const [probe]=exploration.urban(base,lights);
    assert.ok(probe?.urban);
    const {route,waypoints}=bypass(probe);
    assert.equal(exploration.followsJunction(route,probe,waypoints),true);
    assert.deepEqual(exploration.urban(base,[]),[]);
    const [demand]=exploration.urban(base,[],false,[{distance:base.distance,priorDelta:60,cycleDelta:0}]);
    assert.equal(demand?.urban,true);
    assert.deepEqual(exploration.urban(base,[],false,[{distance:base.distance,priorDelta:4}]),[]);
    for(const [prop,value] of [['access','private'],['service','driveway'],['access','customers']]){
        route.legs[1].steps[0].tags={[prop]:value};
        assert.equal(exploration.followsJunction(route,probe,waypoints),false);
    }
    base.legs[0].steps[0].intersections[0].entry[0]=false;
    assert.deepEqual(exploration.urban(base,lights),[]);
});
test('corrected travel time protects a faster local route before full route scoring',()=>{
    const main=baseline(),[probe]=exploration.junctions(main,interval),{route}=bypass(probe);
    route.legs[1].steps.unshift({...leg([probe.junction,[probe.lng,probe.lat]],'').steps[0],distance:30});
    const router=app().ShadowRouter;
    assert.equal(router.filterDrivingCandidates([main,route]).length,1);
    assert.equal(router.filterDrivingCandidates([main,route],r=>r===main?230:r.duration).length,2);
});
test('night driving compares a connected side street within one request and ranks by corrected ETA',async()=>{
    const ctx=app(),main=baseline(),controls=[{kind:'signal',at:300},{kind:'signal',at:550}];
    const [probe]=exploration.urban(main,controls);
    const {route,waypoints}=bypass(probe);
    let calls=0;
    ctx.RoadControls={preload(){},match:line=>line===main.geometry.coordinates?controls:[]};
    ctx.RoadTiming={plan:(line,steps)=>({controls:ctx.RoadControls.match(line),steps,
        extra:line===main.geometry.coordinates?75:0})};
    ctx.fetch=async url=>{
        const n=new URL(url).pathname.split('/').at(-1).split(';').length;
        calls++;
        const json=n===2?{routes:[main]}:n===4?{routes:[route],waypoints}:{routes:[]};
        return {ok:true,json:async()=>json};
    };
    const result=await ctx.ShadowRouter.fetchAndAnalyzeRoutes({lng:0,lat:0},{lng:.01,lat:0},
        new Date('2026-03-20T00:00:00Z'),false,{preferredRouteRole:'fastest',viaRequestBudget:1,
            disableWeatherRefinement:true,disableLiveSceneFallback:true});
    assert.equal(calls,2);
    assert.equal(result.routes.all.length,2);
    assert.equal(result.routes.fastest.raw.urbanBypass,true);
    assert.equal(result.routes.fastest.durationSec,180);
});
test('a control cell arriving after preview updates the final ETA without stacking',async()=>{
    const ctx=app(),main=baseline();
    ctx.RoadControls={revision:0,preload(){},match:()=>[]};
    ctx.RoadTiming={plan:(line,steps)=>({controls:[],steps,extra:ctx.RoadControls.revision?65:0})};
    ctx.fetch=async()=>({ok:true,json:async()=>({routes:[main]})});
    let previews=0;
    const result=await ctx.ShadowRouter.fetchAndAnalyzeRoutes({lng:0,lat:0},{lng:.01,lat:0},
        new Date('2026-03-20T00:00:00Z'),false,{preferredRouteRole:'fastest',viaRequestBudget:0,
            onProgress:()=>{previews++;ctx.RoadControls.revision=1;},
            disableWeatherRefinement:true,disableLiveSceneFallback:true});
    assert.ok(previews);
    assert.equal(result.routes.fastest.durationSec,215);
});
