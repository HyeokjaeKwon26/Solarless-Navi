// Device-first admission, not an estimate of the fraction of real journeys.
// OSM © OpenStreetMap contributors, ODbL. DC extract 2026-12-16T23:40:05Z.
// No GPS logs or requests. Includes disconnected ODs, short edges, and ramps.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
const G=require('../js/road-network'),D=require('../js/device-routing'),B=require('../js/detour-policy');
const raw=require('node:zlib').gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/dc-20261216.osm.json.gz'));
assert.equal(require('node:crypto').createHash('sha256').update(raw).digest('hex'),'946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
const ctx={};
vm.runInNewContext(fs.readFileSync(__dirname+'/../js/nrel-spa.js','utf8'),ctx);
globalThis.NrelSpaCore=ctx.NrelSpaCore;
const bounds=[38.89,-77.0516,38.9057,-77.0123];
const pack={version:1,savedAt:Date.now(),bounds,elements:JSON.parse(raw).elements};
const legacy=G.build(pack),current=()=>G.build(pack,Date.now(),{device:true});
const g=current();
const inside=([x,y])=>x>=bounds[1]&&x<=bounds[3]&&y>=bounds[0]&&y<=bounds[2];
const edges=legacy.edges.filter(e=>inside(e.a)&&inside(e.b)&&!e.service);
assert.equal(edges.length,5140);
const mid=e=>e.a.map((n,i)=>(n+e.b[i])/2);
const turn=(a,b)=>Math.abs((a.heading-b.heading+540)%360-180)>40?3:0;
const near=(p,q)=>G.distance(p,q)<.001;
// Legacy offline duration counts driving only. Apply the device turn cost
// on exactly the same per-edge headings before comparing paired trips.
function commonSeconds(legacyRoute) {
    const line=legacyRoute.geometry.coordinates;
    let cost=legacyRoute.duration;
    for(let i=2;i<line.length;i++) {
        cost+=turn({heading:G.bearing(line[i-2],line[i-1])},{heading:G.bearing(line[i-1],line[i])});
    }
    return cost;
}
const inverse=new Map();
for(const e of g.edges) {
    if(!inverse.has(e.to))inverse.set(e.to,[]);
    inverse.get(e.to).push(e);
}

// Reverse Dijkstra independently evaluates the forward A* time on the full
// locally permitted graph, including partial first and last edges.
function reference(a,b,heading){
    const ends=g.nearby(b).filter(h=>near(h.point,b)&&h.t*h.edge.length>.1);
    const times=new Map(),queue=new G.Heap();
    function relax(edge,cost){
        if(cost>=(times.get(edge)??Infinity))return;
        times.set(edge,cost);queue.push({edge,cost});
    }
    for(const h of ends)for(const p of inverse.get(h.edge.from)||[])
        if(g.permitted(p,h.edge))relax(p,h.edge.seconds*h.t+turn(p,h.edge));
    while(queue.items.length){
        const {edge,cost}=queue.pop();
        if(cost!==times.get(edge))continue;
        for(const p of inverse.get(edge.from)||[])
            if(g.permitted(p,edge))relax(p,cost+edge.seconds+turn(p,edge));
    }
    return Math.min(...g.nearby(a,heading).filter(h=>near(h.point,a)&&
        Math.abs((h.edge.heading-heading+540)%360-180)<=50).map(h=>(1-h.t)*h.edge.seconds+times.get(h.edge)));
}

// Check turn restrictions against the raw OSM members, without using
// RoadGraph.permitted for the independent route-legality assertion.
const restrictions=pack.elements.filter(e=>e.type==='relation'&&String(e.tags?.type).startsWith('restriction'))
    .map(r=>({from:r.members.find(m=>m.role==='from').ref,to:r.members.find(m=>m.role==='to').ref,
        via:r.members.filter(m=>m.role==='via'),kind:(r.tags.restriction||r.tags['restriction:conditional']).split(' ')[0]}));
let transitions=0,completed=0;
function verify(route,a,b){
    const line=route.geometry.coordinates,steps=route.legs[0].steps;
    assert(near(line[0],a)&&near(line.at(-1),b));
    assert.equal(steps[0].maneuver.type,'depart');assert.equal(steps.at(-1).maneuver.type,'arrive');
    assert.deepEqual(steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),line);
    assert(Math.abs(steps.reduce((sum,s)=>sum+s.duration,0)-route.duration)<.001);
    let distance=0,duration=0,last=null,approach=null;
    for(let i=1;i<line.length;i++){
        const p=line[i-1],q=line[i];
        const hits=(last?g.outgoing(last.to):g.nearby(a).map(h=>h.edge))
            .filter(e=>G.projection(p,e.a,e.b).distance<.001&&G.projection(q,e.a,e.b).distance<.001&&
                Math.abs((G.bearing(p,q)-e.heading+540)%360-180)<.1);
        assert.equal(hits.length,1);
        const edge=hits[0],d=G.distance(p,q);
        distance+=d;duration+=d/edge.length*edge.seconds;
        if(last){
            assert.equal(last.to,edge.from);assert.notEqual(last.from,edge.to);
            for(const rule of restrictions){
                // Independently inspect the complete from -> via -> to
                // movement, including any number of vertices on the median.
                if(rule.kind==='no_u_turn'&&rule.via.length===1&&rule.via[0].type==='way'){
                    if(approach===rule.from&&last.way===rule.via[0].ref&&last.way!==edge.way)
                        assert.notEqual(edge.way,rule.to);
                    continue;
                }
                if(rule.from!==last.way)continue;
                if(rule.via[0].type==='way'){
                    assert(!rule.via.some(v=>v.ref===edge.way));
                }else if(rule.via[0].ref===last.to){
                    if(rule.kind.startsWith('only_'))assert.equal(edge.way,rule.to);
                    else if(rule.kind==='no_u_turn'&&rule.from===rule.to)assert.notEqual(edge.to,last.from);
                    else assert.notEqual(edge.way,rule.to);
                }
            }
            transitions++;duration+=turn(last,edge);
        }
        if(last&&last.way!==edge.way)approach=last.way;
        last=edge;
    }
    assert(Math.abs(duration-route.duration)<.01);
    assert(Math.abs(distance-route.distance)<.05);
    completed++;
}

let seed=1138;
const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];
const pairs=new Set(),miss={},matched=[],times=[],cold=[],warm=[];
let legacyRoutes=0,deviceRoutes=0,glareAlternatives=0,shadeAlternatives=0,retries=0;
for(let attempts=0;pairs.size<200&&attempts<10000;attempts++){
    const start=pick(),end=pick(),a=mid(start),b=mid(end),meters=G.distance(a,b);
    const key=start.id+'-'+end.id;
    if(meters<400||meters>1300||pairs.has(key))continue;
    pairs.add(key);
    const opts={heading:start.heading,expandedSearch:true,endpointAccess:true,mode:'glareFree',dateMs:Date.UTC(2026,1,16,13,30)};
    let old;
    try{old=legacy.route(a,b,opts);legacyRoutes++;}catch{}
    let reason;
    const t=performance.now();
    const out=D.plan(g,a,b,{...opts,onDecision:r=>{reason=r;}});
    times.push(performance.now()-t);
    if(!out){miss[reason]=(miss[reason]||0)+1;continue;}
    const best=out.routes[0];
    deviceRoutes++;
    const ref=reference(a,b,start.heading),retry=out.corridorRetry;
    assert(Math.abs(ref-(retry?.referenceSec??best.duration))<.001);
    if(retry){
        retries++;
        assert(['unsupported-road','route-coverage','turn-ambiguity','distance-limit','route-loop'].includes(retry.reason));
        assert(Math.abs(retry.extraSec-(best.duration-ref))<.001);
        const cap=Math.min(retry.avoidCircle?60:Math.min(120,.25*ref),B.limit('auto',ref));
        assert(retry.extraSec>=-.001&&retry.extraSec<=retry.limitSec+.001&&retry.limitSec<=cap+.001);
    }
    if(old)matched.push([old.distance,best.distance,commonSeconds(old),best.duration]);
    if(out.routes.length>1)glareAlternatives++;
    const shade=D.plan(g,a,b,{...opts,mode:'shade'});
    if(shade.routes.length>1)shadeAlternatives++;
    assert.deepEqual(shade.routes[0].geometry,best.geometry);
    const night=D.plan(g,a,b,{...opts,dateMs:Date.UTC(2026,1,16,5)});
    assert.equal(night.routes.length,1);assert.deepEqual(night.routes[0].geometry,best.geometry);
    const seen=new Set();
    for(const route of [...out.routes,...shade.routes]){
        const id=JSON.stringify(route.geometry);
        if(seen.has(id))continue;
        seen.add(id);
        assert(route.duration>=best.duration-.001&&route.duration<=best.duration+B.limit('auto',best.duration)+.001);
        if(retry)assert(route.duration<=ref+retry.limitSec+.001);
        verify(route,a,b);
    }
    const t0=performance.now(),graph=current();
    assert(D.plan(graph,a,b,opts));
    const t1=performance.now();
    assert(D.plan(graph,a,b,opts));
    cold.push(t1-t0);warm.push(performance.now()-t1);
}
const rounded=v=>Math.round(v*100)/100;
const latency=values=>{
    const a=[...values].sort((a,b)=>a-b);
    return {n:a.length,p50:rounded(a[Math.floor(a.length*.5)]),p95:rounded(a[Math.floor(a.length*.95)])};
};
assert.equal(pairs.size,200);assert(deviceRoutes>=104&&glareAlternatives>0&&shadeAlternatives>0);
console.log(JSON.stringify({pairs:pairs.size,legacyOfflineRoutes:legacyRoutes,deviceFirst:deviceRoutes,retries,
    misses:miss,glareAlternatives,shadeAlternatives,certifiedGeometries:completed,transitions,
    commonOffline:{n:matched.length,meanMetersOldNewSecondsOldNew:[0,1,2,3].map(i=>
        rounded(matched.reduce((sum,row)=>sum+row[i],0)/matched.length)),
        quicker:matched.filter(d=>d[3]<d[2]-.1).length,slower:matched.filter(d=>d[3]>d[2]+.1).length},
    cpuMs:{all:latency(times),acceptedBuildAndSearch:latency(cold),acceptedRepeat:latency(warm)}},null,2));
