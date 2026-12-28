const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const S=require('../js/sun-paths'),D=require('../js/device-routing'),G=require('../js/road-network');
const text=name=>fs.readFileSync('js/'+name+'.js','utf8');
const read=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('tests/fixtures/'+name+'.json.gz')));
const ctx={};vm.runInNewContext(text('nrel-spa'),ctx);globalThis.NrelSpaCore=ctx.NrelSpaCore;
const building={heightSource:'osm-height',height:12,id:'roof',
    polygon:[[.0001,-.0001],[.0001,.0001],[.00015,.0001],[.00015,-.0001],[.0001,-.0001]]};
const bounds=[-.01,-.01,.01,.01];
const at=[0,0],north={azimuth:0,altitude:10};

test('bounded priors distinguish shade by direction, roof clearance, canopy season and relief',()=>{
    const pack=S.createAtlas();
    pack.building(building);pack.building(building);
    pack.building({...building,id:'guess',heightSource:'missing-height-default'});
    pack.building({...building,id:'broken',polygon:[...building.polygon,null]});
    const scene=pack.finish(),probe=S.sceneProbe(scene,bounds,1);
    assert.equal(probe.roofs,1);
    assert.equal(probe.shade(at,north),.85);
    assert.equal(probe.shade(at,{...north,azimuth:180}),0);
    assert.equal(probe.shade(at,{...north,altitude:65}),0);
    const raised=S.sceneProbe({buildings:[{...building,minHeight:8}]},bounds,1);
    assert.equal(raised.shade(at,north),0);
    const forest={trees:[{lat:42.0001,lng:0,height:6,radius:4}]},area=[41.99,-.01,42.01,.01];
    assert(S.sceneProbe(forest,area,6).shade([0,42],north)>S.sceneProbe(forest,area,0).shade([0,42],north));
    assert.equal(S.sceneProbe({terrain:[[0,0,10],[.00144,0,70],[.00288,0,110]]},bounds,6).shade(at,north),.45);
    assert.equal(S.sceneProbe(scene.subarray(0,5),bounds,1),null);
    assert.equal(S.sceneProbe(new Int32Array(49153),bounds,1),null);
    assert.equal(S.sceneProbe(scene,[40,-75,41,-74],1),null);
});

test('DC solar search preserves the certified frontier, checks the same detour limit and respects stale or overcast weather',()=>{
    const pack=S.createAtlas();
    for(const roof of read('dc-scene-20261214').buildings)pack.building(roof);
    const solarScene=pack.finish();
    assert(solarScene.byteLength<192*1024);
    const graph=G.build({version:1,bounds:[38.89,-77.0516,38.9057,-77.0123],savedAt:Date.now(),
        elements:read('dc-20261216.osm').elements},Date.now(),{device:true});
    const dateMs=Date.UTC(2026,1,16,13,30);
    const run=opts=>D.plan(graph,[-77.04088675,38.8922064],[-77.033574,38.9002509],
        {heading:304.87779428027915,dateMs,mode:'shade',...opts});
    const old=run({}),next=run({solarScene});
    assert.deepEqual(next.routes.slice(0,old.routes.length),old.routes);
    assert.equal(next.solarSearch.additional,next.routes.length-old.routes.length);
    assert(next.solarSearch.additional>0&&next.routes.length<=5);
    const base=old.routes[0].duration;
    const cap=require('../js/detour-policy').limit('auto',base);
    for(const r of next.routes)assert(r.duration>=base&&r.duration<=base+cap);
    assert.equal(run({solarScene,maxExtraSec:0}).routes.length,1);
    assert.equal(run({solarScene,solarDeadline:Date.now()-1}).routes.length,1);
    assert.equal(run({solarScene,dateMs:Date.UTC(2026,1,16,5)}).routes.length,1);
    const solarWeather={dateMs,dni:30,maxDni:45,coverSec:1800};
    const cloudy=run({solarScene,solarWeather});
    assert.deepEqual(cloudy.routes,old.routes);
    assert.equal(cloudy.solarSearch.prior,'overcast');
    for(const bad of [{volatile:true},{dateMs:dateMs-1},{coverSec:5}]){
        const plan=run({solarScene,solarWeather:{...solarWeather,...bad}});
        assert.equal(plan.solarSearch.forecast,'clear-sky');
        assert.deepEqual(plan.routes,next.routes);
    }
    assert.deepEqual(run({solarScene:new Int32Array([5,100])}).routes,old.routes);
    assert.deepEqual(run({solarScene,rasterShade(){throw Error('tile unavailable');}}).routes,old.routes);
});

test('opening a precision tile saves only compact priors without another request, and memory clearing works',async()=>{
    const fflate=require('fflate');
    const files={},tiles={};
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++){
        const file=x+'_'+y+'.json';
        files[file]=fflate.strToU8(JSON.stringify({buildings:[building],terrain:[],tunnels:[]}));
        tiles[x+':'+y]={file,pack:'p'};
    }
    const buffer=fflate.zipSync(files),manifest={schema:2,releaseTag:'test',baseUrl:'https://example.test',
        tileSizeM:5000,tilePaddingMeters:100,grid:{latOrigin:0,lngOrigin:0,cosLat:1},tiles,
        packs:{p:{path:'p.zip',bytes:buffer.byteLength}}};
    let fetches=0;
    const world={SunPaths:S,fflate,setTimeout,clearTimeout,AbortController,TextDecoder,Int32Array,
        StorageBudget:{protected:()=>true},document:{visibilityState:'visible'},
        fetch:async()=>{fetches++;return {ok:true,status:200,json:async()=>manifest,arrayBuffer:async()=>buffer.buffer};}};
    vm.runInNewContext(text('scene-shadow'),world);
    const scene=world.SceneShadow;
    const config={precomputedManifestUrl:'https://example.test/manifest.json',durationSec:100,
        dateObj:new Date('2026-02-01T09:00:00Z')};
    await scene.fetchPrecomputedSceneForRoute([[0,0],[.001,0]],config);
    const data=scene.cachedSearchScene();
    assert.equal(S.sceneProbe(data,bounds,1)?.roofs,1);
    scene.warmSearchScene();
    assert.equal(fetches,2);
    scene.clearPrecomputedMemoryCache();
    assert.equal(scene.cachedSearchScene(),null);
});

test('adding a fourth or fifth local path keeps the original three eligible for the precision scene pass',()=>{
    let constraint='';
    const world={document:{body:{classList:{contains:k=>k===constraint}}}};
    world.window=world;
    vm.runInNewContext(text('shadow-router'),world);
    // Unknown daylight is identical for each preliminary route. A roof can
    // still turn any one of them into the best option after ray casting.
    const choices=Array.from({length:5},(_,i)=>({
        id:'route-'+i,candidateIndex:i,durationSec:100+i,distanceMeters:1100+i,
        raw:{device:true,geometry:{coordinates:[[0,0],[.01,0]]}},
        analyzed:{avgGlareRisk:.2,totalUvExposureUnits:1,avgShadeCoverage:0}
    }));
    const refine=(routes,cap=30,mode='shade')=>Array.from(
        world.ShadowRouter.selectPrecisionCandidates(routes,5,mode,cap).precisionCandidates,r=>r.id);
    for(const mode of ['shade','glareFree'])for(const n of [3,4,5]){
        const routes=choices.slice(0,n);
        assert.deepEqual(refine(routes,30,mode),routes.map(r=>r.id));
    }
    assert.deepEqual(refine(choices,2),choices.slice(0,3).map(r=>r.id));
    for(const change of [{distanceMeters:16001},{raw:{device:false}},
        {raw:{device:true,geometry:{coordinates:new Array(4001)}}}]){
        assert.deepEqual(refine([...choices.slice(0,4),{...choices[4],...change}]),['route-0']);
    }
    for(const save of ['thermal-reduced','battery-saver-active']){
        constraint=save;
        assert.deepEqual(refine(choices),['route-0']);
    }
});

test('device client supplies warmed priors and in-memory weather only on eligible foreground departures',async()=>{
    const calls=[],builder=S.createAtlas();
    builder.building(building);
    let style='',volatile=false,fetches=0;
    class Worker{
        postMessage(data){calls.push(data);queueMicrotask(()=>this.onmessage?.({data:{id:data.id,plan:null}}));}
        terminate(){}
    }
    const window={RoadGraph:G,document:{visibilityState:'visible',body:{classList:{contains:k=>k===style}}},
        SceneShadow:{cachedSearchScene:()=>builder.finish()},DriverProfile:{get:()=>({eye:1.85})},
        WeatherRadiation:{cachedForRoutes:()=>({}),interpolateAt:()=>({dni:450,volatile,distanceToSampleMeters:150})}};
    const elements=[{type:'node',id:1,lon:0,lat:0},{type:'node',id:2,lon:.001,lat:0},
        {type:'way',id:3,nodes:[1,2],tags:{highway:'residential'}}];
    vm.runInNewContext(text('road-pack'),{window,Worker,setTimeout:()=>0,clearTimeout,AbortSignal,URLSearchParams,TextDecoder,TextEncoder,
        fetch:async()=>{fetches++;return new Response(JSON.stringify({elements}));}});
    const api=window.RoadPack;
    await api.corridor(at,true);
    const run=async opts=>{
        await api.devicePlan({lng:0,lat:0},{lng:.001,lat:0},{mode:'shade',dateMs:Date.now(),...opts});
        return calls.at(-1).options;
    };
    const first=await run();
    assert.equal(first.streetSearch,true);
    assert.equal(first.streetExpansion,true);
    assert.equal((await run({streetExpansion:false})).streetExpansion,false);
    for(const options of [{timeoutMs:280},{recovery:true},{observation:true}]){
        assert.equal((await run(options)).streetSearch,false);
    }
    assert(first.solarScene);assert.equal(first.eye,1.85);assert.equal(first.solarWeather.dni,450);
    assert.equal((await run({disableWeatherRefinement:true})).solarWeather,undefined);
    volatile=true;assert.equal((await run()).solarWeather,undefined);
    assert.equal((await run({timeoutMs:280})).solarScene,undefined);
    assert.equal((await run({mode:'fastest'})).solarScene,undefined);
    for(style of ['thermal-reduced','battery-saver-active','pip-mode']){
        const reduced=await run();
        assert.equal(reduced.solarScene,undefined);
        assert.equal(reduced.streetSearch,false);
    }
    assert.equal(fetches,1);
});
