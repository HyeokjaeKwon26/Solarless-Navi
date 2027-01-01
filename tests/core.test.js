const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const sandbox = {
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    JSON,
    Map,
    Set,
    Float64Array,
    Promise,
    AbortController,
    fflate: require('fflate'),
    setTimeout,
    clearTimeout,
    isFinite,
    fetch: () => Promise.reject(new Error('network is not used in unit tests')),
    Worker: undefined
};
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);

for (const file of ['js/nrel-spa.js', 'js/solar-physics.js', 'js/weather-radiation.js', 'js/suncalc.js', 'js/route-state.js', 'js/scene-shadow.js', 'js/shadow-router.js', 'js/geocoder.js', 'js/offline-map.js', 'js/app-version.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
}

const ShadowRouter = sandbox.ShadowRouter;
const OfflineMap = sandbox.OfflineMap;
const SceneShadow = sandbox.SceneShadow;
const RouteState = sandbox.RouteState;
const Geocoder = sandbox.Geocoder;
const VersionUtils = sandbox.SolarlessVersionUtils;
const SolarPhysics = sandbox.SolarPhysics;
vm.runInContext(fs.readFileSync(path.join(root,'js/departure-window.js'),'utf8'),sandbox);
const Departures = sandbox.DepartureWindow;
test('joint departure planner respects independent driving, closure, tier and time restrictions',()=>{
    const group=(id,durationSec,patch={})=>{
        const route={id,durationSec,analysisMode:'scene',analyzed:{startTimestamp:1,segments:[{}]},...patch};
        return {route,members:[route]};
    };
    const groups=[group('far',841),group('just',720),group('blocked',602,{traffic:{blocked:true}}),
        group('base',600),group('wrong',620,{analysisMode:'heuristic'}),
        group('stale',630,{analyzed:{startTimestamp:2,segments:[{}]}}),group('near',650)];
    const fastest=groups[3].route;
    assert.deepEqual(Array.from(Departures.candidates(groups,fastest,2),r=>r.index),[3,6,1]);
    assert.deepEqual(Array.from(Departures.candidates(groups,fastest,10),r=>r.index),[3,6,1]);
    assert.equal(Departures.candidates(groups,fastest,0).length,1);
    assert.equal(Departures.candidates(groups,{...fastest,traffic:{blocked:true}},5).length,0);
});

test('joint departure choices count wait plus detour and reject trivial gains over leaving now',()=>{
    const entry=(base,extra,values)=>({base,extra,result:{startTimestamp:10,forecast:false,
        rows:values.map((strong,i)=>({minutes:i*5,strong,longest:strong/2,burden:strong*2}))}});
    const fastest=entry(true,0,[200,210,205,205]);
    const other=entry(false,120,[120,100,40,45]);
    const plan=n=>Departures.choices([fastest,other],n);
    assert.equal(plan(1).pick.base,true);
    assert.equal(plan(10).count,5);
    assert.equal(plan(10).pick.delay,120);
    assert.equal(plan(11).pick.i,0);
    assert.equal(plan(12).pick.delay,720);
    assert.equal(plan(15).immediate.row.strong,120);
    other.result.rows[2].longest=61;
    assert.equal(plan(15).pick.i,0);
    other.result.rows[2].longest=20;
    other.result.rows[3].strong=201;
    assert.equal(plan(15).pick.i,0);
    other.result.forecast=true;
    assert.equal(plan(15).routes,1);
    assert.equal(plan(15).pick.base,true);
});

test('joint planner compares partial maps on one basis and restores the matching preview without mutation',()=>{
    const row={minutes:0,strong:80,longest:25,burden:145,high:Uint8Array.of(1,1)};
    const base={base:true,extra:0,result:{startTimestamp:10,forecast:true,rows:[row]}};
    const alt={...row,strong:0,longest:0,burden:0,openStrong:90,openLongest:40,openBurden:180,
        high:Uint8Array.of(0,0),shield:Uint8Array.of(1,2),checked:90};
    const other={base:false,extra:1,result:{...base.result,rows:[alt]}};
    const plan=()=>Departures.choices([base,other],5);
    assert.equal(plan().shaded,false);
    assert.equal(plan().pick.base,true);
    const single=Departures.choices([{...other,base:true,extra:0},{...base,base:false}],5);
    assert.deepEqual([...single.base.row.high],[1,1]);
    assert.equal(single.base.row.longest,40);
    assert.deepEqual([...alt.high],[0,0]);
    row.checked=80;
    assert.equal(plan().shaded,true);
    assert.equal(plan().pick.base,false);
    assert.equal(plan().pick.row.strong,0);
});

test('Chicago winter trips never need to wait for a negligible improvement over an immediate alternative',()=>{
    const candidates=require('../docs/data/us-route-candidates.json').routes['MW-S'];
    const start=new Date('2026-12-21T15:00:00Z');
    const entries=candidates.map((r,i)=>{
        const a=ShadowRouter.analyzeRouteSegments(r.geometry.coordinates,start,Math.round(r.duration),r.legs.flatMap(l=>l.steps));
        return {base:!i,index:i,extra:Math.round(r.duration)-Math.round(candidates[0].duration),
            result:Departures.compare(Departures.prepare(a))};
    });
    const {pick,base,immediate}=Departures.choices(entries,60);
    assert.equal(pick,immediate);
    assert.equal(pick.row.minutes,0);
    assert.ok(base.row.strong-pick.row.strong>450);
});
vm.runInContext(fs.readFileSync(path.join(root,'js/departure-shadows.js'),'utf8'),sandbox);

test('departure shadows follow the new sun ray, require reliable heights and keep gaps exposed',async()=>{
    const s={lat:42,lng:-71,seconds:60};
    const group={grid:{latOrigin:41.99,lngOrigin:-71.01,cosLat:.74},tileSizeM:5000,
        files:{'0:0':'0_0.json'},identity:'test',errorM:2};
    const at=(x,y)=>{
        const p=SceneShadow.unprojectPoint(x,y,s);
        return [p.lat,p.lng];
    };
    const building={ground:0,groundVerticalErrorM:2,heightLower:32,heightUpper:35,minHeightUpper:0,minHeightLower:0,
        polygon:[at(100,-15),at(116,-15),at(116,15),at(100,15)]};
    const terrain=[[42,-71,0],...[250,600,1200,2400].map(y=>[...at(0,y),y===250?100:0])];
    const input={samples:[s,s,s],departureTiles:[group]};
    async function run(read) {
        const rows=[[90,8],[0,8],[270,8],[90,42]].map(([azimuth,altitude])=>({
            high:Uint8Array.of(1,1,1),shield:new Uint8Array(3),checked:0,strong:180,weighted:144,
            rays:new Map([0,1,2].map(i=>[i,{azimuth:i===1?azimuth:270,altitude,risk:.8}]))
        }));
        await sandbox.DepartureShadows.refine(input,{rows},read);
        return rows;
    }
    let reads=0;
    const rows=await run(async(g,k)=>{reads++;assert.equal(k,'0:0');return {terrain,buildings:[building]};});
    assert.equal(reads,1);
    assert.deepEqual(rows.map(r=>r.shield[1]),[1,2,0,0]);
    assert.deepEqual(rows.map(r=>r.longest),[60,60,180,180]);
    assert.deepEqual(rows.map(r=>r.strong),[120,120,180,180]);
    assert.equal(rows[0].burden,276);
    assert.equal(rows[0].openStrong,180);
    assert.equal(rows[0].checked,180);
    for(const read of [async()=>null,async()=>{throw Error('evicted');},
        async()=>({terrain:[],buildings:[building]}),
        async()=>({terrain:terrain.slice(0,2),buildings:[{...building,groundVerticalErrorM:30}]})]){
        for(const row of await run(read)) {
            assert.equal(row.strong,180);
            assert.equal(row.longest,180);
            assert.equal(row.shield.some(Boolean),false);
        }
    }
});

test('departure windows match full route recalculation at every offset on a winter California trip', () => {
    const raw=require('../docs/data/us-route-candidates.json').routes['WE-L'][0];
    const start=Date.parse('2026-12-21T15:00:00Z');
    const at=minutes=>ShadowRouter.analyzeRouteSegments(raw.geometry.coordinates,new Date(start+minutes*60000),
        Math.round(raw.duration),raw.legs.flatMap(l=>l.steps));
    const initial=at(0);
    const result=Departures.compare(Departures.prepare(initial));
    assert.equal(result.startTimestamp,start);
    assert.equal(result.forecast,false);
    assert.equal(result.rows.length,13);
    for (const row of result.rows) {
        const full=at(row.minutes);
        const metric=ShadowRouter.glareMetrics(full);
        assert.equal(row.strong,metric.strongSeconds);
        assert.equal(row.longest,metric.longestSeconds);
        assert.ok(full.segments.every((s,i)=>row.high[i]===Number(s.segmentDurationSec>0 && s.glareRisk>.45)));
    }
    // In this slot the added low-sun exposure leaves <30 s to save.
    assert.ok(result.rows.slice(1,4).every(row=>result.rows[0].strong-row.strong<30));
    assert.equal(result.rows[Departures.recommend(result.rows,15)].minutes,0);
    const earlier=Departures.compare(Departures.prepare(at(-15)));
    assert.equal(earlier.rows[Departures.recommend(earlier.rows,15)].minutes,10);
    assert.equal(Departures.recommend(result.rows,0),0);
});

test('forecast gaps switch the whole comparison to clear sky while a true zero remains valid', () => {
    const date=new Date('2026-12-21T13:30:00Z');
    const profile=createForecastProfile(date,{dni:0,direct:0});
    const sun=SolarPhysics.spaPosition(date,42.35,-71.10);
    const s={p1:[42.35,-71.10],heading:sun.azimuth,passTime:date,segmentDurationSec:60,
        occlusionRatio:1,shadeSource:'building',confirmedShade:true};
    const analysis={startTimestamp:date.getTime(),segments:[s],weatherProfile:profile};
    const covered=Departures.compare(Departures.prepare(analysis));
    assert.equal(covered.forecast,true);
    assert.ok(covered.rows.every(row=>!row.strong));
    profile.locations[0].radiation.dni[2]=null;
    const fallback=Departures.compare(Departures.prepare(analysis));
    assert.equal(fallback.forecast,false);
    assert.equal(fallback.rows[0].strong,60);
    assert.deepEqual(fallback.rows,Departures.compare(Departures.prepare({...analysis,weatherProfile:null})).rows);
    assert.equal(s.occlusionRatio,1);
    const tunnel=Departures.compare(Departures.prepare({...analysis,segments:[{...s,shadeSource:'tunnel'}]}));
    assert.ok(tunnel.rows.every(row=>!row.strong));
    assert.equal(Departures.prepare({...analysis,startTimestamp:undefined}),null);
    assert.equal(Departures.prepare({...analysis,segments:[{...s,heading:NaN}]}),null);
});

test('departure suggestions exclude isolated dips, longer peaks and worse overall glare', () => {
    const base={minutes:0,strong:180,longest:60,burden:400};
    const better={minutes:5,strong:80,longest:25,burden:180};
    const other={...better,minutes:10,strong:70};
    assert.equal(Departures.recommend([base,better,other]),1);
    assert.equal(Departures.recommend([base,better,base]),0);
    assert.equal(Departures.recommend([base,{...better,longest:81},other],5),0);
    assert.equal(Departures.recommend([base,{...better,burden:402},other],5),0);
    assert.equal(Departures.recommend([base,{...better,strong:151},other],5),0);
});

test('worker departure clock survives midnight and sparse geometry without rewriting the original segments', () => {
    const startTimestamp=Date.parse('2026-06-01T23:59:00Z');
    const result=runSolarWorkerMessage({id:37,startTimestamp,durationSec:180,coordinates:[[-71,42],[-71,42],[-71.01,42]],timeLookup:[0,0,180]});
    assert.equal(result.startTimestamp,startTimestamp);
    assert.equal(result.segments[0].geometryIndex,1);
    const input=Departures.prepare(result);
    assert.equal(input.samples[0].at,startTimestamp+90000);
    assert.equal(Departures.compare(input).rows.at(-1).minutes,60);
});

test('Chicago winter morning retains the next-best glare route inside a two-minute detour', async () => {
    const candidates = require('../docs/data/us-route-candidates.json').routes['MW-S'];
    const coords = candidates[0].geometry.coordinates;
    const point = ([lng,lat]) => ({lat,lng});
    const previous = sandbox.SceneShadow;
    sandbox.SceneShadow = null;
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(point(coords[0]),point(coords.at(-1)),
            new Date('2026-12-21T15:00:00Z'),false,{candidates,disableWeatherRefinement:true,
                preferredRouteRole:'glareFree',maxExtraSeconds:120});
        const {fastest,glareFree,all} = result.routes;
        assert.equal(fastest.durationSec,972);
        assert.equal(glareFree.durationSec,1058);
        assert.equal(all.find(r => r.id === glareFree.id),glareFree);
        assert.ok(glareFree.tradeoff.strongGlareSecondsSaved > 399);
        assert.ok(result.precisionCandidateIds.every(id => all.find(r => r.id === id).durationSec <= 1092));
        const journey = require('../js/journey-upgrades');
        for (const [minutes, expected] of [[0,972],[2,1058],[5,1122],[2,1058]]) {
            assert.equal(journey.apply(result,minutes).routes.glareFree.durationSec,expected);
        }
    } finally { sandbox.SceneShadow = previous; }
});

test('traffic ETA governs the baseline and both ranked solar roles when the budget changes', () => {
    const route=(id,durationSec,baseDurationSec,risk)=>({id,durationSec,baseDurationSec,raw:{},
        analyzed:{avgGlareRisk:risk,totalUvExposureUnits:100*risk,avgShadeCoverage:1-risk,sunlitTimeSeconds:durationSec*risk}});
    const base=route('base',1000,1000,.9), middle=route('middle',1120,900,.45), far=route('far',1300,800,.05);
    const data=ShadowRouter.buildHeuristicProgressResult([far,base,middle],1,new Date('2026-07-01T16:00:00Z'),{lat:42,lng:-71},120);
    assert.equal(data.routes.fastest,base);
    assert.equal(data.routes.shade,middle);
    const journey=require('../js/journey-upgrades');
    for (const [cap,expected] of [[5,far],[2,middle],[0,base]]) {
        const {routes}=journey.apply(data,cap);
        assert.equal(routes.glareFree,expected);
        assert.equal(routes.shade,expected);
    }
    middle.traffic={blocked:true};
    assert.equal(journey.apply(data,2).routes.shade,base);
    assert.equal(journey.apply(data,2).routes.glareFree,base);
});

test('night removes solar incentives only when the entire comparison is below the horizon',()=>{
    const make=(id,durationSec,distanceMeters,sunAltitude,risk)=>({id,durationSec,distanceMeters,
        analyzed:{avgGlareRisk:risk,segments:[{glareRisk:risk,segmentDurationSec:durationSec,sunAltitude}]}});
    const slow=make('slow',660,700,-1,0),long=make('long',600,1200,-2,.9),short=make('short',600,1000,-2,.9);
    const dark=ShadowRouter.selectRouteRoles([long,slow,short]);
    assert(dark.night);
    for(const k of ['fastest','glareFree','shade'])assert.equal(dark[k].id,'short');
    assert.equal(dark.solarAlternatives.glareFree.length,0);
    long.analyzed.segments[0].sunAltitude=.1;
    assert(!ShadowRouter.selectRouteRoles([long,slow]).night);
    delete long.analyzed.segments[0].sunAltitude;
    assert(!ShadowRouter.selectRouteRoles([long,slow]).night);
});

test('strong glare duration can justify a detour even when mean improvement is small', () => {
    const make = (id, durationSec, risks) => ({id, durationSec, analyzed:{
        avgGlareRisk:risks.reduce((n,[risk,s])=>n+risk*s,0)/durationSec,
        segments:risks.map(([glareRisk,segmentDurationSec])=>({glareRisk,segmentDurationSec}))}});
    const base=make('base',600,[[.9,30],[0,570]]), alternative=make('alternative',660,[[0,660]]);
    assert.ok(base.analyzed.avgGlareRisk < .05);
    assert.equal(ShadowRouter.selectRouteRoles([base,alternative]).glareFree.id,'alternative');
    alternative.durationSec=900;
    assert.equal(ShadowRouter.selectRouteRoles([base,alternative]).glareFree.id,'base');
    assert.equal(ShadowRouter.glareAlternativeReason({fastest:base,all:[base,alternative]},base,10),'ratio');
    alternative.durationSec=660;
    assert.equal(ShadowRouter.glareAlternativeReason({fastest:base,all:[base,alternative]},base,0),'budget');
});

test('glare burden separates uninterrupted exposure from equal total exposure', () => {
    const metrics=rows=>ShadowRouter.glareMetrics({segments:rows.map(([glareRisk,segmentDurationSec])=>({glareRisk,segmentDurationSec}))});
    const a=metrics([[.8,120],[0,120]]),b=metrics([[.8,60],[0,60],[.8,60],[0,60]]);
    assert.equal(a.strongSeconds,b.strongSeconds);
    assert.equal(a.longestSeconds,120);assert.equal(b.longestSeconds,60);
    assert.ok(a.burden>b.burden);
});

test('live glare preserves forecast and expires original shadow time without renewing it', () => {
    const originalSun=sandbox.SunCalc.getPosition, originalForecast=sandbox.WeatherRadiation.interpolateAt;
    try {
        sandbox.SunCalc.getPosition=()=>({altitude:10,azimuth:250});
        sandbox.WeatherRadiation.interpolateAt=profile=>({dni:profile.dni,directRadiation:profile.dni*.17,diffuseRadiation:0,shortwaveRadiation:profile.dni*.17});
        const at=new Date('2026-10-28T21:17:00Z');
        const base={heading:230,p1:[42.34,-71.14],p2:[42.33,-71.14],passTime:at,segmentDurationSec:60,occlusionRatio:0};
        const bright=ShadowRouter.refreshGlareSegments([base],0,0,at,{dni:600})[0];
        const dim=ShadowRouter.refreshGlareSegments([base],0,0,at,{dni:60})[0];
        assert.ok(bright.glareRisk>.45);assert.ok(dim.glareRisk<.45);
        assert.equal(dim.irradiance.model,'OPEN_METEO_FORECAST');
        const shade=ShadowRouter.refreshGlareSegments([{...base,occlusionRatio:1}],0,0,at,{dni:600})[0];
        assert.equal(shade.glareRisk,0);
        const stale=ShadowRouter.refreshGlareSegments([shade],0,0,new Date(+at+121000),{dni:600})[0];
        assert.equal(stale.occlusionRatio,null);assert.equal(stale.confirmedShade,false);
        const unknown=ShadowRouter.refreshGlareSegments([{...base,occlusionRatio:null}],0,0,at,{dni:600})[0];
        assert.equal(unknown.occlusionRatio,null);
    } finally {sandbox.SunCalc.getPosition=originalSun;sandbox.WeatherRadiation.interpolateAt=originalForecast;}
});

test('low winter sun is screened as possible side glare, while dim, behind, high and blocked sun stay out', () => {
    const p=require('../js/route-presentation.js');
    const sun={azimuth:228,altitude:9}, light={model:'OPEN_METEO_FORECAST',dni:498};
    const segment={...SolarPhysics.drivingGlare(254,sun,light,0),irradiance:light,occlusionRatio:0};
    assert.ok(SolarPhysics.disabilityGlare(254,sun,light,0).normalizedPotential<.45);
    assert.equal(segment.peripheralGlare,true);
    assert.equal(p.segmentStyle(segment).dashArray,'7 7');
    assert.equal(p.assessment(segment).warningRisk,0);
    for(const [heading,altitude,dni,occlusion] of [[254,9,70,0],[80,9,498,0],[254,45,498,0],[254,9,498,1],[254,-3,498,0],[290,9,498,0]]) {
        const s=SolarPhysics.drivingGlare(heading,{...sun,altitude},{dni},occlusion);
        assert.equal(s.peripheralGlare,false);
        assert.ok(s.glareRisk<.45);
    }
    const direct=SolarPhysics.drivingGlare(228,sun,light,0);
    assert.equal(direct.peripheralGlare,false);
    assert.ok(p.assessment({...segment,...direct}).warningRisk>.45);
    const route=(id,heading)=>({id,durationSec:100,analyzed:{segments:[
        {...SolarPhysics.drivingGlare(heading,sun,light,0),segmentDurationSec:100}
    ]}});
    assert.equal(ShadowRouter.selectRouteRoles([route('open',254),route('away',310)]).glareFree.id,'away');
});

test('a low sun shadow cannot outlive its original ray or survive a mixed road edge', () => {
    const at=new Date('2026-12-07T20:06:00Z');
    const s={heading:254,passTime:at,p1:[42.34,-71.14],p2:[42.34,-71.141],
        lowSun:true,segmentDurationSec:20,occlusionRatio:1,confirmedShade:true,shadeSource:'building',irradiance:{dni:500}};
    const live=delay=>ShadowRouter.refreshGlareSegments([s],0,0,new Date(+at+delay),null)[0];
    assert.equal(live(30000).glareRisk,0);
    assert.equal(live(30001).occlusionRatio,null);
    assert.ok(live(30001).glareRisk>.45);
    const mixed=ShadowRouter.mapPrecisionAnalysisToOriginalGeometry({segments:[{...s,occlusionRatio:0},s]},
        {segments:[s]},[[-71.14,42.34],[-71.141,42.34]],{distances:[0,20,82],coordinates:[]}).segments[0];
    assert.equal(mixed.confirmedShade,false);
    assert.equal(mixed.shadeBoundary,true);
    assert.equal(mixed.occlusionRatio,null);
    assert.ok(mixed.glareRisk>.45);
});

test('position and eye-height envelope rejects a grazing building while retaining a wide barrier',()=>{
    const scene={origin:{lat:0,lng:0},coverage:{buildings:true},buildings:[]};
    const hit=(y,h)=>{
        scene.buildings=[{ground:0,height:h,polygon:[{x:30,y:-y},{x:45,y:-y},{x:45,y},{x:30,y}]}];
        return SceneShadow.getSegmentOcclusion([0,0],[0,.0001],{altitude:9,azimuth:90},scene,0);
    };
    assert.equal(hit(2,20).occlusionRatio,null);
    assert.equal(hit(8,7).occlusionRatio,null);
    assert.equal(hit(8,20).occlusionRatio,1);
    assert.equal(hit(8,20).uncertainty.eyeHeightM,1.5);
});

test('precision remapping replaces heuristic glare with the refined occlusion', () => {
    const at=new Date('2026-10-28T21:17:00Z'),coords=[[-71.14,42.34],[-71.15,42.34]];
    const segment={p1:[42.34,-71.14],p2:[42.34,-71.15],heading:270,passTime:at,glareRisk:.9,segmentDurationSec:60};
    const refined={segments:[{...segment,occlusionRatio:1,confirmedShade:true,shadeState:'confirmed-shade',irradiance:{dni:600}}]};
    const mapped=ShadowRouter.mapPrecisionAnalysisToOriginalGeometry(refined,{segments:[segment]},coords,{distances:[0,1000],coordinates:coords});
    assert.equal(mapped.segments[0].glareRisk,0);assert.equal(mapped.avgGlareRisk,0);
    assert.equal(mapped.coordinates,coords);
});

test('via candidates follow a bent road corridor instead of crossing its OD chord', () => {
    const route = { geometry: { coordinates: [[-71, 42], [-71, 42.03], [-70.96, 42.03]] } };
    const points = ShadowRouter.buildExplorationViaPoints(route);
    assert.equal(points.length, 2);
    for (const point of points) {
        assert.ok(ShadowRouter.distanceToRoute(point.lat, point.lng, route.geometry.coordinates) < 1250);
        assert.ok(point.lat > 42.02);
    }
    assert.equal(ShadowRouter.buildExplorationViaPoints({ geometry: { coordinates: [[0, 0], [0, 0]] } }).length, 0);
});

test('road rules match either direction of a two-way road and ignore unrelated or behind signs', async () => {
    const oldFetch = sandbox.fetch;
    sandbox.fetch = async () => ({ ok: true, json: async () => ({ elements: [
        { type: 'way', id: 1, nodes: [11, 12], tags: { highway: 'primary', maxspeed: '35 mph', name: 'Main' },
            geometry: [{ lat: 42.001, lon: -71 }, { lat: 41.999, lon: -71 }] },
        { type: 'way', id: 2, tags: { highway: 'primary', maxspeed: '60 mph' },
            geometry: [{ lat: 41.999, lon: -71.0002 }, { lat: 42.001, lon: -71.0002 }] },
        { type: 'node', id: 99, lat: 42.0001, lon: -71, tags: { highway: 'stop' } },
        { type: 'node', id: 11, lat: 41.9999, lon: -71, tags: { barrier: 'toll_booth' } }
    ] }) });
    try {
        const result = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(42, -71, {
            countryCode: 'us', roadContext: { heading: 0 }
        });
        assert.equal(result.roadName, 'Main');
        assert.equal(result.rawSpeedLimit, 35);
        assert.equal(result.isStopSignAhead, false);
        assert.equal(result.isTollBoothAhead, false);
    } finally { sandbox.fetch = oldFetch; }
});

test('road rules request way membership, reject opposite stops and recognize signed directions', async () => {
    const original=sandbox.fetch;
    let tags,query;
    sandbox.fetch=async url=>{
        query=decodeURIComponent(url);
        return {ok:true,json:async()=>({elements:[
            {type:'way',id:1,nodes:[10,11,12],tags:{highway:'residential'},
                geometry:[{lat:41.999,lon:-71},{lat:42.0003,lon:-71},{lat:42.001,lon:-71}]},
            {type:'node',id:11,lat:42.0003,lon:-71,tags}
        ]})};
    };
    async function read(t){
        tags=t;
        return Geocoder.fetchCurrentRoadSpeedLimitAndRules(42,-71,{countryCode:'US',roadContext:{heading:0}});
    }
    try {
        assert.ok((await read({highway:'stop',direction:'forward'})).isStopSignAhead);
        assert.match(query,/out body geom/);
        assert.equal((await read({highway:'stop',direction:'backward'})).controls.length,0);
        assert.equal((await read({highway:'stop',stop:'minor'})).controls.length,0);
        assert.equal((await read({highway:'stop',stop:'all'})).controls[0].kind,'all');
        assert.equal((await read({highway:'traffic_signals','traffic_signals:direction':'backward'})).controls.length,0);
        assert.equal((await read({'traffic_sign:forward':'US:R10-11'})).controls[0].kind,'noRed');
    }finally{sandbox.fetch=original;}
});

function runSolarWorkerMessage(data, importAvailable = true) {
    const messages = [];
    const workerSandbox = {
        console,
        Math,
        Date,
        Number,
        String,
        Array,
        Object,
        JSON,
        Map,
        Set,
        Float64Array,
        Promise,
        AbortController,
        setTimeout,
        clearTimeout,
        isFinite,
        self: null,
        postMessage: message => messages.push(message),
        importScripts: (...files) => {
            if (!importAvailable) throw new Error('scene module unavailable');
            for (const file of files) {
                vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8'), workerSandbox, { filename: file });
            }
        }
    };
    workerSandbox.self = workerSandbox;
    vm.createContext(workerSandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/solar-worker.js'), 'utf8'), workerSandbox, { filename: 'js/solar-worker.js' });
    workerSandbox.self.onmessage({ data });
    assert.equal(messages.length, 1);
    return messages[0].result;
}

function suppressExpectedWarnings(task) {
    const originalWarn = console.warn;
    console.warn = () => {};
    return Promise.resolve().then(task).finally(() => { console.warn = originalWarn; });
}

function createMemoryIndexedDb() {
    const stores = new Map();
    const makeStore = name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const values = stores.get(name);
        const request = result => {
            const value = {};
            queueMicrotask(() => { value.result = result(); if (value.onsuccess) value.onsuccess(); });
            return value;
        };
        return {
            indexNames: { contains: () => false },
            createIndex: () => {},
            count: () => request(() => values.size),
            clear: () => values.clear(),
            index: field => ({openKeyCursor: () => {
                const result={},entries=[...values].filter(([,v])=>v[field]!==undefined);let i=0;
                const next=()=>queueMicrotask(()=>{const entry=entries[i++];result.result=entry?{primaryKey:entry[0],key:entry[1][field],continue:next}:null;result.onsuccess?.();});next();return result;
            }}),
            put: (value, key) => values.set(key, structuredClone(value)),
            get: key => request(() => values.has(key) ? structuredClone(values.get(key)) : undefined),
            getAll: () => request(() => [...values.values()].map(value => structuredClone(value))),
            getAllKeys: () => request(() => [...values.keys()]),
            delete: key => values.delete(key)
        };
    };
    const db = {
        objectStoreNames: { contains: name => stores.has(name) },
        createObjectStore: makeStore,
        transaction(name) {
            const transaction = { objectStore: key => makeStore(key || name) };
            setTimeout(() => { if (transaction.oncomplete) transaction.oncomplete(); }, 0);
            return transaction;
        }
    };
    return {
        open() {
            const request = { result: db, transaction: { objectStore: makeStore } };
            queueMicrotask(() => {
                if (request.onupgradeneeded) request.onupgradeneeded();
                if (request.onsuccess) request.onsuccess();
            });
            return request;
        }
    };
}

test('distance and bearing calculations handle normal and invalid inputs', () => {
    assert.equal(ShadowRouter.calculateDistanceMeters(0, 0, 0, 0), 0);
    assert.ok(Math.abs(ShadowRouter.calculateDistanceMeters(0, 0, 0, 1) - 111194.9) < 200);
    assert.ok(Math.abs(ShadowRouter.calculateBearing(0, 0, 1, 0) - 0) < 1e-9);
    assert.ok(Math.abs(ShadowRouter.calculateBearing(0, 0, 0, 1) - 90) < 1e-9);
    assert.equal(ShadowRouter.calculateDistanceMeters(NaN, 0, 0, 0), 0);
    assert.equal(ShadowRouter.calculateBearing(undefined, 0, 0, 0), 0);
});

test('legacy normalized direct-solar factor excludes twilight and invalid altitude', () => {
    assert.ok(ShadowRouter.calculateSolarUvIntensity(45) > 0);
    assert.equal(ShadowRouter.calculateSolarUvIntensity(-1), 0);
    assert.equal(ShadowRouter.calculateSolarUvIntensity(-7), 0);
    assert.equal(ShadowRouter.calculateSolarUvIntensity(NaN), 0);
    assert.equal(ShadowRouter.calculateSolarUvIntensity(null), 0);
});

test('glare risk respects invalid, night, high-angle, and angular boundaries', () => {
    assert.equal(ShadowRouter.calculateSegmentGlare(NaN, { altitude: 10, azimuth: 0 }), 0);
    assert.equal(ShadowRouter.calculateSegmentGlare(0, { altitude: -1, azimuth: 0 }), 0);
    assert.ok(ShadowRouter.calculateSegmentGlare(0, { altitude: 5, azimuth: 0 }) > 0);
    assert.ok(ShadowRouter.calculateSegmentGlare(0, { altitude: 60, azimuth: 0 }) > 0);
    assert.ok(ShadowRouter.calculateSegmentGlare(45, { altitude: 5, azimuth: 0 }) >= 0);
});

test('offline route fallback never returns a synthetic navigation route', () => {
    assert.equal(OfflineMap.canCalculateRouteOffline(), false);
    assert.equal(OfflineMap.generateStandaloneRoute({ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, new Date()), null);
});

test('NREL SPA matches the published 2003 reference case', () => {
    const position = SolarPhysics.spaPosition(
        new Date('2003-10-17T19:30:30Z'), 39.742476, -105.1786,
        { elevationMeters: 1830.14, pressurePa: 82000, temperatureC: 11, deltaTSeconds: 67 }
    );
    assert.ok(Math.abs(position.zenith - 50.111622) < 0.00001, position.zenith);
    assert.ok(Math.abs(position.azimuth - 194.340241) < 0.00001, position.azimuth);
    assert.equal(position.model, 'NREL_SPA_R1');
});

test('browser loads NREL SPA and SolarPhysics before the SunCalc compatibility API', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const nrelIndex = html.indexOf('js/nrel-spa.js');
    const physicsIndex = html.indexOf('js/solar-physics.js');
    const sunCalcIndex = html.indexOf('js/suncalc.js');
    assert.ok(nrelIndex >= 0 && nrelIndex < physicsIndex);
    assert.ok(physicsIndex < sunCalcIndex);
});

test('Bird clear-sky model matches the NREL spreadsheet vector', () => {
    const irradiance = SolarPhysics.birdClearSky(
        { zenith: 63.52421726 }, new Date('2015-01-01T19:00:00Z'),
        {
            pressurePa: 84000, ozoneCm: 0.3, precipitableWaterCm: 1.5,
            aod500: 0.1, aod380: 0.15, asymmetry: 0.85, albedo: 0.2,
            dniExtraWm2: 1414.91335, source: 'NREL_BIRD_REFERENCE'
        }
    );
    assert.ok(Math.abs(irradiance.dni - 805.171223) < 0.01, irradiance.dni);
    assert.ok(Math.abs(irradiance.directHorizontal - 358.961716) < 0.01, irradiance.directHorizontal);
    assert.ok(Math.abs(irradiance.ghi - 450.215507) < 0.01, irradiance.ghi);
    assert.ok(Math.abs(irradiance.dhi - 91.253791) < 0.01, irradiance.dhi);
});

test('CIE glare proxy is continuous and confirmed occlusion removes direct glare', () => {
    const sun = { altitude: 8, azimuth: 90 };
    const irradiance = { dni: 850 };
    const ahead = SolarPhysics.disabilityGlare(90, sun, irradiance, 0);
    const aside = SolarPhysics.disabilityGlare(20, sun, irradiance, 0);
    const blocked = SolarPhysics.disabilityGlare(90, sun, irradiance, 1);
    assert.ok(ahead.veilingLuminanceCdM2 > aside.veilingLuminanceCdM2);
    assert.equal(blocked.veilingLuminanceCdM2, 0);
    assert.equal(blocked.normalizedPotential, 0);
});

test('overhead sun remains high exposure when clear and glare cannot reduce it', () => {
    const sunIntensity = ShadowRouter.calculateSolarUvIntensity(70);
    const glare = ShadowRouter.calculateSegmentGlare(180, { altitude: 70, azimuth: 180 });
    const clearExposure = ShadowRouter.calculateDirectSolarExposure(sunIntensity, 0);
    const shadedExposure = ShadowRouter.calculateDirectSolarExposure(sunIntensity, 1);
    assert.ok(glare < 0.1, `expected low overhead glare, got ${glare}`);
    assert.ok(clearExposure > 0.9, `clear overhead exposure must remain high, got ${clearExposure}`);
    assert.equal(shadedExposure, 0);
    assert.equal(
        ShadowRouter.calculateDirectSolarExposure(sunIntensity, 0),
        ShadowRouter.calculateDirectSolarExposure(sunIntensity, 0),
        'exposure has no glare input and cannot be reduced by glare'
    );
});

test('heuristic shade potential is never reported as confirmed shade', () => {
    const result = ShadowRouter.analyzeRouteSegments(
        [[127, 37], [127.01, 37]], new Date('2026-06-21T03:00:00Z'), 100, null, null
    );
    assert.equal(result.analysisMode, 'heuristic');
    assert.equal(result.confirmedShadeRatio, 0);
    assert.ok(result.estimatedShadeRatio >= 0 && result.estimatedShadeRatio <= 1);
    assert.ok(result.segments.every(segment => segment.shadeState !== 'confirmed-shade'));
    assert.ok(result.segments.every(segment => segment.occlusionRatio === null));
});

test('screen drag deltas are inverse-rotated exactly once for heading-up maps', () => {
    const eastAt90 = RouteState.inverseRotateScreenDelta(100, 0, 90);
    assert.ok(Math.abs(eastAt90.x) < 1e-9);
    assert.ok(Math.abs(eastAt90.y - 100) < 1e-9);
    const eastAt180 = RouteState.inverseRotateScreenDelta(100, 0, 180);
    assert.ok(Math.abs(eastAt180.x + 100) < 1e-9);
    assert.ok(Math.abs(eastAt180.y) < 1e-9);
});

test('two-finger map rotation follows the screen gesture direction', () => {
    // In screen coordinates +30 degrees is a clockwise finger rotation. The
    // map bearing offset must be -30 because CSS renders rotate(-bearing),
    // producing the same clockwise visual movement as the fingers.
    assert.equal(RouteState.manualMapRotationFromTouchAngles(0, 30, 0), -30);
    assert.equal(RouteState.manualMapRotationFromTouchAngles(0, -45, 0), 45);
    assert.equal(RouteState.manualMapRotationFromTouchAngles(10, -170, 170), -10);
    assert.equal(RouteState.manualMapRotationFromTouchAngles(10, 170, -170), 30);
});

test('rotated map screen and layout coordinates round-trip at all navigation angles', () => {
    const center = { x: 540, y: 960 };
    const layout = { width: 1440, height: 1440 };
    const points = [
        { x: 720, y: 720 }, { x: 1100, y: 900 }, { x: 300, y: 1200 }, { x: 540, y: 960 }
    ];
    for (const angle of [0, 30, 45, 90, 135, 180, 225, 270, 315, 359]) {
        for (const point of points) {
            const screen = RouteState.rotatedLayoutPointToScreen(
                point.x, point.y, center.x, center.y, layout.width, layout.height, angle
            );
            const restored = RouteState.screenPointToRotatedLayout(
                screen.x, screen.y, center.x, center.y, layout.width, layout.height, angle
            );
            assert.ok(Math.abs(restored.x - point.x) < 1e-8, `x round-trip failed at ${angle}°`);
            assert.ok(Math.abs(restored.y - point.y) < 1e-8, `y round-trip failed at ${angle}°`);
        }
    }
});

test('APK update checks ignore scene releases and compare SemVer without parseFloat', () => {
    assert.equal(VersionUtils.compareSemver('v1.10.0', '1.9.9') > 0, true);
    assert.equal(VersionUtils.compareSemver('app-v1.0', '1.0.0'), 0);
    assert.equal(VersionUtils.isApkRelease({ tag_name: 'scene-us-west-hybrid-v1', assets: [] }), false);
    assert.equal(VersionUtils.isApkRelease({ tag_name: 'scene-data', assets: [{ name: 'SolarLessNavi.apk' }] }), true);
});

test('scene projection and polygon ray intersection are deterministic', () => {
    const origin = { lat: 37.5, lng: 127.0 };
    const local = SceneShadow.projectPoint(37.5, 127.001, origin);
    assert.ok(local.x > 80 && local.x < 100);
    assert.ok(Math.abs(local.y) < 0.001);

    const square = [{ x: 20, y: -10 }, { x: 40, y: -10 }, { x: 40, y: 10 }, { x: 20, y: 10 }];
    assert.equal(SceneShadow.pointInPolygon({ x: 30, y: 0 }, square), true);
    assert.equal(SceneShadow.intersectRayWithPolygon({ x: 0, y: 0 }, { x: 1, y: 0 }, square), 20);
    assert.equal(SceneShadow.intersectRayWithPolygon({ x: 0, y: 30 }, { x: 1, y: 0 }, square), null);
});

test('terrain grid preserves exact nearest-sample results without retaining full building geometry', () => {
    const samples = [];
    for (let x = -1000; x <= 1000; x += 50) {
        for (let y = -1000; y <= 1000; y += 50) samples.push({ x, y, elevation: 100 + (x + y) / 1000 });
    }
    const grid = SceneShadow.buildTerrainGrid(samples, 200);
    for (const point of [{ x: 17, y: 29 }, { x: 851, y: -733 }, { x: -999, y: 998 }]) {
        const linear = SceneShadow.findNearestTerrainSample(point, samples, Infinity);
        const indexed = SceneShadow.findNearestTerrainSample(point, samples, Infinity, grid);
        assert.equal(indexed.sample, linear.sample);
        assert.equal(indexed.distance, linear.distance);
    }
    assert.ok(Object.keys(grid.cells).length < samples.length);
});

test('building spatial index keeps ray occlusion parity', () => {
    const buildings = Array.from({ length: 500 }, (_, index) => ({
        polygon: [{ x: 1000 + index * 20, y: 1000 }, { x: 1010 + index * 20, y: 1000 }, { x: 1010 + index * 20, y: 1010 }, { x: 1000 + index * 20, y: 1010 }],
        bounds: { minX: 1000 + index * 20, maxX: 1010 + index * 20, minY: 1000, maxY: 1010 },
        height: 10,
        ground: 0
    }));
    buildings.push({
        polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
        bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 }, height: 30, ground: 0
    });
    const base = {
        origin: { lat: 0, lng: 0 }, coverage: { buildings: true, terrain: false, tunnels: false },
        buildings, tunnels: [], terrainSamples: [], terrainProfiles: []
    };
    const sun = { altitude: 10, azimuth: 90 };
    const linear = SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], sun, base, 0);
    const indexed = SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], sun, { ...base, buildingGrid: SceneShadow.buildBuildingGrid(buildings) }, 0);
    assert.deepEqual(indexed, linear);
});

test('terrain ray obstruction respects night, invalid data, and horizon tolerance', () => {
    assert.equal(SceneShadow.isTerrainRayOccluded(100, -1, [100, 200], [130, 160]), false);
    assert.equal(SceneShadow.isTerrainRayOccluded(100, 10, [100, 200], [130, 160]), true);
    assert.equal(SceneShadow.isTerrainRayOccluded(100, 10, [100], [101]), false);
    assert.equal(SceneShadow.isTerrainRayOccluded(NaN, 10, [100], [300]), false);
});

test('v3 terrain uncertainty distinguishes robust block, uncertain horizon, and clear sky', () => {
    const blocked = SceneShadow.classifyTerrainRayOcclusion(100, 10, [100], [140], 10);
    const uncertain = SceneShadow.classifyTerrainRayOcclusion(100, 10, [100], [124], 10);
    const clear = SceneShadow.classifyTerrainRayOcclusion(100, 10, [100], [100], 10);
    assert.equal(blocked.state, 'blocked');
    assert.equal(uncertain.state, 'uncertain');
    assert.equal(clear.state, 'clear');
    assert.equal(SceneShadow.classifyTerrainRayOcclusion(100, 10, [100], [null], 10).state, 'unknown');
});

test('precision scene DEM elevation feeds SPA pressure and Bird irradiance', () => {
    const p1 = [39.7392, -104.9903];
    const p2 = [39.7393, -104.9893];
    const origin = { lat: p1[0], lng: p1[1] };
    const projected = SceneShadow.projectPoint((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, origin);
    const terrainSamples = [{ ...projected, elevation: 1609 }];
    const scene = {
        origin, terrainSamples,
        terrainGrid: SceneShadow.buildTerrainGrid(terrainSamples),
        atmosphere: { temperatureC: 15 }
    };
    const options = ShadowRouter.segmentAtmosphereOptions(p1, p2, scene);
    assert.equal(options.elevationMeters, 1609);
    assert.equal(options.source, 'bird-standard-atmosphere+scene-dem-elevation');
    assert.ok(SolarPhysics.pressureFromElevation(options.elevationMeters) < SolarPhysics.pressureFromElevation(0));
    const date = new Date('2026-06-21T19:00:00Z');
    const high = sandbox.SunCalc.getPosition(date, p1[0], p1[1], options);
    const sea = sandbox.SunCalc.getPosition(date, p1[0], p1[1], { elevationMeters: 0 });
    assert.notEqual(high.altitude, sea.altitude);
    const highBird = SolarPhysics.birdClearSky(high, date, options);
    const seaBird = SolarPhysics.birdClearSky(sea, date, { elevationMeters: 0 });
    assert.notEqual(highBird.dni, seaBird.dni);
    const precisionScene = {
        ...scene, precisionReady: true, source: 'high-elevation-scene',
        coverage: { buildings: false, terrain: true, tunnels: false, buildingGround: true },
        segmentCoverage: [{ buildings: false, terrain: true, tunnels: false, buildingGround: true }],
        buildings: [], tunnels: [], terrainProfiles: []
    };
    const coordinates = [[p1[1], p1[0]], [p2[1], p2[0]]];
    const main = ShadowRouter.analyzeRouteSegments(coordinates, date, 60, null, precisionScene);
    const worker = runSolarWorkerMessage({
        id: 'high-elevation-scene', coordinates, startTimestamp: date.getTime(),
        durationSec: 60, timeLookup: [0, 60], scene: precisionScene
    });
    assert.equal(main.segments[0].atmosphereOptions.elevationMeters, 1609);
    assert.equal(worker.segments[0].atmosphereOptions.elevationMeters, 1609);
    assert.ok(Math.abs(main.segments[0].clearSkyIrradiance.dni - worker.segments[0].clearSkyIrradiance.dni) < 1e-9);
});

test('v3 building height provenance creates a deterministic sensitivity envelope', () => {
    assert.deepEqual({ ...SceneShadow.parseHeightModel({ height: '12 m' }) }, {
        height: 12, heightLower: 12, heightUpper: 12, heightSource: 'osm-height', heightEstimated: false,
        heightUncertainty: 'tag-value; source accuracy is not specified by OSM',
        minHeight: 0, minHeightLower: 0, minHeightUpper: 0, minHeightSource: 'ground'
    });
    assert.equal(SceneShadow.parseHeightModel({ height: '30 ft' }).height, 9.144);
    assert.deepEqual({ ...SceneShadow.parseHeightModel({ 'building:levels': '3' }) }, {
        height: 9.6, heightLower: 9, heightUpper: 13.5,
        heightSource: 'osm-building-levels', heightEstimated: true,
        heightUncertainty: '3.0-4.5 m/storey literature sensitivity envelope',
        minHeight: 0, minHeightLower: 0, minHeightUpper: 0, minHeightSource: 'ground'
    });
    assert.deepEqual({ ...SceneShadow.parseHeightModel({}) }, {
        height: 6, heightLower: 3, heightUpper: 12,
        heightSource: 'missing-height-default', heightEstimated: true,
        heightUncertainty: '3-12 m conservative sensitivity envelope; not a statistical CI',
        minHeight: 0, minHeightLower: 0, minHeightUpper: 0, minHeightSource: 'ground'
    });
    assert.deepEqual({ ...SceneShadow.parseHeightModel({ 'building:levels': '2', 'building:min_level': '3' }) }, {
        height: 16, heightLower: 15, heightUpper: 22.5,
        heightSource: 'osm-building-levels', heightEstimated: true,
        heightUncertainty: '3.0-4.5 m/storey literature sensitivity envelope',
        minHeight: 9.6, minHeightLower: 9, minHeightUpper: 13.5,
        minHeightSource: 'osm-building-min-level'
    });
    assert.deepEqual({ ...SceneShadow.parseHeightModel({ height: '4', min_height: '12' }) }, {
        height: 4, heightLower: 4, heightUpper: 4,
        heightSource: 'osm-height', heightEstimated: false,
        heightUncertainty: 'tag-value; source accuracy is not specified by OSM',
        minHeight: 4, minHeightLower: 4, minHeightUpper: 4,
        minHeightSource: 'osm-min-height-clamped-to-height', minHeightAdjusted: true
    });
});

test('floating building parts do not shade rays below their minimum height', () => {
    const scene = {
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: false, tunnels: false, buildingGround: true },
        segmentCoverage: [{ buildings: true, terrain: false, tunnels: false, buildingGround: true }],
        uncertaintyModel: { version: 'scene-uncertainty-v1', terrain: { relativeVerticalErrorM: 0 } },
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 20, heightLower: 20, heightUpper: 20,
            minHeight: 10, minHeightLower: 10, minHeightUpper: 10,
            ground: 0, groundVerticalErrorM: 0
        }],
        tunnels: [], terrainSamples: [], terrainProfiles: []
    };
    const below = SceneShadow.getSegmentOcclusion(
        [0, 0], [0.00001, 0], { altitude: 1, azimuth: 90 }, scene, 0
    );
    assert.equal(below.shadeState, 'confirmed-clear');
    const throughPart = SceneShadow.getSegmentOcclusion(
        [0, 0], [0.00001, 0], { altitude: 20, azimuth: 90 }, scene, 0
    );
    assert.equal(throughPart.shadeState, 'confirmed-shade');
});

test('v3 building envelope never turns a marginal height into confirmed shade', () => {
    const scene = {
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: false, tunnels: false, buildingGround: true },
        segmentCoverage: [{ buildings: true, terrain: false, tunnels: false, buildingGround: true }],
        uncertaintyModel: { version: 'scene-uncertainty-v1', terrain: { relativeVerticalErrorM: 10 } },
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 6, heightLower: 3, heightUpper: 12, ground: 0, groundVerticalErrorM: 0
        }],
        tunnels: [], terrainSamples: [], terrainProfiles: []
    };
    const marginal = SceneShadow.getSegmentOcclusion(
        [0, 0], [0.00001, 0], { altitude: 15, azimuth: 90 }, scene, 0
    );
    assert.equal(marginal.shadeState, 'uncertain');
    assert.equal(marginal.occlusionRatio, null);
    assert.equal(marginal.uncertainty.buildingUncertain, true);
    const robust = SceneShadow.getSegmentOcclusion(
        [0, 0], [0.00001, 0], { altitude: 2, azimuth: 90 }, scene, 0
    );
    // Only the pavement is robustly shaded under the 3 m lower bound.
    assert.equal(robust.shadeState, 'uncertain');
    scene.buildings[0].heightLower=6;
    assert.equal(SceneShadow.getSegmentOcclusion([0,0],[.00001,0],
        {altitude:2,azimuth:90},scene,0).shadeState, 'confirmed-shade');
});

test('v3 building shade remains uncertain when relative DEM ground error crosses the ray', () => {
    const scene = {
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: false, tunnels: false, buildingGround: true },
        segmentCoverage: [{ buildings: true, terrain: false, tunnels: false, buildingGround: true }],
        uncertaintyModel: { version: 'scene-uncertainty-v1', terrain: { relativeVerticalErrorM: 10 } },
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 12, heightLower: 12, heightUpper: 12, ground: 0, groundVerticalErrorM: 10
        }],
        tunnels: [], terrainSamples: [], terrainProfiles: []
    };
    const result = SceneShadow.getSegmentOcclusion(
        [0, 0], [0.00001, 0], { altitude: 5, azimuth: 90 }, scene, 0
    );
    assert.equal(result.shadeState, 'uncertain');
    assert.equal(result.occlusionRatio, null);
    assert.equal(result.uncertainty.buildingGroundRelativeErrorM, 10);
});

test('uncertain scene segments remain exposed and are reported separately', () => {
    const originalGetPosition = sandbox.SunCalc.getPosition;
    const originalSceneOcclusion = sandbox.SceneShadow.getSegmentOcclusion;
    sandbox.SunCalc.getPosition = () => ({ azimuth: 0, altitude: Math.PI / 4 });
    sandbox.SceneShadow.getSegmentOcclusion = () => ({
        shadeState: 'uncertain',
        occlusionRatio: null,
        source: 'building-height-uncertainty'
    });
    try {
        const result = ShadowRouter.analyzeRouteSegments(
            [[-71, 42], [-70.999, 42]],
            new Date('2026-06-21T16:00:00Z'),
            60,
            null,
            { source: 'v3-test', coverage: { buildings: true, terrain: true, tunnels: true } }
        );
        assert.equal(result.confirmedShadeRatio, 0);
        assert.ok(result.uncertainOcclusionDistanceRatio > 0.99);
        assert.ok(result.uncertainOcclusionTimeRatio > 0.99);
        assert.equal(result.segments[0].occlusionRatio, null);
        assert.equal(result.avgShadeCoverage, 0, 'uncertainty must not be credited as aggregate shade');
        assert.equal(result.directSolarEnergyWhM2, result.clearSkyDirectEnergyWhM2,
            'uncertainty must not be credited as shade');
    } finally {
        sandbox.SunCalc.getPosition = originalGetPosition;
        sandbox.SceneShadow.getSegmentOcclusion = originalSceneOcclusion;
    }
});

test('scene occlusion reports building and tunnel sources without fabricating geometry', () => {
    const scene = {
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: false, tunnels: true },
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 30,
            ground: 0
        }],
        tunnels: [{ line: [{ x: -10, y: 0 }, { x: 10, y: 0 }] }],
        terrainSamples: [],
        terrainProfiles: []
    };
    const road = SceneShadow.withRouteTunnels(scene,[{tunnel:true,geometry:{coordinates:[[0,0],[0,.0001]]}}]);
    const blocked = SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], { altitude: 10, azimuth: 90 }, road, 0);
    assert.equal(SceneShadow.getSegmentOcclusion([0,0],[0.00001,0],{altitude:10,azimuth:90},scene,0).source,'building');
    assert.equal(blocked.source, 'tunnel');
    const buildingScene = { ...scene, tunnels: [] };
    const buildingBlocked = SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], { altitude: 10, azimuth: 90 }, buildingScene, 0);
    assert.equal(buildingBlocked.source, 'building');
});

test('scene coverage falls back to heuristics for uncovered route segments', () => {
    const scene = {
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: false, tunnels: false },
        segmentCoverage: [{ buildings: true, terrain: false, tunnels: false }, { buildings: false, terrain: false, tunnels: false }],
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 30,
            ground: 0
        }],
        tunnels: [],
        terrainSamples: [],
        terrainProfiles: []
    };
    const sun = { altitude: 10, azimuth: 90 };
    const blocked = SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], sun, scene, 0);
    assert.equal(blocked.source, 'building');
    assert.equal(blocked.shadeState, 'confirmed-shade');
    assert.equal(blocked.occlusionRatio, 1);
    assert.equal(SceneShadow.getSegmentOcclusion([0, 0], [0.00001, 0], sun, scene, 1).source, 'heuristic');
});

test('precomputed scene packs are loaded once, cached, and produce a precision scene', async () => {
    const originalFetch = sandbox.fetch;
    const originalIndexedDb = sandbox.indexedDB;
    sandbox.indexedDB = createMemoryIndexedDb();
    const manifestUrl = 'https://example.test/scene-us-northeast/manifest.json';
    const tileNames = [];
    const tileMap = {};
    for (let x = -1; x <= 1; x++) {
        for (let y = -1; y <= 1; y++) {
            const key = `${x}:${y}`;
            const file = `${x}_${y}.json`;
            tileNames.push(file);
            tileMap[key] = { pack: 'pilot', file };
        }
    }
    const terrain = [];
    for (let lat = 40.98; lat <= 41.06; lat += 0.0009) {
        for (let lng = -74.02; lng <= -73.92; lng += 0.0011) terrain.push([Number(lat.toFixed(6)), Number(lng.toFixed(6)), 20]);
    }
    const tilePayload = { schema: 1, buildings: [], tunnels: [], terrain };
    const files = {};
    for (const file of tileNames) files[file] = require('fflate').strToU8(JSON.stringify(tilePayload));
    // This entry is intentionally invalid JSON. Selective extraction must not
    // inflate or parse an unrequested file that merely shares the same pack.
    files['unused-invalid.json'] = require('fflate').strToU8('{invalid');
    const zipBytes = require('fflate').zipSync(files, { level: 6 });
    const manifest = {
        schema: 2,
        region: 'US-NORTHEAST',
        releaseTag: 'pilot',
        baseUrl: 'https://example.test/scene-us-northeast',
        tileSizeM: 5000,
        tilePaddingMeters: 4500,
        terrainSpacingM: 100,
        grid: { latOrigin: 41, lngOrigin: -74, cosLat: Math.cos(42 * Math.PI / 180) },
        packs: { pilot: { path: 'pilot.zip', bytes: zipBytes.length, tiles: tileNames.length } },
        tiles: tileMap
    };
    let fetchCount = 0;
    let packFetchAttempts = 0;
    sandbox.fetch = async url => {
        fetchCount++;
        if (String(url) === manifestUrl) return { ok: true, status: 200, json: async () => manifest };
        packFetchAttempts++;
        if (packFetchAttempts === 1) throw new Error('temporary mobile network failure');
        return { ok: true, status: 200, arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) };
    };
    try {
        SceneShadow.clearCaches();
        const coordinates = [[-73.970, 41.022], [-73.969, 41.023]];
        const options = {
            precomputedManifestUrl: manifestUrl,
            precomputedRegionBounds: { south: 40, west: -75, north: 43, east: -69 },
            dateObj: new Date('2026-08-09T12:00:00Z'),
            durationSec: 600
        };
        const first = await SceneShadow.fetchPrecomputedSceneForRoute(coordinates, options);
        assert.equal(first.source, 'GitHub precomputed US-NORTHEAST scene tiles');
        assert.equal(first.precisionReady, true);
        assert.ok(first.tileKeys.length >= 1 && first.tileKeys.length <= 4,
            'sun-ray selection should avoid the old unconditional 3x3 download');
        assert.equal(Object.hasOwn(first, 'allBuildings'), false);
        assert.equal(SceneShadow.getCacheStats().precomputedParsedEntries, 0);
        assert.ok(SceneShadow.getCacheStats().precomputedMaxBytes <= 12 * 1024 * 1024);
        assert.ok(SceneShadow.getCacheStats().precomputedPersistentMaxBytes > SceneShadow.getCacheStats().precomputedMaxBytes);
        assert.equal(packFetchAttempts, 2, 'a failed pack download is retried exactly once');
        const countAfterFirst = fetchCount;
        const cached={...options,reuseSceneCache:true};
        const originalScene=await SceneShadow.fetchPrecomputedSceneForRoute(coordinates,cached);
        assert.equal(SceneShadow.getCacheStats().recentScenes,1);
        const repeated=await SceneShadow.fetchPrecomputedSceneForRoute(coordinates,cached);
        assert.equal(repeated.terrainSamples,originalScene.terrainSamples);
        for(const variant of [{durationSec:590},{dateObj:new Date(+cached.dateObj+1000)},{timeLookup:[0,595]}]){
            const revised=await SceneShadow.fetchPrecomputedSceneForRoute(coordinates,{...cached,...variant});
            assert.notEqual(revised.terrainSamples,originalScene.terrainSamples);
        }
        SceneShadow.clearPrecomputedMemoryCache();
        assert.equal(SceneShadow.getCacheStats().recentScenes,0);
        const second = await SceneShadow.fetchPrecomputedSceneForRoute(coordinates, options);
        assert.equal(second.precisionReady, true);
        assert.equal(fetchCount, countAfterFirst);
    } finally {
        sandbox.fetch = originalFetch;
        sandbox.indexedDB = originalIndexedDb;
        SceneShadow.clearCaches();
    }
});

test('an irrelevant padded tile is not downloaded or counted as missing coverage', async () => {
    const originalFetch = sandbox.fetch;
    const manifestUrl = 'https://example.test/partial/manifest.json';
    const terrain = [];
    for (let lat = 40.98; lat <= 41.06; lat += 0.0009) {
        for (let lng = -74.02; lng <= -73.92; lng += 0.0011) terrain.push([Number(lat.toFixed(6)), Number(lng.toFixed(6)), 20]);
    }
    const tilePayload = { schema: 1, buildings: [], tunnels: [], terrain };
    const files = {};
    const tiles = {};
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
        if (x === 1 && y === 1) continue;
        const key = `${x}:${y}`;
        const file = `${x}_${y}.json`;
        files[file] = require('fflate').strToU8(JSON.stringify(tilePayload));
        tiles[key] = { pack: 'partial', file };
    }
    const zipBytes = require('fflate').zipSync(files, { level: 6 });
    const manifest = {
        schema: 2, region: 'PARTIAL', releaseTag: 'partial', baseUrl: 'https://example.test/partial',
        tileSizeM: 5000, tilePaddingMeters: 4500, terrainSpacingM: 100,
        grid: { latOrigin: 41, lngOrigin: -74, cosLat: Math.cos(42 * Math.PI / 180) },
        packs: { partial: { path: 'partial.zip', bytes: zipBytes.length } }, tiles
    };
    sandbox.fetch = async url => String(url) === manifestUrl
        ? { ok: true, status: 200, headers: { get: () => null }, json: async () => manifest }
        : { ok: true, status: 200, arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) };
    try {
        SceneShadow.clearCaches();
        const scene = await SceneShadow.fetchPrecomputedSceneForRoute(
            [[-73.999, 41.001], [-73.9985, 41.0015]],
            { precomputedManifestUrl: manifestUrl, precomputedRegionBounds: { south: 40, west: -75, north: 43, east: -69 }, dateObj: new Date('2026-06-21T12:00:00Z'), durationSec: 60 }
        );
        assert.ok(scene);
        assert.equal(scene.precisionReady, true);
        assert.notEqual(scene.partial, true);
        assert.equal(scene.coverage.missingTiles, 0,
            'a missing tile outside the centreline/sun-ray corridor is irrelevant');
        assert.ok(scene.coverage.coveredSegments > 0);
        const analyzed = ShadowRouter.analyzeRouteSegments(
            [[-73.999, 41.001], [-73.9985, 41.0015]], new Date('2026-06-21T12:00:00Z'), 60, null, scene
        );
        assert.equal(analyzed.analysisMode, 'scene');
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('precision sampling never exceeds the original OSRM point count', () => {
    const coordinates = Array.from({ length: 80 }, (_, index) => [index * 0.01, Math.sin(index / 5) * 0.001]);
    const sampling = ShadowRouter.buildPrecisionAnalysisGeometry({ geometry: { coordinates }, legs: [{ steps: [] }] });
    assert.ok(sampling.analysisCoordinateCount <= coordinates.length);
    assert.ok(sampling.analysisCoordinateCount <= 800);
    assert.deepEqual(Array.from(sampling.coordinates[0]), coordinates[0]);
    assert.deepEqual(Array.from(sampling.coordinates.at(-1)), coordinates.at(-1));
});

test('fully astronomical-night routes skip scene network work', async () => {
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    let calls = 0;
    SceneShadow.fetchPrecomputedSceneForRoute = async () => { calls++; return null; };
    SceneShadow.fetchSceneForRoute = async () => { calls++; return null; };
    try {
        const raw = { distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] };
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, new Date('2026-06-21T00:00:00Z'), false,
            { candidates: [raw], preferredRouteRole: 'shade' }
        );
        assert.equal(calls, 0);
        assert.equal(result.routes.fastest.isNight, true);
    } finally {
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
    }
});

test('boundary-crossing routes merge two regional releases with aligned profiles', async () => {
    const originalFetch = sandbox.fetch;
    const coordinates = [[-0.012, 0], [-0.004, 0], [0.004, 0], [0.012, 0]];
    const terrain = [];
    for (let lat = -0.05; lat <= 0.05; lat += 0.001) {
        for (let lng = -0.08; lng <= 0.08; lng += 0.001) terrain.push([Number(lat.toFixed(5)), Number(lng.toFixed(5)), 15]);
    }
    function makeRegion(id, bounds, terrainErrorM) {
        const files = {};
        const tiles = {};
        for (let x = -3; x <= 2; x++) for (let y = -2; y <= 1; y++) {
            const key = `${x}:${y}`;
            const file = `${id}-${x}_${y}.json`;
            files[file] = require('fflate').strToU8(JSON.stringify({ schema: 1, buildings: [], tunnels: [], terrain }));
            tiles[key] = { pack: id, file };
        }
        const zip = require('fflate').zipSync(files, { level: 1 });
        return {
            id, url: `https://example.test/${id}/manifest.json`, bounds, zip,
            manifest: {
                schema: terrainErrorM > 2 ? 3 : 2, region: id, releaseTag: id, baseUrl: `https://example.test/${id}`,
                tileSizeM: 5000, tilePaddingMeters: 4500, terrainSpacingM: 100,
                grid: { latOrigin: 0, lngOrigin: 0, cosLat: 1 },
                uncertaintyModel: { version: `${id}-uncertainty`, terrain: { relativeVerticalErrorM: terrainErrorM, confidenceLevel: terrainErrorM > 2 ? 0.90 : null } },
                packs: { [id]: { path: `${id}.zip`, bytes: zip.length } }, tiles
            }
        };
    }
    const west = makeRegion('west-test', { south: -1, west: -1, north: 1, east: 0 }, 2);
    const east = makeRegion('east-test', { south: -1, west: 0, north: 1, east: 1 }, 10);
    const regions = [west, east];
    const fetches = [];
    sandbox.fetch = async url => {
        fetches.push(String(url));
        const region = regions.find(item => String(url).includes(`/${item.id}/`));
        if (!region) throw new Error(`unexpected regional URL ${url}`);
        if (String(url).endsWith('manifest.json')) return { ok: true, status: 200, headers: { get: () => null }, json: async () => region.manifest };
        return { ok: true, status: 200, arrayBuffer: async () => region.zip.buffer.slice(region.zip.byteOffset, region.zip.byteOffset + region.zip.byteLength) };
    };
    try {
        SceneShadow.clearCaches();
        const scene = await SceneShadow.fetchPrecomputedSceneForRoute(coordinates, {
            precomputedRegions: regions.map(({ id, url, bounds }) => ({ id, url, bounds })),
            dateObj: new Date('2026-06-21T12:00:00Z'), durationSec: 180
        });
        assert.ok(scene);
        assert.deepEqual(Array.from(scene.sceneCoverage.regions).sort(), ['east-test', 'west-test']);
        assert.equal(scene.segmentCoverage.length, coordinates.length - 1);
        assert.ok(scene.terrainProfiles.some(profile => profile.coordinateIndex <= 1));
        assert.ok(scene.terrainProfiles.some(profile => profile.coordinateIndex >= 2));
        assert.equal(scene.uncertaintyModel.terrain.relativeVerticalErrorM, 10);
        assert.deepEqual(Array.from(scene.uncertaintyModel.sourceModels).sort(), ['east-test-uncertainty', 'west-test-uncertainty']);
        assert.ok(fetches.some(url => url.includes('/west-test/')));
        assert.ok(fetches.some(url => url.includes('/east-test/')));
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('scene pack worker inflates and parses only requested JSON entries', () => {
    const valid = require('fflate').strToU8(JSON.stringify({ id: 'wanted' }));
    const invalid = require('fflate').strToU8('{not-json');
    const zip = require('fflate').zipSync({ 'wanted.json': valid, 'unused.json': invalid });
    const messages = [];
    const workerSandbox = {
        self: null,
        Uint8Array,
        Set,
        String,
        Object,
        fflate: require('fflate'),
        importScripts: () => {},
        postMessage: message => messages.push(message)
    };
    workerSandbox.self = workerSandbox;
    vm.createContext(workerSandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/scene-pack-worker.js'), 'utf8'), workerSandbox);
    const buffer = zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength);
    workerSandbox.self.onmessage({ data: { buffer, fileNames: ['wanted.json'] } });
    assert.equal(messages.length, 1);
    assert.equal(JSON.parse(messages[0].files['wanted.json']).id, 'wanted');
    assert.equal(Object.hasOwn(messages[0].files, 'unused.json'), false);
    assert.equal(messages[0].sizes['wanted.json'], valid.byteLength);
});

test('solar worker handles heuristic and precision scene messages without scope errors', () => {
    const coordinates = [[127, 37], [127.001, 37]];
    const base = {
        id: 'worker-test',
        coordinates,
        startTimestamp: 0,
        durationSec: 100,
        timeLookup: [0, 100]
    };
    const heuristic = runSolarWorkerMessage(base);
    assert.equal(heuristic.analysisMode, 'heuristic');
    assert.equal(heuristic.sceneSource, 'heuristic fallback');
    assert.ok(Number.isFinite(heuristic.avgGlareRisk));
    assert.ok(Number.isFinite(heuristic.avgShadeCoverage));
    assert.ok(Number.isFinite(heuristic.totalUvExposureUnits));

    const scene = {
        precisionReady: true,
        source: 'mock scene',
        origin: { lat: 37, lng: 127 },
        coverage: { buildings: true, terrain: true, tunnels: true },
        segmentCoverage: [{ buildings: true, terrain: true, tunnels: true }],
        buildings: [],
        tunnels: [],
        terrainSamples: [],
        terrainProfiles: []
    };
    const workerScene = runSolarWorkerMessage({ ...base, scene });
    const mainScene = ShadowRouter.analyzeRouteSegments(coordinates, new Date(0), 100, null, scene);
    assert.equal(workerScene.analysisMode, 'scene');
    assert.equal(workerScene.sceneSource, 'mock scene');
    assert.ok(Math.abs(workerScene.avgGlareRisk - mainScene.avgGlareRisk) < 1e-12);
    assert.ok(Math.abs(workerScene.avgShadeCoverage - mainScene.avgShadeCoverage) < 1e-12);
    assert.ok(Math.abs(workerScene.totalUvExposureUnits - mainScene.totalUvExposureUnits) < 1e-12);
    assert.ok(Math.abs(workerScene.totalDirectSolarExposureUnits - mainScene.totalDirectSolarExposureUnits) < 1e-12);
    assert.equal(workerScene.sunlitTimeSeconds, mainScene.sunlitTimeSeconds);
    assert.equal(workerScene.totalTimeSeconds, mainScene.totalTimeSeconds);
    assert.ok(Math.abs(workerScene.confirmedShadeRatio - mainScene.confirmedShadeRatio) < 1e-12);
    assert.ok(Math.abs(workerScene.estimatedShadeRatio - mainScene.estimatedShadeRatio) < 1e-12);

    const partialScene = {
        ...scene,
        precisionReady: false,
        partial: true,
        coverage: { ...scene.coverage, coveredSegments: 1, segmentCount: 1, segmentRatio: 1 }
    };
    const workerPartial = runSolarWorkerMessage({ ...base, scene: partialScene });
    const mainPartial = ShadowRouter.analyzeRouteSegments(coordinates, new Date(0), 100, null, partialScene);
    assert.equal(workerPartial.analysisMode, 'hybrid-scene');
    assert.equal(mainPartial.analysisMode, 'hybrid-scene');
    assert.ok(Math.abs(workerPartial.totalDirectSolarExposureUnits - mainPartial.totalDirectSolarExposureUnits) < 1e-12);
    assert.ok(Math.abs(workerPartial.confirmedShadeRatio - mainPartial.confirmedShadeRatio) < 1e-12);

    const uncertainCoordinates = [[0, 0], [0.001, 0]];
    const uncertainScene = {
        precisionReady: true,
        source: 'v3 uncertain scene',
        origin: { lat: 0, lng: 0 },
        uncertaintyModel: { version: 'scene-uncertainty-v1', terrain: { relativeVerticalErrorM: 10 } },
        coverage: { buildings: true, terrain: false, tunnels: false, buildingGround: true },
        segmentCoverage: [{ buildings: true, terrain: false, tunnels: false, buildingGround: true }],
        buildings: [{
            polygon: [{ x: 30, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 30, y: 10 }],
            bounds: { minX: 30, maxX: 60, minY: -10, maxY: 10 },
            height: 12, heightLower: 12, heightUpper: 12, ground: 0, groundVerticalErrorM: 10
        }],
        tunnels: [], terrainSamples: [], terrainProfiles: []
    };
    const uncertainTimestamp = new Date('2026-03-20T06:20:00Z').getTime();
    const workerUncertain = runSolarWorkerMessage({
        ...base, coordinates: uncertainCoordinates, startTimestamp: uncertainTimestamp,
        durationSec: 100, timeLookup: [0, 100], scene: uncertainScene
    });
    const mainUncertain = ShadowRouter.analyzeRouteSegments(
        uncertainCoordinates, new Date(uncertainTimestamp), 100, null, uncertainScene
    );
    assert.ok(workerUncertain.uncertainOcclusionDistanceRatio > 0.99);
    assert.equal(workerUncertain.avgShadeCoverage, 0);
    assert.ok(Math.abs(workerUncertain.uncertainOcclusionDistanceRatio - mainUncertain.uncertainOcclusionDistanceRatio) < 1e-12);
    assert.ok(Math.abs(workerUncertain.directSolarEnergyWhM2 - mainUncertain.directSolarEnergyWhM2) < 1e-12);

    const importFailure = runSolarWorkerMessage({ ...base, scene }, false);
    assert.equal(importFailure.analysisMode, 'heuristic');
    assert.equal(importFailure.sceneSource, 'heuristic fallback');
});

test('worker failure resolves immediately and disables repeated worker creation', async () => {
    let constructorCount = 0;
    function FailingWorker() {
        constructorCount++;
        setTimeout(() => {
            if (this.onerror) this.onerror(new Error('mock worker failure'));
        }, 0);
    }
    FailingWorker.prototype.postMessage = () => {};
    FailingWorker.prototype.terminate = () => {};

    const local = { ...sandbox, Worker: FailingWorker };
    local.window = local;
    local.self = local;
    vm.createContext(local);
    for (const file of ['js/suncalc.js', 'js/route-state.js', 'js/scene-shadow.js', 'js/shadow-router.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), local, { filename: file });
    }
    const started = Date.now();
    const results = await suppressExpectedWarnings(async () => {
        const first = await Promise.race([
            local.ShadowRouter.analyzeRouteSegmentsAsync([[127, 37], [127.001, 37]], new Date(0), 100, null),
            new Promise((_, reject) => setTimeout(() => reject(new Error('worker fallback waited too long')), 500))
        ]);
        const second = await local.ShadowRouter.analyzeRouteSegmentsAsync([[127, 37], [127.001, 37]], new Date(0), 100, null);
        const third = await local.ShadowRouter.analyzeRouteSegmentsAsync([[127, 37], [127.001, 37]], new Date(0), 100, null);
        return { first, second, third };
    });
    const { first, second, third } = results;
    assert.equal(first.analysisMode, 'heuristic');
    assert.equal(second.analysisMode, 'heuristic');
    assert.equal(third.analysisMode, 'heuristic');
    assert.ok(Date.now() - started < 500);
    assert.equal(constructorCount, 2);
});

test('silent worker is terminated on timeout and later calls use synchronous fallback', async () => {
    let constructorCount = 0;
    function SilentWorker() { constructorCount++; }
    SilentWorker.prototype.postMessage = () => {};
    SilentWorker.prototype.terminate = function () { this.terminated = true; };
    const local = { ...sandbox, Worker: SilentWorker };
    local.window = local;
    local.self = local;
    vm.createContext(local);
    for (const file of ['js/suncalc.js', 'js/route-state.js', 'js/scene-shadow.js', 'js/shadow-router.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), local, { filename: file });
    }
    const request = () => local.ShadowRouter.analyzeRouteSegmentsAsync(
        [[127, 37], [127.001, 37]], new Date(0), 100, null, null, null, { timeoutMs: 15 }
    );
    const first = await suppressExpectedWarnings(request);
    assert.equal(first.analysisMode, 'heuristic');
    const second = await suppressExpectedWarnings(request);
    assert.equal(second.analysisMode, 'heuristic');
    const started = Date.now();
    const third = await suppressExpectedWarnings(request);
    assert.ok(Date.now() - started < 100, 'worker should stay disabled after restart budget is exhausted');
    assert.equal(third.analysisMode, 'heuristic');
    assert.equal(constructorCount, 2);
});

test('road-rule refresh cadence ignores GPS jitter but refreshes route context changes', () => {
    const distance = (aLat, aLng, bLat, bLng) => Math.abs(bLat - aLat) * 111320 + Math.abs(bLng - aLng) * 90000;
    const config = { distanceMeters: distance, minMoveMeters: 65, headingDelta: 25, maxAgeMs: 30000 };
    const state = { lastPosition: { lat: 37, lng: 127 }, lastFetchAt: 1000, lastSegment: 2, lastHeading: 90, lastRouteKey: 'route-a' };
    assert.equal(RouteState.shouldRefreshRoadRules(2000, state, { lat: 37.0001, lng: 127, segmentIndex: 2, heading: 100, routeKey: 'route-a' }, config), false);
    assert.equal(RouteState.shouldRefreshRoadRules(2000, state, { lat: 37.001, lng: 127, segmentIndex: 2, heading: 90, routeKey: 'route-a' }, config), true);
    assert.equal(RouteState.shouldRefreshRoadRules(2000, state, { lat: 37, lng: 127, segmentIndex: 3, heading: 90, routeKey: 'route-a' }, config), true);
    assert.equal(RouteState.shouldRefreshRoadRules(2000, state, { lat: 37, lng: 127, segmentIndex: 2, heading: 90, routeKey: 'route-b' }, config), true);
    assert.equal(RouteState.shouldRefreshRoadRules(1100, {...state,lastRouteKey:null}, {lat:37,lng:127,segmentIndex:2,heading:90,routeKey:'route-a'}, config), true);
    assert.equal(RouteState.shouldRefreshRoadRules(32001, state, { lat: 37, lng: 127, segmentIndex: 2, heading: 90, routeKey: 'route-a' }, config), true);
});

test('silent worker timeout terminates the generation and does not repeat the delay', async () => {
    let constructorCount = 0;
    let lastWorker = null;
    function SilentWorker() { constructorCount++; lastWorker = this; }
    SilentWorker.prototype.postMessage = () => {};
    SilentWorker.prototype.terminate = function () { this.terminated = true; };
    const local = { ...sandbox, Worker: SilentWorker };
    local.window = local;
    local.self = local;
    vm.createContext(local);
    for (const file of ['js/suncalc.js', 'js/route-state.js', 'js/scene-shadow.js', 'js/shadow-router.js']) {
        vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), local, { filename: file });
    }
    const coordinates = [[127, 37], [127.001, 37]];
    const results = await suppressExpectedWarnings(async () => ({
        first: await local.ShadowRouter.analyzeRouteSegmentsAsync(coordinates, new Date(0), 100, null, null, null, { timeoutMs: 15 }),
        second: await local.ShadowRouter.analyzeRouteSegmentsAsync(coordinates, new Date(0), 100, null, null, null, { timeoutMs: 15 }),
        third: await local.ShadowRouter.analyzeRouteSegmentsAsync(coordinates, new Date(0), 100, null, null, null, { timeoutMs: 15 })
    }));
    const { first, second, third } = results;
    if (lastWorker && lastWorker.onmessage) lastWorker.onmessage({ data: { id: 1, result: { analysisMode: 'scene' } } });
    assert.equal(first.analysisMode, 'heuristic');
    assert.equal(second.analysisMode, 'heuristic');
    assert.equal(third.analysisMode, 'heuristic');
    assert.equal(constructorCount, 2);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        local.ShadowRouter.analyzeRouteSegmentsAsync(coordinates, new Date(0), 100, null, null, controller.signal, { timeoutMs: 15 }),
        error => error && error.name === 'AbortError'
    );
});

test('route request identity rejects stale origin, destination, mode, and toll results', () => {
    const start = { lat: 37, lng: 127 };
    const end = { lat: 37.1, lng: 127.1 };
    const key = RouteState.createRouteRequestKey(start, end, 'fastest', false, 1000);
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, start, end, 'fastest', false, 1000), true);
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, { lat: 38, lng: 127 }, end, 'fastest', false, 1000), false);
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, start, end, 'shade', false, 1000), false);
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, start, end, 'fastest', true, 1000), false);
});

test('real-time route identity stays valid across a minute boundary', () => {
    const start = { lat: 37, lng: 127 };
    const end = { lat: 37.1, lng: 127.1 };
    const key = RouteState.createRouteRequestKey(start, end, 'fastest', false, 'realtime');
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, start, end, 'fastest', false, 'realtime'), true);
    assert.equal(RouteState.isRouteRequestKeyCurrent(key, start, end, 'fastest', false, 1735689900000), false);
    assert.equal(RouteState.normalizeTimeToken('realtime'), 'realtime');
});

test('off-route distance uses the nearest point on a route segment', () => {
    const route = [[0, 0], [0.01, 0]];
    const distance = ShadowRouter.distanceToRoute(0.0005, 0.005, route);
    assert.ok(distance > 50 && distance < 65, `expected about 56m, got ${distance}`);
    assert.ok(ShadowRouter.pointToSegmentDistanceMeters(0.0005, 0.005, route[0], route[1]) < 65);
});

test('remaining-distance lookup preserves the exact route total without a per-fix suffix scan', () => {
    const route = [[0, 0], [0.01, 0], [0.02, 0.005], [0.03, 0.005]];
    const lookup = ShadowRouter.buildRemainingDistanceLookup(route);
    assert.equal(lookup.length, route.length);
    for (let segmentIndex = 0; segmentIndex < route.length - 1; segmentIndex++) {
        const lat = route[segmentIndex][1];
        const lng = route[segmentIndex][0];
        const scanned = ShadowRouter.calculateRemainingRouteDistance(lat, lng, route, segmentIndex);
        const indexed = ShadowRouter.calculateRemainingRouteDistance(lat, lng, route, segmentIndex, lookup);
        assert.ok(Math.abs(scanned - indexed) < 0.001);
    }
});

test('guidance snap prefers forward route progress at self-crossings', () => {
    const route = [
        [0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001],
        [0, 0], [0.001, 0]
    ];
    const withoutProgress = ShadowRouter.snapPositionAndHeadingToRoad(0, 0.0002, 90, route);
    const withProgress = ShadowRouter.snapPositionAndHeadingToRoad(0, 0.0002, 90, route, {
        previousSegmentIndex: 3,
        maxBacktrackSegments: 0
    });
    assert.ok(withoutProgress.segmentIndex < 3, 'nearest-point snap should see the earlier crossing');
    assert.ok(withProgress.segmentIndex >= 3, 'active guidance must not jump behind the last accepted segment');
});

test('reroute preserves verified guidance until a forward replacement arrives', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const routerSource = fs.readFileSync(path.join(root, 'js/shadow-router.js'), 'utf8');
    const rerouteStart = appSource.slice(
        appSource.indexOf('if (isMidDrive && isLiveNavActive) {'),
        appSource.indexOf('const requestGeneration = ++routeAnalysisGeneration;')
    );
    assert.equal(rerouteStart.includes('clearLayers()'), false, 'old route must remain visible while OSRM is pending');
    assert.ok(appSource.includes("window.DebugLogger.log('route-reroute-committed'"));
    assert.ok(appSource.includes('if (isMidDrive && isLiveNavActive && !liveRerouteCommitted && selectedRouteObj)'));
    assert.ok(appSource.includes('currentStart = {'));
    assert.ok(appSource.includes('startHeading: isMidDrive'));
    assert.ok(routerSource.includes('&bearings=${bearing},60;'));
    assert.ok(routerSource.includes('viaBearing'));
});

test('initial GPS acquisition retries a timeout with one bounded high-accuracy request', async () => {
    const options = [];
    const expected = { coords: { latitude: 42.4, longitude: -71.1, accuracy: 12 }, timestamp: Date.now() };
    const geolocation = {
        getCurrentPosition(success, error, requestOptions) {
            options.push(requestOptions);
            if (options.length === 1) {
                const timeout = new Error('timeout');
                timeout.code = 3;
                setTimeout(() => error(timeout), 1);
            } else {
                setTimeout(() => success(expected), 1);
            }
        }
    };
    const result = await RouteState.acquireInitialPosition(geolocation);
    assert.equal(result, expected);
    assert.deepEqual(options.map(option => ({
        high: option.enableHighAccuracy,
        timeout: option.timeout,
        maximumAge: option.maximumAge
    })), [
        { high: false, timeout: 8000, maximumAge: 5000 },
        { high: true, timeout: 12000, maximumAge: 2000 }
    ]);
});

test('initial GPS acquisition does not repeat a denied permission request', async () => {
    let requests = 0;
    const denied = new Error('denied');
    denied.code = 1;
    const geolocation = {
        getCurrentPosition(success, error) {
            requests += 1;
            error(denied);
        }
    };
    await assert.rejects(RouteState.acquireInitialPosition(geolocation), error => error.code === 1);
    assert.equal(requests, 1);
});

test('initial GPS acquisition replaces a coarse indoor fix with a precise fix', async () => {
    const positions = [
        { coords: { latitude: 42.4, longitude: -71.1, accuracy: 180 }, timestamp: Date.now() },
        { coords: { latitude: 42.4001, longitude: -71.1001, accuracy: 14 }, timestamp: Date.now() + 1000 }
    ];
    let requests = 0;
    const geolocation = {
        getCurrentPosition(success) {
            success(positions[requests++]);
        }
    };
    const result = await RouteState.acquireInitialPosition(geolocation);
    assert.equal(result, positions[1]);
    assert.equal(requests, 2);
});

test('initial GPS acquisition permits the best coarse fix instead of blocking startup', async () => {
    const positions = [
        { coords: { latitude: 42.4, longitude: -71.1, accuracy: 220 }, timestamp: Date.now() },
        { coords: { latitude: 42.4002, longitude: -71.1002, accuracy: 140 }, timestamp: Date.now() + 1000 }
    ];
    let requests = 0;
    const geolocation = {
        getCurrentPosition(success) { success(positions[requests++]); }
    };
    const result = await RouteState.acquireInitialPosition(geolocation);
    assert.equal(result, positions[1]);
    assert.equal(requests, 2);
});

test('coarse quick GPS remains usable when the precise follow-up times out', async () => {
    const quick = { coords: { latitude: 42.4, longitude: -71.1, accuracy: 180 }, timestamp: Date.now() };
    let requests = 0;
    const geolocation = {
        getCurrentPosition(success, error) {
            requests += 1;
            if (requests === 1) success(quick);
            else { const timeout = new Error('timeout'); timeout.code = 3; error(timeout); }
        }
    };
    assert.equal(await RouteState.acquireInitialPosition(geolocation), quick);
    assert.equal(requests, 2);
});

test('initial GPS prefers a fresh coarse fix over a stale but nominally accurate fix', async () => {
    const nowMs = 1_800_000;
    const staleAccurate = {
        coords: { latitude: 42.3, longitude: -71.2, accuracy: 8 },
        timestamp: nowMs - 90_000
    };
    const freshCoarse = {
        coords: { latitude: 42.31, longitude: -71.19, accuracy: 75 },
        timestamp: nowMs - 500
    };
    let requests = 0;
    const geolocation = {
        getCurrentPosition(success) {
            success(requests++ === 0 ? staleAccurate : freshCoarse);
        }
    };
    const result = await RouteState.acquireInitialPosition(geolocation, { nowMs });
    assert.equal(result, freshCoarse);
    assert.equal(requests, 2);
});

test('route origins expose provisional GPS state and high-speed marker animation catches up promptly', () => {
    const nowMs = 2_000_000;
    assert.equal(RouteState.isProvisionalRouteOrigin({
        lat: 42.4, lng: -71.1, accuracy: 12, timestamp: nowMs - 1000
    }, nowMs), false);
    assert.equal(RouteState.isProvisionalRouteOrigin({
        lat: 42.4, lng: -71.1, accuracy: 12, timestamp: nowMs - 9000
    }, nowMs), true, 'a stale accurate fix must not be trusted as a current route origin');
    assert.equal(RouteState.isProvisionalRouteOrigin({
        lat: 42.4, lng: -71.1, accuracy: 90, timestamp: nowMs - 1000
    }, nowMs), true, 'a fresh but coarse fix may start acquisition but remains provisional');

    const walkingDuration = RouteState.vehicleMarkerAnimationDurationMs(5, 4, 250);
    const motorwayDuration = RouteState.vehicleMarkerAnimationDurationMs(120, 35, 250);
    assert.ok(motorwayDuration < walkingDuration);
    assert.ok(motorwayDuration <= 180, `expected fast catch-up animation, got ${motorwayDuration}ms`);
    assert.ok(RouteState.vehicleMarkerAnimationDurationMs(120, 8, 250) >= 250,
        'ordinary motorway samples should interpolate through the next GPS cadence instead of stopping early');
    assert.equal(RouteState.navigationCameraFrameIntervalMs(true, false), 33);
    assert.equal(RouteState.navigationCameraFrameIntervalMs(false, false), 16);
    assert.equal(RouteState.navigationCameraFrameIntervalMs(true, true), 50);
    assert.equal(
        RouteState.headingMapOverscanPixels(412, 915, 192),
        Math.ceil(Math.hypot(412, 915) + 192)
    );
});

test('navigation rejects low-accuracy and implausible indoor GPS jumps', () => {
    const distanceMeters = (lat1, lng1, lat2, lng2) => ShadowRouter.calculateDistanceMeters(lat1, lng1, lat2, lng2);
    const previous = { lat: 42.4, lng: -71.1, timestamp: 10000, accuracy: 12 };
    const lowAccuracy = RouteState.evaluateNavigationFix(previous, {
        lat: 42.401, lng: -71.101, timestamp: 12000, accuracy: 140, reportedSpeedKmh: 0
    }, distanceMeters);
    assert.equal(lowAccuracy.accepted, false);
    assert.equal(lowAccuracy.reason, 'LOW_ACCURACY');

    const teleport = RouteState.evaluateNavigationFix(previous, {
        lat: 42.41, lng: -71.11, timestamp: 12000, accuracy: 10, reportedSpeedKmh: 0
    }, distanceMeters);
    assert.equal(teleport.accepted, false);
    assert.ok(['IMPLAUSIBLE_JUMP', 'STATIONARY_JUMP'].includes(teleport.reason));

    const normalDrive = RouteState.evaluateNavigationFix(previous, {
        lat: 42.40018, lng: -71.1, timestamp: 12000, accuracy: 10, reportedSpeedKmh: 36
    }, distanceMeters);
    assert.equal(normalDrive.accepted, true);
});

test('auto free drive requires sustained accurate vehicle motion', () => {
    const distanceMeters = (lat1, lng1, lat2, lng2) => Math.hypot(lat2 - lat1, lng2 - lng1);
    let state = {};
    const config = {
        minimumSpeedKmh: 15,
        maximumAccuracyMeters: 50,
        minimumSamples: 3,
        minimumElapsedMs: 3000,
        minimumDistanceMeters: 25
    };
    let result = RouteState.evaluateAutoFreeDriveSample(state, {
        lat: 0, lng: 0, timestamp: 1000, accuracy: 10, reportedSpeedKmh: 24
    }, distanceMeters, config);
    assert.equal(result.shouldStart, false);
    state = result.state;
    result = RouteState.evaluateAutoFreeDriveSample(state, {
        lat: 0, lng: 12, timestamp: 3000, accuracy: 12, reportedSpeedKmh: 22
    }, distanceMeters, config);
    assert.equal(result.shouldStart, false);
    state = result.state;
    result = RouteState.evaluateAutoFreeDriveSample(state, {
        lat: 0, lng: 27, timestamp: 5000, accuracy: 9, reportedSpeedKmh: 26
    }, distanceMeters, config);
    assert.equal(result.shouldStart, true);
    assert.equal(result.consecutiveSamples, 3);

    const walking = RouteState.evaluateAutoFreeDriveSample({}, {
        lat: 0, lng: 0, timestamp: 1000, accuracy: 8, reportedSpeedKmh: 6
    }, distanceMeters, config);
    assert.equal(walking.shouldStart, false);
    assert.equal(walking.reason, 'BASELINE_FIX');

    let derivedState = {};
    const derivedSamples = [
        { lat: 0, lng: 0, timestamp: 1000, accuracy: 8, reportedSpeedKmh: NaN },
        { lat: 0, lng: 20, timestamp: 3000, accuracy: 8, reportedSpeedKmh: NaN },
        { lat: 0, lng: 40, timestamp: 5000, accuracy: 8, reportedSpeedKmh: NaN },
        { lat: 0, lng: 60, timestamp: 7000, accuracy: 8, reportedSpeedKmh: NaN }
    ];
    let derivedResult;
    derivedSamples.forEach(sample => {
        derivedResult = RouteState.evaluateAutoFreeDriveSample(derivedState, sample, distanceMeters, config);
        derivedState = derivedResult.state;
    });
    assert.equal(derivedResult.shouldStart, true);
    assert.equal(derivedResult.consecutiveSamples, 3);

    let zeroSpeedState = {};
    let zeroSpeedResult;
    derivedSamples.forEach(sample => {
        zeroSpeedResult = RouteState.evaluateAutoFreeDriveSample(zeroSpeedState, {
            ...sample,
            reportedSpeedKmh: 0
        }, distanceMeters, config);
        zeroSpeedState = zeroSpeedResult.state;
    });
    assert.equal(zeroSpeedResult.shouldStart, true);
    assert.equal(zeroSpeedResult.consecutiveSamples, 3);

    const inaccurate = RouteState.evaluateAutoFreeDriveSample(result.state, {
        lat: 0, lng: 100, timestamp: 6000, accuracy: 120, reportedSpeedKmh: 80
    }, distanceMeters, config);
    assert.equal(inaccurate.shouldStart, false);
    assert.equal(Object.keys(inaccurate.state).length, 0);
});

test('a refined GPS fix restarts an in-flight route with a changed request identity', () => {
    const oldKey = RouteState.createRouteRequestKey({ lat: 42.4, lng: -71.1 }, { lat: 42.5, lng: -71.2 }, 'fastest', false, 'realtime');
    const newKey = RouteState.createRouteRequestKey({ lat: 42.4003, lng: -71.1003 }, { lat: 42.5, lng: -71.2 }, 'fastest', false, 'realtime');
    assert.equal(RouteState.shouldRestartRouteForGpsFix(oldKey, newKey, true, false), true);
    assert.equal(RouteState.shouldRestartRouteForGpsFix(oldKey, oldKey, true, false), false);
    assert.equal(RouteState.shouldRestartRouteForGpsFix(oldKey, newKey, true, true), false);
});

test('route duplicate filtering compares sampled geometry after distance and duration', () => {
    const base = {
        distance: 1000,
        duration: 100,
        geometry: { coordinates: [[0, 0], [0.005, 0], [0.01, 0]] }
    };
    const slightVariation = {
        distance: 1002,
        duration: 101,
        geometry: { coordinates: [[0, 0], [0.005, 0.00005], [0.01, 0]] }
    };
    const differentCorridor = {
        distance: 1001,
        duration: 101,
        geometry: { coordinates: [[0, 0], [0.005, 0.004], [0.01, 0]] }
    };
    assert.equal(ShadowRouter.areRoutesGeometricallySimilar(base, slightVariation), true);
    assert.equal(ShadowRouter.areRoutesGeometricallySimilar(base, differentCorridor), false);
    assert.notEqual(ShadowRouter.createRouteIdentity(base), ShadowRouter.createRouteIdentity(differentCorridor));
    assert.ok(ShadowRouter.geometryHausdorffDistanceMeters(base, differentCorridor) > 300);
});

test('precision candidates include duration fastest plus purpose-specific heuristic leaders', () => {
    const makeRoute = (id, durationSec, glare, uv, shade, candidateIndex) => ({
        id, durationSec, candidateIndex,
        analyzed: { avgGlareRisk: glare, totalUvExposureUnits: uv, avgShadeCoverage: shade }
    });
    const routes = [
        makeRoute('fast', 100, 0.80, 0.90, 0.10, 0),
        makeRoute('glare-a', 120, 0.10, 0.70, 0.20, 1),
        makeRoute('glare-b', 125, 0.20, 0.60, 0.30, 2),
        makeRoute('shade-a', 130, 0.70, 0.10, 0.90, 3),
        makeRoute('shade-b', 135, 0.60, 0.20, 0.80, 4)
    ];
    const selection = ShadowRouter.selectPrecisionCandidates(routes, 5);
    assert.equal(selection.fastest.id, 'fast');
    assert.deepEqual(Array.from(selection.glareCandidates, route => route.id), ['glare-a', 'glare-b']);
    assert.deepEqual(Array.from(selection.shadeCandidates, route => route.id), ['shade-a', 'shade-b']);
    assert.deepEqual(new Set(selection.precisionCandidates).size, 5);
    assert.ok(selection.precisionCandidates.some(route => route.id === 'shade-a'));
});

test('precision scheduling prioritizes the active role, then fastest, and skips noncompetitive noise', () => {
    const makeRoute = (id, durationSec, glare, uv, shade, candidateIndex) => ({
        id, durationSec, baseDurationSec: durationSec, candidateIndex,
        analyzed: { avgGlareRisk: glare, totalUvExposureUnits: uv, avgShadeCoverage: shade }
    });
    const routes = [
        makeRoute('fast', 100, 0.8, 1, 0.2, 0),
        makeRoute('glare', 115, 0.1, 0.9, 0.25, 1),
        makeRoute('shade', 120, 0.7, 0.7, 0.8, 2),
        makeRoute('noise', 130, 0.795, 0.995, 0.205, 3)
    ];
    const glareFirst = ShadowRouter.selectPrecisionCandidates(routes, 5, 'glareFree');
    assert.deepEqual(Array.from(glareFirst.precisionCandidates, route => route.id).slice(0, 3), ['glare', 'fast', 'shade']);
    assert.equal(glareFirst.precisionCandidates.some(route => route.id === 'noise'), false);
    const shadeFirst = ShadowRouter.selectPrecisionCandidates(routes, 5, 'shade');
    assert.deepEqual(Array.from(shadeFirst.precisionCandidates, route => route.id).slice(0, 3), ['shade', 'fast', 'glare']);
});

test('precision analysis geometry is bounded while preserving endpoints, turns, and OSRM navigation geometry', () => {
    const firstLeg = Array.from({ length: 101 }, (_, index) => [index * 0.00001, 0]);
    const secondLeg = Array.from({ length: 100 }, (_, index) => [0.001, (index + 1) * 0.00001]);
    const coordinates = [...firstLeg, ...secondLeg];
    const raw = {
        geometry: { coordinates },
        legs: [{ steps: [{
            maneuver: { location: [0.001, 0] },
            tunnel: true,
            geometry: { coordinates: [[0.001, 0], [0.001, 0.0005]] }
        }] }]
    };
    const sampling = ShadowRouter.buildPrecisionAnalysisGeometry(raw, { steps: raw.legs[0].steps });
    assert.deepEqual(Array.from(sampling.coordinates[0]), coordinates[0]);
    assert.deepEqual(Array.from(sampling.coordinates.at(-1)), coordinates.at(-1));
    assert.ok(sampling.coordinates.some(point => Math.abs(point[0] - 0.001) < 1e-10 && Math.abs(point[1]) < 1e-10));
    assert.ok(sampling.analysisCoordinateCount < sampling.originalCoordinateCount / 2);

    const heuristic = ShadowRouter.analyzeRouteSegments(coordinates, new Date('2024-06-21T12:00:00Z'), 100);
    const sampled = ShadowRouter.analyzeRouteSegments(sampling.coordinates, new Date('2024-06-21T12:00:00Z'), 100);
    const mapped = ShadowRouter.mapPrecisionAnalysisToOriginalGeometry(sampled, heuristic, coordinates, sampling);
    assert.equal(mapped.coordinates, coordinates);
    assert.equal(mapped.segments.length, heuristic.segments.length);
    assert.equal(mapped.precisionSampling.analysisCoordinateCount, sampling.analysisCoordinateCount);
});

test('equivalent sun protection prefers the smoother eligible route while respecting fastest and detour limit',()=>{
    sandbox.SpeedHumps=require('../js/speed-humps');
    try{
        const road=(id,sec,bumps,risk)=>({id,durationSec:sec,timeBreakdown:{humps:bumps},
            analyzed:{avgGlareRisk:risk,totalUvExposureUnits:risk,avgShadeCoverage:1-risk}});
        const fast=road('fast',600,0,.9),rough=road('rough',620,6,.1),smooth=road('smooth',623,0,.1);
        const choices=ShadowRouter.selectRouteRoles([fast,rough,smooth],25);
        assert.equal(choices.fastest,fast);
        assert.equal(choices.glareFree,smooth);
        assert.equal(choices.shade,smooth);
        const limited=ShadowRouter.selectRouteRoles([fast,rough,smooth],20);
        assert.equal(limited.glareFree,rough);
        assert.equal(limited.shade,rough);
        assert.equal(rough.durationSec,620);
    } finally { delete sandbox.SpeedHumps; }
});

test('route roles preserve OSRM duration for fastest regardless of solar scores', () => {
    const routes = [
        { id: 'fast', durationSec: 100, candidateIndex: 0, analyzed: { avgGlareRisk: 0.9, totalUvExposureUnits: 0.9, avgShadeCoverage: 0.1 } },
        { id: 'slow', durationSec: 130, candidateIndex: 1, analyzed: { avgGlareRisk: 0.1, totalUvExposureUnits: 0.1, avgShadeCoverage: 0.9 } }
    ];
    const roles = ShadowRouter.selectRouteRoles(routes);
    assert.equal(roles.fastest.id, 'fast');
    assert.equal(roles.glareFree.id, 'slow');
    assert.equal(roles.shade.id, 'slow');
});

test('route roles reject long detours with noise-level improvements', () => {
    const routes = [
        { id: 'fast', durationSec: 100, candidateIndex: 0, analyzed: { avgGlareRisk: 0.50, totalUvExposureUnits: 1, avgShadeCoverage: 0.40 } },
        { id: 'slow-noise', durationSec: 150, candidateIndex: 1, analyzed: { avgGlareRisk: 0.495, totalUvExposureUnits: 0.995, avgShadeCoverage: 0.405 } }
    ];
    const roles = ShadowRouter.selectRouteRoles(routes);
    assert.equal(roles.fastest.id, 'fast');
    assert.equal(roles.glareFree.id, 'fast');
    assert.equal(roles.shade.id, 'fast');
    assert.equal(routes[1].tradeoff.detourRatio, 1.5);
});

test('initial heuristic progress rejects a detour with rounded baseline benefit', () => {
    const routes = [
        { id: 'fast', durationSec: 2160, candidateIndex: 0, analyzed: { avgGlareRisk: 0.01, totalUvExposureUnits: 100, avgShadeCoverage: 0.20 }, raw: {} },
        { id: 'shade-noise', durationSec: 2340, candidateIndex: 1, analyzed: { avgGlareRisk: 0.02, totalUvExposureUnits: 99.9, avgShadeCoverage: 0.201 }, raw: {} }
    ];
    const progress = ShadowRouter.buildHeuristicProgressResult(
        routes, 1, new Date('2026-08-12T10:00:00Z'), { lat: 42.3, lng: -71.1 }
    );
    assert.equal(progress.routes.fastest.id, 'fast');
    assert.equal(progress.routes.glareFree.id, 'fast');
    assert.equal(progress.routes.shade.id, 'fast');
});

test('route roles accept a modest detour with meaningful glare or shade improvement', () => {
    const routes = [
        { id: 'fast', durationSec: 100, candidateIndex: 0, analyzed: { avgGlareRisk: 0.80, totalUvExposureUnits: 1, avgShadeCoverage: 0.20 } },
        { id: 'glare', durationSec: 115, candidateIndex: 1, analyzed: { avgGlareRisk: 0.20, totalUvExposureUnits: 0.95, avgShadeCoverage: 0.25 } },
        { id: 'shade', durationSec: 120, candidateIndex: 2, analyzed: { avgGlareRisk: 0.70, totalUvExposureUnits: 0.80, avgShadeCoverage: 0.80 } }
    ];
    const roles = ShadowRouter.selectRouteRoles(routes);
    assert.equal(roles.fastest.id, 'fast');
    assert.equal(roles.glareFree.id, 'glare');
    assert.equal(roles.shade.id, 'shade');
    assert.ok(routes[1].tradeoff.glareImprovement > 0.05);
    assert.ok(routes[2].tradeoff.uvReductionPct >= 5);
});

test('precision shade selection uses direct exposure and confirmed shade, not glare', () => {
    const fastest = {
        id: 'fast', durationSec: 100, baseDurationSec: 100, candidateIndex: 0,
        analyzed: {
            analysisMode: 'scene', avgGlareRisk: 0.05, avgShadeCoverage: 0.1,
            totalDirectSolarExposureUnits: 0.8, totalUvExposureUnits: 0.8,
            confirmedShadeRatio: 0.1
        }
    };
    const shaded = {
        id: 'shaded', durationSec: 112, baseDurationSec: 112, candidateIndex: 1,
        analyzed: {
            analysisMode: 'scene', avgGlareRisk: 0.8, avgShadeCoverage: 0.5,
            totalDirectSolarExposureUnits: 0.55, totalUvExposureUnits: 0.55,
            confirmedShadeRatio: 0.5
        }
    };
    const roles = ShadowRouter.selectRouteRoles([fastest, shaded]);
    assert.equal(roles.glareFree.id, 'fast');
    assert.equal(roles.shade.id, 'shaded');
    assert.ok(shaded.tradeoff.solarExposureReductionPct > 30);
    assert.ok(shaded.tradeoff.shadeImprovement >= 0.4);
});

test('shade selection prioritizes less direct-sun time before integrated energy', () => {
    const fastest = {
        id: 'fast', durationSec: 600, baseDurationSec: 600, candidateIndex: 0,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 500, totalTimeSeconds: 600,
            directSolarEnergyWhM2: 50, avgShadeCoverage: 0.1 }
    };
    const lowerEnergyButLongerSun = {
        id: 'lower-energy', durationSec: 620, baseDurationSec: 620, candidateIndex: 1,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 460, totalTimeSeconds: 620,
            directSolarEnergyWhM2: 35, avgShadeCoverage: 0.2 }
    };
    const lessSunButMoreEnergy = {
        id: 'less-sun', durationSec: 630, baseDurationSec: 630, candidateIndex: 2,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 300, totalTimeSeconds: 630,
            directSolarEnergyWhM2: 55, avgShadeCoverage: 0.4 }
    };
    const roles = ShadowRouter.selectRouteRoles([fastest, lowerEnergyButLongerSun, lessSunButMoreEnergy]);
    assert.equal(roles.shade.id, 'less-sun');
    assert.equal(lessSunButMoreEnergy.tradeoff.sunlitTimeReductionSec, 200);
});

test('shade selection uses integrated energy inside the direct-sun time tie band', () => {
    const fastest = {
        id: 'fast', durationSec: 600, baseDurationSec: 600, candidateIndex: 0,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 300, totalTimeSeconds: 600,
            directSolarEnergyWhM2: 20, avgShadeCoverage: 0.1 }
    };
    const slightlyLessSunButMoreEnergy = {
        id: 'slightly-less-sun', durationSec: 610, baseDurationSec: 610, candidateIndex: 1,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 280, totalTimeSeconds: 610,
            directSolarEnergyWhM2: 21, avgShadeCoverage: 0.2 }
    };
    const lowerEnergy = {
        id: 'lower-energy', durationSec: 620, baseDurationSec: 620, candidateIndex: 2,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 285, totalTimeSeconds: 620,
            directSolarEnergyWhM2: 15, avgShadeCoverage: 0.2 }
    };
    const roles = ShadowRouter.selectRouteRoles([fastest, slightlyLessSunButMoreEnergy, lowerEnergy]);
    assert.equal(roles.shade.id, 'lower-energy');
    assert.ok(ShadowRouter.compareShadeRoutes(slightlyLessSunButMoreEnergy, lowerEnergy) > 0);
});

test('shade selection rejects a detour when direct-sun and energy changes are noise', () => {
    const fastest = {
        id: 'fast', durationSec: 600, baseDurationSec: 600, candidateIndex: 0,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 300, totalTimeSeconds: 600,
            directSolarEnergyWhM2: 20, avgShadeCoverage: 0.1 }
    };
    const noise = {
        id: 'noise', durationSec: 630, baseDurationSec: 630, candidateIndex: 1,
        analyzed: { avgGlareRisk: 0.1, sunlitTimeSeconds: 280, totalTimeSeconds: 630,
            directSolarEnergyWhM2: 19.5, avgShadeCoverage: 0.2 }
    };
    const roles = ShadowRouter.selectRouteRoles([fastest, noise]);
    assert.equal(roles.shade.id, 'fast');
    assert.equal(noise.tradeoff.sunlitTimeReductionSec, 20);
});

test('route solar tradeoff uses integrated energy instead of lower mean irradiance', () => {
    const fastest = {
        id: 'fast', durationSec: 100, baseDurationSec: 100, candidateIndex: 0,
        analyzed: {
            analysisMode: 'scene', avgGlareRisk: 0.1, avgShadeCoverage: 0.1,
            totalDirectSolarExposureUnits: 0.8, directSolarEnergyWhM2: 20,
            confirmedShadeRatio: 0.1
        }
    };
    const longerButMoreEnergy = {
        id: 'mean-only', durationSec: 120, baseDurationSec: 120, candidateIndex: 1,
        analyzed: {
            analysisMode: 'scene', avgGlareRisk: 0.1, avgShadeCoverage: 0.3,
            totalDirectSolarExposureUnits: 0.5, directSolarEnergyWhM2: 22,
            confirmedShadeRatio: 0.3
        }
    };
    const tradeoff = ShadowRouter.calculateRouteTradeoff(fastest, longerButMoreEnergy);
    assert.equal(tradeoff.solarExposureReductionPct, 0);
    assert.equal(tradeoff.uvReductionPct, 0);
});

test('exposure reduction uses the same-tier refined fastest baseline', () => {
    const fastest = { id: 'fast', analyzed: { totalUvExposureUnits: 0.5 } };
    const glare = { id: 'glare', analyzed: { totalUvExposureUnits: 0.25 } };
    const shade = { id: 'shade', analyzed: { totalUvExposureUnits: 0.4 } };
    ShadowRouter.applyExposureReductions(fastest, glare, shade, new Date('2024-06-21T12:00:00Z'), { lat: 0, lng: 0 });
    assert.equal(fastest.uvReductionPct, 0);
    assert.equal(glare.uvReductionPct, 50);
    assert.equal(shade.uvReductionPct, 20);
});

test('OSM maxspeed values normalize to km/h while preserving regional display units', () => {
    assert.equal(Geocoder.detectCountry(40.7, -74), 'US');
    assert.equal(Geocoder.detectCountry(51.5, -0.1), 'GB');
    assert.equal(Geocoder.parseMaxspeed('30 mph', 'US').speedLimitKmh, 48.28032);
    assert.equal(Geocoder.parseMaxspeed('50 km/h', 'US').speedLimitKmh, 50);
    assert.equal(Geocoder.parseMaxspeed('50', 'GB').sourceUnit, 'km/h');
    assert.equal(Geocoder.parseMaxspeed('50', 'INT').sourceUnit, 'km/h');
    assert.equal(Geocoder.parseMaxspeed('signals', 'US'), null);
});

test('step time lookup scales OSRM 100 seconds to an adjusted 142-second route', () => {
    const coordinates = [[127, 37], [127.01, 37], [127.02, 37]];
    const steps = [
        { distance: 1111, duration: 50, geometry: { coordinates: [coordinates[0], coordinates[1]] } },
        { distance: 1111, duration: 50, geometry: { coordinates: [coordinates[1], coordinates[2]] } }
    ];
    const lookup = ShadowRouter.buildStepTimeLookup(coordinates, steps, 142);
    assert.ok(Math.abs(lookup[0] - 0) < 1e-9);
    assert.ok(Math.abs(lookup[1] - 71) < 0.5);
    assert.equal(lookup[2], 142);

    const analyzed = ShadowRouter.analyzeRouteSegments(coordinates, new Date(0), 142, steps);
    assert.equal(analyzed.segments.length, 2);
    const lastPass = analyzed.segments[1].passTime.getTime() / 1000;
    assert.ok(lastPass > 71 && lastPass < 142);
});

test('zero-duration OSRM steps never mix metre and second glare weights', () => {
    const coordinates = [[0, 0], [0.01, 0], [0.02, 0]];
    const steps = [
        { distance: 1000, duration: 0, geometry: { coordinates: [coordinates[0], coordinates[1]] } },
        { distance: 1000, duration: 10, geometry: { coordinates: [coordinates[1], coordinates[2]] } }
    ];
    const main = ShadowRouter.analyzeRouteSegments(coordinates, new Date('2026-06-21T12:00:00Z'), 10, steps);
    const worker = runSolarWorkerMessage({
        id: 'zero-duration-glare', coordinates,
        startTimestamp: new Date('2026-06-21T12:00:00Z').getTime(),
        durationSec: 10, timeLookup: [0, 0, 10]
    });
    assert.ok(main.avgGlareRisk >= 0 && main.avgGlareRisk <= 1);
    assert.ok(worker.avgGlareRisk >= 0 && worker.avgGlareRisk <= 1);
    assert.ok(Math.abs(main.avgGlareRisk - main.segments[1].glareRisk) < 1e-12);
    assert.ok(Math.abs(worker.avgGlareRisk - worker.segments[1].glareRisk) < 1e-12);
    assert.ok(Math.abs(main.avgGlareRisk - worker.avgGlareRisk) < 1e-12);
});

test('confirmed shade time is reported against the whole route, not only covered scene time', () => {
    const coordinates = [[0, 0], [0.01, 0], [0.02, 0]];
    const scene = {
        origin: { lat: 0, lng: 0 },
        precisionReady: true,
        source: 'test-scene',
        coverage: { buildings: true, terrain: true, tunnels: true },
        segmentCoverage: [
            { buildings: false, terrain: false, tunnels: true, buildingGround: true },
            { buildings: false, terrain: false, tunnels: false, buildingGround: true }
        ],
        buildings: [],
        tunnels: [{ line: [{ x: -10, y: 0 }, { x: 10, y: 0 }] }],
        terrainSamples: [],
        terrainProfiles: []
    };
    const steps=[{tunnel:true,geometry:{coordinates:coordinates.slice(0,2)},duration:50},
        {geometry:{coordinates:coordinates.slice(1)},duration:50}];
    const main = ShadowRouter.analyzeRouteSegments(coordinates, new Date('2026-06-21T12:00:00Z'), 100, steps, scene);
    const worker = runSolarWorkerMessage({
        id: 'shade-time-denominator', coordinates,
        startTimestamp: new Date('2026-06-21T12:00:00Z').getTime(),
        durationSec: 100, timeLookup: [0, 50, 100], scene:SceneShadow.withRouteTunnels(scene,steps)
    });
    assert.equal(main.confirmedShadeTimeRatio, 0.5);
    assert.equal(main.confirmedShadeWithinSceneTimeRatio, 1);
    assert.equal(main.confirmedSceneTimeRatio, 0.5);
    assert.equal(worker.confirmedShadeTimeRatio, 0.5);
    assert.equal(worker.confirmedShadeWithinSceneTimeRatio, 1);
    assert.equal(worker.confirmedSceneTimeRatio, 0.5);
});

test('remaining ETA follows OSRM step timing and exposes GPS-only uncertainty separately', () => {
    const coordinates = [[0, 0], [0.01, 0], [0.02, 0]];
    const steps = [
        { distance: 1000, duration: 20, geometry: { coordinates: [[0, 0], [0.01, 0]] } },
        { distance: 1000, duration: 80, geometry: { coordinates: [[0.01, 0], [0.02, 0]] } }
    ];
    assert.equal(Math.round(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, 0, 0.5)), 90);
    assert.equal(Math.round(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, 1, 0.5)), 40);
    const gps = RouteState.estimateGpsEtaUncertainty(20, 1000, 100, {
        confidenceLevel: 0.95,
        accuracySource: 'w3c-geolocation-horizontal-95'
    });
    assert.equal(gps.confidenceLevel, 0.95);
    assert.equal(gps.scope, 'gps-position-only');
    assert.equal(gps.seconds, 2);
    assert.equal(gps.accuracySource, 'w3c-geolocation-horizontal-95');
});

test('remaining ETA safely normalizes arbitrary segment progress and can reuse its lookup', () => {
    const coordinates = [[0, 0], [0.01, 0], [0.02, 0]];
    const steps = [
        { distance: 1000, duration: 20 },
        { distance: 1000, duration: 80 }
    ];
    const lookup = ShadowRouter.buildStepTimeLookup(coordinates, steps, 100);
    assert.equal(Math.round(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, 0.9, 0.5, lookup)), 90);
    const injectedLookup = new Float64Array([0, 40, 100]);
    assert.equal(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, 0, 0.5, injectedLookup), 80);
    assert.equal(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, 99, 1, lookup), 0);
    assert.equal(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 100, NaN, NaN, lookup), 100);
    assert.equal(ShadowRouter.calculateRemainingRouteDuration(coordinates, steps, 0, 0, 0, lookup), 0);
    assert.equal(ShadowRouter.calculateRemainingRouteDuration([[0, 0], [NaN, 0]], steps, 100, 0, 0), 0);
    assert.equal(ShadowRouter.buildStepTimeLookup(null, steps, 100).length, 0);
});

test('GPS ETA uncertainty preserves provider confidence and is not computationally capped', () => {
    const slow = RouteState.estimateGpsEtaUncertainty(20, 10, 100, {
        confidenceLevel: 0.68,
        accuracySource: 'android-location-horizontal-68'
    });
    assert.equal(slow.seconds, 200);
    assert.equal(slow.confidenceLevel, 0.68);
    assert.equal(slow.scope, 'gps-position-only');
    assert.equal(slow.accuracySource, 'android-location-horizontal-68');
    const unspecified = RouteState.estimateGpsEtaUncertainty(20, 1000, 100);
    assert.equal(unspecified.confidenceLevel, null);
    assert.equal(unspecified.accuracySource, 'unspecified');
    for (const args of [[0, 1000, 100], [20, 0, 100], [20, 1000, 0], [NaN, 1000, 100]]) {
        const result = RouteState.estimateGpsEtaUncertainty(...args);
        assert.equal(result.seconds, null);
        assert.equal(result.scope, 'unavailable');
    }
});

test('native and web GPS accuracy confidence metadata remain distinct', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const serviceSource = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/solaris/nav/LocationForegroundService.java'), 'utf8');
    const pluginSource = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/solaris/nav/PipPlugin.java'), 'utf8');
    assert.ok(appSource.includes("nativeSource ? 0.68 : 0.95"));
    assert.ok(appSource.includes("'android-location-horizontal-68'"));
    assert.ok(appSource.includes("'w3c-geolocation-horizontal-95'"));
    assert.ok(serviceSource.includes('HORIZONTAL_ACCURACY_CONFIDENCE_LEVEL = 0.68f'));
    assert.ok(pluginSource.includes('accuracyConfidenceLevel'));
});

test('toll-free candidate filtering rejects routes with OSRM toll indicators', () => {
    assert.equal(ShadowRouter.routeContainsToll({ legs: [{ steps: [{ classes: ['toll'] }] }] }), true);
    assert.equal(ShadowRouter.routeContainsToll({ legs: [{ steps: [{ intersections: [{ classes: ['motorway'] }] }] }] }), false);
});

test('scene service failure does not fail an otherwise valid OSRM route', async () => {
    const originalFetch = sandbox.fetch;
    const originalScene = sandbox.window.SceneShadow;
    sandbox.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ routes: [{ distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] }] })
    });
    sandbox.window.SceneShadow = { fetchSceneForRoute: async () => { throw new Error('mock scene outage'); } };
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 1 }, new Date(0), false
        ));
        assert.ok(result && result.routes && result.routes.fastest);
        assert.equal(result.analysisMode, 'heuristic');
        assert.ok([result.routes.fastest, result.routes.glareFree, result.routes.shade].every(route => route.analysisMode === 'heuristic'));
    } finally {
        sandbox.fetch = originalFetch;
        sandbox.window.SceneShadow = originalScene;
    }
});

test('scene lookup prefers precomputed tiles before live Overpass fallback', async () => {
    const originalFetch = sandbox.fetch;
    const originalScene = sandbox.window.SceneShadow;
    const calls = [];
    sandbox.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ routes: [{ distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] }] })
    });
    sandbox.window.SceneShadow = {
        fetchPrecomputedSceneForRoute: async () => { calls.push('precomputed'); return null; },
        fetchSceneForRoute: async () => { calls.push('overpass'); return null; }
    };
    try {
        await ShadowRouter.fetchAndAnalyzeRoutes({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, new Date('2026-06-21T12:00:00Z'), false);
        assert.ok(calls.length >= 2);
        assert.equal(calls[0], 'precomputed');
        assert.equal(calls[1], 'overpass');
    } finally {
        sandbox.fetch = originalFetch;
        sandbox.window.SceneShadow = originalScene;
    }
});

test('precomputed scene failure keeps its concrete reason after live fallback also fails', async () => {
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const raw = { distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] };
    SceneShadow.fetchPrecomputedSceneForRoute = async () => {
        const error = new Error('scene pack download timed out');
        error.code = 'SCENE_PACK_DOWNLOAD_TIMEOUT';
        throw error;
    };
    SceneShadow.fetchSceneForRoute = async () => { throw new Error('mock Overpass outage'); };
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, new Date('2026-06-21T12:00:00Z'), false,
            { candidates: [raw] }
        ));
        assert.equal(result.routes.fastest.analysisMode, 'heuristic');
        assert.equal(result.routes.fastest.fallbackReason, 'SCENE_PACK_DOWNLOAD_TIMEOUT');
    } finally {
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
    }
});

test('scene refinement accepts an independent abort signal', async () => {
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const routeController = new AbortController();
    const sceneController = new AbortController();
    const raw = { distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] };
    let observedSignal = null;
    SceneShadow.fetchPrecomputedSceneForRoute = async (_coordinates, options) => {
        observedSignal = options.signal;
        return null;
    };
    SceneShadow.fetchSceneForRoute = async () => null;
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, new Date('2026-06-21T12:00:00Z'), false,
            { candidates: [raw], signal: routeController.signal, sceneSignal: sceneController.signal }
        ));
        assert.ok(result.routes.fastest);
        assert.equal(observedSignal, sceneController.signal);
        assert.notEqual(observedSignal, routeController.signal);
    } finally {
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
    }
});

test('partial pack failure retains successfully cached tiles as hybrid scene data', async () => {
    const originalFetch = sandbox.fetch;
    const manifestUrl = 'https://example.test/partial-pack/manifest.json';
    const route = [[0.001, 0.001], [0.046, 0.001]];
    const terrainFor = (lngMin, lngMax) => {
        const values = [];
        for (let lat = -0.01; lat <= 0.02; lat += 0.001) {
            for (let lng = lngMin; lng <= lngMax; lng += 0.001) values.push([Number(lat.toFixed(5)), Number(lng.toFixed(5)), 10]);
        }
        return values;
    };
    const goodZip = require('fflate').zipSync({
        '0_0.json': require('fflate').strToU8(JSON.stringify({ schema: 1, buildings: [], tunnels: [], terrain: terrainFor(-0.01, 0.05) }))
    });
    const badZip = require('fflate').zipSync({
        '1_0.json': require('fflate').strToU8(JSON.stringify({ schema: 1, buildings: [], tunnels: [], terrain: terrainFor(0.04, 0.1) }))
    });
    const manifest = {
        schema: 2, region: 'PARTIAL-PACK', releaseTag: 'partial-pack', baseUrl: 'https://example.test/partial-pack',
        tileSizeM: 5000, tilePaddingMeters: 0, terrainSpacingM: 100,
        grid: { latOrigin: 0, lngOrigin: 0, cosLat: 1 },
        packs: { good: { path: 'good.zip' }, bad: { path: 'bad.zip' } },
        tiles: {
            '0:0': { pack: 'good', file: '0_0.json' },
            '1:0': { pack: 'bad', file: '1_0.json' }
        }
    };
    let goodFetches = 0;
    let badFetches = 0;
    sandbox.fetch = async url => {
        if (String(url) === manifestUrl) return { ok: true, status: 200, headers: { get: () => null }, json: async () => manifest };
        if (String(url).endsWith('good.zip')) {
            goodFetches++;
            return { ok: true, status: 200, arrayBuffer: async () => goodZip.buffer.slice(goodZip.byteOffset, goodZip.byteOffset + goodZip.byteLength) };
        }
        if (String(url).endsWith('bad.zip')) {
            badFetches++;
            return { ok: false, status: 503, arrayBuffer: async () => badZip.buffer.slice(badZip.byteOffset, badZip.byteOffset + badZip.byteLength) };
        }
        throw new Error(`unexpected URL ${url}`);
    };
    try {
        SceneShadow.clearCaches();
        const scene = await SceneShadow.fetchPrecomputedSceneForRoute(route, {
            precomputedManifestUrl: manifestUrl,
            precomputedRegionBounds: { south: -1, west: -1, north: 1, east: 1 },
            dateObj: new Date('2026-06-21T12:00:00Z'), durationSec: 300,
            precomputedPackRetryCount: 0
        });
        assert.ok(scene);
        assert.equal(scene.precisionReady, false);
        assert.equal(scene.partial, scene.coverage.coveredSegments > 0,
            'partial is true only when the successfully loaded pack covers at least one segment');
        assert.ok(scene.coverage.precomputedTiles >= 1);
        assert.ok(scene.coverage.missingTiles >= 1);
        assert.ok(scene.diagnostics.streamFailureReasons.includes('SCENE_PACK_HTTP_ERROR'));
        const goodFetchesAfterFirst = goodFetches;
        await SceneShadow.fetchPrecomputedSceneForRoute(route, {
            precomputedManifestUrl: manifestUrl,
            precomputedRegionBounds: { south: -1, west: -1, north: 1, east: 1 },
            dateObj: new Date('2026-06-21T12:00:00Z'), durationSec: 300,
            precomputedPackRetryCount: 0
        });
        assert.equal(goodFetches, goodFetchesAfterFirst, 'successful pack tiles should stay cached');
        assert.ok(badFetches >= 2, 'only the failed pack should be retried');
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('precomputed scene cache has a byte budget and no removed single-region default', () => {
    const sceneSource = fs.readFileSync(path.join(root, 'js/scene-shadow.js'), 'utf8');
    assert.equal(sceneSource.includes('PRECOMPUTED_MANIFEST_URL'), false);
    const stats = SceneShadow.getCacheStats();
    assert.ok(Number.isFinite(stats.precomputedMaxBytes) && stats.precomputedMaxBytes > 0);
    assert.ok(Number.isFinite(stats.precomputedBytes) && stats.precomputedBytes >= 0);
});

test('identical route groups invoke scene analysis once and return scene-tier results', async () => {
    const originalFetch = sandbox.fetch;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    let sceneCalls = 0;
    sandbox.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ routes: [{ distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] }] })
    });
    SceneShadow.fetchSceneForRoute = async () => {
        sceneCalls++;
        return {
            precisionReady: true,
            origin: { lat: 0, lng: 0 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: [{ buildings: true, terrain: true, tunnels: true }],
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
            source: 'mock scene'
        };
    };
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, new Date('2026-06-21T12:00:00Z'), false));
        assert.equal(sceneCalls, 1);
        assert.equal(result.analysisMode, 'scene');
        assert.equal(result.routes.fastest.analysisMode, 'scene');
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
    }
});

test('partial scene failure preserves diagnostics but downgrades every final comparison to one tier', async () => {
    const originalFetch = sandbox.fetch;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    let sceneCalls = 0;
    const rawRoutes = [
        { distance: 1100, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0.0045]] }, legs: [{ steps: [] }] },
        { distance: 1200, duration: 115, geometry: { coordinates: [[0, 0], [0, 0.01]] }, legs: [{ steps: [] }] },
        { distance: 1250, duration: 120, geometry: { coordinates: [[0, 0], [0, -0.01]] }, legs: [{ steps: [] }] }
    ];
    SceneShadow.fetchPrecomputedSceneForRoute = async () => null;
    SceneShadow.fetchSceneForRoute = async () => {
        sceneCalls++;
        if (sceneCalls > 1) throw new Error('mock partial scene outage');
        return {
            precisionReady: true,
            origin: { lat: 0, lng: 0 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: [{ buildings: true, terrain: true, tunnels: true }],
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
            source: 'mock scene'
        };
    };
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0.0045, lng: 0.01 }, new Date('2024-06-21T07:00:00Z'), false,
            { candidates: rawRoutes, preferredRouteRole: 'fastest' }
        ));
        assert.ok(sceneCalls > 1);
        assert.equal(result.analysisMode, 'heuristic');
        assert.equal(result.routes.fastest.analysisMode, 'heuristic');
        assert.equal(result.routes.glareFree.analysisMode, 'heuristic');
        assert.equal(result.routes.shade.analysisMode, 'heuristic');
        assert.ok([result.routes.fastest, result.routes.glareFree, result.routes.shade]
            .every(route => route.analysisMode === result.routes.fastest.analysisMode));
        assert.ok(result.routes.all.some(route => route.sceneAnalysis));
        assert.equal(result.routes.all.find(r=>r.id===result.routes.fastest.id),result.routes.fastest);
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
    }
});

test('uniform partial scenes remain a common hybrid comparison tier', async () => {
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const rawRoutes = [
        { distance: 1000, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] },
        { distance: 1100, duration: 110, geometry: { coordinates: [[0, 0], [0.005, 0.006], [0.01, 0]] }, legs: [{ steps: [] }] }
    ];
    SceneShadow.fetchPrecomputedSceneForRoute = async coordinates => ({
        precisionReady: false,
        partial: true,
        origin: { lat: 0, lng: 0 },
        coverage: { buildings: true, terrain: true, tunnels: true, coveredSegments: Math.max(1, coordinates.length - 1), segmentCount: coordinates.length - 1, segmentRatio: 1 },
        segmentCoverage: Array.from({ length: Math.max(1, coordinates.length - 1) }, () => ({ buildings: true, terrain: true, tunnels: true, buildingGround: true })),
        buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
        source: 'mock partial regional scene'
    });
    SceneShadow.fetchSceneForRoute = async () => { throw new Error('live fallback should not be called'); };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, new Date('2026-06-21T12:00:00Z'), false,
            { candidates: rawRoutes, preferredRouteRole: 'shade' }
        );
        assert.equal(result.analysisMode, 'hybrid-scene');
        assert.ok(['hybrid-scene'].includes(result.routes.fastest.analysisMode));
        assert.ok(['hybrid-scene'].includes(result.routes.shade.analysisMode));
        assert.equal(result.routes.fastest.analyzed.analysisMode, 'hybrid-scene');
    } finally {
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
    }
});

test('scene analysis concurrency is bounded and queued candidates remain cancellable', async () => {
    const originalFetch = sandbox.fetch;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    let active = 0;
    let maxActive = 0;
    const rawRoutes = [
        { distance: 1100, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0.0045]] }, legs: [{ steps: [] }] },
        { distance: 1200, duration: 112, geometry: { coordinates: [[0, 0], [0, 0.01]] }, legs: [{ steps: [] }] },
        { distance: 1250, duration: 118, geometry: { coordinates: [[0, 0], [0, -0.01]] }, legs: [{ steps: [] }] },
        { distance: 1300, duration: 124, geometry: { coordinates: [[0, 0], [-0.01, 0]] }, legs: [{ steps: [] }] }
    ];
    SceneShadow.fetchPrecomputedSceneForRoute = async () => null;
    SceneShadow.fetchSceneForRoute = async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 12));
        active--;
        return {
            precisionReady: true,
            origin: { lat: 0, lng: 0 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: [{ buildings: true, terrain: true, tunnels: true }],
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
            source: 'mock scene'
        };
    };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0.0045, lng: 0.01 }, new Date('2024-06-21T07:00:00Z'), false,
            { sceneConcurrency: 2, candidates: rawRoutes, preferredRouteRole: 'shade' }
        );
        assert.ok(result.precisionCandidateIds.length >= 2);
        assert.ok(maxActive <= 2, `expected at most 2 concurrent scene requests, got ${maxActive}`);
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
    }
});

test('building ground elevation uses the nearest valid DEM sample and does not fabricate zero', async () => {
    const originalFetch = sandbox.fetch;
    SceneShadow.clearCaches();
    let terrainAvailable = true;
    let activeOrigin = { lat: 0, lng: 0 };
    const testDate = new Date('2024-06-21T12:00:00Z');
    function buildingAtSunRay(id, distanceMeters, height) {
        const sun = sandbox.SunCalc.getPosition(testDate, activeOrigin.lat, activeOrigin.lng);
        const azimuth = Number(sun.azimuth) * Math.PI / 180;
        const centerLat = activeOrigin.lat + distanceMeters * Math.cos(azimuth) / 111320;
        const centerLng = activeOrigin.lng + distanceMeters * Math.sin(azimuth) / (111320 * Math.max(0.01, Math.cos(activeOrigin.lat * Math.PI / 180)));
        const halfLat = 0.00004;
        const halfLng = 0.00004;
        return {
            type: 'way', id,
            tags: { building: 'yes', height: String(height) },
            geometry: [
                { lat: centerLat - halfLat, lon: centerLng - halfLng },
                { lat: centerLat + halfLat, lon: centerLng - halfLng },
                { lat: centerLat + halfLat, lon: centerLng + halfLng },
                { lat: centerLat - halfLat, lon: centerLng + halfLng }
            ]
        };
    }
    function irrelevantFarBuilding() {
        const centerLat = activeOrigin.lat + 0.02;
        const centerLng = activeOrigin.lng + 0.02;
        return {
            type: 'way', id: 99,
            tags: { building: 'yes', height: '30' },
            geometry: [
                { lat: centerLat - 0.0001, lon: centerLng - 0.0001 },
                { lat: centerLat + 0.0001, lon: centerLng - 0.0001 },
                { lat: centerLat + 0.0001, lon: centerLng + 0.0001 },
                { lat: centerLat - 0.0001, lon: centerLng + 0.0001 }
            ]
        };
    }
    sandbox.fetch = async url => {
        if (String(url).includes('overpass-api.de')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ elements: [
                    buildingAtSunRay(1, 30, 12),
                    buildingAtSunRay(2, 210, 18),
                    irrelevantFarBuilding()
                ] })
            };
        }
        if (String(url).includes('opentopodata')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ results: terrainAvailable
                    ? Array.from({ length: 100 }, (_, index) => ({ elevation: 100 + index }))
                    : [] })
            };
        }
        throw new Error(`unexpected URL: ${url}`);
    };
    try {
        activeOrigin = { lat: 0, lng: 0 };
        const scene = await SceneShadow.fetchSceneForRoute(
            [[0, 0], [0.001, 0]], { dateObj: testDate, durationSec: 100 }
        );
        assert.equal(scene.buildings.length, 2);
        assert.equal(scene.diagnostics.totalBuildings, 3);
        assert.equal(Object.hasOwn(scene, 'allBuildings'), false);
        assert.ok(scene.buildings.every(building => Number.isFinite(building.ground)));
        assert.notEqual(scene.buildings[0].ground, scene.buildings[1].ground);

        SceneShadow.clearCaches();
        terrainAvailable = false;
        activeOrigin = { lat: 0, lng: 0.01 };
        const incomplete = await SceneShadow.fetchSceneForRoute(
            [[0.01, 0], [0.011, 0]], { dateObj: testDate, durationSec: 100 }
        );
        assert.equal(incomplete.buildings.length, 2);
        assert.equal(incomplete.buildings[0].ground, null);
        assert.ok(incomplete.segmentCoverage.some(segment => segment.buildingGround === false));
        assert.equal(incomplete.precisionReady, false);
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('large scene bbox is skipped before external API calls', async () => {
    const originalFetch = sandbox.fetch;
    let calls = 0;
    sandbox.fetch = async () => { calls++; throw new Error('should not call API'); };
    try {
        const scene = await SceneShadow.fetchSceneForRoute(
            [[0, 0], [2, 0]], { maxRouteMeters: 300000, maxBboxSpanDeg: 1.5 }
        );
        assert.equal(scene, null);
        const diagonalScene = await SceneShadow.fetchSceneForRoute(
            [[0, 0], [1, 1]], { maxRouteMeters: 300000, maxBboxSpanDeg: 1.5, maxBboxAreaKm2: 25, maxSceneTiles: 8 }
        );
        assert.equal(diagonalScene, null);
        assert.equal(calls, 0);
    } finally {
        sandbox.fetch = originalFetch;
    }
});

test('scene bbox metrics account for latitude-scaled area and diagonal spans', () => {
    const diagonal = SceneShadow.routeBbox([[0, 0], [0.01, 0.01]], 250);
    const metrics = SceneShadow.bboxMetrics(diagonal);
    assert.ok(metrics.widthMeters > 1000 && metrics.heightMeters > 1000);
    assert.ok(metrics.areaKm2 > 1 && metrics.areaKm2 < 3);
    const broad = SceneShadow.bboxMetrics({ south: 0, west: 0, north: 1, east: 1 });
    assert.ok(broad.areaKm2 > 10000);
});

test('scene tiles deduplicate OSM ids and reuse overlapping tile cache', async () => {
    const originalFetch = sandbox.fetch;
    SceneShadow.clearCaches();
    let overpassCalls = 0;
    let terrainCalls = 0;
    sandbox.fetch = async url => {
        if (String(url).includes('overpass-api.de')) {
            overpassCalls++;
            return {
                ok: true,
                status: 200,
                json: async () => ({ elements: [
                    { type: 'way', id: 7, tags: { building: 'yes', height: '10' }, geometry: [
                        { lat: -0.0001, lon: 0.0001 }, { lat: 0.0001, lon: 0.0001 },
                        { lat: 0.0001, lon: 0.0002 }, { lat: -0.0001, lon: 0.0002 }
                    ] },
                    { type: 'way', id: 8, tags: { building: 'yes', height: '12' }, geometry: [
                        { lat: -0.0001, lon: 0.0003 }, { lat: 0.0001, lon: 0.0003 },
                        { lat: 0.0001, lon: 0.0004 }, { lat: -0.0001, lon: 0.0004 }
                    ] }
                ] })
            };
        }
        if (String(url).includes('opentopodata')) {
            terrainCalls++;
            return { ok: true, status: 200, json: async () => ({ results: Array.from({ length: 100 }, () => ({ elevation: 100 })) }) };
        }
        throw new Error(`unexpected URL: ${url}`);
    };
    const route = [[0, 0], [0.03, 0], [0.06, 0], [0.09, 0]];
    try {
        const first = await SceneShadow.fetchSceneForRoute(route, {
            maxBboxAreaKm2: 0.2,
            sceneTileRouteMeters: 3000,
            maxSceneTiles: 8,
            maxSceneTotalAreaKm2: 100,
            dateObj: new Date('2024-06-21T12:00:00Z'),
            durationSec: 200
        });
        assert.ok(overpassCalls > 1);
        assert.equal(first.diagnostics.totalBuildings, 2);
        assert.equal(Object.hasOwn(first, 'allBuildings'), false);
        const callsAfterFirst = overpassCalls;
        const terrainAfterFirst = terrainCalls;
        const second = await SceneShadow.fetchSceneForRoute(route, {
            maxBboxAreaKm2: 0.2,
            sceneTileRouteMeters: 3000,
            maxSceneTiles: 8,
            maxSceneTotalAreaKm2: 100,
            dateObj: new Date('2024-06-21T12:00:00Z'),
            durationSec: 200
        });
        assert.equal(overpassCalls, callsAfterFirst);
        assert.equal(terrainCalls, terrainAfterFirst);
        assert.equal(second.diagnostics.totalBuildings, first.diagnostics.totalBuildings);
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('aborting scene tiles prevents the next Overpass tile from starting', async () => {
    const originalFetch = sandbox.fetch;
    SceneShadow.clearCaches();
    let overpassCalls = 0;
    sandbox.fetch = async (url, options = {}) => new Promise((resolve, reject) => {
        if (String(url).includes('overpass-api.de')) overpassCalls++;
        const onAbort = () => reject(new Error('aborted'));
        if (options.signal) {
            if (options.signal.aborted) onAbort();
            else options.signal.addEventListener('abort', onAbort, { once: true });
        }
    });
    const controller = new AbortController();
    try {
        const promise = SceneShadow.fetchSceneForRoute([[0, 0], [0.03, 0], [0.06, 0]], {
            maxBboxAreaKm2: 0.2,
            sceneTileRouteMeters: 3000,
            maxSceneTiles: 8,
            signal: controller.signal
        });
        setTimeout(() => controller.abort(), 5);
        await assert.rejects(promise);
        assert.equal(overpassCalls, 1);
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.clearCaches();
    }
});

test('a faster toll route cannot suppress a slower free route in the preview or final selection', async () => {
    const toll = {distance:900,duration:90,geometry:{coordinates:[[0,0],[.01,0]]},
        legs:[{steps:[{classes:['toll']}]}]};
    const free = {distance:1100,duration:110,geometry:{coordinates:[[0,0],[.004,.001],[.01,0]]},
        legs:[{steps:[{maneuver:{modifier:'uturn'}}]}]};
    const previews = [], phases = [];
    const run = candidates => ShadowRouter.fetchAndAnalyzeRoutes({lat:0,lng:0},{lat:0,lng:.01},new Date(0),true,{
        candidates, disableWeatherRefinement:true, viaRequestBudget:0,
        onRoadPreview:points=>previews.push(points),onProgress:phase=>phases.push(phase)
    });
    const scene = sandbox.SceneShadow;
    sandbox.SceneShadow = null;
    try {
        await assert.rejects(run([toll]),{code:'TOLL_FREE_UNAVAILABLE'});
        assert.equal(previews.length + phases.length,0);
        const result = await run([toll,free]);
        assert.deepEqual(previews,[free.geometry.coordinates]);
        assert.ok(phases.length >= 2);
        for (const phase of phases) assert.equal(phase.routes.fastest.raw,free);
        assert.equal(result.routes.fastest.raw,free);
        assert.equal(result.routes.fastest.analyzed,phases[0].routes.fastest.analyzed);
    } finally { sandbox.SceneShadow = scene; }
});

test('changed traffic timing refreshes solar estimates even at equal total duration', async () => {
    const previous = {traffic:sandbox.PublicTraffic,scene:sandbox.SceneShadow,fetch:sandbox.fetch};
    const coords = [[0,0],[.005,0],[.01,0]];
    const route = {distance:1000,duration:100,geometry:{coordinates:coords},legs:[{steps:[]}]};
    let evaluations = 0;
    const elapsed = [];
    sandbox.fetch = async()=>({ok:true,json:async()=>({routes:[route]})});
    sandbox.SceneShadow = null;
    sandbox.PublicTraffic = {load:async()=>[],evaluate:()=>{
        const first = ++evaluations === 1 ? 20 : 80;
        return {coverage:1,duration:100,steps:[{distance:500,duration:first},{distance:500,duration:100-first}]};
    }};
    try {
        await ShadowRouter.fetchAndAnalyzeRoutes({lat:0,lng:0},{lat:0,lng:.01},new Date(0),false,{
            disableWeatherRefinement:true, viaRequestBudget:0, onProgress:phase=>{
                const fastest = phase.routes.fastest;
                elapsed.push(fastest.analyzed.segments[0].segmentDurationSec / fastest.durationSec);
            }
        });
        assert.ok(Math.abs(elapsed[0]-.2)<1e-6);
        assert.ok(Math.abs(elapsed.at(-1)-.8)<1e-6);
    } finally {
        sandbox.SceneShadow = previous.scene;
        sandbox.PublicTraffic = previous.traffic;
        sandbox.fetch = previous.fetch;
    }
});

test('toll-free routing adds exclusion to direct and via-point OSRM requests', async () => {
    const originalFetch = sandbox.fetch;
    const requestedUrls = [];
    sandbox.window.SceneShadow = null;
    sandbox.fetch = async (url) => {
        requestedUrls.push(String(url));
        return {
            ok: true,
            status: 200,
            json: async () => ({
                routes: [{
                    distance: 1000,
                    duration: 100,
                    geometry: { coordinates: [[0, 0], [0.01, 0]] },
                    legs: [{ steps: [] }]
                }]
            })
        };
    };
    try {
        await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 },
            { lat: 0, lng: 1 },
            new Date(0),
            true
        );
    } finally {
        sandbox.fetch = originalFetch;
        sandbox.window.SceneShadow = SceneShadow;
    }
    assert.equal(requestedUrls.length, 3);
    assert.ok(requestedUrls.every(url => url.includes('exclude=toll')));
});

test('explicit zero via budget does not send exploratory requests', async () => {
    const originalFetch = sandbox.fetch;
    const requestedUrls = [];
    sandbox.window.SceneShadow = null;
    sandbox.fetch = async url => {
        requestedUrls.push(String(url));
        return { ok: true, json: async () => ({ routes: [{ distance: 1000, duration: 100,
            geometry: { coordinates: [[0, 0], [0.01, 0]] }, legs: [{ steps: [] }] }] }) };
    };
    try {
        await ShadowRouter.fetchAndAnalyzeRoutes({ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 },
            new Date(0), false, { viaRequestBudget: 0, preferredRouteRole: 'shade' });
        assert.equal(requestedUrls.length, 1);
    } finally { sandbox.fetch = originalFetch; sandbox.window.SceneShadow = SceneShadow; }
});

test('continental-scale coordinates are valid inputs and are not rejected by distance alone', () => {
    assert.equal(ShadowRouter.areValidRouteCoordinates({ lat: 40, lng: -100 }, { lat: 40, lng: 100 }), true);
    assert.equal(ShadowRouter.areValidRouteCoordinates({ lat: 91, lng: 0 }, { lat: 0, lng: 0 }), false);
});

test('country detection does not classify Ireland or continental Europe as Great Britain', () => {
    assert.equal(Geocoder.detectCountry(51.5, -0.1), 'GB');
    assert.equal(Geocoder.detectCountry(53.35, -6.26), 'INT');
    assert.equal(Geocoder.detectCountry(48.86, 2.35), 'INT');
    assert.equal(Geocoder.detectCountry(50.85, 4.35), 'INT');
    assert.equal(Geocoder.detectCountry(43.6532, -79.3832), 'INT');
    assert.equal(Geocoder.detectCountry(32.5149, -117.0382), 'INT');
    assert.equal(Geocoder.detectCountry(47.6062, -122.3321), 'US');
    assert.equal(Geocoder.detectCountry(60.7212, -135.0568), 'INT'); // Whitehorse
    assert.equal(Geocoder.detectCountry(49.2827, -123.1207), 'INT'); // Vancouver
    assert.equal(Geocoder.detectCountry(61.2181, -149.9003), 'US'); // Anchorage
    assert.equal(Geocoder.detectCountry(58.3019, -134.4197), 'US'); // Juneau
    assert.equal(Geocoder.detectCountry(21.3069, -157.8583), 'US'); // Hawaii
});

test('street-address autocomplete prefers exact Nominatim fallback over Photon fuzzy roads', async () => {
    const originalFetch = sandbox.fetch;
    const requested = [];
    sandbox.fetch = async url => {
        requested.push(String(url));
        if (String(url).includes('photon.komoot.io')) {
            return { ok: true, status: 200, json: async () => ({ features: [{
                properties: { name: 'Alton Tannery Road', housenumber: '94', city: 'Hudson', state: 'ME', country: 'United States' },
                geometry: { coordinates: [-68.8194211, 45.007609] }
            }] }) };
        }
        return { ok: true, status: 200, json: async () => ([{
            name: '94', lat: '44.1012402', lon: '-70.5287212',
            display_name: '94, Gerry Road, Otisfield, Oxford County, Maine, 04270, United States'
        }]) };
    };
    try {
        // Put the simulated driver next to Photon's fuzzy result; exact
        // Nominatim street-address data must still win provider ranking.
        const results = await Geocoder.searchPlaces('94 Gerry Road', { lat: 45.0076, lng: -68.8194 }, {
            includeNominatim: false,
            fallbackNominatim: true
        });
        assert.equal(results[0].source, 'nominatim');
        assert.equal(results[0].displayName.includes('Gerry Road'), true);
        assert.equal(requested.some(url => url.includes('addressdetails=1')), true);
    } finally {
        sandbox.fetch = originalFetch;
    }
});

test('submitted address ranking keeps an exact house and road ahead of a nearer fuzzy address', async () => {
    const originalFetch = sandbox.fetch;
    sandbox.fetch = async url => {
        if (String(url).includes('nominatim')) return { ok: true, status: 200, json: async () => ([
            { lat: '42.35', lon: '-71.12', importance: 0.2, display_name: '94 Gerry Road, Brookline, MA', address: { house_number: '94', road: 'Gerry Road' } },
            { lat: '42.31', lon: '-71.08', importance: 0.9, display_name: 'Gerry Park, Brookline, MA', address: { road: 'Gerry Park' } }
        ]) };
        return { ok: true, status: 200, json: async () => ({ features: [] }) };
    };
    try {
        const results = await Geocoder.searchPlaces('94 Gerry Road', { lat: 42.31, lng: -71.08 }, { includeNominatim: true });
        assert.equal(results[0].shortTitle, '94 Gerry Road');
    } finally { sandbox.fetch = originalFetch; }
});

test('car destination is the final OSRM road coordinate, not the POI centroid', () => {
    const route = { analyzed: { coordinates: [[-71.1, 42.3], [-71.11, 42.31]] } };
    assert.equal(JSON.stringify(ShadowRouter.getRouteEndpoint(route)), JSON.stringify({ lat: 42.31, lng: -71.11 }));
    assert.equal(ShadowRouter.getRouteEndpoint({ analyzed: { coordinates: [] } }), null);
});

test('short unnamed POI access tail ends car guidance at the last named road', () => {
    const route = {
        geometry: { coordinates: [[-71.14, 42.33], [-71.136486, 42.340755]] },
        legs: [{ steps: [
            { name: 'Washington Street', maneuver: { type: 'turn' }, geometry: { coordinates: [[-71.14, 42.33], [-71.136896, 42.340438]] } },
            { name: '', maneuver: { type: 'turn' }, geometry: { coordinates: [[-71.136896, 42.340438], [-71.136486, 42.340755]] } },
            { name: '', maneuver: { type: 'arrive' }, geometry: { coordinates: [[-71.136486, 42.340755]] } }
        ] }]
    };
    ShadowRouter.assignRoadDestination(route, [{ location: [-71.14, 42.33] }, { location: [-71.136486, 42.340755] }]);
    assert.deepEqual(
        JSON.parse(JSON.stringify(ShadowRouter.getRouteEndpoint({ raw: route }))),
        { lat: 42.340438, lng: -71.136896 }
    );
    assert.deepEqual(JSON.parse(JSON.stringify(route.geometry.coordinates.at(-1))), [-71.136896, 42.340438]);
    assert.equal(route.legs[0].steps.length, 2);
    assert.equal(route.legs[0].steps[0].name, 'Washington Street');
});

test('explicitly adjusted arrival pin preserves the router access tail', () => {
    const a=[-71.14,42.33],b=[-71.136896,42.340438],c=[-71.136486,42.340755];
    const route={geometry:{coordinates:[a,b,c]},legs:[{steps:[
        {name:'Washington Street',maneuver:{type:'turn'},geometry:{coordinates:[a,b]}},
        {name:'',maneuver:{type:'turn'},geometry:{coordinates:[b,c]}},
        {name:'',maneuver:{type:'arrive'},geometry:{coordinates:[c]}}]}]};
    ShadowRouter.assignRoadDestination(route,[{location:a},{location:c}],true);
    assert.deepEqual(JSON.parse(JSON.stringify(ShadowRouter.getRouteEndpoint(route))),{lat:c[1],lng:c[0]});
    assert.equal(route.legs[0].steps.length,3);
});

test('unknown heading is unconstrained and changing heading cannot reuse a cached northbound route', async () => {
    const originalFetch=sandbox.fetch, urls=[];
    sandbox.fetch=async url=>{urls.push(String(url));return {ok:true,json:async()=>({routes:[{distance:1000,duration:100,geometry:{coordinates:[[0,0.123],[0.01,0.123]]},legs:[{steps:[]}]}]})};};
    const options={viaRequestBudget:0,disableWeatherRefinement:true,reuseOsrmCache:true};
    try {
        for (const heading of [null,0,180,180]) await ShadowRouter.fetchAndAnalyzeRoutes({lat:0.123,lng:0},{lat:0.123,lng:0.01},new Date('2026-06-21T00:00:00Z'),false,{...options,startHeading:heading});
        assert.equal(urls.length,3);
        assert.ok(!urls[0].includes('bearings='));
        assert.ok(urls[1].includes('bearings=0,60;'));
        assert.ok(urls[2].includes('bearings=180,60;'));
    } finally {sandbox.fetch=originalFetch;}
});

test('named road destination retains the OSRM snapped waypoint', () => {
    const route = {
        geometry: { coordinates: [[-71.14, 42.33], [-71.1365, 42.3407]] },
        legs: [{ steps: [
            { name: 'Washington Street', maneuver: { type: 'turn' }, geometry: { coordinates: [[-71.14, 42.33], [-71.1365, 42.3407]] } },
            { name: '', maneuver: { type: 'arrive' }, geometry: { coordinates: [[-71.1365, 42.3407]] } }
        ] }]
    };
    ShadowRouter.assignRoadDestination(route, [{ location: [-71.14, 42.33] }, { location: [-71.13649, 42.34071] }]);
    assert.deepEqual(
        JSON.parse(JSON.stringify(ShadowRouter.getRouteEndpoint({ raw: route }))),
        { lat: 42.34071, lng: -71.13649 }
    );
});

test('turn voice does not append a generic straight prompt when a maneuver is pending', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const guardedHazardCalls = appSource.match(/if \(!nextManeuver\) TTSVoice\.announceNavHazard/g) || [];
    const allHazardCalls = appSource.match(/TTSVoice\.announceNavHazard\(/g) || [];
    assert.ok(allHazardCalls.length > 0);
    assert.equal(guardedHazardCalls.length, allHazardCalls.length);
});

test('left and right navigation arrows use long road-shaped approach stems', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes("left: 'M50 56V35C50 24.5 41.5 16 31 16H12"));
    assert.ok(appSource.includes("right: 'M14 56V35C14 24.5 22.5 16 33 16H52"));
    assert.ok(appSource.includes('data-maneuver="${direction}"'));
    assert.ok(!appSource.includes('fa-arrow-turn-up maneuver-icon maneuver-left'));
    assert.ok(!appSource.includes('fa-arrow-turn-up maneuver-icon maneuver-right'));
    assert.ok(appSource.includes("case 'sharp left': return getTurnManeuverSvg('left', 'sharp left')"));
    assert.ok(appSource.includes("case 'sharp right': return getTurnManeuverSvg('right', 'sharp right')"));
});

test('reverse-geocoded ISO country is cached and controls speed units', async () => {
    const originalFetch = sandbox.fetch;
    let reverseCalls = 0;
    let overpassCalls = 0;
    sandbox.fetch = async url => {
        if (String(url).includes('nominatim.openstreetmap.org/reverse')) {
            reverseCalls++;
            return { ok: true, status: 200, json: async () => ({ address: { country_code: 'ca' } }) };
        }
        overpassCalls++;
        return {
            ok: true,
            status: 200,
            json: async () => ({ elements: [{
                type: 'way',
                tags: { highway: 'primary', maxspeed: '50', name: 'Canadian Road' },
                geometry: [{ lat: 43.6532, lon: -79.3833 }, { lat: 43.6532, lon: -79.3831 }]
            }] })
        };
    };
    try {
        const first = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(43.6532, -79.3832);
        const second = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(43.6532, -79.3832);
        assert.equal(first.countryCode, 'CA');
        assert.equal(first.country, 'INT');
        assert.equal(first.unit, 'km/h');
        assert.equal(first.speedLimitKmh, 50);
        assert.equal(second.countryCode, 'CA');
        assert.equal(reverseCalls, 1);
        assert.equal(overpassCalls, 2);
    } finally {
        sandbox.fetch = originalFetch;
    }
});

test('address and country reverse lookups share one in-flight response per cell', async () => {
    const originalFetch = sandbox.fetch;
    let reverseCalls = 0;
    let overpassCalls = 0;
    let reverseUrl = '';
    sandbox.fetch = async url => {
        if (String(url).includes('nominatim.openstreetmap.org/reverse')) {
            reverseCalls++;
            reverseUrl = String(url);
            await new Promise(resolve => setTimeout(resolve, 15));
            return { ok: true, status: 200, json: async () => ({
                display_name: 'Example Road, Example City, Canada',
                address: { country_code: 'ca' }
            }) };
        }
        overpassCalls++;
        return { ok: true, status: 200, json: async () => ({ elements: [] }) };
    };
    try {
        const [address, country] = await Promise.all([
            Geocoder.reverseGeocode(44, -79),
            Geocoder.resolveCountryCode(44, -79)
        ]);
        assert.equal(address, 'Example Road, Example City, Canada');
        assert.equal(country, 'CA');
        assert.ok(reverseUrl.includes('addressdetails=1'));
        assert.equal(reverseCalls, 1);

        const road = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(44, -79);
        assert.equal(road.countryCode, 'CA');
        assert.equal(reverseCalls, 1);
        assert.equal(overpassCalls, 1);

        await Geocoder.resolveCountryCode(44.1, -79);
        assert.equal(reverseCalls, 2);
    } finally {
        sandbox.fetch = originalFetch;
    }
});

test('nearest OSM way geometry determines the speed limit', async () => {
    const originalFetch = sandbox.fetch;
    sandbox.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ elements: [
            { type: 'way', id: 1, tags: { highway: 'primary', maxspeed: '30 mph', name: 'Nearby Road' }, geometry: [{ lat: 40, lon: -74.0002 }, { lat: 40, lon: -74.0001 }] },
            { type: 'way', id: 2, tags: { highway: 'motorway', maxspeed: '70 mph', name: 'Distant Highway' }, geometry: [{ lat: 40.01, lon: -74.01 }, { lat: 40.01, lon: -74.00 }] },
            { type: 'way', id: 3, tags: { highway: 'secondary', maxspeed: '50 mph', name: 'Parallel Crossing' }, geometry: [{ lat: 39.9998, lon: -74.00015 }, { lat: 40.0002, lon: -74.00015 }] }
        ] })
    });
    try {
        const road = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(40, -74, { roadContext: { heading: 90, name: 'Nearby Road' } });
        assert.equal(road.roadName, 'Nearby Road');
        assert.equal(road.rawSpeedLimit, 30);
        assert.equal(road.rawSpeedLimitUnit, 'mph');
    } finally {
        sandbox.fetch = originalFetch;
    }
});

test('road rule matching uses the local tangent, direction and explicit speed unit', async () => {
    const original=sandbox.fetch;
    const curved={type:'way',id:1,tags:{highway:'primary',name:'Curve','maxspeed:forward':'50','maxspeed:backward':'20 mph'},
        geometry:[{lat:42,lon:-71.01},{lat:42,lon:-70.999},{lat:42.02,lon:-71.011}]};
    const parallel={type:'way',id:2,tags:{highway:'residential',name:'Old Road',maxspeed:'80 mph'},
        geometry:[{lat:42.00017,lon:-71.01},{lat:42.00017,lon:-70.999}]};
    const sidepath={...curved,id:3,tags:{highway:'cycleway',maxspeed:'10'}};
    let elements=[parallel,sidepath,curved];
    sandbox.fetch=async()=>({ok:true,json:async()=>({elements})});
    const lookup=heading=>Geocoder.fetchCurrentRoadSpeedLimitAndRules(42,-71,{countryCode:'us',roadContext:{heading,name:'Old Road'}});
    try {
        assert.equal((await lookup(90)).speedLimitKmh,50);
        assert.equal((await lookup(270)).rawSpeedLimitUnit,'mph');
        assert.equal((await lookup(null)).speedLimitKmh,null);
        curved.tags['maxspeed:conditional']='20 mph @ (school hours)';
        assert.equal((await lookup(90)).speedLimitKmh,null);
        delete curved.tags['maxspeed:conditional'];
        elements=[curved,{...curved,id:4,tags:{highway:'secondary',maxspeed:'65 mph'}}];
        assert.equal((await lookup(90)).speedLimitKmh,null);
        for (const value of ['30;50','30 @ (wet)','US:30','30 knots']) assert.equal(Geocoder.parseMaxspeed(value,'US'),null);
    } finally { sandbox.fetch=original; }
});

test('scene caches expose a finite TTL and bounded entry counts', () => {
    SceneShadow.clearCaches();
    const stats = SceneShadow.getCacheStats();
    assert.ok(stats.ttlMs > 0);
    assert.equal(stats.overpass, 0);
    assert.equal(stats.terrain, 0);
});

test('route-state overlay geometry reports intersections without DOM dependencies', () => {
    assert.equal(RouteState.findRectIntersections({
        attribution: { left: 0, top: 80, right: 100, bottom: 100 },
        summary: { left: 0, top: 40, right: 100, bottom: 78 }
    }).length, 0);
    assert.deepEqual(Array.from(RouteState.findRectIntersections({
        attribution: { left: 0, top: 80, right: 100, bottom: 100 },
        banner: { left: 20, top: 90, right: 80, bottom: 120 }
    })[0]), ['attribution', 'banner']);
});

test('time slider debounce collapses repeated input into one analysis', async () => {
    let calls = 0;
    const schedule = RouteState.createDebouncedScheduler(() => { calls++; }, 20);
    for (let i = 0; i < 20; i++) schedule(i);
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(calls, 1);
});

test('time-only route analysis reuses OSRM geometry and makes no network request', async () => {
    const originalFetch = sandbox.fetch;
    const originalScene = sandbox.window.SceneShadow;
    let fetchCalls = 0;
    sandbox.fetch = async () => {
        fetchCalls++;
        return { ok: true, status: 200, json: async () => ({ routes: [] }) };
    };
    sandbox.window.SceneShadow = null;
    const candidate = {
        distance: 1000,
        duration: 100,
        geometry: { coordinates: [[0, 0], [0.01, 0]] },
        legs: [{ steps: [] }]
    };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 1 }, new Date('2026-06-21T12:00:00Z'), false,
            { candidates: [candidate] }
        );
        assert.equal(fetchCalls, 0);
        assert.equal(result.routeCandidates.length, 1);
        assert.equal(result.routes.fastest.raw, candidate);
    } finally {
        sandbox.fetch = originalFetch;
        sandbox.window.SceneShadow = originalScene;
    }
});

test('heading-up panning no longer resets the map DOM transform', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const panSection = appSource.slice(appSource.indexOf('function setupMapPanTrackingListeners'), appSource.indexOf('function triggerRecenterCountdownToast'));
    assert.equal(panSection.includes("mapElement.style.transform = 'none';"), false);
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.ok(html.includes('map-bottom-overlay-stack'));
    assert.ok(html.includes('openstreetmap.org/copyright'));
});

test('sidebar closing always restores map overlays and avoids duplicate touch toggles', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('function setSidebarOpen(open)'));
    assert.ok(appSource.includes("mapWrapper.classList.toggle('bottom-sheet-open', nextOpen)"));
    assert.equal(appSource.includes("btnMobileToggle.addEventListener('touchstart', toggleSidebar"), false);
    assert.equal(/sidebar\.classList\.remove\('active'\)/.test(appSource), false);
});

test('Android release enables native HTTP for GitHub scene assets', () => {
    const config = JSON.parse(fs.readFileSync(path.join(root, 'capacitor.config.json'), 'utf8'));
    const build = fs.readFileSync(path.join(root, 'build_apk.bat'), 'utf8');
    assert.equal(config.plugins.CapacitorHttp.enabled, true);
    assert.ok(build.includes('capacitor.config.json'));
    assert.ok(build.includes('assets\\capacitor.config.json'));
});

test('map summary exposes destination, arrival clock, remaining time, and distance', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(html.includes('id="sum-destination"'));
    assert.ok(html.includes('id="sum-duration"'));
    assert.ok(appSource.includes('function formatArrivalTime(remainingSec)'));
    assert.ok(appSource.includes('function updateRemainingSummary(remainingSec, remainingMeters)'));
    const remainingPath = appSource.slice(
        appSource.indexOf('function renderDynamicRemainingPath'),
        appSource.indexOf('function updateVehicleMarkerPosition')
    );
    assert.ok(remainingPath.includes('calculateRemainingRouteDistance'));
    assert.ok(remainingPath.includes('calculateRemainingRouteDuration'));
    assert.ok(remainingPath.includes('buildStepTimeLookup'));
    assert.ok(remainingPath.includes('selectedRouteObj._remainingTimeLookup'));
    assert.ok(remainingPath.includes('updateRemainingSummary(remSec, remDistMeters)'));
    assert.ok(appSource.includes('RouteState.formatArrivalDateTime(Date.now(), remainingSec, I18n.getLanguage())'));
});

test('arrival summary includes a date after midnight and condenses multi-day duration', () => {
    const now = new Date(2026, 7, 25, 22, 0, 0).getTime();
    const sameDay = RouteState.formatArrivalDateTime(now, 60 * 60, 'en-US');
    const multiDay = RouteState.formatArrivalDateTime(now, 3200 * 60, 'en-US');
    assert.equal(sameDay.includes('Aug'), false);
    assert.equal(multiDay.includes('Aug'), true);
    assert.equal(RouteState.formatRemainingDuration(3218 * 60, false), '2d 5h');
    assert.equal(RouteState.formatRemainingDuration(3218 * 60, true), '2일 5시간');
    assert.equal(RouteState.formatRemainingDuration(67 * 60, false), '1h 7min');
});

test('planning mode changes reuse the current analysis without aborting scene downloads', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const modeStart = appSource.lastIndexOf("document.querySelectorAll('.mode-btn')");
    const modeSection = appSource.slice(modeStart, appSource.indexOf("document.getElementById('live-gps-nav-btn')", modeStart));
    assert.ok(modeSection.includes('if (routeData && routeData.routes)'));
    assert.ok(modeSection.includes('verifiedRouteRequestKey = currentRequestKey'));
    assert.ok(modeSection.includes('setNavigationButtonsEnabled(isCurrentRouteReady())'));
});

test('vehicle animation and remaining path use cancellable/reusable renderers', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('function stopVehicleMarkerAnimation()'));
    assert.ok(appSource.includes('cancelAnimationFrame(vehicleAnimFrameId)'));
    assert.ok(appSource.includes("document.visibilityState === 'hidden'"));
    assert.ok(appSource.includes('dynamicRemainingLayers = new Map()'));
    assert.ok(appSource.includes('knownSnap = null'));
    assert.equal(appSource.includes('activeRoutePolylineGroup.clearLayers();\n\n        // 1. Current segment'), false);
});

test('heading-up gestures compensate CSS rotation and route preview frames both endpoints', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('function installHeadingUpInteractionCompensation()'));
    assert.ok(appSource.includes('function installManualMapRotationGesture()'));
    assert.ok(appSource.includes('function markUserMapPanning()'));
    assert.ok(appSource.includes("'touchmove'"));
    assert.ok(appSource.includes('startOffset: manualMapRotation'));
    assert.ok(appSource.includes('manualMapRotationFromTouchAngles(gesture.startOffset, nextTouchAngle, gesture.startAngle)'));
    assert.ok(appSource.includes('gesture.startOffset - angleDelta(nextTouchAngle, gesture.startAngle)'));
    assert.ok(appSource.includes('rotatePointToMapCoordinates'));
    assert.ok(appSource.includes('screenPointToRotatedLayout'));
    assert.ok(appSource.includes('paddingTopLeft: [leftSpace, topSpace]'));
    assert.ok(appSource.includes('paddingBottomRight: [rightSpace, bottomSpace]'));
    assert.ok(appSource.includes('maxZoom: PREVIEW_MAX_ZOOM'));
    assert.ok(appSource.includes('setLiveNavigationMapMode(true)'));
    assert.ok(appSource.includes('setLiveNavigationMapMode(false)'));
    assert.ok(appSource.includes('manualMapRotation = 0;'));
    assert.ok(appSource.includes("wrapper.classList.remove('user-map-panning', 'manual-rotation-gesture')"));
});

test('live navigation auto-recenters after map exploration and renders steady totals', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    assert.equal(appSource.includes('.start-search-card:not(.hidden)'), false);
    assert.ok(appSource.includes(".start-search-overlay:not(.hidden)"));
    assert.ok(appSource.includes('setTimeout(triggerRecenterCountdownToast, 8000)'));
    assert.ok(appSource.includes("map.on('dragend'"));
    assert.ok(appSource.includes("map.on('zoomend'"));
    assert.ok(appSource.includes('setInterval(() =>'));
    assert.ok(!appSource.includes('routeSummaryCycleTimer'));
    assert.ok(appSource.includes("isKo ? '분' : ' min'"));
    assert.equal((html.match(/data-summary-page="0"/g) || []).length, 3);
    assert.equal((html.match(/data-summary-page="1"/g) || []).length, 3);
    assert.match(css, /\.summary-stat\[data-summary-page\]\.summary-page-visible\s*\{[^}]*opacity:\s*1/);
    assert.match(css, /\.summary-divider\[data-summary-page\]\.summary-page-visible\s*\{[^}]*opacity:\s*1/);
    assert.ok(css.includes('font-size: 17px'));
});

test('heading-up map covers rotated corners in preview and live navigation', () => {
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(css.includes('.map-container.heading-up-active #map'));
    assert.ok(css.includes('width: var(--map-overscan-size'));
    assert.equal(/width:\s*(?:150|250)vmax/.test(css), false);
    assert.ok(appSource.includes('headingMapOverscanPixels(width, height, 192)'));
    assert.ok(css.includes('.map-container.live-navigation #map'));
});

test('route cancellation clears destination identity and stale option-card content', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes("destinationName = '';"));
    assert.ok(appSource.includes('resetRouteOptionCards();'));
    assert.ok(appSource.includes('function resetRouteOptionCards()'));
});

test('initial search overlay cannot cover the global header controls', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    assert.ok(html.indexOf('<header class="app-header">') < html.indexOf('<div class="main-body">'));
    assert.ok(css.includes('flex: 0 0 60px;'));
    assert.ok(css.includes('position: relative;'));
    assert.ok(css.includes('z-index: 10000;'));
});

test('rotated Leaflet input uses logical layout dimensions and document drag events', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('const layoutWidth = container.clientWidth || rect.width;'));
    assert.ok(appSource.includes('const layoutHeight = container.clientHeight || rect.height;'));
    assert.ok(appSource.includes("rect.left + (container.clientLeft || 0) + logicalPoint.x"));
    assert.ok(appSource.includes('map.mouseEventToContainerPoint = event =>'));
    assert.ok(appSource.includes("draggable.on('predrag'"));
    assert.ok(appSource.includes('screenPointToRotatedLayout'));
    assert.equal(appSource.includes('Object.defineProperty(target, property'), false);
    assert.equal(appSource.includes('nativeCoordinatePatchActive'), false);
});

test('location permission uses the Android prompt without a duplicate onboarding modal', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.equal(html.includes('id="permission-onboarding"'), false);
    assert.equal(html.includes('id="btn-request-location"'), false);
    assert.equal(html.includes('Continue without GPS'), false);
    assert.ok(appSource.includes('setupNativeLocationPermissionState()'));
    assert.equal(appSource.includes('setupPermissionOnboarding()'), false);
});

test('GPS permission and GPS fix are separate, with one in-flight request', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes("let gpsPermissionState = 'unknown'"));
    assert.ok(appSource.includes("let gpsFixState = 'idle'"));
    assert.ok(appSource.includes('if (gpsFixPromise) return gpsFixPromise;'));
    assert.ok(appSource.includes('gpsFixState = \'pending\';'));
    assert.ok(appSource.includes('async function startNavigationFlow()'));
    assert.ok(appSource.includes('await requestUserGpsLocation(false);'));
    assert.ok(appSource.includes('const shouldRefreshExistingRoute = !!currentEnd && !navigationStartPending;'));
    assert.ok(appSource.includes('if (currentEnd && !currentStart) {'));
    assert.match(appSource, /startNavigationFlow\(\);\s+return;/);
    assert.ok(appSource.includes("e.code === 1 && gpsPermissionState === 'denied'"));
    assert.ok(appSource.includes('The current GPS fix is not ready yet.'));
});

test('startup is north-up and native permission/PiP state is checked before onboarding', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.ok(appSource.includes("let compassMode = 'north-up'"));
    assert.ok(appSource.includes('getLocationPermissionState'));
    assert.ok(appSource.includes('window.RouteState.acquireInitialPosition(navigator.geolocation)'));
    assert.equal(appSource.includes('timeout: 2500'), false);
    assert.ok(appSource.includes('updateGpsAccuracyCircle'));
    assert.equal(html.includes('map-container heading-up-active'), false);
    assert.equal(html.includes('compass-btn heading-up'), false);
});

test('language switching keeps one no-key road provider with raster fallback and compass clicks persist', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.equal(appSource.includes('World_Street_Map/MapServer'), false);
    assert.equal(appSource.includes('basemaps.cartocdn.com'), false);
    assert.ok(appSource.includes('MapProvider.createRoadLayers'));
    assert.ok(appSource.includes('activateRasterMapFallback'));
    assert.ok(appSource.includes("activateRasterMapFallback('webgl-context-lost')"));
    assert.ok(appSource.includes('targetTileLayer = lightTileLayer;'));
    const toggleStart = appSource.indexOf('function toggleCompassMode()');
    const toggleEnd = appSource.indexOf('function applyMapRotation', toggleStart);
    const toggleSection = appSource.slice(toggleStart, toggleEnd);
    assert.ok(toggleSection.includes('compassModeUserOverride = true;'));
    assert.ok(toggleSection.includes('setCompassMode(next);'));
    const navStart = appSource.indexOf('isLiveNavActive = true;');
    const navEnd = appSource.indexOf('const navStartTime = Date.now();', navStart);
    const startSection = appSource.slice(navStart, navEnd);
    assert.ok(startSection.includes('if (!compassModeUserOverride)'));
    assert.ok(startSection.includes("setCompassMode(hasValidGpsHeading ? 'heading-up' : 'north-up')"));
    assert.ok(startSection.includes('setCompassMode(compassMode);'));
    assert.equal(startSection.includes('compassModeUserOverride = false;'), false);
});

test('offline map does not issue a second cache.add fetch after tileload', () => {
    const source = fs.readFileSync(path.join(root, 'js/offline-map.js'), 'utf8');
    assert.equal(/^\s*cache\.add\(/m.test(source), false);
});

test('routing exposes direct OSRM progress before via-point enrichment', () => {
    const routerSource = fs.readFileSync(path.join(root, 'js/shadow-router.js'), 'utf8');
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(routerSource.includes('typeof options.onProgress === \'function\''));
    assert.ok(routerSource.includes('urls.slice(1)'));
    assert.ok(appSource.includes("onProgress: async progress =>"));
    assert.ok(appSource.includes("route-first-result"));
});

test('route analysis emits heuristic progress before non-blocking scene refinement', async () => {
    const originalFetch = sandbox.fetch;
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const phases = [];
    let sceneStarted = false;
    let initialBeforeScene = false;
    sandbox.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ routes: [{
            distance: 1000,
            duration: 100,
            geometry: { coordinates: [[0, 0], [0.01, 0]] },
            legs: [{ steps: [] }]
        }] })
    });
    SceneShadow.fetchPrecomputedSceneForRoute = async () => null;
    SceneShadow.fetchSceneForRoute = async () => {
        sceneStarted = true;
        await new Promise(resolve => setTimeout(resolve, 12));
        return {
            precisionReady: true,
            origin: { lat: 0, lng: 0 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: [{ buildings: true, terrain: true, tunnels: true }],
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
            source: 'mock scene'
        };
    };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 1 }, new Date('2026-06-21T12:00:00Z'), false,
            { onProgress: async progress => {
                const first = phases.length === 0;
                phases.push({
                    phase: progress.analysisPhase,
                    pending: progress.enrichmentPending,
                    mode: progress.analysisMode
                });
                if (first && !sceneStarted) initialBeforeScene = true;
            } }
        );
        assert.ok(phases.length >= 2, `expected initial and refined progress, got ${phases.length}`);
        assert.equal(phases[0].phase, 'heuristic-initial');
        assert.equal(phases[0].pending, true);
        assert.equal(initialBeforeScene, true);
        assert.equal(phases.at(-1).phase, 'precision-final');
        assert.equal(phases.at(-1).pending, false);
        assert.equal(result.backgroundRefinementComplete, true);
        assert.equal(result.enrichmentPending, false);
        assert.equal(result.routes.fastest.analysisMode, 'scene');
    } finally {
        sandbox.fetch = originalFetch;
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
    }
});

test('long partial scene routes retain coverage and finish as a common hybrid tier', async () => {
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const coordinates = Array.from({ length: 800 }, (_, index) => [index * 0.00012, 0]);
    const rawRoute = {
        distance: 108600,
        duration: 6780,
        geometry: { coordinates },
        legs: [{ steps: [] }]
    };
    SceneShadow.fetchPrecomputedSceneForRoute = async sampledCoordinates => ({
        precisionReady: false,
        partial: true,
        origin: { lat: 0, lng: 0 },
        coverage: {
            buildings: true, terrain: true, tunnels: true, buildingGround: true,
            precomputedTiles: 41, requestedTiles: 44, missingTiles: 3,
            coveredSegments: Math.floor((sampledCoordinates.length - 1) * 0.89),
            segmentCount: sampledCoordinates.length - 1,
            segmentRatio: 0.89
        },
        segmentCoverage: Array.from({ length: sampledCoordinates.length - 1 }, (_, index) => ({
            buildings: index < (sampledCoordinates.length - 1) * 0.89,
            terrain: index < (sampledCoordinates.length - 1) * 0.89,
            tunnels: true,
            buildingGround: index < (sampledCoordinates.length - 1) * 0.89
        })),
        buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [],
        source: 'GitHub precomputed partial scene'
    });
    SceneShadow.fetchSceneForRoute = async () => { throw new Error('live fallback should not run'); };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0, lng: 0.096 }, new Date('2026-08-12T14:01:00Z'), false,
            { candidates: [rawRoute], preferredRouteRole: 'shade' }
        );
        assert.equal(result.analysisMode, 'hybrid-scene');
        for (const role of ['fastest', 'glareFree', 'shade']) {
            assert.equal(result.routes[role].analysisMode, 'hybrid-scene');
            assert.equal(result.routes[role].sceneCoverage.segmentRatio, 0.89);
        }
    } finally {
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
    }
});

test('mobile solar worker timeout scales with long-route scene workload', () => {
    const shortTimeout = ShadowRouter.calculateWorkerTimeoutMs([[0, 0], [0.001, 0]], null);
    const longTimeout = ShadowRouter.calculateWorkerTimeoutMs(
        Array.from({ length: 800 }, (_, index) => [index * 0.0001, 0]),
        { terrainSamples: Array.from({ length: 100000 }, () => null), buildings: Array.from({ length: 300 }, () => null) }
    );
    assert.equal(shortTimeout, 8016);
    assert.ok(longTimeout >= 19000 && longTimeout <= 30000, `unexpected long timeout ${longTimeout}`);
    assert.equal(ShadowRouter.calculateWorkerTimeoutMs([[0, 0], [1, 1]], null, 15), 15);
});

test('selected-role scene is fetched before fastest and emits a same-tier partial result', async () => {
    const originalSceneFetch = SceneShadow.fetchSceneForRoute;
    const originalPrecomputedFetch = SceneShadow.fetchPrecomputedSceneForRoute;
    const rawRoutes = [
        { distance: 1100, duration: 100, geometry: { coordinates: [[0, 0], [0.01, 0.0045]] }, legs: [{ steps: [] }] },
        { distance: 1200, duration: 112, geometry: { coordinates: [[0, 0], [0, 0.01]] }, legs: [{ steps: [] }] },
        { distance: 1250, duration: 118, geometry: { coordinates: [[0, 0], [0, -0.01]] }, legs: [{ steps: [] }] }
    ];
    const fetchedEndpoints = [];
    const phases = [];
    SceneShadow.fetchPrecomputedSceneForRoute = async () => null;
    SceneShadow.fetchSceneForRoute = async coordinates => {
        fetchedEndpoints.push(Array.from(coordinates.at(-1)));
        return {
            precisionReady: true,
            origin: { lat: 0, lng: 0 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: Array.from({ length: coordinates.length - 1 }, () => ({ buildings: true, terrain: true, tunnels: true })),
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [], source: 'mock scene'
        };
    };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 0, lng: 0 }, { lat: 0.0045, lng: 0.01 }, new Date('2024-06-21T07:00:00Z'), false,
            { candidates: rawRoutes, preferredRouteRole: 'shade', onProgress: async progress => phases.push(progress) }
        );
        assert.ok(fetchedEndpoints[0][0] === 0 && Math.abs(fetchedEndpoints[0][1]) === 0.01);
        assert.deepEqual(fetchedEndpoints[1], [0.01, 0.0045]);
        const partial = phases.find(progress => progress.analysisPhase === 'precision-partial');
        assert.ok(partial);
        assert.equal(partial.enrichmentPending, true);
        assert.ok(partial.refinedCandidateIds.length >= 2);
        assert.ok(['scene', 'mixed-by-role'].includes(partial.analysisMode));
        assert.equal(result.routes.fastest.analyzed.coordinates, rawRoutes[0].geometry.coordinates);
        assert.ok(result.routes.fastest.analyzed.precisionSampling.analysisCoordinateCount < 100);
    } finally {
        SceneShadow.fetchSceneForRoute = originalSceneFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputedFetch;
    }
});

test('precision progress can replace an active heuristic glare or shade route', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes("progress.analysisPhase === 'precision-final'"));
    assert.ok(appSource.includes('canSwitchActiveGuidance'));
    assert.ok(appSource.includes('navigationSessionRouteGeometry = selectedRouteObj.analyzed'));
    assert.ok(appSource.includes('Guidance updated to the precision'));
    assert.ok(appSource.includes('precisionRerouteCooldownUntil = Date.now() + PRECISION_REROUTE_COOLDOWN_MS'));
    assert.equal(appSource.includes('navigationSessionRouteGeometry = null;\n            precisionReroutePending = false;'), false);
});

test('app keeps scene refinement identity separate from ready OSRM guidance', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('let activeRouteRequestKey = null'));
    assert.ok(appSource.includes('let routeRefinementPending = false'));
    assert.ok(appSource.includes('const routeIdentityInFlight = activeRouteRequestKey || verifiedRouteRequestKey'));
    assert.equal(appSource.includes('(currentEnd && !isLiveNavActive && !pendingRouteRequestKey)'), false);
    assert.ok(appSource.includes('route.sceneCoverage || (route.analyzed && route.analyzed.sceneCoverage)'));
    assert.ok(appSource.includes('SCENE_REFINEMENT_INCOMPLETE'));
});

test('native and web location sources share the navigation pipeline and resume fix seam', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('function processNavigationPosition(position, source = \'web-watch\')'));
    assert.ok(appSource.includes("processNavigationPosition(pos, 'web-watch')"));
    assert.ok(appSource.includes('window.__solarlessProcessNavigationPosition'));
    assert.ok(appSource.includes('getLastNavigationLocation'));
    assert.ok(appSource.includes('gps-stale-ignored'));
    assert.ok(appSource.includes('gps-duplicate-ignored'));
});

test('navigation lifecycle survives brief interruptions without recalculating the active route', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const resumeStart = appSource.indexOf('async function resumeLiveNavigationAfterInterruption');
    const resumeEnd = appSource.indexOf('function setupAppResumeListener', resumeStart);
    const resumeSource = appSource.slice(resumeStart, resumeEnd);
    assert.ok(resumeSource.includes('setNavigationActive(true)'));
    assert.ok(resumeSource.includes('applyNativeLastLocationOnResume()'));
    assert.ok(resumeSource.includes('restartWebGpsWatchAfterInterruption(true)'));
    // Ordinary resume keeps the route. Only an explicit, same-destination native recovery is reanalysed.
    assert.ok(resumeSource.includes('if(recovery&&isLiveNavActive&&target===currentEnd)'));
    assert.ok(resumeSource.includes("reason:'native-recovery'"));
    assert.ok(appSource.includes("window.__solarlessProcessNavigationPosition(position, 'web-watch-resumed')"));
    assert.ok(appSource.includes('navigationResumePromise'));
});

test('navigation start-stop is serialized and destination changes use a safe live reroute', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('if (navigationTransitionPending) return'));
    assert.ok(appSource.includes('return await performLiveGpsNavigationToggle(options)'));
    assert.ok(appSource.includes("updateRoute(true, { reason: 'destination-change' })"));
    assert.ok(appSource.includes('liveDestinationBackup = previousLiveDestination'));
    assert.ok(appSource.includes('function restoreLiveDestinationBackup(backup)'));
    assert.ok(appSource.includes('currentEnd = backup.end'));
    assert.ok(appSource.includes('verifiedRouteRequestKey = backup.verifiedRouteRequestKey'));
    assert.ok(appSource.includes('function captureLiveDestinationBackup()'));
    assert.ok(appSource.includes('function applyDestinationSelection(coords, name, options = {})'));
    assert.ok(appSource.includes('applyDestinationSelection(fav.coords, fav.address || targetName)'));
    assert.ok(appSource.includes('applyDestinationSelection(item.coords, item.name)'));
    assert.ok(appSource.includes('showLiveDestinationReroutePending()'));
    assert.ok(appSource.includes('if (liveDestinationBackup) {'));
    assert.ok(appSource.includes('Old turn prompts are paused until the new road route is verified.'));
    assert.ok(appSource.includes('const requestStart = { ...currentStart'));
    assert.ok(appSource.includes('const requestEnd = { ...currentEnd'));
    assert.ok(appSource.includes('const progressRequestKey = requestKey'));
    assert.ok(appSource.includes('const completedRequestKey = requestKey'));
    assert.equal(appSource.includes('navigationSessionRouteId = selectedRouteObj.id || null'), false);
    assert.ok(appSource.includes('getRouteGeometryIdentity(enrichedSelection) === navigationSessionRouteId'));
    assert.ok(appSource.includes('LIVE_DESTINATION_ROUTE_TIMEOUT_MS = 15000'));
    assert.ok(appSource.includes('restoreLiveDestinationBackup(destinationBackup)'));
    assert.ok(appSource.includes('requestController.abort();'));
    assert.ok(appSource.includes('markRouteCalculationPending(false);'));
    assert.ok(appSource.includes('The new road route timed out'));
});

test('free drive starts without a destination and can transition into routed guidance', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    const i18n = fs.readFileSync(path.join(root, 'js/i18n.js'), 'utf8');
    assert.ok(html.includes('id="btn-start-free-drive"'));
    assert.equal(html.includes('id="btn-drawer-free-drive"'), false);
    assert.ok(appSource.includes('async function startFreeDriveMode(options = {})'));
    assert.ok(appSource.includes('toggleLiveGpsNavigation({ freeDrive: true, automatic: options.automatic === true })'));
    assert.ok(appSource.includes('const requestedFreeDrive = options.freeDrive === true'));
    assert.ok(appSource.includes('if (!requestedFreeDrive && !isCurrentRouteReady())'));
    assert.ok(appSource.includes('if (!requestedFreeDrive && !currentEnd)'));
    assert.ok(appSource.includes('navigationRouteNeedsReliableOrigin = !isFreeDriveMode'));
    assert.ok(appSource.includes('freeDrive: true'));
    assert.ok(appSource.includes('setFreeDriveUi(false);'));
    assert.ok(css.includes('body.free-drive-active .route-summary-floating .summary-stats-wrapper'));
    assert.ok(i18n.includes('freeDriveStart: "자유 주행 시작"'));
    assert.ok(i18n.includes('freeDriveStart: "Start free drive"'));
});

test('foreground driving detection can automatically enter free drive without prompting', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    for (const id of ['toggle-auto-route','toggle-auto-free-drive']) assert.ok(!html.includes('id="'+id+'"'));
    for (const key of ['solarless_auto_free_drive_enabled','solarless_auto_route']) assert.ok(!appSource.includes(key));
    assert.ok(appSource.includes('function startPassiveDrivingDetection()'));
    assert.ok(appSource.includes('evaluateAutoFreeDriveSample(autoFreeDriveMotionState'));
    assert.ok(appSource.includes('minimumSpeedKmh: 15'));
    assert.ok(appSource.includes('maximumAccuracyMeters: 50'));
    assert.ok(appSource.includes('minimumSamples: 3'));
    assert.ok(appSource.includes('minimumDistanceMeters: 25'));
    assert.ok(appSource.includes("startFreeDriveMode({ automatic: true })"));
    assert.ok(appSource.includes('Passive detection never opens a permission prompt or alert.'));
    assert.ok(appSource.includes('AUTO_FREE_DRIVE_EDITING_GRACE_MS = 8 * 1000'));
    assert.ok(appSource.includes('Date.now() - lastDestinationEditingAt < AUTO_FREE_DRIVE_EDITING_GRACE_MS'));
    assert.ok(appSource.includes("input.addEventListener('pointerdown', markRecentRouteEditing"));
    assert.ok(appSource.includes("#arrival-modal:not(.hidden)"));
    assert.ok(appSource.includes('AUTO_FREE_DRIVE_MANUAL_STOP_COOLDOWN_MS = 10 * 1000'));
    assert.ok(appSource.includes('updateVehicleMarkerPosition(lat, lng, passiveHeading, displaySpeedKmh, { snapToRoute: false })'));
    assert.ok(appSource.includes('if (!currentEnd && !isLiveNavActive) startFreeDriveMode();'));
    assert.ok(css.includes('.nav-btn.live.free-drive-entry'));
});

test('provisional route geometry is hidden until a reliable live GPS origin is rerouted', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('let verifiedRouteOriginProvisional = false'));
    assert.ok(appSource.includes('snapToRoute: !verifiedRouteOriginProvisional'));
    assert.ok(appSource.includes('if ((isLiveDrive || isLiveNavActive) && (verifiedRouteOriginProvisional || navigationRouteNeedsReliableOrigin)) return;'));
    assert.ok(appSource.includes('navigationRouteNeedsReliableOrigin = !isFreeDriveMode && (verifiedRouteOriginProvisional'));
    assert.ok(appSource.includes("updateRoute(true, { reason: 'gps-origin-refinement' })"));
});

test('high-speed vehicle rendering rebases moving targets and native GPS samples at navigation cadence', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const serviceSource = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/solaris/nav/LocationForegroundService.java'), 'utf8');
    assert.ok(appSource.includes('vehicleMarkerAnimationDurationMs(targetSnapSpeedKmh, targetGapMeters, observedVehicleSampleIntervalMs)'));
    assert.ok(appSource.includes('if (vehicleAnimFrameId !== null) stopVehicleMarkerAnimation();'));
    assert.ok(appSource.includes('const easedProgress = progress;'));
    assert.ok(appSource.includes('navigationCameraFrameIntervalMs(!isRasterMapFallbackActive, isBatterySaverActive)'));
    assert.ok(appSource.includes("map.panTo([currentSmoothLat, currentSmoothLng], { animate: false, noMoveStart: true })"));
    assert.ok(appSource.includes('sampleTimestampMs: timestamp'));
    assert.ok(appSource.includes("gps-secondary-provider-ignored"));
    assert.equal(appSource.includes('(now - vehicleAnimationStartedAt) / 400'), false);
    assert.equal(appSource.includes('currentHeading = currentSmoothHeading'), false);
    assert.ok(serviceSource.includes('registerProvider(LocationManager.GPS_PROVIDER, 250L, 1f);'));
});

test('interrupted voice prompts reset only after resume and active sessions are recoverable', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const ttsSource = fs.readFileSync(path.join(root, 'js/tts-voice.js'), 'utf8');
    const service = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/solaris/nav/LocationForegroundService.java'), 'utf8');
    assert.ok(ttsSource.includes('function handleInterruptionStart()'));
    assert.ok(ttsSource.includes('function handleInterruptionEnd()'));
    assert.ok(appSource.includes('TTSVoice.handleInterruptionStart()'));
    assert.ok(appSource.includes('TTSVoice.handleInterruptionEnd()'));
    // Phase reset and replay after interruption are exercised behaviorally in
    // navigation-guidance.test.js; the old single-bucket implementation is gone.
    assert.ok(appSource.includes('ACTIVE_NAVIGATION_SESSION_TTL_MS'));
    assert.ok(appSource.includes('offerActiveNavigationSessionRestore'));
    assert.ok(appSource.includes('clearActiveNavigationSession()'));
    assert.ok(service.includes('return START_STICKY'));
    assert.ok(service.includes('PendingIntent.getActivity'));
    assert.ok(service.includes('if (updatesRequested && providerRegistered) return'));
});

test('navigation freezes the direct route and permits replacement only through explicit reroute', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('route-frozen-for-navigation'));
    assert.ok(appSource.includes("progress.analysisPhase === 'precision-partial'"));
    assert.ok(appSource.includes('A partial precision callback is an enrichment'));
    assert.ok(appSource.includes('isLiveNavActive && precisionReadyForRole &&'));
    assert.ok(appSource.includes('A mid-drive request is an explicit reroute'));
    assert.ok(appSource.includes('liveRerouteCommitted = true;'));
});

test('debug diagnostics are debug-only, collapsed, and bounded', () => {
    const source = fs.readFileSync(path.join(root, 'js/debug-logger.js'), 'utf8');
    assert.ok(source.includes('MAX_PENDING = 50'));
    assert.ok(source.includes('debug-diagnostic-card collapsed'));
    assert.ok(source.includes('data-debug-action'));
    assert.ok(source.includes('MAX_ENTRIES'));
    assert.ok(source.includes('password') && source.includes('token'));
});

test('scene fallback UI exposes actionable failure reasons instead of one generic label', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    assert.ok(appSource.includes('SCENE_PACK_DOWNLOAD_TIMEOUT'));
    assert.ok(appSource.includes('scene tile download timeout'));
    assert.ok(appSource.includes('SCENE_WORKER_TIMEOUT'));
    assert.ok(appSource.includes('scene processing timeout'));
});

test('scene pack worker and regional merge hooks are present', () => {
    assert.ok(fs.existsSync(path.join(root, 'js/scene-pack-worker.js')));
    const worker = fs.readFileSync(path.join(root, 'js/scene-pack-worker.js'), 'utf8');
    const scene = fs.readFileSync(path.join(root, 'js/scene-shadow.js'), 'utf8');
    assert.ok(worker.includes('unzipSync'));
    assert.ok(worker.includes('requested.has(file.name)'));
    assert.ok(worker.includes('postMessage'));
    assert.ok(scene.includes('mergePrecomputedScenes'));
    assert.ok(scene.includes('streamPrecomputedTiles(manifest, tileKeys'));
    assert.equal(scene.includes('for (const tile of tileValues)'), false);
    assert.ok(scene.includes('buildTerrainGrid'));
    assert.ok(scene.includes('rayBuildingCandidateIndices'));
    assert.ok(scene.includes("indexedDB.open('solarless-scene-cache', 2)"));
    assert.ok(scene.includes('PRECOMPUTED_CACHE_MAX_BYTES'));
});

test('South Korea precomputed scene coverage is registered and packaged within release limits', () => {
    const scene = fs.readFileSync(path.join(root, 'js/scene-shadow.js'), 'utf8');
    const manifestPath = path.join(root, 'data/scene/kr/manifest.json');
    assert.ok(scene.includes("id: 'kr'"));
    assert.ok(scene.includes('data/scene/kr/manifest.json'));
    assert.ok(fs.existsSync(manifestPath));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.region, 'South Korea');
    assert.equal(manifest.schema, 3);
    assert.equal(manifest.dataVersion, 'hybrid-scene-v3');
    assert.equal(manifest.releaseTag, 'scene-kr-hybrid-v3-osm-20261213-multipolygon');
    assert.equal(manifest.osmExtractTimestamp, '2026-12-13T21:20:59Z');
    assert.equal(manifest.uncertaintyModel.terrain.confidenceLevel, null);
    assert.equal(manifest.stats.tileCount, 4719);
    assert.equal(manifest.stats.packCount, 161);
    assert.equal(manifest.stats.releaseAssetCount, 123);
    assert.equal(manifest.sourceMetadata.multipolygon.overlay.appliedRelations, 3952);
    assert.deepEqual(manifest.packaging.baselineReleaseTags, ['scene-kr-hybrid-v3-osm-20261213']);
    assert.ok(manifest.stats.releaseAssetCount <= 900);
    assert.ok(manifest.stats.maxPackBytes < 10 * 1024 * 1024);
    assert.deepEqual(manifest.grid, { latOrigin: 32, lngOrigin: 124, cosLat: 0.8090169943749475 });
});

test('HGT downloader supports east-longitude tiles used by South Korea', () => {
    const downloader = fs.readFileSync(path.join(root, 'tools/download-hgt-grid.ps1'), 'utf8');
    assert.ok(downloader.includes("[ValidateSet('W', 'E')]"));
    assert.ok(downloader.includes("[string]$LongitudeHemisphere = 'W'"));
    assert.ok(downloader.includes("$name = '{0}{1:D2}{2}{3:D3}'"));
    assert.ok(downloader.includes('$latitudeBand'));
});

test('release metadata never treats local PBF mtime as extract timestamp', () => {
    const source = fs.readFileSync(path.join(root, 'tools/build-scene-tiles.mjs'), 'utf8');
    assert.ok(source.includes('SCENE_OSM_EXTRACT_TIMESTAMP'));
    assert.ok(source.includes('localFileModifiedAt'));
    assert.ok(source.includes('extractTimestamp: verifiedExtractTimestamp'));
    assert.ok(source.includes('indexSize > 0'), 'a zero-byte node index must never be reused');
    assert.ok(source.includes('NODE_INDEX_METADATA_PATH'));
    assert.ok(source.includes('indexMetadata.pbfSha256 === sourceFingerprint.pbfSha256'));
    assert.ok(source.includes('SCENE_NODE_INDEX_PATH'), 'large builds must be able to separate random node reads from shard writes');
    assert.ok(source.includes('SCENE_RESUME_WRITE_TILES'), 'interrupted multi-hour tile emission must be resumable');
    assert.ok(source.includes('tile.source?.osmPbfSha256 === metadata.osm.pbfSha256'), 'resumed tiles must match the immutable OSM input');
    assert.ok(source.includes('JSON.parse(fs.readFileSync(file, \'utf8\'))'), 'resumed tiles must parse successfully before reuse');
    assert.ok(source.includes('SCENE_DELETE_NODE_INDEX_AFTER_COLLECT'));
    assert.ok(source.includes("relative.startsWith('..')"), 'temporary index deletion must be constrained to the work directory');
    assert.ok(source.indexOf('lookup.close();') < source.indexOf('removed completed temporary node index'), 'the index must be closed before cleanup');
});

test('PiP is map-only and hides every guidance banner', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
    const pipController = fs.readFileSync(path.join(root, 'js/pip-controller.js'), 'utf8');
    assert.ok(html.includes('id="pip-mini-icon"'));
    assert.match(css, /body\.pip-mode[\s\S]*\.app-header[\s\S]*display:\s*none\s*!important/);
    assert.match(css, /body\.pip-mode[\s\S]*\.map-container[\s\S]*position:\s*absolute/);
    assert.match(css, /body\.pip-mode \.pip-mini-hud\s*\{\s*display:\s*none\s*!important/);
    assert.ok(pipController.includes("classList.toggle('pip-mode'"));
    assert.ok(fs.readFileSync(path.join(root, 'js/app.js'), 'utf8').includes('prefersReducedMotion() || isPipMode'));
});

test('Android location service activation is permission/provider-aware and reported to JavaScript', () => {
    const plugin = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/solaris/nav/PipPlugin.java'), 'utf8');
    assert.ok(plugin.includes('boolean legacyGranted = activity != null && Build.VERSION.SDK_INT < Build.VERSION_CODES.M'));
    assert.ok(plugin.includes('private static boolean startLocationService(Activity activity)'));
    assert.ok(plugin.includes('hasEnabledLocationProvider(activity)'));
    assert.ok(plugin.includes('result.put("locationServiceStarted", locationServiceStarted)'));
    assert.ok(plugin.includes('navigationActive = locationServiceStarted;'));
});

function createForecastProfile(date, values = {}) {
    const center = new Date(date).getTime();
    const times = [center - 3600000, center, center + 3600000];
    const repeat = (value, fallback) => [0, 1, 2].map(() => Number(value ?? fallback));
    return {
        available: true,
        weatherMode: 'forecast',
        weatherSource: 'mock-open-meteo',
        weatherRetrievedAt: center - 60000,
        weatherResolutionMinutes: 15,
        coverage: 1,
        maxNearestSampleMeters: 20000,
        locations: [{
            lat: 42.35, lng: -71.10, requestedLat: 42.35, requestedLng: -71.10,
            radiation: {
                times,
                dni: repeat(values.dni, 800),
                direct: repeat(values.direct, 650),
                diffuse: repeat(values.diffuse, 100),
                shortwave: repeat(values.shortwave, 750)
            },
            cloud: {
                times,
                total: repeat(values.cloud, 10), low: repeat(values.cloudLow, 5),
                mid: repeat(values.cloudMid, 5), high: repeat(values.cloudHigh, 0)
            }
        }]
    };
}

test('weather DNI changes direct-sun time and energy without changing route geometry', () => {
    const at = new Date('2026-06-21T16:00:00Z');
    const coordinates = [[-71.10, 42.35], [-71.09, 42.35]];
    const clear = ShadowRouter.analyzeRouteSegments(coordinates, at, 600, null, null,
        createForecastProfile(at, { dni: 800, direct: 650, diffuse: 100, shortwave: 750 }));
    const cloudy = ShadowRouter.analyzeRouteSegments(coordinates, at, 600, null, null,
        createForecastProfile(at, { dni: 40, direct: 25, diffuse: 180, shortwave: 205, cloud: 100 }));
    assert.equal(clear.weatherMode, 'forecast');
    assert.equal(clear.analysisTier, 'weather-heuristic');
    assert.equal(clear.sunlitTimeSeconds, 600);
    assert.equal(cloudy.sunlitTimeSeconds, 0);
    assert.ok(cloudy.directSolarEnergyWhM2 < clear.directSolarEnergyWhM2);
    assert.deepEqual(Array.from(cloudy.coordinates), Array.from(clear.coordinates));
});

test('confirmed building shade removes direct weather exposure but retains diffuse sky energy', () => {
    const at = new Date('2026-06-21T16:00:00Z');
    const originalOcclusion = SceneShadow.getSegmentOcclusion;
    SceneShadow.getSegmentOcclusion = () => ({
        shadeState: 'confirmed-shade', occlusionRatio: 1, source: 'building'
    });
    try {
        const scene = { precisionReady: true, source: 'test-building', coverage: { buildings: true, terrain: true, tunnels: true } };
        const result = ShadowRouter.analyzeRouteSegments(
            [[-71.10, 42.35], [-71.09, 42.35]], at, 600, null, scene,
            createForecastProfile(at, { dni: 850, direct: 700, diffuse: 160, shortwave: 860 })
        );
        assert.equal(result.analysisTier, 'weather-scene');
        assert.equal(result.sunlitTimeSeconds, 0);
        assert.equal(result.directSolarEnergyWhM2, 0);
        assert.ok(result.diffuseSkyEnergyWhM2 > 0);
    } finally {
        SceneShadow.getSegmentOcclusion = originalOcclusion;
    }
});

test('weather route analysis stays identical between worker and main thread', () => {
    const at = new Date('2026-06-21T16:00:00Z');
    const coordinates = [[-71.10, 42.35], [-71.095, 42.35], [-71.09, 42.35]];
    const profile = createForecastProfile(at, { dni: 620, direct: 480, diffuse: 130, shortwave: 610 });
    const main = ShadowRouter.analyzeRouteSegments(coordinates, at, 600, null, null, profile);
    const worker = runSolarWorkerMessage({
        id: 91,
        coordinates,
        startTimestamp: at.getTime(),
        durationSec: 600,
        timeLookup: [0, 300, 600],
        scene: null,
        weatherProfile: profile
    });
    assert.equal(worker.weatherMode, 'forecast');
    assert.equal(worker.analysisTier, main.analysisTier);
    assert.ok(Math.abs(worker.directSolarEnergyWhM2 - main.directSolarEnergyWhM2) < 1e-9);
    assert.equal(worker.sunlitTimeSeconds, main.sunlitTimeSeconds);
    assert.ok(Math.abs(worker.avgGlareRisk - main.avgGlareRisk) < 1e-12);
});

test('all unique short-route candidates are precision candidates even when one is heuristically weak', () => {
    const route = (id, duration, distance, glare, energy) => ({
        id, candidateIndex: duration, durationSec: duration, baseDurationSec: duration,
        distanceMeters: distance,
        analyzed: {
            avgGlareRisk: glare, directSolarEnergyWhM2: energy, totalDirectSolarExposureUnits: energy,
            sunlitTimeSeconds: duration, avgShadeCoverage: 0.1, analysisMode: 'heuristic'
        }
    });
    const routes = [
        route('fast', 600, 9000, 0.1, 40),
        route('glare', 630, 9500, 0.02, 38),
        route('weak-before-scene', 660, 10000, 0.5, 60)
    ];
    const selected = ShadowRouter.selectPrecisionCandidates(routes, 5, 'shade');
    assert.deepEqual(new Set(Array.from(selected.precisionCandidates, item => item.id)),
        new Set(['fast', 'glare', 'weak-before-scene']));
});

test('partial scene failure uses one forecast-heuristic tier for every final role', async () => {
    const at = new Date('2026-06-21T16:00:00Z');
    const originalWeatherFetch = sandbox.WeatherRadiation.fetchForecastForRoutes;
    const originalPrecomputed = SceneShadow.fetchPrecomputedSceneForRoute;
    let sceneCalls = 0;
    sandbox.WeatherRadiation.fetchForecastForRoutes = async () => createForecastProfile(at, {
        dni: 700, direct: 550, diffuse: 120, shortwave: 670
    });
    SceneShadow.fetchPrecomputedSceneForRoute = async coordinates => {
        sceneCalls++;
        if (sceneCalls > 1) throw new Error('mock missing scene tile');
        return {
            precisionReady: true,
            origin: { lat: 42.35, lng: -71.10 },
            coverage: { buildings: true, terrain: true, tunnels: true },
            segmentCoverage: Array.from({ length: Math.max(1, coordinates.length - 1) }, () => ({
                buildings: true, terrain: true, tunnels: true, buildingGround: true
            })),
            buildings: [], tunnels: [], terrainSamples: [], terrainProfiles: [], source: 'mock-scene'
        };
    };
    const routes = [
        { distance: 9000, duration: 600, geometry: { coordinates: [[-71.10, 42.35], [-71.00, 42.35]] }, legs: [{ steps: [] }] },
        { distance: 9500, duration: 630, geometry: { coordinates: [[-71.10, 42.35], [-71.05, 42.38], [-71.00, 42.35]] }, legs: [{ steps: [] }] },
        { distance: 10000, duration: 660, geometry: { coordinates: [[-71.10, 42.35], [-71.05, 42.32], [-71.00, 42.35]] }, legs: [{ steps: [] }] }
    ];
    try {
        const result = await suppressExpectedWarnings(() => ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 42.35, lng: -71.10 }, { lat: 42.35, lng: -71.00 }, at, false,
            { candidates: routes, disableLiveSceneFallback: true }
        ));
        assert.ok(sceneCalls > 1);
        assert.equal(result.weatherMode, 'forecast');
        [result.routes.fastest, result.routes.glareFree, result.routes.shade].forEach(selected => {
            assert.equal(selected.analysisMode, 'heuristic');
            assert.equal(selected.analysisTier, 'weather-heuristic');
            assert.equal(selected.weatherMode, 'forecast');
        });
        assert.ok(result.routes.all.some(candidate => candidate.sceneAnalysis), 'successful scene remains diagnostic');
    } finally {
        sandbox.WeatherRadiation.fetchForecastForRoutes = originalWeatherFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputed;
    }
});

test('a covered reroute uses the cached forecast before the first progress callback even if refresh fails',async()=>{
    const at=new Date('2026-06-21T16:00:00Z');
    const W=sandbox.WeatherRadiation,original=W.fetchForecastForRoutes,cached=W.cachedForRoutes;
    const scene=SceneShadow.fetchPrecomputedSceneForRoute;
    const profile=createForecastProfile(at,{dni:0,direct:0,cloud:100});
    const raw={distance:1000,duration:100,geometry:{coordinates:[[-71.10,42.35],[-71.09,42.35]]},legs:[{steps:[]}]};
    let first,requests=0;
    try{
        W.cachedForRoutes=()=>profile;
        W.fetchForecastForRoutes=async()=>{requests++;throw Error('unavailable');};
        SceneShadow.fetchPrecomputedSceneForRoute=async()=>null;
        const data=await ShadowRouter.fetchAndAnalyzeRoutes({lat:42.35,lng:-71.10},{lat:42.35,lng:-71.09},at,false,{
            candidates:[raw],disableLiveSceneFallback:true,onProgress:p=>{
                if(!first){first=p.routes.fastest.analyzed;assert.equal(requests,0);}
            }
        });
        assert.equal(first.weatherMode,'forecast');
        assert.equal(first.segments[0].irradiance.dni,0);
        assert.equal(data.routes.fastest.analyzed.weatherMode,'forecast');
        assert.equal(requests,1);
    }finally{
        W.fetchForecastForRoutes=original;W.cachedForRoutes=cached;SceneShadow.fetchPrecomputedSceneForRoute=scene;
    }
});

test('weather outage never prevents a valid OSRM candidate from returning with Bird fallback', async () => {
    const at = new Date('2026-06-21T16:00:00Z');
    const originalWeatherFetch = sandbox.WeatherRadiation.fetchForecastForRoutes;
    const originalPrecomputed = SceneShadow.fetchPrecomputedSceneForRoute;
    sandbox.WeatherRadiation.fetchForecastForRoutes = async () => { throw new Error('mock weather outage'); };
    SceneShadow.fetchPrecomputedSceneForRoute = async () => null;
    const raw = {
        distance: 1000, duration: 100,
        geometry: { coordinates: [[-71.10, 42.35], [-71.09, 42.35]] },
        legs: [{ steps: [] }]
    };
    try {
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(
            { lat: 42.35, lng: -71.10 }, { lat: 42.35, lng: -71.09 }, at, false,
            { candidates: [raw], disableLiveSceneFallback: true }
        );
        assert.ok(result.routes.fastest);
        assert.equal(result.weatherMode, 'clear-sky-fallback');
        assert.equal(result.weatherFallbackReason, 'WEATHER_DATA_UNAVAILABLE');
        assert.equal(result.routes.fastest.analyzed.weatherMode, 'clear-sky-fallback');
    } finally {
        sandbox.WeatherRadiation.fetchForecastForRoutes = originalWeatherFetch;
        SceneShadow.fetchPrecomputedSceneForRoute = originalPrecomputed;
    }
});

test('identical purpose routes explain the fastest fallback and explored-candidate limits', () => {
    const appSource = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const presentation=require('../js/route-presentation');
    const data={routes:{fastest:{id:'fast'},all:[]}};
    assert.match(presentation.shadeFallbackText(data,'ko'),/최단시간 경로와 동일.*우회 한도/);
    assert.match(presentation.shadeFallbackText(data,'en'),/Same as fastest.*detour limit/);
    assert.ok(appSource.includes('RoutePresentation.fallbackText(ShadowRouter.glareAlternativeReason'));
    assert.ok(appSource.includes('RoutePresentation.shadeFallbackText(routeData'));
    assert.ok(appSource.includes('glr.id === fst.id'));
    assert.ok(appSource.includes('shd.id === fst.id'));
});

test('connected solar via candidates retain the two-request quota and reject distant snaps',async()=>{
    const saved={fetch:sandbox.fetch,explore:sandbox.SolarExploration,roads:sandbox.RoadGraph,scene:sandbox.SceneShadow};const urls=[];
    sandbox.SolarExploration={select:()=>[{lat:0.001,lng:0.003,connectedRoad:true},{lat:0.001,lng:0.007,connectedRoad:true}]};sandbox.SceneShadow=null;
    sandbox.fetch=async url=>{urls.push(String(url));return {ok:true,json:async()=>({routes:[{distance:1000,duration:100,geometry:{coordinates:[[0,0],[.01,0]]},legs:[{steps:[]}]}],waypoints:[{distance:0},{distance:100},{distance:0}]})};};
    try{const result=await ShadowRouter.fetchAndAnalyzeRoutes({lat:0,lng:0},{lat:0,lng:.01},new Date(0),false,{viaRequestBudget:2,preferredRouteRole:'glareFree',disableWeatherRefinement:true});
        assert.equal(urls.length,3);assert.ok(urls[1].includes('0.003000,0.001000'));assert.equal(result.routes.all.length,1);
    }finally{sandbox.fetch=saved.fetch;sandbox.SolarExploration=saved.explore;sandbox.RoadGraph=saved.roads;sandbox.SceneShadow=saved.scene;}
});

test('city cues for free driving require the matched street and suppress behind and duplicate points', async () => {
    const oldFetch=sandbox.fetch,oldH=sandbox.SpeedHumps,oldC=sandbox.RoadControls;
    sandbox.SpeedHumps={cityCount:1,fromTags:require('../js/speed-humps').fromTags};
    sandbox.RoadControls={match(line,steps){
        assert.equal(steps[0].name,'Main Street');
        return [42.3602,42.3598,42.3607].map(lat=>({kind:'bump',source:'Boston',type:'hump',lon:-71.08,lat,bearing:0}));
    }};
    sandbox.fetch=async()=>({ok:true,json:async()=>({elements:[
        {type:'way',id:1,nodes:[11,12],tags:{highway:'residential',name:'Main Street'},
         geometry:[{lat:42.361,lon:-71.08},{lat:42.359,lon:-71.08}]},
        {type:'node',id:11,lat:42.36021,lon:-71.08,tags:{traffic_calming:'hump'}}
    ]})});
    try{
        const query=heading=>Geocoder.fetchCurrentRoadSpeedLimitAndRules(42.36,-71.08,{countryCode:'us',roadContext:{heading}});
        assert.deepEqual(Array.from((await query(0)).controls,h=>h.lat),[42.36021,42.3607]);
        assert.equal((await query(null)).controls.length,0);
    }finally{sandbox.fetch=oldFetch;sandbox.SpeedHumps=oldH;sandbox.RoadControls=oldC;}
});

test('adjacent named OSM segments must agree on the explicit speed, units and directions',async()=>{
    const original=sandbox.fetch;
    const shared={highway:'residential',name:'Test Ave',maxspeed:'25 mph'};
    const a={type:'way',id:1,nodes:[1,2],tags:shared,geometry:[{lat:42,lon:-71.001},{lat:42,lon:-71}]};
    const b={type:'way',id:2,nodes:[2,3],tags:{...shared},geometry:[{lat:42,lon:-71},{lat:42,lon:-70.999}]};
    sandbox.fetch=async()=>({ok:true,json:async()=>({elements:[a,b]})});
    const run=()=>Geocoder.fetchCurrentRoadSpeedLimitAndRules(42,-71,{countryCode:'US',roadContext:{heading:90}});
    try{
        const result=await run();
        assert.equal(result.speedLimitKmh,25*1.609344);
        assert.equal(result.roadName,'');
        for(const changed of [{maxspeed:'30 mph'},{name:'Other'},{maxspeed:null},{'maxspeed:conditional':'15 @ (Mo-Fr)'},{bridge:'yes'},{'maxspeed:lanes':'25|30'}]){
            b.tags={...shared,...changed};
            assert.equal((await run()).speedLimitKmh,null);
        }
        b.tags={...shared};b.nodes=[4,5];
        assert.equal((await run()).speedLimitKmh,null);
    }finally{sandbox.fetch=original;}
});
test('local speed uses OSM tags only, refuses uncertain fixes, conflicting packs or the wrong street',()=>{
    const G=require('../js/road-network');
    const pack=tags=>G.build({version:1,savedAt:Date.now(),elements:[
        {id:1,type:'node',lat:42,lon:-71.001},{id:2,type:'node',lat:42,lon:-70.999},
        {id:3,type:'way',nodes:[1,2],tags:{highway:'residential',name:'Market Street',...tags}}
    ]});
    const g=pack({'maxspeed:forward':'25 mph','maxspeed:backward':'30 mph'});
    const limit=(ctx={},graphs=[g])=>Geocoder.localRoadLimit(42,-71,{name:'Market Street',heading:90,accuracy:5,...ctx},graphs,'US');
    assert.equal(limit(),25*1.609344);
    assert.equal(limit({heading:270}),30*1.609344);
    for(const ctx of [{accuracy:80},{heading:null},{name:'Other'},{heading:0}])assert.equal(limit(ctx),null);
    for(const tags of [{},{maxspeed:'variable'},{maxspeed:'25 mph','maxspeed:variable':'yes'}])
        assert.equal(limit({},[pack(tags)]),null);
    assert.equal(limit({},[g,pack({maxspeed:'40 mph'})]),null);
    assert.throws(()=>pack({maxspeed:'30 mph','maxspeed:conditional':'20 mph @ (wet)'}),/ROAD_PACK_EMPTY/);
});

test('re-match the tagged way on a reversal, expire the inner radius and clear on losing the road',async()=>{
    const original=sandbox.fetch;
    sandbox.fetch=async()=>({ok:true,json:async()=>({elements:[{id:1,type:'way',
        tags:{highway:'residential','maxspeed:forward':'25 mph','maxspeed:backward':'20 mph'},
        geometry:[{lat:42,lon:-71.001},{lat:42,lon:-70.999}]}]})});
    const point=(lng,heading)=>Geocoder.localRoadLimit(42,lng,{heading,accuracy:5},[],'US');
    try{
        await Geocoder.fetchCurrentRoadSpeedLimitAndRules(42,-71,{countryCode:'US',roadContext:{heading:90},rememberRules:true});
        assert.equal(point(-71,90),25*1.609344);
        assert.equal(point(-71.0001,270),20*1.609344);
        assert.equal(point(-71.0004,90),null);
        Geocoder.clearNearbyRules();
        assert.equal(point(-71,90),null);
    }finally{sandbox.fetch=original;}
});
