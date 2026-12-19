// Offline probe selection audit. Node 24: node tools/compare-sun-probes.cjs
// Baseline is app-v1.3.103. Set SOLAR103_DIR to a directory containing the
// two original JS files (or their *-103.js copies) to run without tag history.
// --quick = 10 ODs. --ten-second = finer sun clock from the route-gate audit.
// --holdout = skip first 100 OD pairs and change all dates/times.
// --reference = 20 distinct ODs on a separate seed, with extra PC-only
// paths generated independently by forcing every feasible directed edge.
// OSM © OpenStreetMap contributors, ODbL. DC snapshot 2026-12-16T23:40:05Z.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),path=require('node:path');
const D=require('../js/detour-policy.js');
const hash=data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
function pinned(name,expected){
    const dir=process.env.SOLAR103_DIR;
    const local=dir&&path.join(dir,name+'-103.js');
    const text=(dir?fs.readFileSync(fs.existsSync(local)?local:path.join(dir,name+'.js'),'utf8'):
        require('node:child_process').execFileSync('git',['show','app-v1.3.103:js/'+name+'.js'],
            {cwd:path.join(__dirname,'..'),encoding:'utf8'})).replaceAll('\r\n','\n');
    assert.equal(hash(text),expected,'baseline source mismatch for '+name);
    return text;
}
function load(code,requireGraph){
    const mod={exports:{}};
    vm.compileFunction(code,['require','module'])(requireGraph,mod);
    return mod.exports;
}
// Hold the graph builder constant to isolate local path generation and ordering.
const G=load(pinned('road-network','458cafa64f64cdab9bfcaa9332399959abdb53727e3d40697db0cb55da1071f3'));
function solver(text){
    // Attach the exact local polyline before it is reduced to via points.
    // No decision, cost, comparison or ordering logic is replaced.
    const exit='if(out.length===2)break;';
    assert.equal(text.split(exit).length,2);
    return load(text.replace(exit,'out.at(-1).auditPath=path;'+exit),()=>G);
}
const old=solver(pinned('sun-paths','41682f0cb06b4965ddc567c975aa730fd69dde455853dfd57c7c4ac928939484'));
const current=solver(fs.readFileSync(path.join(__dirname,'../js/sun-paths.js'),'utf8'));
const raw=require('node:zlib').gunzipSync(fs.readFileSync(path.join(__dirname,'../tests/fixtures/dc-20261216.osm.json.gz')));
assert.equal(hash(raw),'946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
const c={};c.window=c.self=c;vm.createContext(c);
for(const name of ['nrel-spa','solar-physics'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/'+name+'.js'),'utf8'),c);
const g=G.build({version:1,savedAt:Date.now(),elements:JSON.parse(raw).elements});
const valid=([x,y])=>x>=-77.0516&&x<=-77.0123&&y>=38.89&&y<=38.9057;
const edges=g.edges.filter(e=>valid(e.a)&&valid(e.b)&&!e.service);
const set=new Set(edges),turn=(a,b)=>Math.abs((a.heading-b.heading+540)%360-180)>40?3:0;
for(const e of edges){e.next=g.outgoing(e.to).filter(k=>set.has(k)&&g.permitted(e,k));e.prev=[];}
for(const e of edges)for(const n of e.next)n.prev.push(e);
function fastestPath(start,goal){
    const t=new Map(),q=new G.Heap(),via=new Map();
    function visit(e,cost,next){
        if(cost>=(t.get(e)??Infinity))return;
        t.set(e,cost);q.push({e,cost});via.set(e,next);
    }
    visit(goal,0,null);
    while(q.items.length){
        const {e,cost}=q.pop();if(cost>t.get(e))continue;
        if(e===start)break;
        for(const p of e.prev)visit(p,cost+turn(p,e)+e.seconds*(e===goal?.5:1),e);
    }
    if(!t.has(start))return null;
    const line=[];
    for(let e=start;e;e=via.get(e))line.push(e);
    return {line,time:start.seconds/2+t.get(start)};
}
const mid=e=>e.a.map((k,i)=>(k+e.b[i])/2);
const expanded=process.argv.includes('--reference');
let seed=expanded?846071:1138;
const audit={seed,paths:0,pairsWithAlternatives:0,independent:0,beforeHits:0,afterHits:0,
    pooled:0,beforeMissed:0,afterMissed:0};
// Two Dijkstra trees on directed edges, one prefix and one suffix per
// pivot. All transitions were validated above. This set can miss routes
// requiring multiple deviations, so it is not an optimality certificate.
function referencePaths(start,end,coords,limit){
    function tree(reverse){
        const cost=new Map(),link=new Map(),q=new G.Heap();
        function add(e,t,next){
            if(t>limit+.001||t>=(cost.get(e)??Infinity))return;
            cost.set(e,t);link.set(e,next);q.push({e,cost:t});
        }
        add(reverse?end:start,reverse?0:start.seconds/2,null);
        while(q.items.length){
            const {e,cost:t}=q.pop();
            if(cost.get(e)!==t)continue;
            if(reverse){
                if(e===start)continue;
                for(const p of e.prev)add(p,t+turn(p,e)+e.seconds*(e===end?.5:1),e);
            }else{
                if(e===end)continue;
                for(const n of e.next)add(n,t+turn(e,n)+n.seconds*(n===end?.5:1),e);
            }
        }
        return {cost,link};
    }
    const f=tree(false),r=tree(true),seen=new Set(),out=[];
    for(const [pivot,t] of f.cost){
        if(!r.cost.has(pivot)||t+r.cost.get(pivot)>limit+.001)continue;
        const line=[];
        for(let p=pivot;p;p=f.link.get(p))line.push(p);
        line.reverse();
        for(let p=r.link.get(pivot);p;p=r.link.get(p))line.push(p);
        if(line.length>=300||new Set(line.map(p=>p.to)).size<line.length)continue;
        const key=line.map(e=>e.id).join(',');
        if(seen.has(key))continue;
        seen.add(key);
        assert(line[0]===start&&line.at(-1)===end);
        assert(line.slice(1).every((p,k)=>line[k].next.includes(p)));
        // Same physical separation and maximum point count as a via probe.
        if(!line.slice(1,-1).some(e=>{
            const m=mid(e);
            for(let i=1;i<coords.length;i++)if(G.projection(m,coords[i-1],coords[i]).distance<=32)return false;
            return true;
        }))continue;
        out.push(line);
    }
    return out;
}
const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];
const pairs=new Set(),skipped=new Set(),holdout=process.argv.includes('--holdout');
const fine=process.argv.includes('--ten-second'),target=process.argv.includes('--quick')?10:expanded?20:100;
const record=()=>({times:[],calls:0,probes:0,overLimit:0,stable5:0,stable10:0,weighted5:0,
    weighted10:0,nominal:0,extra:0,weightedSaved:0,distinct:new Set()});
const before=record(),after=record(),suns=new Map();
let comparable=0,lost=0,newlyFound=0,eligible=0,clipped=0;
for(let attempt=0;pairs.size<target&&attempt<2000;attempt++){
    const start=pick(),end=pick(),a=mid(start),b=mid(end),d=G.distance(a,b);
    const key=start.id+'-'+end.id;
    if(d<400||d>1300||pairs.has(key)||skipped.has(key))continue;
    const base=fastestPath(start,end);
    if(!base||base.time>260)continue;
    if(holdout&&skipped.size<100){skipped.add(key);continue;}
    const extra=D.limit('auto',base.time),coords=[a,...base.line.slice(0,-1).map(e=>e.b),b];
    const route={geometry:{coordinates:coords},duration:base.time};
    // The first probe covers 1.5 km on either side. Do not score a partial
    // corridor against a complete trip. Replace it before testing either solver.
    if(old.section(coords).d>=3000){skipped.add(key);clipped++;continue;}
    pairs.add(key);
    const pool=expanded?referencePaths(start,end,coords,base.time+extra):[];
    audit.paths+=pool.length;
    if(pool.length)audit.pairsWithAlternatives++;
    // The same directed half-edge snaps as route-gate.cjs isolate search
    // from GPS and snap ambiguity. A probe may trim the span, so verify it.
    const scope={...g,edges,outgoing:n=>g.outgoing(n).filter(e=>set.has(e)),
        snap:p=>p===a||p===b?[{edge:p===a?start:end,t:.5}]:[]};
    function recover(path){
        assert(G.distance(path[0],a)<.01&&G.distance(path.at(-1),b)<.01);
        assert(G.distance(start.b,path[1])<.01);
        const line=[start];
        for(const pt of path.slice(2,-1)){
            const e=line.at(-1).next.find(e=>G.distance(e.b,pt)<.01);
            assert(e,'disconnected or forbidden turn');line.push(e);
        }
        assert(line.at(-1).next.includes(end),'illegal final turn');
        return line.concat(end);
    }
    for(let month=0;month<12;month++)for(const hour of [13,20]){
        const dt=holdout?Date.UTC(2026,month,7,hour,hour===13?15:45):Date.UTC(2026,month,16,hour,30);
        function score(e,t){
            const time=dt+(fine?Math.round(t/10)*10000:Math.floor(t/60)*60000+30000);
            if(!suns.has(time)){
                const date=new Date(time),sun=c.SolarPhysics.spaPosition(date,38.898,-77.032);
                suns.set(time,{sun,beam:c.SolarPhysics.birdClearSky(sun,date,{})});
            }
            const {sun,beam}=suns.get(time);
            return {glare:c.SolarPhysics.drivingGlare(e.heading,sun,beam,0).glareRisk,direct:Math.min(1,beam.dni/600)};
        }
        function metrics(line,offset){
            let t=0,g=0,run=0,max=0,strong=0,prev=null;
            for(const e of line){
                const travel=e.seconds*(e===start||e===end?.5:1);
                const risk=e.tunnel?0:score(e,offset+t+travel/2).glare;
                g+=risk*travel;
                if(risk>.45){strong+=travel;run+=travel;max=Math.max(run,max);}else run=0;
                t+=travel+(prev?turn(prev,e):0);prev=e;
            }
            return {t,g,max,strong};
        }
        const shifts=[0,-300,300,-600,600],ref=shifts.map(o=>metrics(base.line,o));
        assert(Math.abs(ref[0].t-base.time)<1e-5);
        if(ref[0].strong>=10)eligible++;
        const useful=(v,k)=>ref[k].strong-v.strong>=10-1e-6&&v.max<=ref[k].max+.5&&v.g<=ref[k].g+.01;
        function compare(s,stats){
            const t=performance.now();
            const output=s.probes(scope,route,(e,t)=>{stats.calls++;return score(e,t);},{
                mode:'glareFree',weight:75,extra,scoreBucketSec:fine?0:60
            });
            stats.times.push(performance.now()-t);
            assert(output.length<=2);
            if(!output.length)return null;
            // Only one local probe would get the first remote verification slot.
            stats.probes++;
            const line=recover(output[0].auditPath);
            const samples=shifts.map(o=>metrics(line,o));
            const dt=samples[0].t-base.time;
            assert(dt>=-.001);
            // Local estimates may propose an over-budget corridor. Never
            // reward one until its complete travel time passes this check.
            if(dt>extra+.001){stats.overLimit++;return false;}
            const ok=samples.map(useful);
            const benefit=samples.map((v,k)=>ref[k].g-v.g);
            if(ok[0])stats.nominal++;
            if(!ok.slice(0,3).every(Boolean))return false;
            stats.stable5++;stats.distinct.add(key);stats.extra+=dt;stats.weightedSaved+=benefit[0];
            if(Math.min(...benefit.slice(0,3))>=1)stats.weighted5++;
            if(ok.every(Boolean)){
                stats.stable10++;
                if(Math.min(...benefit)>=1)stats.weighted10++;
            }
            return true;
        }
        // Alternate order so one version does not always pay warm-up costs.
        let was,now;
        if(hour===13){was=compare(old,before);now=compare(current,after);}
        else{now=compare(current,after);was=compare(old,before);}
        if(was!==null&&now!==null)comparable++;
        if(was&&!now)lost++;if(!was&&now)newlyFound++;
        if(expanded){
            const times=shifts.slice(0,3);
            const feasible=times.every((_,k)=>ref[k].strong>=10-1e-6)&&pool.some(line=>
                times.every((shift,k)=>{
                    const v=metrics(line,shift);
                    assert(v.t>=base.time-.001&&v.t<=base.time+extra+.001);
                    return useful(v,k);
                }));
            if(feasible){
                audit.independent++;
                if(was)audit.beforeHits++;
                if(now)audit.afterHits++;
            }
            if(feasible||was||now){
                audit.pooled++;
                if(!was)audit.beforeMissed++;
                if(!now)audit.afterMissed++;
            }
        }
    }
}
function summarize(stats){
    const {times,distinct,...rest}=stats;
    times.sort((a,b)=>a-b);
    return {...rest,distinct:distinct.size,p50ms:times[Math.floor(times.length*.5)],
        p95ms:times[Math.floor(times.length*.95)],totalMs:times.reduce((a,b)=>a+b,0)};
}
console.log(JSON.stringify({edges:edges.length,clockSec:fine?10:60,holdout,clipped,pairs:pairs.size,cases:after.times.length,
    eligible,comparable,newlyFound,lost,before:summarize(before),after:summarize(after),reference:expanded?audit:undefined},null,2));
assert.equal(pairs.size,target);assert.equal(after.times.length,target*24);
