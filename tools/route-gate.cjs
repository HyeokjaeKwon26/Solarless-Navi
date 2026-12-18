// OSM © OpenStreetMap contributors, ODbL. Snapshot 2026-12-16T23:40:05Z.
// Offline regression fixture, not a routable download. No trip or device identifiers.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const G=require('../js/road-network.js'),D=require('../js/detour-policy.js');
const raw=require('node:zlib').gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/dc-20261216.osm.json.gz'));
assert.equal(require('node:crypto').createHash('sha256').update(raw).digest('hex'),'946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
const c={};c.window=c.self=c;vm.createContext(c);
for(const name of ['nrel-spa','solar-physics'])vm.runInContext(fs.readFileSync(__dirname+'/../js/'+name+'.js','utf8'),c);
let S=require('../js/sun-paths.js');
if(process.argv.includes('--baseline')){
    const source=require('node:child_process').execFileSync('git',['show','app-v1.3.99:js/sun-paths.js'],{encoding:'utf8'});
    const mod={exports:{}};
    vm.compileFunction(source,['require','module'])(()=>G,mod);
    S=mod.exports;
}
const g=G.build({version:1,savedAt:Date.now(),elements:JSON.parse(raw).elements});
const valid=([x,y])=>x>=-77.0516&&x<=-77.0123&&y>=38.89&&y<=38.9057;
const edges=g.edges.filter(e=>valid(e.a)&&valid(e.b)&&!e.service);
const set=new Set(edges),turn=(a,b)=>Math.abs((a.heading-b.heading+540)%360-180)>40?3:0;
for(const e of edges){e.next=g.outgoing(e.to).filter(k=>set.has(k)&&g.permitted(e,k));e.prev=[];}
for(const e of edges)for(const n of e.next)n.prev.push(e);
// Independent fastest-time oracle includes turns and half-edge endpoints.
function bounds(goal){
    const t=new Map(),q=new G.Heap();
    function visit(e,cost){
        if(cost>=(t.get(e)??Infinity))return;
        t.set(e,cost);q.push({e,cost});
    }
    visit(goal,0);
    while(q.items.length){
        const {e,cost}=q.pop();if(cost>t.get(e))continue;
        for(const p of e.prev)visit(p,cost+turn(p,e)+e.seconds*(e===goal?.5:1));
    }
    return t;
}
const mid=e=>e.a.map((k,i)=>(k+e.b[i])/2);
let seed=1138;
const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];
const pairs=new Set(),skies=new Map(),durations=[];
const stats={cases:0,found:0,alternatives:0,transitions:0,seconds:0,glareSeconds:0,peakLabels:0};
const target=process.argv.includes('--quick')?10:100;
for(let attempt=0;pairs.size<target&&attempt<2000;attempt++){
    const start=pick(),end=pick(),a=mid(start),b=mid(end),d=G.distance(a,b);
    const key=start.id+'-'+end.id;
    if(d<400||d>1300||pairs.has(key))continue;
    const fastest=start.seconds/2+bounds(end).get(start);
    if(!(fastest>0&&fastest<=260))continue;
    pairs.add(key);
    const limit=fastest+D.limit('auto',fastest);
    const scope={...g,edges,outgoing:n=>g.outgoing(n).filter(e=>set.has(e)),
        snap:p=>[{edge:p===a?start:end,t:.5}]};
    for(let month=0;month<12;month++)for(const hour of [13,20]){
        const dt=Date.UTC(2026,month,16,hour,30);
        function light(e,t){
            const time=dt+Math.round(t/10)*10000;
            if(!skies.has(time)){
                const date=new Date(time),sun=c.SolarPhysics.spaPosition(date,38.898,-77.032);
                skies.set(time,{sun,beam:c.SolarPhysics.birdClearSky(sun,date,{})});
            }
            const {sun,beam}=skies.get(time);
            return {glare:c.SolarPhysics.drivingGlare(e.heading,sun,beam,0).glareRisk,direct:Math.min(1,beam.dni/600)};
        }
        const t=performance.now();
        const labels=S.search(scope,a,b,light,{mode:'glareFree',weight:75,maxSeconds:limit+.001});
        durations.push(performance.now()-t);
        stats.cases++;if(!labels.length)continue;
        stats.found++;if(labels.length>1)stats.alternatives++;
        stats.peakLabels=Math.max(stats.peakLabels,labels.length);
        for(const result of labels){
            assert(result.time>=fastest-.001&&result.time<=limit+.001);
            assert(Number.isFinite(result.glare)&&result.glare>=0&&result.glare<=result.time+.001);
            assert(G.distance(result.points[0],a)<.01&&G.distance(result.points.at(-1),b)<.01);
            let prev=start,cost=start.seconds/2;
            for(const pt of result.points.slice(2,-1)){
                const next=prev.next.find(e=>G.distance(e.b,pt)<.01);
                assert(next,'disconnected edge or forbidden turn');
                cost+=turn(prev,next)+next.seconds;prev=next;stats.transitions++;
            }
            assert(prev.next.includes(end),'illegal last turn');
            assert(Math.abs(result.time-cost-turn(prev,end)-end.seconds/2)<.001);
            stats.transitions++;
        }
        stats.seconds+=labels[0].time;stats.glareSeconds+=labels[0].glare;
    }
}
durations.sort((a,b)=>a-b);
const p95=durations[Math.floor(durations.length*.95)];
console.log(JSON.stringify({...stats,edges:edges.length,pairs:pairs.size,p95,totalMs:durations.reduce((a,b)=>a+b,0)}));
assert.equal(stats.cases,target*24);
assert(stats.peakLabels<=6&&stats.found>=stats.cases*(process.argv.includes('--baseline')?.94:1));
assert(p95<250,'local search exceeded CPU regression budget');
