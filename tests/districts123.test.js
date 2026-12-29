'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const D=require('../js/road-districts'),G=require('../js/road-network'),A=require('../js/auto-roads'),C=require('../js/atlas-cache');
const now=10000000000,day=86400000;
const meta=(i,extra={})=>({savedAt:now-day,visited:now-i,sha256:String(i).repeat(64),slot:i,
    boxes:[[0,i,.01,i+.01]],disk:500000,size:1200000,entryCount:6000,...extra});
test('bounded archives prioritize proven revisits, without renewing the underlying OSM age',()=>{
    const areas=Array.from({length:6},(_,i)=>meta(i,{regular:i===5}));
    const a=D.keep({...meta(6),visited:undefined},areas,meta(7),now,3*1048576);
    assert.equal(a.rows.length,6);assert.equal(a.move,4);assert(a.rows.includes(areas[5]));
    assert.equal(a.rows.find(r=>r.slot===4).savedAt,now-day);
    assert(!D.rank(areas,now+6*day+1).length);
    assert(!D.rank(areas,now,400000).length);
    assert(!D.keep(meta(2),[],meta(2),now,3000000).rows.length);
    const removed=[];D.prune({delete:k=>removed.push(k)});
    assert.equal(removed.length,7);assert(!removed.includes('local'));
});
test('an older complete district beats two fresh but partial snapshots without a download',()=>{
    const prior=meta(0,{boxes:[[-.01,-.01,.01,.03]]});
    const areas=[meta(1,{boxes:[[-.01,-.01,.01,.005]]}),meta(2,{boxes:[[-.01,.015,.01,.03]]}),prior];
    const result=A.plan([[0,0],[.01,0],[.02,0]],0,areas,now);
    assert.equal(result.src,prior);assert.deepEqual(result.need,[]);
});
test('revisit fills only uncovered ground on the second visit; unsupported or detached areas are ignored',()=>{
    const prior=meta(0),p=[.003,.003];
    assert(!D.home(prior,p,now-day+1));assert(!D.home(prior,[1,1],now));
    const claim=D.home(prior,p,now);
    assert(claim.home&&claim.src===prior&&claim.need.length);
    assert.deepEqual(A.missing(claim.boxes,[...claim.need,...prior.boxes]),[]);
    assert(!D.home({...prior,boxes:claim.boxes},p,now));
    assert(!D.supplement(claim,[[5,5]]));
    const area={need:prior.boxes,boxes:prior.boxes};
    const out=D.supplement(area,[[.0107,.005]]);
    assert.equal(out.boxes.length,2);assert.deepEqual(out.fallback,prior.boxes);
    assert(!D.supplement(area,[[.002,.003]]));
});
test('worker delta round trip preserves exact JSON order, tags, restriction members, uncommon precision and signed ID jumps',async()=>{
    const nodes=Array.from({length:1500},(_,i)=>({type:'node',id:9999999999-i,lat:42.12,lon:-(711234567-i)/1e7}));
    nodes[50].tags={barrier:'gate',motor_vehicle:'no'};
    nodes[70].lat=42.123456789012;
    const obj={savedAt:now,sha256:'b'.repeat(64),boxes:[[42,-72,43,-71]],elements:[...nodes,
      {type:'way',id:92,nodes:[1,3,7],tags:{oneway:'yes',access:'private'}},
      {type:'relation',id:23,members:[{type:'way',ref:92,role:'from'}],tags:{restriction:'no_left_turn'}}]};
    const bytes=Buffer.from(JSON.stringify(obj)),compressed=await G.encodePack(obj,bytes,true);
    assert.equal(compressed.codec,'osm-delta-2');
    assert.equal(JSON.stringify(await G.decodePack(compressed)),JSON.stringify(obj));
    for(const c of [{encoded:compressed.encoded-1},{size:compressed.size-1},{sha256:'a'},{encoded:-1}])
        await assert.rejects(G.decodePack({...compressed,...c}),/CORRUPT_PACK/);
    const old=await G.encodePack(obj,bytes);
    assert.equal(old.codec,'osm-gzip-1');assert.deepEqual(await G.decodePack(old),obj);
});
test('only high-class cut branches produce a prefetch hint, never a drivable connection',()=>{
    const line=[[-.006,0],[.006,0]],boxes=[[ -.003,-.01,.003,.01]];
    const e={id:1,highway:'trunk',length:650,b:[0,.006],heading:0,to:2};
    const graph={nearby:([x])=>Math.abs(x)<.00022?[{edge:e,point:[0,0],distance:6}]:[],outgoing:()=>[],permitted:()=>true};
    const hint=A.escapeHint(graph,boxes,line);
    assert(hint?.at>100);assert.deepEqual(Object.keys(hint).sort(),['at','box']);
    const extra=A.edgePatch({...meta(0),boxes},hint,now);
    assert(extra.escape&&extra.need.length&&extra.boxes.length===2);
    assert.deepEqual(A.missing(extra.boxes,[...boxes,...extra.need]),[]);
    assert(!A.edgePatch(meta(0),{box:[10,10,11,11]},now));
    e.highway='residential';assert(!A.escapeHint(graph,boxes,line));
});
test('atlas pins reject altered data and a malformed release before download',async()=>{
    const asset={bytes:3,sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
    assert(await C.verified(new TextEncoder().encode('abc').buffer,asset));
    assert(!await C.verified(new TextEncoder().encode('abd').buffer,asset));
    assert.deepEqual(C.assets({supports:()=>true},{tag:'../../private'},[[0,0],[1,1]]),[]);
});
