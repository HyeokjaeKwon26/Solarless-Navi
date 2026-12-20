'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const G=require('../js/road-network');
const D=require('../js/device-routing');

const node=(id,lon,lat,tags)=>({type:'node',id,lon,lat,tags});
const way=(id,nodes,tags)=>({type:'way',id,nodes,tags:{name:'Road '+id,highway:'residential',...tags}});
const rule=(kind,via,extra={},to=20)=>({type:'relation',id:55,tags:{type:'restriction',restriction:kind,...extra},
    members:[{role:'from',type:'way',ref:10},...via.map(ref=>({role:'via',type:ref<10?'node':'way',ref})),
        {role:'to',type:'way',ref:to}]});
const graph=(extra=[],pack={})=>G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],
    elements:[node(1,0,0),node(2,.001,0),node(3,.002,0),node(4,.001,.001),
        way(10,[1,2]),way(20,[2,4]),way(30,[2,3]),...extra],...pack},Date.now(),{device:true});
const start=[.0003,0],end=[.001,.0008],east=[.0018,0];
const base=(g,s=start,t=end,opts={})=>D.plan(g,s,t,opts)?.routes[0];

test('device steps partition the exact route, with turn cost, names and directed maneuvers',()=>{
    const g=graph(),r=base(g);
    assert.ok(r.device&&!r.offline);
    const steps=r.legs[0].steps;
    assert.deepEqual(steps.map(s=>s.maneuver.type),['depart','turn','arrive']);
    assert.equal(steps[1].maneuver.modifier,'left');
    assert.equal(steps[1].maneuver.bearing_after,0);
    assert.deepEqual(steps[1].maneuver.location,g.nodes.get(2));
    assert.deepEqual(steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),r.geometry.coordinates);
    assert.ok(Math.abs(r.duration-r.distance*3.6/25-3)<.001);
    assert.equal(steps.reduce((n,s)=>n+s.duration,0),r.duration);
    assert.equal(base(g,[.0001,0],[.0009,0]).legs[0].steps.length,2);
    assert.equal(base(g,start,end,{heading:270}),undefined);
    assert.equal(base(g,start,end,{heading:NaN}),undefined);
    assert.equal(base(g,start,[.0013,.0008]),undefined);
    assert.equal(base(g,[.0003,.00013],end),undefined);
});

test('unbranched bends do not invent turns; ambiguous parallels and equal exits defer',()=>{
    const nodes=[node(1,0,0),node(2,.001,0),node(3,.001,.001)];
    const elements=[...nodes,way(10,[1,2],{name:'Broadway'}),way(11,[2,3],{name:'Broadway'})];
    const r=base(graph([],{elements}));
    assert.deepEqual(r.legs[0].steps.map(s=>s.maneuver.type),['depart','arrive']);
    const ambiguous=graph([node(5,0,.00005),node(6,.001,.00005),way(90,[5,6])]);
    assert.equal(base(ambiguous,[.0003,.00002],end),undefined);
    const split=graph([node(5,.002,.00014),way(90,[2,5])]);
    assert.equal(base(split,start,east),undefined);
});

test('node-only and node-no restrictions never become a device turn, including timed ones',()=>{
    assert.equal(base(graph([rule('no_left_turn',[2])])),undefined);
    const only=graph([rule('only_left_turn',[2])]);
    assert.equal(base(only,start,east),undefined);
    assert.ok(base(only));
    const timed=graph([rule(undefined,[2],{'restriction:conditional':'no_left_turn @ (Mo-Fr 07:00-09:00; PH off)'})]);
    assert.equal(base(timed),undefined);
    assert.ok(base(timed,start,east));
    const timedOnly=graph([rule(undefined,[2],{'restriction:conditional':'only_left_turn @ (Mo-Fr 07:00-09:00)'})]);
    assert.equal(base(timedOnly,start,east),undefined);
    assert.equal(base(timedOnly),undefined);
    const mixed=graph([rule(undefined,[2],{'restriction:conditional':'no_left_turn @ (Mo); only_right_turn @ (Tu)'})]);
    assert.equal(base(mixed,start,east),undefined);
    assert.equal(base(graph([rule('no_left_turn',[2],{},99)]),start,east),undefined);
    assert.equal(base(graph([rule('no_left_turn',[6])])),undefined);
});

test('restricted via-way chains block the entry, leaving independent through movements intact',()=>{
    const elements=[node(1,0,0),node(2,.001,0),node(3,.002,0),node(4,.002,.001),node(5,.001,-.001),
        node(6,.0015,0),way(10,[1,2]),way(20,[3,4]),way(30,[2,6]),way(31,[6,3]),way(40,[2,5])];
    const before=graph([],{elements});
    const after=graph([],{elements:[...elements,rule('no_left_turn',[30,31])]});
    assert.ok(base(before,start,[.002,.0008]));
    assert.equal(base(after,start,[.002,.0008]),undefined);
    assert.ok(base(after,start,[.001,-.0008]));
    assert.equal(base(graph([],{elements:[...elements,rule('only_left_turn',[30,31])]}),start,[.001,-.0008]),undefined);
    assert.equal(base(graph([],{elements:[...elements,rule('no_left_turn',[30,80])]}),start,[.001,-.0008]),undefined);
    const road=[node(1,0,0),node(2,.001,0),node(3,.002,0),way(10,[1,2,3]),rule('no_u_turn',[2],{},10)];
    const straight=graph([],{elements:road});
    assert.ok(base(straight,start,east));
    assert.equal(straight.permitted(straight.edges[0],straight.edges[1]),false);
});

test('unverified access, one-way, node, toll, ramp and coverage conditions fail closed',()=>{
    const build=(tags={},at={})=>graph([],{elements:[node(1,0,0),node(2,.001,0,at),node(3,.002,0),
        way(10,[1,2,3],tags)]});
    for(const tags of [{oneway:'-1'},{highway:'service'},{'motorcar:forward':'no'},
        {junction:'roundabout'},{highway:'trunk_link'},{'maxheight':'2.0'},{highway:'motorway'}]) {
        assert.equal(base(build(tags),start,east),undefined,JSON.stringify(tags));
    }
    for(const tags of [{motor_vehicle:'private'},{vehicle:'destination'},{'motorcar:conditional':'yes @ (Sa-Su)'}]) {
        assert.equal(base(build({},tags),start,east),undefined);
    }
    for (const g of [build({toll:'yes'}),build({'toll:motorcar':'yes'}),build({}, {barrier:'toll_booth'})]) {
        assert.ok(base(g,start,east));
        assert.equal(base(g,start,east,{tollFree:true}),undefined);
    }
    const clipped=graph([],{bounds:[-.01,-.01,.01,.002]});
    assert.equal(base(clipped,start,east),undefined);
    const boxes=[[-.006,-.01,.006,.00088],[-.006,.00119,.006,.01]];
    assert.equal(base(graph([],{boxes}),start,east),undefined);
    assert.equal(base(graph([],{boxes,elements:[node(1,0,0),node(3,.002,0),way(10,[1,3])]}),start,east),undefined);
});

test('same-name split with a tiny straight way near an endpoint still attaches to the correct link',()=>{
    const g=graph([],{elements:[node(1,0,0),node(2,.001,0),node(3,.002,0),
        way(10,[1,2],{name:'Broadway'}),way(20,[2,3],{name:'Broadway'})]});
    assert.ok(base(g,[.00099,0],east));
});

test('directionless origin keeps the exact projection before a continuous one-way bend',()=>{
    const m=n=>n/111195,point=(id,x,y)=>node(id,m(x),m(y));
    const a=[0,m(4)],bend=[m(6.5),0];
    const check=({angle=39,extra=[],tags={},heading}={})=>{
        const theta=angle*Math.PI/180;
        const x=6.5+9*Math.cos(theta),y=-9*Math.sin(theta);
        const elements=[point(1,-40,0),point(2,6.5,0),point(3,x,y),point(4,175,y),
            way(10,[1,2,3],{highway:'service',service:'driveway',oneway:'yes',...tags}),
            way(20,[3,4],{oneway:'yes'}),...extra];
        return base(graph([],{elements}),a,[m(155),m(y)],{heading});
    };
    const r=check();
    assert.ok(r);
    assert(G.distance(r.geometry.coordinates[0],[0,0])<.001);
    assert.deepEqual(r.geometry.coordinates[1],bend);
    assert.deepEqual(r.geometry.coordinates,r.legs[0].steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)));
    for(const change of [
        {heading:90},{angle:60},{tags:{oneway:'no'}},{tags:{oneway:'-1'}},{tags:{access:'private'}},
        {extra:[point(5,6.5,30),way(30,[2,5])]},
        {extra:[point(5,6.5,30),way(30,[5,2],{oneway:'yes'})]},
        {extra:[point(5,6.5,30),way(30,[5,2],{access:'private'})]},
        {extra:[point(5,-40,9),point(6,40,9),way(30,[5,6])]},
        {extra:[point(5,2,-20),point(6,2,20),way(30,[5,6],{bridge:'yes'})]},
        {extra:[rule('no_straight_on',[3])]}
    ])assert.equal(check(change),undefined,JSON.stringify(change));
});

// The chord is shortest. A shallow triangular bypass adds about 4.5%.
function corridorCase({boxes=true,gap=false,unsupported=false,height=.0005,scale=1,tags={},extra=[],planner=D}={}){
    const point=(id,x,y=0)=>node(id,x*scale,y*scale);
    const street=(id,path,attributes)=>way(id,path,{maxspeed:scale>1?'5':'25',oneway:'yes',...attributes});
    const bounds=[-.02,-.02,.02,.02];
    const pack={bounds,elements:[point(1,-.002),point(2,-.0015),point(3,.0015),point(4,.002),point(5,0,height),
        street(10,[1,2]),street(20,[2,3],unsupported?{highway:'service'}:{}),
        street(30,[2,5,3],tags),street(40,[3,4]),...extra]};
    if(boxes)pack.boxes=gap?[[-.003,-.004,.004,.00029],[-.003,-.00029,.004,.004],[.00004,-.004,.004,.004]]:[bounds];
    const g=graph([],pack);
    return opts=>planner.plan(g,[-.0018*scale,0],[.0018*scale,0],opts);
}

test('bounded corridor retry repairs a clipping gap or unsupported chord, keeping regular plans unchanged',()=>{
    for (const why of ['route-coverage','unsupported-road']){
        const call=corridorCase({gap:why==='route-coverage',unsupported:why==='unsupported-road'});
        const decisions=[];
        const out=call({onDecision:r=>decisions.push(r)});
        assert.deepEqual(decisions,['ready']);
        const retry=out.corridorRetry;
        assert.equal(retry.reason,why);
        assert.ok(retry.extraSec/retry.referenceSec>.04&&retry.extraSec/retry.referenceSec<.05);
        assert.equal(retry.limitSec,retry.referenceSec*.1);
        assert.ok(out.routes[0].geometry.coordinates.some(p=>p[1]===.0005));
        assert.equal(call({detour:0}),null);
        assert.equal(call({detour:'0'}),null);
        assert.equal(call({maxExtraSec:0}),null);
        assert.equal(call({maxExtraSec:2}),null);
        assert.ok(call({maxExtraSec:3}));
    }
    const area=corridorCase({boxes:false,unsupported:true});
    assert.equal(area().corridorRetry.reason,'unsupported-road');
    assert.equal(area({detour:0}),null);
    assert.equal(area({maxExtraSec:2}),null);
    assert.equal(corridorCase({boxes:false,unsupported:true,height:.0007})(),null);
    assert.equal(corridorCase()().corridorRetry,undefined);
    assert.equal(corridorCase({boxes:false})().corridorRetry,undefined);
    assert.equal(corridorCase({unsupported:true,scale:5})(),null); // >60 s
    assert.equal(corridorCase({unsupported:true,height:.0007})(),null); // >10%
});

test('recovery may spend more of the chosen detour budget but must certify the bypass',()=>{
    const attempt=corridorCase({unsupported:true,height:.0007});
    assert.equal(attempt(),null);
    const out=attempt({recovery:true});
    assert.equal(out.corridorRetry.reason,'unsupported-road');
    assert.ok(out.corridorRetry.extraSec>out.corridorRetry.referenceSec*.1);
    assert.ok(out.corridorRetry.extraSec<=Math.min(120,out.corridorRetry.referenceSec*.25));
    for(const opts of [{detour:0},{maxExtraSec:1},{detour:'0'}])
        assert.equal(attempt({recovery:true,...opts}),null);
    assert.equal(corridorCase({unsupported:true,height:.0015})({recovery:true}),null);
    for(const change of [{tags:{toll:'yes'}},{tags:{motorcar:'private'}},{tags:{oneway:'-1'}},
        {extra:[rule('no_left_turn',[2],{},30)]},{extra:[node(6,0,.0006),way(50,[2,6])]}])
        assert.equal(corridorCase({unsupported:true,...change})({recovery:true,tollFree:true}),null);
});

test('corridor retry keeps original branch geometry, access, connectivity, toll and turn restrictions',()=>{
    for(const change of [
        {tags:{toll:'yes'}},{tags:{motorcar:'private'}},{tags:{oneway:'-1'}},
        {tags:{highway:'motorway_link'}},{extra:[rule('no_left_turn',[2],{},30)]},
        {extra:[rule('only_straight_on',[2],{},20)]},
        {extra:[node(6,0,.0006),way(50,[2,6])]} // ambiguous branch still visible to final certification
    ])for(const boxes of [true,false])assert.equal(corridorCase({boxes,unsupported:true,...change})({tollFree:true}),null);
    const reasons=[];
    const call=corridorCase({height:.0002});
    assert.equal(call({onDecision:r=>reasons.push(r)}),null);
    assert.deepEqual(reasons,['turn-ambiguity']);
});

test('retry and solar alternatives share one allowance, including a final guard against an over-budget label',()=>{
    let ceiling;
    const context={RoadGraph:G,DetourPolicy:require('../js/detour-policy'),
        SolarPhysics:{spaPosition:()=>({altitude:20}),birdClearSky:()=>({dni:500})},
        SunPaths:{obstacles:()=>()=>0,search(g,a,b,score,opt){
            ceiling=opt.maxSeconds;
            const edges=[10,60,40].flatMap(id=>g.edges.filter(e=>e.way===id));
            const time=edges.reduce((s,e)=>s+e.seconds*(e.way===60?1:.6),0);
            return [{edgeIds:edges.map(e=>e.id),time}];
        }}};
    vm.runInNewContext(readFileSync('js/device-routing.js','utf8'),context);
    const run=corridorCase({unsupported:true,planner:context.DeviceRouting,
        extra:[node(6,0,-.00054),way(60,[2,6,3],{oneway:'yes'})]});
    const request={mode:'glareFree',dateMs:Date.now()};
    const strict=run({...request,maxExtraSec:2.8});
    assert.equal(ceiling,strict.corridorRetry.referenceSec+2.8);
    assert.equal(strict.routes.length,1);
    const relaxed=run({...request,maxExtraSec:4});
    assert.equal(ceiling,relaxed.corridorRetry.referenceSec+4);
    assert.equal(relaxed.routes.length,2);
    assert.ok(relaxed.routes[1].duration>relaxed.corridorRetry.referenceSec+2.8);
});

test('device planner caps time, retires on abort or supersession, reuses a graph and never downloads a new area',async()=>{
    const workers=[],reasons=[];
    class Worker {
        constructor(){this.sent=[];workers.push(this);}
        postMessage(msg){this.sent.push(msg);}
        terminate(){this.closed=true;}
        answer(){const id=this.sent.at(-1).id;this.onmessage?.({data:{id,plan:null,reason:'turn-ambiguity'}});}
    }
    let downloads=0;
    const window={RoadGraph:G};
    vm.runInNewContext(readFileSync('js/road-pack.js','utf8'),{window,Worker,setTimeout,clearTimeout,
        AbortSignal,URLSearchParams,TextDecoder,TextEncoder,fetch:async()=>{
            downloads++;return new Response(JSON.stringify({elements:graph().pack.elements}));
        }});
    const r=window.RoadPack,a={lng:start[0],lat:0},b={lng:end[0],lat:end[1]};
    const options={onDecision:k=>reasons.push(k)};
    assert.equal(await r.devicePlan(a,b,options),null);
    assert.equal(downloads,0);
    await r.corridor([0,0],true);
    assert.ok(r.canPlanDevice(a,b));assert.equal(r.canPlanDevice({...a,accuracy:45},b),false);
    const track=[-1000,-500,0].map(dt=>({...a,at:Date.now()+dt}));
    const first=r.devicePlan(a,b,{...options,track,recovery:true});
    assert.equal(workers[0].sent[0].options.recovery,true);
    assert.deepEqual(workers[0].sent[0].options.track,track);
    let busy;
    assert.equal(await r.devicePlan(a,b,{observation:true,onDecision:k=>{busy=k;}}),null);
    assert.equal(busy,'busy');
    assert.equal(workers[0].closed,undefined);
    workers[0].answer();assert.equal(await first,null);
    const second=r.devicePlan(a,b,{...options,track:[...track,{...a,lng:0,at:Date.now()}]});
    assert.equal(workers[0].sent[1].options.track,undefined);
    assert.equal(workers[0].sent[1].options.recovery,false);
    assert.equal(workers.length,1);assert.ok(workers[0].sent[0].pack);assert.ok(!workers[0].sent[1].pack);
    const controller=new AbortController(),third=r.devicePlan(a,b,{...options,signal:controller.signal});
    assert.equal(await second,null);assert.equal(workers[0].closed,true);
    controller.abort();assert.equal(await third,null);assert.ok(workers[1].closed);
    assert.equal(await r.devicePlan(a,b,{...options,timeoutMs:1}),null);
    assert.ok(workers[2].closed);
    assert.deepEqual(reasons,['no-coverage','turn-ambiguity','superseded','cancelled','time-limit']);
    assert.equal(downloads,1);
});

async function storedSession(options={}) {
    const {createHash,webcrypto}=require('node:crypto');
    const r=1500/111195, saved={...graph().pack,bounds:[-r,-r,r,r]};
    if(options.large)saved.padding='x'.repeat(options.large);
    if(options.dense)while(saved.elements.length<=18000)saved.elements.push({type:'note'});
    if(options.expired)saved.savedAt-=8*86400000;
    saved.sha256=createHash('sha256').update(JSON.stringify([saved.bounds,saved.elements])).digest('hex');
    if(options.corrupt)saved.elements[0].lon=0.005;
    const calls={opened:0,created:0,builds:0,reads:0,messages:[],terminated:0,deadlines:[],events:[]};
    const timers=new Map(),listeners={};
    function request(result){
        const req={result};queueMicrotask(()=>req.onsuccess?.());return req;
    }
    let release;
    function database(worker){
        return {open:()=>request({session:worker?0:++calls.opened,close(){},transaction(){
            const tx={objectStore:()=>({delete(){},clear(){},get:key=>{
                if(key!=='local')return request(null);
                if(!worker)return request(saved);
                calls.reads++;
                // Hold the worker's IndexedDB read until after the first route
                // request to force a race with the foreground warm-up.
                const req={result:saved};
                release=()=>req.onsuccess();
                return req;
            }})};
            queueMicrotask(()=>tx.oncomplete?.());
            return tx;
        }})};
    }
    class Worker {
        constructor(){
            calls.created++;
            this.self={postMessage:data=>this.onmessage?.({data})};
            vm.runInNewContext(readFileSync('js/road-network-worker.js','utf8'),{
                self:this.self,importScripts(){},indexedDB:database(true),TextEncoder,crypto:webcrypto,
                RoadGraph:{build(...args){calls.builds++;return G.build(...args);}},DeviceRouting:D
            });
        }
        postMessage(data){calls.messages.push(data);calls.events.push(data.prime?'prime':'route');this.self.onmessage({data});}
        terminate(){calls.terminated++;}
    }
    const doc={readyState:options.early?'loading':'interactive',visibilityState:options.hidden?'hidden':'visible',body:{classList:{contains:k=>options.style===k}},
        addEventListener:(k,f)=>{listeners[k]=f;},getElementById:()=>null};
    const window={document:doc,navigator:{deviceMemory:options.memory,connection:{saveData:options.saveData}},
        localStorage:{getItem:()=>options.manual?'true':null}};
    const context={window,document:doc,RoadGraph:G,Worker,indexedDB:database(false),crypto:webcrypto,TextEncoder,
        OfflineCatalog:{build(){calls.events.push('catalog');return [];}},
        setTimeout:(f,ms)=>{calls.deadlines.push(ms);timers.set(f,ms);return f;},clearTimeout:id=>timers.delete(id)};
    if(options.early)Object.assign(window,{RoadGraph:G,PlaceLibrary:{},OfflineCatalog:context.OfflineCatalog});
    vm.runInNewContext(readFileSync('js/road-pack.js','utf8'),context);
    assert.equal(calls.opened,options.early?1:0);
    const api=window.RoadPack;
    await Promise.all([api.init(),api.init()]);await api.init();
    assert.equal(calls.opened,1);
    return {api,calls,timers,release:()=>release(),hide:()=>{doc.visibilityState='hidden';listeners.visibilitychange();},
        show:()=>{doc.visibilityState='visible';listeners.visibilitychange();}};
}

test('foreground guidance keeps one verified graph beyond the search idle window, releasing it on heat, hide or arrival',async()=>{
    const resource={memory:4,large:2200000,dense:true};
    const {api,calls,timers,release,hide,show}=await storedSession(resource);
    const a={lng:start[0],lat:0},b={lng:end[0],lat:end[1]};
    api.guidance(a,{lng:2,lat:2});
    assert.equal(calls.created,0);
    api.guidance(a,b);
    assert.equal(calls.created,1);
    assert.ok([...timers.values()][0]>45000);
    const first=api.devicePlan(a,b,{timeoutMs:280});
    await new Promise(resolve=>setImmediate(resolve));
    release();
    assert.equal((await first).source,'device');
    assert.equal((await api.devicePlan(a,b,{timeoutMs:280})).source,'device');
    assert.equal(calls.builds,1);assert.equal(calls.reads,1);
    assert.equal(timers.size,1);assert.ok([...timers.values()][0]>45000);
    hide();assert.equal(calls.terminated,1);
    show();assert.equal(calls.created,2);
    resource.style='thermal-reduced';api.refreshGuidance();
    assert.equal(calls.terminated,2);
    resource.style='battery-saver-active';api.refreshGuidance();
    assert.equal(calls.created,2);
    resource.style=null;api.refreshGuidance();assert.equal(calls.created,3);
    api.guidance(null,null);assert.equal(calls.terminated,3);
    assert.equal(timers.size,0);
    api.warmForSearch();assert.deepEqual([...timers.values()],[45000]);
    api.guidance(a,b);assert.equal(calls.created,4);
    assert.ok([...timers.values()][0]>45000);
    await api.clear();assert.equal(calls.terminated,4);
});

test('guidance does not reserve memory on constrained phones or interrupt a running route on stop',async()=>{
    const a={lng:start[0],lat:0},b={lng:end[0],lat:end[1]};
    for(const options of [{memory:1},{memory:2,large:1700000},{memory:4,large:3300000},{saveData:true},{style:'pip-mode'}]){
        const s=await storedSession(options);s.api.guidance(a,b);
        assert.equal(s.calls.created,0);
    }
    const s=await storedSession({memory:4});
    s.api.guidance(a,b);
    const flight=s.api.devicePlan(a,b);
    s.api.guidance(null,null);
    assert.equal(s.calls.terminated,0);
    s.release();
    assert.equal((await flight).source,'device');
    assert.equal(s.calls.terminated,1);
});

test('small verified pack warms once, immediate request joins the pending build and idle worker retires',async()=>{
    const {api,calls,timers,release}=await storedSession({memory:2,large:1200000,early:true});
    assert.deepEqual(calls.events,['prime','catalog']);
    const a={lng:start[0],lat:0},b={lng:end[0],lat:end[1]};
    const route=api.devicePlan(a,b,{timeoutMs:280});
    assert.equal(calls.created,1);
    assert.equal(calls.reads,1);
    assert.ok(calls.messages[0].stored);
    assert.equal(calls.messages[1].stored,undefined);
    release();
    assert.equal((await route).source,'device');
    assert.equal((await api.devicePlan(a,b)).source,'device');
    assert.equal(calls.builds,1);
    assert.equal(calls.reads,1);
    assert.deepEqual(calls.deadlines,[45000,280,45000,650,45000]);
    assert.deepEqual([...timers.values()],[45000]);
    [...timers.keys()][0]();
    assert.equal(calls.terminated,1);
});

test('warm-up skips constrained launches, oversized and invalid packs; hide and delete cancel it',async()=>{
    const large=await storedSession({memory:4,large:2200000,dense:true});
    assert.equal(large.calls.created,0);
    large.api.warmForSearch();large.api.warmForSearch();
    assert.equal(large.calls.created,1);
    large.hide();
    assert.equal(large.calls.terminated,1);
    for(const options of [{hidden:true},{large:2*1048576},{expired:true},{corrupt:true},{memory:1},
        {memory:2,large:1572864},{dense:true},{style:'thermal-reduced'},
        {style:'battery-saver-active'},{manual:true},{saveData:true},{style:'pip-mode'}]){
        const {calls}=await storedSession(options);
        assert.equal(calls.created,0,JSON.stringify(options));
    }
    const first=await storedSession();
    first.hide();
    assert.equal(first.calls.terminated,1);
    const second=await storedSession();
    await second.api.clear();
    assert.equal(second.calls.terminated,1);
    assert.equal(second.api.pack,null);
});
