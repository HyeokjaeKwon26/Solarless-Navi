// Offline release audit. See docs/TERRAIN_1.3.78.md for directory layout.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const timing=true;
const regionOnly=process.argv.find(v=>v.startsWith('--region='))?.slice(9);
if(regionOnly)assert.ok(['NE','SO','WE','MW','KR'].includes(regionOnly));
const dir=path.resolve(process.argv[2]||'dist-release/ui79');
const base=process.argv.includes('--before');
const prefix=base?'95':'96';
const file=(group,name)=>fs.readFileSync(path.join(dir,group,name));
const read=name=>base?require('node:child_process').execFileSync('git',['show','app-v1.3.95:js/'+name+'.js'],{encoding:'utf8',maxBuffer:32*1024*1024}):fs.readFileSync('js/'+name+'.js','utf8');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
global.window=global.self=global;
global.Capacitor={isNativePlatform:()=>true};
global.fflate=require('fflate');
for(const name of [...(timing?['control-index','road-controls','road-timing','road-network','detour-policy','sun-paths','us-fine-index','us-fine','ma-roads-index']:[]),'brookline-grid','grade-index','grade-tiles','ma-terrain-index','us-terrain-index','regional-terrain-index','regional-terrain','road-terrain-index','road-terrain',
    'world-terrain-index','world-terrain','road-light','glare-motion','nrel-spa','solar-physics','suncalc',
    'weather-radiation','shadow-router','scene-shadow',...(base?[]:['glare-history','glare-context']),'journey-upgrades','departure-window',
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

function metrics(route, timing=false) {
    const glare = ShadowRouter.glareMetrics(route.analyzed);
    const id = crypto.createHash('sha256').update(JSON.stringify(route.analyzed.coordinates)).digest('hex').slice(0,16);
    return {id,line:route.analyzed.segments.map(s=>[s.p1,s.p2,s.segmentDurationSec,s.heading,s.sunAltitude,s.sunAzimuth,s.glareRisk,s.occlusionRatio,s.irradiance?.dni]),seconds:route.durationSec,sun:route.analyzed.sunlitTimeSeconds,...(timing?{base:route.baseDurationSec,extra:route.controlSeconds,breakdown:route.timeBreakdown,controls:route.controls.map(h=>h.kind)}:{}),strong:round(glare.strongSeconds),longest:round(glare.longestSeconds),
        mode:route.analyzed.analysisMode,turns:glare.turnCount||0,turnCost:round(glare.turnCost||0)};
}
async function compareDetours(region,manifestUrl,timing=false) {
    const rows = [];
    for (const row of baseline.rows.filter(r=>r.id.startsWith(region+'-'))) {
        const candidates = region==='KR' ? kr[Number(row.id.slice(3))-1] : us[row.id];
        const line = candidates[0].geometry.coordinates;
        // Match a phone in the replay region. The UTC solar timestamp remains unchanged.
        if(timing)process.env.TZ=({NE:'America/New_York',MW:'America/Chicago',KR:'Asia/Seoul',
            WE:'America/Los_Angeles',SO:row.id==='SO-M'?'America/Chicago':'America/New_York'})[region];
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(point(line[0]),point(line.at(-1)),new Date(row.when),false,{
            preferredRouteRole:'glareFree', candidates:structuredClone(candidates), adaptiveLight:true,
            reviewExtra:true, detourLimit:t=>DetourPolicy.limit("auto",t), precomputedManifestUrl:manifestUrl,
            disableLiveSceneFallback:true, disableWeatherRefinement:true, sceneConcurrency:1, scenePackConcurrency:2,
            precomputedPackTimeoutMs:60000, precomputedPackRetryCount:0, onProgress:()=>{}
        });
        const current = JourneyUpgrades.apply(result,DetourPolicy.limit("auto",result.routes.fastest.durationSec)/60).routes;
        const all = current.all.map(route=>metrics(route,timing));
        assert.ok(all.length>0);
        for(const r of all)assert.ok(r.seconds>=Math.round(r.base)&&r.seconds<=Math.ceil(r.base*2.05)+1);
        rows.push({id:row.id,when:row.when,fast:metrics(current.fastest,timing),choice:metrics(current.glareFree,timing),shade:metrics(current.shade,timing),all});
    }
    assert.equal(rows.length,18);
    return rows;
};



    for(const region of regionOnly?[regionOnly]:['NE','SO','WE','MW','KR']){
        const rows=await compareDetours(region,undefined,timing);
        if(errors.length)throw errors[0];
        fs.mkdirSync('dist-release/compare96',{recursive:true});
        fs.writeFileSync('dist-release/compare96/'+prefix+'-'+region+'.json',JSON.stringify(rows));
        console.log(prefix,region,rows.length,rows.reduce((n,x)=>n+x.all.length,0));
    }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
