// node tools/replay-refresh-122.cjs region.osm.pbf <ZIP or folder> ...
// Offline sensitivity test. Simulate a fresh automatic cache and transfer
// ledger per trip, no manual pack, foreground, no provider failures. Mock
// worker latency, NOT phone processing times. The app schedules, budgets,
// crops, encodes and validates each response. Use cold immediate route
// checks to isolate coverage from speculative branch preparation.
// Prints aggregates only. Local response JSON sizes are not mobile bytes.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const {initSpa}=require('./device-conditions.cjs');
const {extract}=require('./replay-device-auto.cjs');
const prior=require('./replay-branches-117.cjs'),tool=require('./compare-recovery-122.cjs');
const tag='app-v1.3.121',MiB=1048576;

// Read the local region once. The envelope only controls source indexing.
// Every response below is reselected by the actual request rectangles.
function region(source,trips){
    let s=90,w=180,n=-90,e=-180;
    for(const trip of trips)for(const r of trip.routes)for(const [x,y] of r.coordinates||[]){
        s=Math.min(s,y);w=Math.min(w,x);n=Math.max(n,y);e=Math.max(e,x);
    }
    const dx=.015/Math.cos(Math.max(Math.abs(s),Math.abs(n))*Math.PI/180);
    s-=.015;n+=.015;w-=dx;e+=dx;
    assert(s>=-76&&n<=76&&w>=-180&&e<=180&&n>s&&e>w);
    const boxes=[];
    for(let y=s;y<n;y+=.08)for(let x=w;x<e;x+=.08){
        boxes.push([y,x,Math.min(y+.08,n),Math.min(x+.08,e)]);
        assert(boxes.length<=32,'Split into smaller regions');
    }
    return {bounds:[s,w,n,e],...extract(source,[{boxes,sites:true}])[0]};
}

// Match extract-device-auto.py including relevant restriction members,
// optional parking/building outlines and stable ID ordering.
function index({bounds,elements}){
    const nodes=new Map(),ways=new Map(),relations=[],grid=new Map(),sites=new Map();
    const key=(x,y)=>Math.floor(y*500)*1000000+Math.floor(x*500);
    const highway=/^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$/;
    const put=(map,k,v)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(v);};
    for(const x of elements){
        if(x.type==='node')nodes.set(x.id,x);
        else if(x.type==='relation')relations.push(x);
        else if(x.type==='way'){
            ways.set(x.id,x);
            if(highway.test(x.tags?.highway))for(const n of x.nodes){
                const p=nodes.get(n);
                put(grid,key(p.lon,p.lat),[p,x.id]);
            }
            if(!x.tags?.highway&&x.nodes.length<=128&&x.nodes[0]===x.nodes.at(-1)&&
                (Object.hasOwn(x.tags||{},'building')||['parking','fuel'].includes(x.tags?.amenity)))
                for(const n of x.nodes)put(sites,n,x.id);
        }
    }
    return job=>{
        const roads=new Set();
        for(const [s,w,n,e] of job.need){
            assert(s>=bounds[0]&&w>=bounds[1]&&n<=bounds[2]&&e<=bounds[3]);
            for(let y=Math.floor(s*500);y<=Math.floor(n*500);y++)
                for(let x=Math.floor(w*500);x<=Math.floor(e*500);x++)
                    for(const [p,k] of grid.get(y*1000000+x)||[])
                        if(s<=p.lat&&p.lat<=n&&w<=p.lon&&p.lon<=e)roads.add(k);
        }
        const members=new Set(roads),points=new Set();
        const rels=relations.filter(r=>r.members.some(m=>m.type==='way'&&roads.has(m.ref)));
        for(const r of rels)for(const m of r.members){
            if(m.type==='node')points.add(m.ref);
            if(m.type==='way'&&ways.has(m.ref))members.add(m.ref);
        }
        if(!job.compact&&job.need.length<=16&&job.limit>=3*MiB&&job.room>=MiB)
            for(const id of roads)for(const n of ways.get(id).nodes){
                const t=nodes.get(n).tags||{};
                const entrance=t.amenity==='parking_entrance'||((Object.hasOwn(t,'entrance')||t.barrier==='entrance')&&
                    (t.motor_vehicle==='yes'||t.motorcar==='yes'));
                if(entrance)for(const site of sites.get(n)||[])members.add(site);
            }
        const asc=(a,b)=>a-b;
        const local=[...members].sort(asc).map(id=>ways.get(id));
        for(const w of local)for(const n of w.nodes)points.add(n);
        return {elements:[...points].sort(asc).map(id=>nodes.get(id)).concat(local,rels)};
    };
}

function engine(before,baselineTag=tag){
    const src=before?execFileSync('git',['show',baselineTag+':js/auto-roads.js'],{cwd:__dirname,encoding:'utf8',windowsHide:true}):
        fs.readFileSync(require.resolve('../js/auto-roads'),'utf8');
    const get=before?prior.baseline(baselineTag,['branch-preparation','branch-schedule']):name=>require('../js/'+name.replace(/^\.\//,''));
    const factory=vm.compileFunction(src,['module','require','setTimeout','clearTimeout','Date','fetch']);
    return {get,factory,before};
}

const flush=()=>new Promise(done=>setImmediate(done));
async function run({session,routes,rows},{get,factory},delay,crop){
    const G=get('road-network'),D=get('device-routing'),motion=get('moving-recovery').create();
    const timers=new Map(),storage=new Map(),prepared=new WeakMap();
    const stats={requests:0,commits:0,fails:0,bytes:0,accepted:0,canceled:0,fallback:0};
    const outcomes=[],timings=[];
    let clock=session.started,meta,pack,enabled=true,graph,index=0,payload;
    const schedule=(f,dt)=>{const k=++index;timers.set(k,{at:clock+dt,f});return k;};
    const mod={exports:{}};
    factory(mod,get,schedule,k=>timers.delete(k),{now:()=>clock},async()=>new Response(payload));
    const roads=mod.exports;
    async function tick(end){
        while(timers.size){
            const [k,task]=[...timers].sort((x,y)=>x[1].at-y[1].at)[0];
            if(task.at>end)break;
            timers.delete(k);
            clock=task.at;
            await task.f();
            await flush();
        }
        clock=end;
    }
    function worker(){
        let timer;
        return {
            terminate(){if(timers.delete(timer))stats.canceled++;},
            postMessage({prepare,stored,other}){
                assert(!other);
                const prev=stored?pack:null;
                stats.requests++;
                timer=schedule(async()=>{
                    payload=JSON.stringify(crop(prepare));
                    let msg;
                    try{
                        msg=await roads.prepare(prepare,prev);
                        const body=await G.decodePack(msg.stored);
                        assert.equal(body.sha256,msg.meta.sha256);
                        prepared.set(msg.meta,body);
                        stats.bytes+=msg.length;
                        stats.compressed=(stats.compressed||0)+msg.meta.disk;
                        if(msg.escape)stats.identified=(stats.identified||0)+1;
                        if(prepare.escape)stats.extensions=(stats.extensions||0)+1;
                        if(prepare.fallback&&JSON.stringify(msg.meta.boxes)===JSON.stringify(prepare.fallback))stats.fallback++;
                    }catch(e){
                        if(!['ROAD_PACK_TOO_LARGE','EMPTY_ROAD_PACK','INCOMPLETE_ROAD_PACK','CONFLICTING_ROAD_PACK']
                            .includes(e.message))throw e;
                        msg={error:e.message};
                    }
                    this.onmessage({data:msg});
                },delay);
            }
        };
    }
    const ctrl=roads.create({
        now:()=>clock,allowed:()=>enabled,worker,areas:()=>[meta,null],key:()=>'auto',
        storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
        ready:()=>Promise.resolve(),room:()=>3*MiB,
        commit(){return {done:Promise.resolve(),tx:{abort(){}}};},
        accept(m){meta=m;pack=prepared.get(m);assert(pack);graph=null;stats.commits++;},
        notify(v){if(v==='failed')stats.fails++;}
    });
    const timeline=[...routes.map((r,i)=>({at:r.at,i,kind:'plan'})),...rows.map(fix=>({at:fix.at,fix,kind:'fix'})),
        ...(session.guidance?.events||[]).filter(e=>['power','turn-lead','reroute-start','reroute-ready',
            'reroute-deferred','route-match'].includes(e.kind))].sort((a,b)=>a.at-b.at);
    let line,end,progress,turn,fix,pending=false,confirmed=false;
    for(const e of timeline){
        if(timers.size)await tick(e.at);else clock=e.at;
        if(e.kind==='power'){
            enabled=e.mode!=='reduced';ctrl.refresh();
        }else if(e.kind==='plan'){
            line=routes[e.i].truncated?null:routes[e.i].coordinates;
            end=line?.at(-1);turn=progress=undefined;
            if(line)ctrl.select(line);
        }else if(e.kind==='route-match')confirmed=e.confirmed||e.reroute;
        else if(e.kind==='turn-lead'){
            if(Number.isFinite(progress)&&Number.isFinite(e.meters))turn=progress+e.meters;
        }else if(e.kind==='fix'){
            fix=e.fix;motion.observe(fix);
            if(!line||!prior.point(fix).every(Number.isFinite))continue;
            const p=prior.projection(line,fix,progress);
            progress=p.progress;
            if(fix.valid)ctrl.advance(progress);
            if(!enabled||confirmed||pending||!fix.valid||!Number.isFinite(progress))continue;
            const state=motion.request(clock);
            if(state?.track&&state.origin&&(p.gap>Math.max(8,1.5*state.origin.accuracy)||turn>progress&&turn-progress<200)){
                ctrl.ahead(state.track);await flush();
            }
        }else if(e.kind==='reroute-start'){
            pending=true;
            if(e.reason!=='off-route'||!fix||clock-fix.at>2000||!end||
                !prior.point(fix).every(Number.isFinite)||fix.accuracy>20)continue;
            if(!graph&&pack){
                const wall=Date.now();
                graph=G.build({...pack,savedAt:wall},wall,{device:true});D.prime(graph);
            }
            // Snapshot capabilities belong to each engine, regardless of which side runs first.
            const tail=get('branch-schedule').remainder?.(line,progress);
            const route=tail?{plan:(g,a,b,o)=>D.plan(g,a,b,{...o,rejoinLine:tail})}:D;
            const decision=graph?prior.evaluate(route,graph,fix,clock,end,motion.request(clock),true,null):
                {accepted:false,why:'pack-unavailable'};
            if(Number.isFinite(decision.ms))timings.push(decision.ms);
            if(decision.trace?.rejoinEdges)stats.rejoined=(stats.rejoined||0)+1;
            const ok=decision.accepted;
            if(!ok){
                const key='declined-'+(decision.denied||decision.why);
                stats[key]=(stats[key]||0)+1;
            }
            stats.accepted+=+ok;outcomes.push(ok);
        }else pending=false;
    }
    ctrl.reset();
    return {stats,outcomes,timings};
}

async function compare(trips,data,delays=[5000,10000,20000],baselineTag=tag,reverse=false,targetTag){
    initSpa();
    // For release comparisons load both tagged snapshots through the same VM.
    const engines=[engine(true,baselineTag),engine(!!targetTag,targetTag)],crop=index(data),results=[];
    for(const delay of delays){
        const totals=[{},{}],times=[[],[]];
        let gained=0,lost=0,paired=0;
        for(const trip of trips){
            const rows=[];
            for(const i of reverse?[1,0]:[0,1]){
                const arm=engines[i];
                const {stats,outcomes,timings}=await run(trip,arm,delay,crop);
                times[i].push(...timings);
                for(const [k,v] of Object.entries(stats))totals[i][k]=(totals[i][k]||0)+v;
                rows[i]=outcomes;
            }
            const [a,b]=rows;
            assert.equal(a.length,b.length);
            paired+=a.length;
            gained+=a.filter((v,i)=>!v&&b[i]).length;
            lost+=a.filter((v,i)=>v&&!b[i]).length;
        }
        assert(paired>0);
        const [before,after]=totals;
        for(const arm of totals)assert.equal(paired,arm.accepted+Object.entries(arm)
            .reduce((sum,[key,n])=>sum+(key.startsWith('declined-')?n:0),0));
        for(const [i,t] of times.entries()){
            t.sort((a,b)=>a-b);
            totals[i].p95ms=Math.round(t[Math.ceil(t.length*.95)-1]*10)/10;
        }
        results.push({delay,paired,before,after,gained,lost});
    }
    return {tag:baselineTag,...(targetTag?{targetTag}:{}),asOf:data.asOf,trips:trips.length,results};
}
module.exports={compare,region,engine,index,run};
if(require.main===module){
    (async()=>{
        const [source,...inputs]=process.argv.slice(2),trips=tool.load(inputs);
        const report=await compare(trips,region(source,trips));
        console.log(JSON.stringify(report,null,2));
        if(report.results.some(r=>r.lost))process.exitCode=2;
    })().catch(()=>{
        console.error('Check local git tag, complete ZIPs, osmium and a single compact region (32 tiles maximum).');
        process.exitCode=1;
    });
}
