// Run the shipped 108 and working tree planners through their own real Workers
// and isolated browser stores. No remote services, personal drives or GPS.
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {chromium}=require('playwright'),fixture=require('./device-conditions.cjs');
const files=['road-network','offline-catalog','nrel-spa','solar-physics','sun-paths','scene-shadow','road-pack'];
const bounds=[38.89,-77.0516,38.9057,-77.0123],tag='app-v1.3.108';
const root=path.resolve(__dirname,'..');
function assets(baseline){
    const data=new Map([['/',[
        '<!doctype html><meta charset=utf-8><body>',
        ...files.map(f=>'<script src="/js/'+f+'.js"></script>')
    ].join('')]]);
    for(const name of [...files,'device-routing','detour-policy','road-network-worker']){
        const file='js/'+name+'.js';
        data.set('/'+file,baseline?require('node:child_process').execFileSync(
            'git',['show',tag+':'+file],{cwd:root,windowsHide:true}):fs.readFileSync(path.join(root,file)));
    }
    return data;
}
function summary(rows){
    const groups=Object.groupBy(rows,r=>r.reason);
    const times=rows.filter(r=>r.routes).map(r=>r.ms).sort((a,b)=>a-b);
    return {
        requested:rows.length,accepted:times.length,
        reasons:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),
        medianP95maxMs:[.5,.95,1].map(f=>times[Math.min(times.length-1,Math.floor(times.length*f))]),
        prior:rows.filter(r=>r.prior==='evaluated').length,
        withAdditional:rows.filter(r=>r.additional>0).length,
        additional:rows.reduce((n,r)=>n+(r.additional||0),0),
        routes:rows.reduce((n,r)=>n+r.routes,0)
    };
}
async function run(browser,baseline,sample){
    const data=assets(baseline);
    const server=http.createServer((req,res)=>{
        if(!data.has(req.url)){res.writeHead(404);res.end();return;}
        res.setHeader('Content-Type',req.url==='/'?'text/html':'application/javascript');
        res.end(data.get(req.url));
    });
    await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
    const context=await browser.newContext();
    try{
        const page=await context.newPage(),errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        await page.goto('http://127.0.0.1:'+server.address().port+'/');
        const rows=await page.evaluate(async({pack,queries,buildings})=>{
            const request=r=>new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
            const write=async(name,version,store,key,value)=>{
                const r=indexedDB.open(name,version);
                r.onupgradeneeded=()=>{
                    const bucket=r.result.createObjectStore(store);
                    if(store==='tiles'){
                        bucket.createIndex('bytes','bytes');bucket.createIndex('lastAccess','lastAccess');
                        r.result.createObjectStore('manifests');
                    }
                };
                const db=await request(r);
                await new Promise((ok,fail)=>{
                    const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value,key);
                    tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);
                });
                db.close();
            };
            await write('solarless-road-pack',1,'packs','local',pack);
            const start=performance.now();
            let bytes=0;
            if(SunPaths.createAtlas){
                const builder=SunPaths.createAtlas();
                for(const b of buildings)builder.building(b);
                const value=builder.finish(),key='device:solar-prior:1';
                bytes=value.byteLength;
                await write('solarless-scene-cache',2,'tiles',key,
                    {key,value,bytes,lastAccess:Date.now(),expiresAt:Date.now()+3600000});
            }
            const fixtureMs=Math.round(performance.now()-start);
            const t=performance.now();
            await RoadPack.init();
            if(!RoadPack.pack)throw Error('Saved graph unavailable');
            const initMs=Math.round(performance.now()-t);
            const ask=async({a,b,heading},timeoutMs)=>{
                let reason;
                const before=performance.now();
                const plan=await RoadPack.devicePlan({lng:a[0],lat:a[1]},{lng:b[0],lat:b[1]},
                    {timeoutMs,heading,dateMs:Date.UTC(2026,1,16,13,30),mode:'shade',detour:'auto',onDecision:r=>{reason=r;}});
                return {reason,ms:Math.round((performance.now()-before)*10)/10,routes:plan?.routes?.length||0,
                    prior:plan?.solarSearch?.prior,additional:plan?.solarSearch?.additional};
            };
            const first=await ask(queries[3],650);
            const history={departure:[],recovery:[]};
            for(let i=0;i<queries.length;i++){
                for(const n of i%2?[650,280]:[280,650]){
                    history[n===650?'departure':'recovery'].push(await ask(queries[i],n));
                }
            }
            return {bytes,deviceMemory:navigator.deviceMemory,visibility:document.visibilityState,first,initMs,fixtureMs,...history};
        },sample);
        assert.deepEqual(errors,[]);
        return rows;
    }finally{
        await context.close();
        server.close();
    }
}
async function main(){
    const pack={version:1,bounds,boxes:[bounds],savedAt:Date.now(),elements:fixture.roadElements()};
    pack.sha256=crypto.createHash('sha256').update(JSON.stringify([bounds,pack.elements,pack.boxes])).digest('hex');
    const sample={pack,queries:fixture.sample(require('../js/road-network'),pack,200),buildings:fixture.sites()};
    const browser=await chromium.launch({headless:true});
    try{
        const a=await run(browser,true,sample),b=await run(browser,false,sample);
        const report={chromium:browser.version(),source:tag,variant:'working tree',conditions:'DC 02/16 08:30 ET, 200 pairs, stored corridor box, shade'};
        const compact=r=>({...r,departure:summary(r.departure),recovery:summary(r.recovery)});
        report.baseline=compact(a);report.candidate=compact(b);
        for(const k of ['departure','recovery']){
            const common=r=>r[k].filter((_,i)=>a[k][i].routes&&b[k][i].routes);
            report[k+'Common']=[summary(common(a)),summary(common(b))];
            assert(!b[k].some(r=>r.reason==='worker-error'));
        }
        assert(report.candidate.departure.withAdditional>0);
        assert.equal(report.candidate.recovery.prior,0);
        const dir=path.join(root,'dist-release','qa109');
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(path.join(dir,'solar-worker-109.json'),JSON.stringify(report,null,2));
        console.log(JSON.stringify(report,null,2));
    }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
