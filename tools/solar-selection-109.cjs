// Paired application-pipeline replay. The public DC fixture supplies the road
// network and height-tagged roofs. Ground is flat and sky clear by design.
// No traffic service, personal history, terrain survey or remote call.
// Reproduce from the repo root with app-v1.3.108 fetched:
// node --max-old-space-size=320 tools/solar-selection-109.cjs 2000 6
// 1 = serial replay. Threads split ODs before analysis, no search deadlines.
// Direct and strong are modelled seconds on chosen routes. Each threshold
// compares a selection to its own fastest route. Win/tie/loss is paired 108
// versus the working tree, using a 1-second dead band on the same metric.
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const assert=require('node:assert/strict'),fixture=require('./device-conditions.cjs');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const root=path.resolve(__dirname,'..'),tag='app-v1.3.108',sites=fixture.sites();
const bounds=[38.89,-77.0516,38.9057,-77.0123];
const pack={version:1,bounds,savedAt:Date.now(),elements:fixture.roadElements()};
const hash=r=>crypto.createHash('sha256').update(JSON.stringify(r.geometry.coordinates)).digest('hex').slice(0,16);
const point=([lng,lat])=>({lng,lat});
process.env.TZ='America/New_York';
function model(before){
    const world={console,Math,Date,Map,Set,AbortController,Int32Array,setTimeout,clearTimeout,
        fetch(){throw Error('Network disabled');}};
    world.window=world.self=world;
    vm.createContext(world);
    for(const name of ['road-network','detour-policy','sun-paths','nrel-spa','solar-physics','suncalc','device-routing',
        'weather-radiation','road-timing','eta-progress','scene-shadow','glare-motion','glare-context','shade-exposure',
        'journey-upgrades','route-comparison','shadow-router']){
        const file='js/'+name+'.js';
        const src=before?require('node:child_process').execFileSync('git',['show',tag+':'+file],
            {cwd:root,windowsHide:true,encoding:'utf8'}):fs.readFileSync(path.join(root,file),'utf8');
        vm.runInContext(src,world,{filename:file});
    }
    const {RoadGraph:G,DeviceRouting:D,ShadowRouter:H,SceneShadow:scene,JourneyUpgrades:J,
        DetourPolicy:P,EtaProgress:E,SunPaths:S}=world;
    const g=G.build(pack,Date.now(),{device:true}),origin={lat:38.9,lng:-77.03};
    const buildings=sites.map(b=>({...b,ground:0,groundVerticalErrorM:2,
        polygon:b.polygon.map(([lat,lng])=>scene.projectPoint(lat,lng,origin))}));
    const buildingGrid=scene.buildBuildingGrid(buildings);
    scene.fetchPrecomputedSceneForRoute=async()=>({origin,buildings,buildingGrid,precisionReady:true,
        source:'DC height fixture on level ground',tunnels:[],terrainProfiles:[],terrainSamples:[],
        coverage:{buildings:true,terrain:false,tunnels:false,buildingGround:true}});
    const builder=S.createAtlas?.();
    if(builder)for(const b of sites)builder.building(b);
    const solarScene=builder?.finish();
    const quote=r=>{
        const signalSec=E.departureReserve(r),seconds=Math.round(r.durationSec+signalSec);
        return {signalSec,seconds,scenario:E.scenario(r,seconds),personal:false,low:seconds,high:seconds};
    };
    const metrics=r=>({id:hash(r.raw),eta:r.passage.durationSec,direct:H.routeSunlitTimeSeconds(r),
        strong:H.glareMetrics(r.analyzed).strongSeconds,scene:r.analysisMode,tradeoff:r.tradeoff});
    const allowed=t=>P.limit('auto',t);
    return async(q,when,mode)=>{
        const plan=D.plan(g,q.a,q.b,{heading:q.heading,dateMs:when,mode,detour:'auto',solarScene});
        if(!plan)return null;
        const raw=plan.routes.map(hash);
        world.RoadPack={devicePlan:async()=>plan};
        const result=await H.fetchAndAnalyzeRoutes(point(q.a),{...point(q.b),source:'user-pin'},new Date(when),false,{
            startHeading:q.heading,preferredRouteRole:mode,passageQuote:quote,detourLimit:allowed,deviceDetour:'auto',
            disableWeatherRefinement:true,disableLiveSceneFallback:true,adaptiveLight:false,viaRequestBudget:0,onProgress:()=>{}
        });
        assert.equal(result.search.source,'device');
        const routes=J.apply(result,allowed(result.routes.fastest.passage.durationSec)/60).routes;
        const fastest=metrics(routes.fastest),selected=metrics(routes[mode]);
        assert(raw.includes(selected.id));
        assert.equal(selected.scene,'scene');
        assert(selected.eta<=fastest.eta+allowed(fastest.eta)+.001);
        return {raw,fastest,selected,compared:routes.all.filter(r=>result.comparisonIds.includes(r.id)).map(metrics),
            excluded:result.exclusions.map(item=>[hash(item.raw),item.reason])};
    };
}
function summarize(rows,mode){
    const key=mode==='shade'?'direct':'strong',min=mode==='shade'?30:10;
    const sum=fn=>rows.reduce((s,r)=>s+fn(r),0);
    const count=fn=>rows.filter(fn).length;
    const by=variant=>({
        candidates:sum(r=>r[variant].raw.length),compared:sum(r=>r[variant].compared.length),
        selectedAlt:count(r=>r[variant].fastest.id!==r[variant].selected.id),
        meetsTarget:count(r=>r[variant].fastest[key]-r[variant].selected[key]>=min),
        anyComparedMeetsTarget:count(r=>r[variant].compared.some(v=>r[variant].fastest[key]-v[key]>=min)),
        selectedExposureSec:Math.round(sum(r=>r[variant].selected[key])),
        estimatedSec:sum(r=>r[variant].selected.eta)
    });
    const delta=r=>r.a.selected[key]-r.b.selected[key];
    const exclusions={};
    for(const {a,b} of rows)for(const [id,reason] of b.excluded)if(!a.raw.includes(id))exclusions[reason]=(exclusions[reason]||0)+1;
    return {pairs:rows.length,key,before:by('a'),candidate:by('b'),newExclusions:exclusions,
        changed:count(r=>r.a.selected.id!==r.b.selected.id),
        newlySelected:count(r=>!r.a.raw.includes(r.b.selected.id)),
        newCompared:sum(r=>r.b.compared.filter(v=>!r.a.raw.includes(v.id)).length),
        lostCompared:sum(r=>r.a.compared.filter(v=>!r.b.compared.some(w=>w.id===v.id)).length),
        changedFastest:count(r=>r.a.fastest.id!==r.b.fastest.id),
        improvedByMoreThanOneSecond:count(r=>delta(r)>1),
        worseByMoreThanOneSecond:count(r=>delta(r)<-1),
        unchangedWithinOneSecond:count(r=>Math.abs(delta(r))<=1)};
}
async function replay(queries){
    const before=model(true),candidate=model(false);
    const rows=[];
    for(const [i,q] of queries){
        const when=i%2?Date.UTC(2026,1,16,13,30):Date.UTC(2026,8,21,21);
        for(const mode of ['shade','glareFree']){
            const a=await before(q,when,mode);if(!a)break;
            const b=await candidate(q,when,mode);assert(b);
            rows.push({i,when,mode,a,b});
        }
    }
    return rows;
}
async function main(){
    if(!isMainThread)return parentPort.postMessage(await replay(workerData));
    const count=Number(process.argv[2]||200),threads=Number(process.argv[3]||1);
    assert(Number.isInteger(threads)&&threads>=1&&threads<=12);
    const queries=Array.from(fixture.sample(require('../js/road-network'),pack,count).entries());
    const rows=threads===1 ? await replay(queries) : (await Promise.all(Array.from({length:threads},(_,n)=>
        new Promise((resolve,reject)=>{
            const chunk=queries.filter(([i])=>i%threads===n);
            const worker=new Worker(__filename,{workerData:chunk});
            worker.once('message',resolve);
            worker.once('error',reject);
            worker.once('exit',code=>{if(code)reject(Error('Replay failed '+code));});
        })))).flat().sort((a,b)=>a.i-b.i);
    const report={tag,count,shade:summarize(rows.filter(r=>r.mode==='shade'),'shade'),
        glare:summarize(rows.filter(r=>r.mode==='glareFree'),'glareFree')};
    const dir=path.join(root,'dist-release','qa109');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'solar-selection-109-'+count+'.json'),JSON.stringify({report,rows},null,2));
    console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
