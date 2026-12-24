'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),{gunzipSync}=require('node:zlib');
const {createHash,webcrypto}=require('node:crypto');
const A=require('../js/auto-roads'),G=require('../js/road-network'),P=require('../js/journey-preparation');
const read=name=>fs.readFileSync(__dirname+'/../js/'+name,'utf8');
const x=degrees=>({lng:degrees,lat:0});
const node=(id,lon,tags)=>({type:'node',id,lon,lat:0,tags});
const way=(id,nodes)=>({type:'way',id,nodes,tags:{name:'Main',highway:'residential'}});
const overlap=([s,w,n,e],[a,b,c,d])=>s<c&&n>a&&w<d&&e>b;
function snapshot(bounds,elements,age=0){
    const boxes=[bounds],savedAt=Date.now()-age;
    const sha256=createHash('sha256').update(JSON.stringify([bounds,elements,boxes])).digest('hex');
    return {version:1,bounds,boxes,savedAt,elements,sha256};
}
const left=()=>snapshot([-.01,-.012,.01,.003],
    [node(1,-.01),node(2,0),way(1,[1,2])],5000);
const right=(west=-.003)=>snapshot([-.01,west,.01,.012],
    [node(2,0),node(3,.01,{amenity:'parking_entrance',access:'yes'}),way(2,[2,3])]);

test('exposed exits receive extra coverage without widening an entire strip or a compact retry',()=>{
    const line=[[0,0],[.018,0],[.018,.028]];
    const base=P.corridor(line).boxes,area=A.windowAt(line),n=P.samples(line,500).points.length;
    assert.equal(area.boxes.length,base.length);
    for(const [i,b] of base.entries()){
        const c=area.boxes[i];
        assert.ok(c[0]<=b[0]&&c[1]<=b[1]&&c[2]>=b[2]&&c[3]>=b[3]);
    }
    const outward=[base[0][1]-area.boxes[0][1],area.boxes[n-1][2]-base[n-1][2]];
    for(const diff of outward)assert.ok(diff*111195>=60&&diff*111195<=176);
    const retry=A.windowAt(line,0,true);
    assert.ok(retry.boxes.length<=32&&retry.boxes[0][1]>base[0][1]);
    const long=[[0,0],[.08,0],[.16,0],[.24,0]];
    const later=A.windowAt(long,7000);
    assert.ok(later.boxes[0][1]*111195>7000-406);
    assert.ok(later.boxes.at(-1)[3]*111195<18800+406);
});

test('two contributors subtract their actual ground and only the intervening gap is downloaded',()=>{
    const a=left(),b=right(.005);
    const plan=A.plan([[-.007,0],[.007,0]],0,[a,b]);
    assert.equal(new Set([plan.src,plan.other]).size,2);
    assert.ok(plan.need.length&&plan.need.every(box=>box[1]>=.003&&box[3]<=.005));
    assert.ok(plan.need.every(box=>![...a.boxes,...b.boxes].some(r=>overlap(box,r))));
    const fill={elements:[node(11,.0035),node(12,.0045),way(8,[11,12])]};
    const now=Date.now(),result=A.merge(plan.src,fill,plan.boxes,now,plan.other);
    assert.equal(result.savedAt,a.savedAt);
    assert.equal(result.elements.find(n=>n.id===3).tags.amenity,'parking_entrance');
    assert.throws(()=>A.merge(a,fill,plan.boxes,now,{...b,savedAt:now-8*86400000}),/STALE/);
    assert.ok(!A.plan([[-.007,0],[.008,0]],0,[a,right()]).need.length);
    assert.equal(A.plan([[-.007,0],[-.006,0]],0,[a,right()]).other,undefined);
});

test('joint graph preserves age, one-way and conditional restrictions and rejects conflicts, slivers and gaps',()=>{
    const a=left(),b=right(),now=Date.now();
    b.elements.at(-1).tags.oneway='yes';
    b.elements.push({type:'relation',id:17,tags:{type:'restriction','restriction:conditional':'no_left_turn @ (Mo-Fr)'},
        members:[{role:'from',type:'way',ref:1},{role:'via',type:'node',ref:2},{role:'to',type:'way',ref:2}]});
    const before=JSON.stringify([a,b]);
    const merged=A.join(b,a,now),g=G.build(merged,now,{device:true});
    assert.equal(merged.savedAt,a.savedAt);
    assert.equal(g.edges.some(e=>e.from===3),false);
    assert.equal(g.permitted(g.edges.find(e=>e.from===1),g.edges.find(e=>e.to===3)),false);
    assert.equal(JSON.stringify([a,b]),before);
    assert.throws(()=>A.join(a,right(.0025)),/INCOMPATIBLE/);
    assert.throws(()=>A.join(a,right(.004)),/INCOMPATIBLE/);
    assert.throws(()=>A.join(a,{...b,savedAt:now+9999},now),/INCOMPATIBLE/);
    b.elements[0].tags={barrier:'gate'};
    assert.throws(()=>A.join(a,b,now),/CONFLICTING/);
});

test('site polygons use only mapped road entrances, one transfer, no extra pin or compact-retry overhead',async t=>{
    const box=[-.01,-.012,.01,.012],boxes=[box],requests=[];
    const job={need:boxes,boxes,attempts:1,limit:4*1048576,room:3*1048576};
    t.mock.method(globalThis,'fetch',async(_,opts)=>{
        const q=opts.body.get('data');
        requests.push(q);
        const elements=right().elements;
        if(q.includes('way(bn.entries)'))elements.push(
            {type:'node',id:4,lat:.001,lon:.01},{type:'node',id:5,lat:.001,lon:.009},
            {type:'way',id:12,nodes:[3,4,5,3],tags:{amenity:'parking'}});
        return new Response(JSON.stringify({elements}));
    });
    const r=await A.prepare(job);
    const p=r.stored.codec?await G.decodePack(r.stored):r.stored;
    assert.equal(p.elements.find(e=>e.id===12)?.tags.amenity,'parking');
    assert.equal(requests.length,1);
    assert.match(requests[0],/node\(w\.roads\)\[amenity=parking_entrance\]/);
    assert.match(requests[0],/count_members\(\)<=128/);
    assert.equal(requests[0].split(box.join(',')).length,2);
    assert.doesNotMatch(requests[0],/addr:|name=|around:|lat=|lon=/);
    for(const opts of [{compact:true},{limit:2000000},{room:900000},{need:Array(17).fill(box)}]){
        await A.prepare({...job,...opts});
        assert.equal(requests.at(-1),A.query(opts.need||boxes));
    }
    assert.equal(requests.length,5);
});

test('split and reassembled DC road extract has identical OSM elements and directed graph to the full extract',()=>{
    const data=JSON.parse(gunzipSync(fs.readFileSync(__dirname+'/fixtures/dc-20261216.osm.json.gz')));
    const box=[38.89,-77.0516,38.9057,-77.0123],now=Date.now();
    const [s,w,n,e]=box,mid=(w+e)/2;
    const cut=b=>snapshot(b,A.merge(null,data,[b],now).elements);
    const a=cut([s,w,n,mid+.001]),b=cut([s,mid-.001,n,e]);
    const joint=A.join(a,b),full=A.merge(null,data,[box],now);
    const canonical=p=>p.elements.slice().sort((a,b)=>a.type.localeCompare(b.type)||a.id-b.id);
    assert.deepEqual(canonical(joint),canonical(full));
    const edges=p=>G.build(p,Date.now(),{device:true}).edges.map(e=>[e.way,e.from,e.to].join('/')).sort();
    assert.deepEqual(edges(joint),edges(full));
});

// Real worker scripts against the same IndexedDB records as the page.
// No fake route response, server access, or time-based polling.
async function session(a,b){
    function request(result){
        const r={result};queueMicrotask(()=>r.onsuccess?.());return r;
    }
    const meta=b&&{...b,size:2048,entryCount:b.elements.length,disk:1024};
    if(meta)delete meta.elements;
    const db={local:a,automatic:b,'automatic-index':meta};
    const indexedDB={open:()=>request({close(){},transaction(){
        const tx={objectStore:()=>({get:key=>request(db[key]),delete:key=>delete db[key]})};
        queueMicrotask(()=>tx.oncomplete?.());return tx;
    }})};
    const sent=[],imports=[];
    class Worker {
        constructor(){
            const ctx=vm.createContext({indexedDB,TextEncoder,crypto:webcrypto,
                postMessage:data=>this.onmessage?.({data}),importScripts:(...files)=>{
                    for(const name of files){imports.push(name);vm.runInContext(read(name),ctx);}
                }});
            this.ctx=ctx.self=ctx;
            vm.runInContext(read('road-network-worker.js'),ctx);
        }
        postMessage(data){sent.push(data);this.ctx.onmessage({data});}
        terminate(){}
    }
    const document={visibilityState:'hidden',getElementById:()=>null,addEventListener(){}};
    const window={AutoRoads:A,document,localStorage:{getItem:()=>null}};
    vm.runInNewContext(read('road-pack.js'),{Worker,indexedDB,crypto:webcrypto,TextEncoder,window,
        RoadGraph:G,OfflineCatalog:{build:()=>[]},document,setTimeout,clearTimeout});
    await window.RoadPack.init();
    return {api:window.RoadPack,sent,imports};
}

test('eligibility returns only coarse reasons, and a real worker plans across two verified snapshots without a download',async()=>{
    const a=left(),b=right(),{api,sent,imports}=await session(a,b);
    const s=x(-.008),e=x(.008);
    const info=api.deviceEligibility(s,e);
    assert.equal(info.source,'combined');assert.equal(info.eligible,true);
    assert.deepEqual(Object.keys(info).sort(),['boxes','cacheState','eligible','reason','source']);
    assert.equal(api.deviceEligibility(x(-.005),x(-.006)).source,'manual');
    assert.equal(api.deviceEligibility(x(.005),x(.006)).source,'automatic');
    assert.equal(api.deviceEligibility(x(NaN),e).reason,'invalid-location');
    assert.equal(api.deviceEligibility({...s,accuracy:23},e).reason,'gps-accuracy');
    assert.equal(api.deviceEligibility(x(.012),e).reason,'edge-margin');
    assert.equal(api.deviceEligibility(x(1),e).reason,'outside-start');
    assert.equal(api.deviceEligibility(s,x(1)).reason,'outside-end');
    assert.equal(api.deviceEligibility(x(1),x(2)).reason,'outside-both');
    let trace;
    const route=await api.devicePlan(s,{...e,source:'user-pin'},{endpointAccess:true,timeoutMs:1500,
        onDecision:(r,t)=>{trace=t;}});
    assert.equal(route?.source,'device',JSON.stringify(trace));
    assert.equal(route.packSavedAt,a.savedAt);
    assert.equal(sent.length,1);assert.ok(sent[0].stored&&sent[0].other&&!sent[0].pack);
    assert.ok(sent[0].options.endpointAccess&&sent[0].options.endpointExact&&sent[0].options.expandedSearch);
    assert.ok(imports.indexOf('device-endpoints.js')>=0&&imports.indexOf('device-endpoints.js')<imports.indexOf('device-routing.js'));
    assert.ok(trace.stage&&trace.detail&&Number.isInteger(trace.attempts));
    await api.devicePlan(s,e,{observation:true});
    assert.equal(sent[1].stored,undefined);
    assert.equal(sent[1].options.expandedSearch,false);
    assert.equal(sent[1].options.endpointAccess,false);
    await api.clear();
    assert.equal(api.deviceEligibility(s,e).reason,'empty');
});

test('disjoint packs, altered coverage index and conflicting records never supply a route',async()=>{
    const s=x(-.008),e=x(.008),separated=await session(left(),right(.004));
    assert.equal(separated.api.deviceEligibility(s,e).reason,'split-areas');
    assert.equal(await separated.api.devicePlan(s,e),null);
    assert.equal(separated.sent.length,0);
    const bad=right();bad.boxes=[[-.01,-.011,.01,.012]];
    const damaged=await session(left(),bad);
    let reason,trace;
    const opts={onDecision:(r,t)=>{reason=r;trace=t;}};
    assert.equal(await damaged.api.devicePlan(s,e,opts),null);
    assert.equal(reason,'worker-error');assert.equal(trace.detail,'corrupt');
    const conflict=await session(left(),snapshot(right().bounds,[node(2,0,{barrier:'gate'}),node(3,.01),way(2,[2,3])]));
    assert.equal(await conflict.api.devicePlan(s,e,opts),null);
    assert.equal(trace.detail,'snapshot-conflict');
    const expired=await session(snapshot(left().bounds,left().elements,8*86400000),null);
    assert.equal(expired.api.deviceEligibility(s,e).reason,'expired');
    assert.equal(await expired.api.devicePlan(s,e,opts),null);
    assert.equal(reason,'no-coverage');assert.equal(trace.detail,'expired');
});
