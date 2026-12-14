// node tools/check-road-light.cjs DIRECTORY [--fetch]  [--region=NE|MW|SO|WE|KR]  (pinned packs only)
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const id=process.argv.find(x=>x.startsWith('--region='))?.slice(9);
const zone=id?{NE:'us-northeast',MW:'us-midwest',SO:'us-south',WE:'us-west',KR:'kr'}[id]:'us-northeast';
assert.ok(zone,'Unsupported region');
const dir=process.argv[2]||'dist-release/light-check';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const local=path.resolve(dir),cache=path.join(local,'packs');
fs.mkdirSync(cache,{recursive:true});
const rawManifest=fs.readFileSync('data/scene/'+zone+'/manifest.json');
const manifest=JSON.parse(rawManifest),manifestUrl='https://audit.invalid/'+zone;
const download=global.fetch;
global.self=global.window=global;
global.fflate=require('fflate');
for (const file of ['brookline-grid','grade-tiles','road-terrain','world-terrain','road-light','glare-motion','nrel-spa','solar-physics','suncalc','weather-radiation','shadow-router','scene-shadow',
    'journey-upgrades','departure-window','departure-shadows','route-comparison']) {
    vm.runInThisContext(fs.readFileSync('www/js/'+file+'.js','utf8'),{filename:file});
}
const packs=new Map(Object.values(manifest.packs).map(p=>[manifest.baseUrl+'/'+p.path,p]));
const used={},errors=[];
global.fetch=async url=>{
    if(url===manifestUrl) return new Response(rawManifest);
    const p=packs.get(url);
    if (!p || !url.startsWith('https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/')) throw Error('Unexpected network request '+url);
    const file=path.join(cache,p.sha256+'.zip');
    let bytes;
    try {
        if (fs.existsSync(file)) bytes=fs.readFileSync(file);
        else {
            if(!process.argv.includes('--fetch')) throw Error('Missing local pack '+p.path);
            for(let attempt=0;attempt<3;attempt++){
                try {
                    const response=await download(url,{signal:AbortSignal.timeout(45000)});
                    if(!response.ok)throw Error('HTTP '+response.status);
                    bytes=Buffer.from(await response.arrayBuffer());
                    assert.equal(hash(bytes),p.sha256);
                    break;
                }catch(e){ if(attempt===2) throw e; await new Promise(r=>setTimeout(r,1500*(attempt+1))); }
            }
        }
        assert.equal(bytes.length,p.bytes);
        assert.equal(hash(bytes),p.sha256);
        if(!fs.existsSync(file)) fs.writeFileSync(file,bytes);
        used[p.sha256]=p.bytes;
        return new Response(bytes);
    }catch(e){ errors.push([p.path,e.message]);throw e; }
};

const R=ShadowRouter;
const localStarts=['2026-12-06T20:01:00Z','2026-12-06T19:31:00Z','2026-12-06T20:31:00Z',
    '2026-11-15T20:01:00Z','2026-12-21T20:01:00Z','2026-09-21T21:01:00Z'];
// Hold out the longest maneuver in the first short route of each region.
// End on the last original vertex within 2.5 km. Keep the original average speed.
function testCases(){
    if(!id)return {roads:require('../docs/data/light-sections.json').roads,starts:localStarts};
    const summer={NE:-4,MW:-5,SO:-4,WE:-7,KR:9}[id];
    const starts=[[12,8,9],[12,8,15],[10,1,17]].map(([m,d,h])=>new Date(Date.UTC(2026,m-1,d,h-summer+(id!=='KR'&&m===12?1:0))).toISOString());
    const a=require('../docs/data/us-route-candidates.json');
    const k=require('../docs/data/kr-scene-comparison-2026-10-27.json');
    const r=(id==='KR'?Object.values(k.candidateArchive)[0]:a.routes[id+'-S'])[0];
    const step=structuredClone([...r.legs[0].steps].sort((a,b)=>b.distance-a.distance)[0]);
    const c=step.geometry.coordinates;
    let len=0,j=1;
    for(;j<c.length;j++){
      const s=R.calculateDistanceMeters(c[j-1][1],c[j-1][0],c[j][1],c[j][0]);
      if(len+s>2500)break;
      len+=s;
    }
    step.geometry.coordinates=c.slice(0,j);
    step.duration*=len/step.distance;
    step.distance=len;
    return {roads:[step],starts};
}
const solar=(ms,lat,lon)=>SunCalc.getPosition(new Date(ms),lat,lon);
function values(points,axis,segments){
    let i=0;
    return points.map(m=>{
        while(i+1<segments.length&&axis[i+1]<m)i++;
        return segments[i].shadeState;
    });
}
function diff(actual,reference){
    const count=f=>actual.filter((x,i)=>f(x,reference[i])).length;
    return {different:count((a,r)=>a!==r),shadeVsClear:count((a,r)=>a==='confirmed-shade'&&r==='confirmed-clear'),
        shadeVsOther:count((a,r)=>a==='confirmed-shade'&&r!=='confirmed-shade')};
}
async function run(b,start){
    const dateObj=new Date(start),durationSec=b.duration,raw=b.geometry.coordinates;
    const old=R.buildPrecisionAnalysisGeometry({geometry:b.geometry,legs:[{steps:[b]}]},{steps:[b]});
    const axis=[0];
    for(let i=1;i<raw.length;i++)axis.push(axis[i-1]+R.calculateDistanceMeters(raw[i-1][1],raw[i-1][0],raw[i][1],raw[i][0]));
    const rawScene=await SceneShadow.fetchPrecomputedSceneForRoute(old.coordinates,{
        dateObj,durationSec,timeLookup:R.buildStepTimeLookup(old.coordinates,[b],durationSec),
        precomputedManifestUrl:manifestUrl,precomputedPackRetryCount:0,maxRouteMeters:250000});
    const scene=SceneShadow.withRouteTunnels(rawScene,[b]);
    assert.ok(scene?.origin&&scene.precisionReady!==false,JSON.stringify(errors));
    const input={axis,raw,times:Array.from(R.buildStepTimeLookup(raw,[b],durationSec)),anchors:old.distances};
    const before=R.analyzeRouteSegments(old.coordinates,dateObj,durationSec,[b],scene,null);
    const after=RoadLight.prepare(input,scene,+dateObj,solar);
    assert.ok(after);
    const dense=RoadLight.createSampler(input,scene,+dateObj,solar,Infinity);
    const points=Array.from({length:Math.ceil(dense.length/2)},(_,i)=>(i+.5)*dense.length/Math.ceil(dense.length/2));
    const reference=points.map(m=>dense.probe(m).shadeState);
    // Independent sampling control. Retain the original scene rules and
    // remove both LiDAR and lateral probes for this paired resolution test.
    let segment=0;
    const osm=m=>{
        while(segment>0&&old.distances[segment]>m)segment--;
        while(segment+2<old.distances.length&&old.distances[segment+1]<m)segment++;
        const [x,y]=dense.pos(m),sun=solar(+dateObj+1000*durationSec*m/dense.length,y,x);
        return SceneShadow.getSegmentOcclusion([y,x],[y,x],sun,scene,segment);
    };
    const referenceOsm=points.map(m=>osm(m).shadeState);
    const nodes=RoadLight.boundaries(dense.length,osm);
    const edges=[0,...nodes.slice(1).map((n,i)=>(n.m+nodes[i].m)/2),dense.length];
    const adaptiveOsm=values(points,edges,nodes.map(n=>n.hit));
    const oldControl=values(points,old.distances,before.segments);
    // Replay 1.3.53's 14 m proximity rule at either endpoint. This intentionally
    // includes non-road tunnels so pre-existing false shade is counted.
    const older=values(points,old.distances,before.segments.map((s,i)=>{
        const covered=rawScene.segmentCoverage?.[i]||rawScene.coverage;
        if(!covered?.tunnels)return s;
        const ends=[s.p1,s.p2].map(([lat,lon])=>SceneShadow.projectPoint(lat,lon,rawScene.origin));
        const nearby=rawScene.tunnels?.some(t=>ends.some(p=>SceneShadow.distanceToPolyline(p,t.line)<14));
        return nearby?{shadeState:'confirmed-shade'}:s;
    }));
    const newer=values(points,after.meta.distances,after.hits);
    const counts=states=>states.reduce((c,v)=>{c[v]=(c[v]||0)+1;return c;},{});
    return {road:b.name,start,reference:counts(reference),predicted:counts(newer),legacy:counts(older),points:points.length,before:diff(older,reference),after:diff(newer,reference),
        oldOsm:diff(oldControl,referenceOsm),adaptiveOsm:diff(adaptiveOsm,referenceOsm),oldProbes:before.segments.length,probes:after.meta.probes,sideRays:after.meta.sideRays,gridPoints:after.meta.gridPoints};
}
(async()=>{
    if (process.argv.includes('--route-detours')) {
        assert.ok(id, 'Supply --region for the detour replay');
        const rows = await require('./check-route-detours.cjs')(id, manifestUrl);
        assert.deepEqual(errors, []);
        fs.writeFileSync(path.join(local, 'detours-' + id + '.json'), JSON.stringify(rows,null,2) + '\n');
        console.log(id, rows.length, 'route comparisons passed');
        return;
    }
    const rows=[];
    const {roads,starts}=testCases();
    for(const b of roads){
        for(const start of starts)rows.push(await run(b,start));
    }
    assert.deepEqual(errors,[]);
    const total=f=>rows.reduce((a,r)=>a+f(r),0);
    const summary={cases:rows.length,points:total(r=>r.points),before:total(r=>r.before.different),after:total(r=>r.after.different),
        osmControl:[total(r=>r.oldOsm.different),total(r=>r.adaptiveOsm.different)],
        shadeVsClear:[total(r=>r.before.shadeVsClear),total(r=>r.after.shadeVsClear)],
        unstableShade:[total(r=>r.before.shadeVsOther),total(r=>r.after.shadeVsOther)],
        probes:total(r=>r.probes),sideRays:total(r=>r.sideRays),gridPoints:total(r=>r.gridPoints)};
    console.log(JSON.stringify(summary));
    fs.writeFileSync(path.join(local,id?'external-'+id+'.json':'light-check.json'),JSON.stringify({summary,used,rows},null,2)+'\n');
    if(!id)assert.ok(summary.after<summary.before&&summary.unstableShade[1]<=summary.unstableShade[0]);
})().catch(e=>{console.error(e);process.exitCode=1});
