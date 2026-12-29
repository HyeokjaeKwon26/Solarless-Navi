// Offline release audit. See docs/TERRAIN_1.3.78.md for directory layout.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const timing=true;
const regionOnly=process.argv.find(v=>v.startsWith('--region='))?.slice(9);
if(regionOnly)assert.ok(['NE','SO','WE','MW','KR'].includes(regionOnly));
const dir=path.resolve(process.argv[2]||'dist-release/ui79');
const base=process.argv.includes('--before');
const audit122=process.argv.includes('--audit122');
const audit121=audit122||process.argv.includes('--audit121');
const current=audit121||process.argv.includes('--audit101');
const audit=current||process.argv.includes('--audit100');
const world=audit||process.argv.includes('--shade99');
const capture=world&&process.argv.includes('--capture-work');
const workload=[];
const shade=world||process.argv.includes('--shade98');
const seat=shade&&process.argv.includes('--left');
const seasons=shade&&process.argv.includes('--seasons98');
const noLidar=seasons&&!base&&process.argv.includes('--no-lidar');
if(seasons)assert.equal(regionOnly,'NE','Seasonal sensitivity uses --region=NE');
const prefix=audit121?(audit122?(base?'121':'122'):(base?'120':'121'))+(seat?'L':''):current?((base?'100':'101')+(seat?'L':'')):audit?((base?'99':'100')+(seat?'L':'')):shade?((world?(base?'98':'99'):(base?'97':'98'))+(seat?'L':'')):(base?'95':'96');
const out=audit122?'dist-release/qa122/'+(base?'solar':'final'):audit121?(process.argv.includes('--final')?'dist-release/qa121/final':'dist-release/qa121/solar'):current?'dist-release/audit101':audit?'dist-release/audit100':world?'dist-release/shade99':shade?'dist-release/shade98':'dist-release/compare96';
const tileRoot=audit?'dist-release/shade99':world&&base?'dist-release/shade98':out;
const tileDir=world&&(!base||audit)&&fs.existsSync(path.join(tileRoot,'verified-tiles','shade.json'))?'verified-tiles':'assets';
const file=(group,name)=>fs.readFileSync(path.join(dir,group,name));
const read=name=>base||shade&&!world?require('node:child_process').execFileSync('git',['show','app-v1.3.'+parseInt(prefix,10)+':js/'+name+'.js'],{encoding:'utf8',maxBuffer:32*1024*1024}):fs.readFileSync('js/'+name+'.js','utf8');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
global.window=global.self=global;
global.Capacitor={isNativePlatform:()=>true};
global.fflate=require('fflate');
for(const name of [...(timing?['control-index','road-controls','road-timing','road-network','detour-policy','sun-paths','us-fine-index','us-fine','ma-roads-index']:[]),'brookline-grid','grade-index','grade-tiles','ma-terrain-index','us-terrain-index','regional-terrain-index','regional-terrain','road-terrain-index','road-terrain',
    'world-terrain-index','world-terrain','road-light','glare-motion','nrel-spa','solar-physics','suncalc',
    'weather-radiation','shadow-router','scene-shadow',...(base&&!shade?[]:['glare-history','glare-context']),'journey-upgrades','departure-window',
    ...(current&&(!base||audit121)?['canopy-light','shade-horizon']:[]),
    ...(audit122?['road-demand-data','road-demand','eta-progress']:[]),
    ...(shade&&(!base||world)?['shade-index','shade-exposure']:[]),...(seat?['driver-profile']:[]),
    'departure-shadows','route-comparison']){
    vm.runInThisContext(read(name),{filename:name});
}
const layers=[
    ...(timing?[[ControlIndex,'control-assets','controls-','.bin'],[UsFineIndex,'us-fine-assets','fine-','.bin'],[MaRoadsIndex,'ma-roads-assets','road-','.bin']]:[]),
    [MaTerrainIndex,'ma-assets','ma-','.bin'],
    [UsTerrainIndex,'us-assets','dem-','.bin'],
    [RegionalTerrainIndex,'regional-assets','','.z'],
    [RoadTerrainIndex,'terrain-assets','road-','.bin'],
    [WorldTerrainIndex,'world-assets','tile-','.png']
];
async function check(){
    if(noLidar)global.ShadeExposure={...ShadeExposure,preload:()=>({})};
    if(shade&&(!base||world)&&!noLidar){
        // Reproducible warm cache. Verify each pinned asset before exposing it.
        const tiles={};
        if(world||!regionOnly||regionOnly==='NE')for(const [k,[n,sha]] of Object.entries(ShadeIndex.entries)){
            const bytes=fs.readFileSync(path.join(tileRoot,tileDir,'shade-'+k+'.bin'));
            assert.equal(bytes.length,n);assert.equal(hash(bytes),sha);
            tiles[k]=bytes;
        }
        const api=ShadeExposure;
        global.ShadeExposure={...api,preload:(lines,signal,plans)=>{
            if(capture)workload.at(-1).lines=lines;
            return Object.fromEntries([...api.tileKeys(lines,ShadeIndex,0,plans)].map(k=>[k,tiles[k]]));
        },summarize:(segments,context)=>{
            if(capture)workload.at(-1).calls.push({approaches:context.approaches,
                segments:segments.map(({p1,p2,segmentDurationSec,sunAltitude,sunAzimuth,heading,passTime,
                    occlusionRatio,irradiance,sceneOcclusion})=>({p1,p2,segmentDurationSec,sunAltitude,sunAzimuth,
                    heading,passTime,occlusionRatio,irradiance:{dni:irradiance?.dni},
                    sceneOcclusion:{tunnel:sceneOcclusion?.tunnel,source:sceneOcclusion?.source}}))});
            return api.summarize(segments,context);
        }};
    }
    if(seat){
        const profile=DriverProfile.normalize({on:true,vehicle:'sedan',seat:'left'});
        global.DriverProfile={get:()=>profile};
    }
    const scenes=fs.readdirSync('data/scene').map(k=>[k,require('../data/scene/'+k+'/manifest.json')]);
    const pack=new Map(),errors=[];
    for(const [,m] of scenes)for(const p of Object.values(m.packs))pack.set(m.baseUrl+'/'+p.path,p.sha256);
    const resources=new Map();
    for(const [index,group,prefix,suffix] of [...layers,[GradeIndex,'dem','dem-','.bin']]){
        for(const [key,entry] of Object.entries(index.entries)){
            const name=prefix+key+suffix;
            resources.set('https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+'/'+name,[group,name,entry]);
        }
    }
    global.fetch=async url=>{
        try{
            for(const [key,m] of scenes)if(url.endsWith(key+'/manifest.json'))return Response.json(m);
            if(resources.has(url)){
                const [group,name,entry]=resources.get(url),b=file(group,name);
                assert.equal(b.length,entry[0]);assert.equal(hash(b),entry[1]);return new Response(b);
            }
            const sha=pack.get(url);
            assert.ok(sha,'unlisted resource');
            const cache = [dir,'dist-release/us-west-review-90-20261215',...['ne','so','we','mw','kr','we-public'].map(key=>'dist-release/us-refresh-90-'+key)];
            const name='packs/'+sha+'.zip';
            const bytes=fs.readFileSync(path.join(cache.find(d=>fs.existsSync(path.join(d,name)))||dir,name));
            assert.equal(hash(bytes),sha);
            await new Promise(resolve=>setTimeout(resolve,12));
            return new Response(bytes);
        }catch(e){errors.push(e);throw e;}
    };

const baseline = require('../docs/data/light-routes-1.3.54.json');
const us = require('../docs/data/us-route-candidates.json').routes;
const kr = Object.values(require('../docs/data/kr-scene-comparison-2026-10-27.json').candidateArchive);
const point = ([lng,lat]) => ({lng,lat});
const round = n => Math.round(n * 1000) / 1000;
const fixed=new Map();
if(shade&&!world&&!base&&!seat){
    // A fixed-time building-only proxy. Keep the route solver untouched.
    const fetchScene=SceneShadow.fetchPrecomputedSceneForRoute;
    SceneShadow.fetchPrecomputedSceneForRoute=async(coords,options)=>{
        const scene=await fetchScene(coords,options);
        if(scene){
            const sun=SunCalc.getPosition(options.dateObj,coords[0][1],coords[0][0]);
            let distance=0,sunny=0;
            for(let i=0;i+1<coords.length;i++){
                const a=coords[i].slice().reverse(),b=coords[i+1].slice().reverse();
                const d=ShadowRouter.calculateDistanceMeters(...a,...b);
                distance+=d;
                const hit=SceneShadow.getSegmentOcclusion(a,b,sun,scene,i);
                if(!hit?.buildingBlocked&&sun.altitude>0)sunny+=d;
            }
            fixed.set(hash(JSON.stringify(coords)),{distance,sunny});
        }
        return scene;
    };
}

function metrics(route, timing=false) {
    const glare = ShadowRouter.glareMetrics(route.analyzed);
    const id = crypto.createHash('sha256').update(JSON.stringify(route.analyzed.coordinates)).digest('hex').slice(0,16);
    if(shade)return {id,seconds:route.durationSec,sun:route.analyzed.sunlitTimeSeconds,
        ...(audit122?{quoted:route.passage?.durationSec}:{}),
        fixed:fixed.get(hash(JSON.stringify(ShadowRouter.buildPrecisionAnalysisGeometry(route.raw,{steps:route.routeSteps}).coordinates))),
        energy:route.analyzed.directSolarEnergyWhM2,mode:route.analyzed.analysisMode,
        estimate:route.analyzed.shadeEstimate,glare:glare.strongSeconds,timing:route.tradeoff?.timingShade,
        weightedSaved:route.tradeoff?.weightedSunSaved,
        ...(audit121?{glareCheck:route.tradeoff?.glareCheck,shadeCheck:route.tradeoff?.shadeCheck}:{}),
        line:route.analyzed.segments.map(s=>[s.p1,s.p2,s.segmentDurationSec,s.heading,s.sunAltitude,s.sunAzimuth,
            s.occlusionRatio,s.irradiance?.dni,s.shadeSource,s.directSolarEnergyWhM2,s.roadPitch||0])};
    return {id,line:route.analyzed.segments.map(s=>[s.p1,s.p2,s.segmentDurationSec,s.heading,s.sunAltitude,s.sunAzimuth,s.glareRisk,s.occlusionRatio,s.irradiance?.dni]),seconds:route.durationSec,sun:route.analyzed.sunlitTimeSeconds,...(timing?{base:route.baseDurationSec,extra:route.controlSeconds,breakdown:route.timeBreakdown,controls:route.controls.map(h=>h.kind)}:{}),strong:round(glare.strongSeconds),longest:round(glare.longestSeconds),
        mode:route.analyzed.analysisMode,turns:glare.turnCount||0,turnCost:round(glare.turnCost||0)};
}
async function compareDetours(region,manifestUrl,timing=false) {
    const rows = [];
    const cases=baseline.rows.filter(r=>r.id.startsWith(region+'-'));
    if(seasons){
        // Same four archived road geometries, five local hours, all 12 months.
        process.env.TZ='America/New_York';
        cases.length=0;
        for(let month=0;month<12;month++)for(const hour of [8,10,12,14,16])
            cases.push({id:'NE-S',when:new Date(2026,month,15,hour).toISOString()});
    }
    for (const row of cases) {
        if(capture)workload.push({id:row.id,lines:[],calls:[]});
        fixed.clear();
        const candidates = region==='KR' ? kr[Number(row.id.slice(3))-1] : us[row.id];
        const line = candidates[0].geometry.coordinates;
        // Match a phone in the replay region. The UTC solar timestamp remains unchanged.
        if(timing)process.env.TZ=({NE:'America/New_York',MW:'America/Chicago',KR:'Asia/Seoul',
            WE:'America/Los_Angeles',SO:row.id==='SO-M'?'America/Chicago':'America/New_York'})[region];
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(point(line[0]),point(line.at(-1)),new Date(row.when),false,{
            preferredRouteRole:shade?'shade':'glareFree', candidates:structuredClone(candidates), adaptiveLight:true,
            ...(audit122?{passageQuote:r=>{
                const signalSec=EtaProgress.departureReserve(r);
                return {seconds:Math.round(r.durationSec+signalSec),signalSec};
            }}:{}),
            reviewExtra:true, detourLimit:t=>DetourPolicy.limit("auto",t), precomputedManifestUrl:manifestUrl,
            disableLiveSceneFallback:true, disableWeatherRefinement:true, sceneConcurrency:1, scenePackConcurrency:2,
            precomputedPackTimeoutMs:60000, precomputedPackRetryCount:0, onProgress:()=>{}
        });
        const current = JourneyUpgrades.apply(result,DetourPolicy.limit("auto",result.routes.fastest.durationSec)/60).routes;
        const all = current.all.map(route=>metrics(route,timing));
        assert.ok(all.length>0);
        if(!shade)for(const r of all)assert.ok(r.seconds>=Math.round(r.base)&&r.seconds<=Math.ceil(r.base*2.05)+1);
        rows.push({id:row.id,when:row.when,fast:metrics(current.fastest,timing),choice:metrics(current.glareFree,timing),shade:metrics(current.shade,timing),all,
            ...(shade?{comparable:current.all.filter(r=>result.comparisonIds.includes(r.id)).map(r=>metrics(r).id)}:{})});
    }
    assert.equal(rows.length,seasons?60:18);
    return rows;
};



    for(const region of regionOnly?[regionOnly]:['NE','SO','WE','MW','KR']){
        const rows=await compareDetours(region,undefined,timing);
        if(errors.length)throw errors[0];
        fs.mkdirSync(out,{recursive:true});
        const suffix=seasons?'-seasons'+(noLidar?'-no-lidar':''):'';
        if(capture){
            fs.mkdirSync(out+'/work',{recursive:true});
            fs.writeFileSync(out+'/work/'+region+'.json',JSON.stringify(workload.splice(0)));
        }
        else fs.writeFileSync(out+'/'+prefix+'-'+region+suffix+'.json',JSON.stringify(rows));
        console.log(prefix,region,rows.length,rows.reduce((n,x)=>n+x.all.length,0));
    }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
