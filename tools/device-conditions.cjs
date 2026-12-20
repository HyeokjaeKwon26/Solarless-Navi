// Deterministic ODs on © OpenStreetMap contributors' 2026-12-16 DC extract.
// Usage: node tools/device-conditions.cjs baseline|candidate [pairs=2000] [workers=4]
// Each successful OD gets both app searches at 24 departure times. An OD
// rejected by time-independent road admission never enters solar search.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const assert=require('node:assert/strict'),zlib=require('node:zlib'),{createHash}=require('node:crypto');
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const repo=path.resolve(__dirname,'..'),tag='app-v1.3.108';
const bounds=[38.89,-77.0516,38.9057,-77.0123];
const hours=[7,8.5,10,13,17,18.5];
const times=[[2,16,5],[4,21,4],[6,21,4],[9,21,4]].flatMap(([m,d,utcOffset])=>
    hours.map(hr=>Date.UTC(2026,m-1,d,utcOffset)+hr*3600000));
const hash=data=>createHash('sha256').update(data).digest('hex');
function fixture(name,digest){
    const raw=zlib.gunzipSync(fs.readFileSync(path.join(repo,'tests/fixtures',name+'.json.gz')));
    assert.equal(hash(raw),digest);
    return JSON.parse(raw);
}
const sites=()=>fixture('dc-scene-20261214','0f001fa73931a4155d2fc275ba4b1cf7eefbb347372a27338d835eddec4b2ae2').buildings;
const roads=()=>fixture('dc-20261216.osm','946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453').elements;
function initSpa(script){
    const ctx={};
    vm.runInNewContext(script||fs.readFileSync(path.join(repo,'js/nrel-spa.js'),'utf8'),ctx);
    globalThis.NrelSpaCore=ctx.NrelSpaCore;
}
const modules=['road-network','device-routing','detour-policy','solar-physics','sun-paths','nrel-spa'];
function source108(ref=tag){
    const read=file=>require('node:child_process').execFileSync('git',['show',ref+':js/'+file+'.js'],
        {cwd:repo,encoding:'utf8',windowsHide:true});
    return Object.fromEntries(modules.map(file=>[file,read(file)]));
}
const implementationHash=source=>hash(modules.map(name=>source?source[name]:
    fs.readFileSync(path.join(repo,'js',name+'.js'),'utf8')).join('\n').replaceAll('\r\n','\n'));
// Keep the tagged graph, solar physics and search dependencies isolated.
function load108(source){
    const cache=new Map();
    function load(file){
        const name=file.replace(/^\.\//,'').replace(/\.js$/,'');
        if(!cache.has(name)){
            assert(Object.hasOwn(source,name));
            const module={exports:{}};
            vm.compileFunction(source[name],['module','require'],{filename:tag+'/'+name+'.js'})(module,load);
            cache.set(name,module.exports);
        }
        return cache.get(name);
    }
    return load;
}
function sample(G,pack,n){
    const inside=([x,y])=>x>=bounds[1]&&x<=bounds[3]&&y>=bounds[0]&&y<=bounds[2];
    const edges=G.build(pack).edges.filter(e=>inside(e.a)&&inside(e.b)&&!e.service);
    assert.equal(edges.length,5140);
    const mid=e=>e.a.map((v,i)=>(v+e.b[i])/2);
    const queries=[],used=new Set();
    let seed=1138;
    const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];
    for(let i=0;queries.length<n&&i<n*100;i++){
        const start=pick(),end=pick(),a=mid(start),b=mid(end),d=G.distance(a,b);
        const key=JSON.stringify([a,b]);
        if(d<400||d>1300||used.has(key))continue;
        used.add(key);used.add(JSON.stringify([b,a]));
        queries.push({a,b,heading:start.heading});
        if(queries.length===200)seed=62833;
        if(queries.length===400)seed=987123;
    }
    assert.equal(queries.length,n);
    return queries;
}
function verify(G,g,plan,a,b,limit,paths,ids,recovery=false){
    const base=plan.routes[0].duration,near=(p,q)=>G.distance(p,q)<.001;
    return plan.routes.map(route=>{
        const line=route.geometry.coordinates,steps=route.legs[0].steps;
        const key=JSON.stringify(line);
        assert(near(line[0],a)&&near(line.at(-1),b));
        assert.equal(steps[0].maneuver.type,'depart');
        assert.equal(steps.at(-1).maneuver.type,'arrive');
        assert(Math.abs(steps.reduce((s,x)=>s+x.duration,0)-route.duration)<.001);
        assert(route.duration>=base-.001&&route.duration<=base+limit('auto',base)+.001);
        if(plan.corridorRetry){
            const {referenceSec,limitSec}=plan.corridorRetry;
            assert(limitSec<=Math.min(recovery?120:60,referenceSec*(recovery ? .25 : .1),limit('auto',referenceSec))+.001);
            assert(route.duration>=referenceSec-.001&&route.duration<=referenceSec+limitSec+.001);
        }
        if(ids.has(key)){
            const index=ids.get(key);
            assert(Math.abs(paths[index].seconds-route.duration)<.001);
            return index;
        }
        let last=null,restriction,seconds=0;
        const segments=[];
        for(let i=1;i<line.length;i++){
            const p=line[i-1],q=line[i],bearing=G.bearing(p,q);
            const hits=(last?g.outgoing(last.to):g.nearby(p).map(h=>h.edge)).filter(e=>
                G.projection(p,e.a,e.b).distance<.001&&G.projection(q,e.a,e.b).distance<.001&&
                Math.abs((bearing-e.heading+540)%360-180)<.1);
            assert.equal(hits.length,1);
            const edge=hits[0],dt=G.distance(p,q)/edge.length*edge.seconds;
            const turn=last&&Math.abs((last.heading-edge.heading+540)%360-180)>40?3:0;
            if(last){assert.equal(last.to,edge.from);assert(g.permitted(last,edge));}
            restriction=g.advance?.(restriction,last,edge);
            assert.notEqual(restriction,false);
            seconds+=dt+turn;
            segments.push([edge.heading,turn,dt]);
            last=edge;
        }
        assert(Math.abs(seconds-route.duration)<.01);
        const index=paths.length;
        paths.push({line,segments,seconds});
        ids.set(key,index);return index;
    });
}
function run({source,count,offset,stride}){
    initSpa(source?.['nrel-spa']);
    const load=source?load108(source):file=>require('../js/'+file);
    const G=load('road-network'),D=load('device-routing'),P=load('detour-policy');
    const pack={version:1,savedAt:Date.now(),bounds,elements:roads()};
    const g=G.build(pack,Date.now(),{device:true}),queries=sample(G,pack,count);
    const solarScene=source?undefined:{buildings:sites(),terrain:[],trees:[]};
    const out=[],elapsed=[],searches={};
    let calls=0;
    for(let i=offset;i<count;i+=stride){
        const q=queries[i],{a,b,heading}=q,paths=[],ids=new Map(),pools=[];
        let reason;
        const result={i,q,paths,pools,millis:[]};
        for(const dateMs of times){
            const row=[];
            for(const mode of ['shade','glareFree']){
                const t=performance.now();
                const plan=D.plan(g,a,b,{heading,mode,dateMs,solarScene,detour:'auto',onDecision:r=>{reason=r;}});
                calls++;
                if(!plan){assert(!pools.length&&!row.length);break;}
                const millis=performance.now()-t;
                elapsed.push(millis);result.millis.push(millis);
                const status=plan.solarSearch?.prior||'no-probe';
                searches[status]=(searches[status]||0)+1;
                assert.notEqual(status,'unavailable');
                const indices=verify(G,g,plan,a,b,P.limit,paths,ids);
                assert.equal(indices[0],0);
                row.push(indices);
            }
            if(!row.length)break;
            pools.push(row);
        }
        assert.equal(pools.length,paths.length?times.length:0);
        out.push({...result,reason});
    }
    parentPort.postMessage({out,elapsed,calls,searches});
}
function parallel(file,data,count,stride){
    assert(Number.isInteger(stride)&&stride>=1&&stride<=16);
    return Promise.all(Array.from({length:stride},(_,offset)=>new Promise((resolve,reject)=>{
        const w=new Worker(file,{workerData:{...data,count,offset,stride}});
        w.on('message',resolve);
        w.on('error',reject);
        w.on('exit',code=>{if(code)reject(new Error('worker exit '+code));});
    })));
}
const cache=path.join(repo,'dist-release','device-conditions-109');
async function main(){
    const [variant,n='2000',workers='4']=process.argv.slice(2),count=Number(n);
    assert(['baseline','candidate'].includes(variant)&&Number.isInteger(count)&&count>0&&count<=2000);
    const source=variant==='baseline'?source108():null;
    const implementation=implementationHash(source);
    const results=await parallel(__filename,{source},count,Number(workers));
    const rows=results.flatMap(r=>r.out).sort((a,b)=>a.i-b.i),t=results.flatMap(r=>r.elapsed).sort((a,b)=>a-b);
    const searches={};
    for(const row of results)for(const [k,v] of Object.entries(row.searches))searches[k]=(searches[k]||0)+v;
    const meta={variant,count,workers:+workers,implementation,searches,odHash:hash(JSON.stringify(rows.map(r=>r.q))),
        calls:results.reduce((n,r)=>n+r.calls,0),accepted:t.length/48,
        certified:rows.reduce((n,r)=>n+r.paths.length,0),transitions:rows.reduce((n,r)=>n+
            r.paths.reduce((s,p)=>s+p.segments.length-1,0),0),
        cpuMs:[.5,.95,.99].map(p=>Math.round(t[Math.floor(t.length*p)]*100)/100),
        admission:Object.fromEntries(Object.entries(Object.groupBy(rows,r=>r.reason)).map(([k,v])=>[k,v.length]))};
    fs.mkdirSync(cache,{recursive:true});
    fs.writeFileSync(path.join(cache,variant+'.json.gz'),zlib.gzipSync(JSON.stringify({meta,times,rows})));
    console.log(JSON.stringify(meta));
}
module.exports={initSpa,sites,cache,times,roadElements:roads,load108,source108,sample,verify,implementationHash};
if(require.main===module){
    if(isMainThread)main().catch(e=>{console.error(e);process.exitCode=1;});
    else run(workerData);
}
