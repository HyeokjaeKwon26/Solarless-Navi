// Compare the timing model at identical candidate geometry, with optional direct municipal queries.
const fs=require('fs'),path=require('path'),cp=require('child_process'),vm=require('vm'),zlib=require('zlib'),assert=require('assert').strict;
const H=require('../js/speed-humps'),C=require('../js/road-controls'),New=require('../js/road-timing')({RoadControls:C});
const tag='app-v1.3.85';
function load(name){let m={exports:{}};vm.runInNewContext(cp.execFileSync('git',['show',tag+':js/'+name+'.js'],{encoding:'utf8'}),{module:m});return m.exports}
const O=load('road-controls'),Old=load('road-timing')({RoadControls:O});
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
if(mode==='--cities'){
    // Request whole cities. Never use a private route or GPS sample as a query.
    for(const id of Object.keys(H.cities))await H.importCity(id);
    console.log('Municipal rows',Object.keys(H.cities).map(id=>[id,H.count(id)]));
}
for(let x of benchmarks){
 const reg=x.id.slice(0,2);
 process.env.TZ=({NE:'America/New_York',MW:'America/Chicago',KR:'Asia/Seoul',WE:'America/Los_Angeles',SO:x.id==='SO-M'?'America/Chicago':'America/New_York'})[reg];
 const candidates=reg==='KR'?kr[Number(x.id.slice(3))-1]:routes[x.id];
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
 if(n===4)H.register(k,data);else {C.register(k,data);O.register(k,data)}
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
