// Compare the timing model at identical candidate geometry, with optional direct municipal queries.
const fs=require('fs'),path=require('path'),cp=require('child_process'),vm=require('vm'),zlib=require('zlib'),assert=require('assert').strict;
const Humps=require('../js/speed-humps');
const tag='app-v1.3.87';
const source=new Map(),snapshots=new Map();
function engine(baseline,lines){
    const ctx={document:{},localStorage:{getItem(key){
        const id=key.slice('solarless_humps_v1_'.length);
        const [w,s,e,n]=Humps.cities[id].bounds;
        if(!lines.some(line=>line.some(([x,y])=>x>w&&x<e&&y>s&&y<n)))return;
        return snapshots.get(key);
    }}};
    if(!baseline)Object.assign(ctx,{MunicipalHumps:require('../js/municipal-humps'),HumpZones:require('../js/hump-zones'),TorontoZones:globalThis.TorontoZones});
    for(const name of ['speed-humps','road-controls','road-timing']){
        const key=baseline+name;
        if(!source.has(key))source.set(key,new vm.Script(baseline?
            cp.execFileSync('git',['show',tag+':js/'+name+'.js'],{encoding:'utf8'}):
            fs.readFileSync(require.resolve('../js/'+name),'utf8')));
        source.get(key).runInNewContext(ctx);
    }
    return [ctx.SpeedHumps,ctx.RoadControls,ctx.RoadTiming];
}
const routes=require('../docs/data/us-route-candidates.json').routes,kr=Object.values(require('../docs/data/kr-scene-comparison-2026-10-27.json').candidateArchive);
const benchmarks=require('../docs/data/light-routes-1.3.54.json').rows;
const stats={cases:0,candidateTimes:0,casesWithHumps:0,candidatesWithHumps:0,oldHumps:0,newHumps:0,changedFastest:0,maxDelta:0,deltaSum:0};
const [dir,legacy,mode]=process.argv.slice(2);
if(!dir||!legacy)throw Error('Pass the speed-humps-v1 and road-controls-v1 asset directories');
require('../js/control-index');
require('../js/hump-index');
const cache=new Map();
function rows(f){if(!cache.has(f))cache.set(f,fs.existsSync(f)?JSON.parse(zlib.inflateSync(fs.readFileSync(f))):null);return cache.get(f);}
async function run(){
const cachePath=process.env.HUMP_VALIDATION_CACHE;
if(cachePath){
    for(const id of Object.keys(Humps.cities)){
        const f=path.join(cachePath,id+'.json');
        if(fs.existsSync(f))snapshots.set('solarless_humps_v1_'+id,fs.readFileSync(f,'utf8'));
    }
}else if(mode==='--cities'){
    // Every request is for a whole city and the snapshot is identical for both engines.
    globalThis.localStorage={setItem:(key,raw)=>snapshots.set(key,raw),removeItem(){}};
    for(const id of Object.keys(Humps.cities))await Humps.importCity(id);
}
console.log('Available municipal snapshots',snapshots.size);
for(let x of benchmarks){
 const reg=x.id.slice(0,2);
 process.env.TZ=({NE:'America/New_York',MW:'America/Chicago',KR:'Asia/Seoul',WE:'America/Los_Angeles',SO:x.id==='SO-M'?'America/Chicago':'America/New_York'})[reg];
 const candidates=reg==='KR'?kr[Number(x.id.slice(3))-1]:routes[x.id];
 const lines=candidates.map(c=>c.geometry.coordinates);
 const [previous,O,Old]=engine(true,lines),[H,C,New]=engine(false,lines);
 let any=false;
 const pairs=candidates.map((route,i)=>{
 const line=route.geometry.coordinates,steps=route.legs.flatMap(l=>l.steps),date=new Date(x.when);
 for(const [n,base,prefix] of [[.5,legacy,'controls-'],[4,dir,'humps-']]){
 for(let k of new Set(line.map(([x,y])=>Math.floor(x/n)+'_'+Math.floor(y/n)))){
 const entry=(n===4?HumpIndex:ControlIndex).entries[k];
 if(!entry)continue;
 const data=rows(path.join(base,prefix+k+'.bin'));
 assert.ok(data,'Missing referenced tile '+prefix+k);
 assert.equal(data.length,entry[2]);
 if(n===4){H.register(k,data);previous.register(k,data);}else {C.register(k,data);O.register(k,data)}
 }}
 const times=[Old,New].map(engine=>engine.plan(line,steps,route.duration,date,true));
 for(const t of times){assert.ok(Number.isFinite(t.extra)&&t.extra>=0);assert.ok(Math.abs(t.steps.reduce((s,y)=>s+y.duration,0)-steps.reduce((s,y)=>s+y.duration,0)-t.extra)<.01)}
 const a=times[0].controls.filter(h=>h.kind==='bump').length,b=times[1].controls.filter(h=>h.kind==='bump').length;
 stats.oldHumps+=a;stats.newHumps+=b;if(b){stats.candidatesWithHumps++;any=true;}
 const delta=times[1].extra-times[0].extra;
 stats.candidateTimes++;stats.maxDelta=Math.max(Math.abs(delta),stats.maxDelta);stats.deltaSum+=delta;
 return times.map(t=>route.duration+Math.round(t.extra));
 });
 if(any)stats.casesWithHumps++;
 const fastest=i=>pairs.reduce((best,t,j)=>t[i]<pairs[best][i]?j:best,0);
 if(fastest(0)!==fastest(1))stats.changedFastest++;stats.cases++;
}
assert.equal(stats.cases,90);
console.log(stats);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
