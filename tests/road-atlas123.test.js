'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),{gzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const moduleCode=fs.readFileSync(require.resolve('../js/road-atlas'),'utf8');
const index=require('../js/road-atlas-index');
const cell=([x,y])=>Math.floor(y*111195/5000)*100000+Math.floor(x*82000/5000);
const start=[-71.412,42.3],end=[-71.145,42.3],enter=[-71.411,42.3],exit=[-71.146,42.3];
const via=[-71.281,42.3];
const bytes=(type,items)=>Buffer.from(new type(items).buffer);
const ints=items=>bytes(Uint32Array,items);
function record(key,points,rows,ports){
    const edges=rows.flat();
    const offsets=[0];
    for(const row of rows)offsets.push(offsets.at(-1)+row.length);
    const data=Buffer.concat([ints([key,points.length,edges.length,0]),
        bytes(Int32Array,points.flat().map(x=>Math.round(x*1e7))),
        bytes(Int32Array,ports||[]),ints(offsets),bytes(Uint16Array,edges.map(e=>e.to))]);
    return Buffer.concat([data,Buffer.alloc((8-data.length%8)%8),bytes(Float64Array,edges.map(e=>e.m))]);
}
function fixture({shared=false,badPort=false,badCost=false,badTo=false}={}){
    const files=new Map(),requested=[];
    function file(name,type,...records){
        const blob=gzipSync(Buffer.concat([ints([0x31544152,type,records.length,0]),...records]));
        files.set(name,blob);
        return {name,bytes:blob.length,sha256:createHash('sha256').update(blob).digest('hex')};
    }
    assert.equal(cell(start),cell(enter));assert.equal(cell(end),cell(exit));
    const root=file('index',1,record(0,[enter,via,exit],
        [[{to:badTo?3:1,m:badCost?NaN:12000}],[{to:2,m:9000}],[]]));
    const a=record(cell(start),[start,enter],[[{to:1,m:91}],[]],[-1,badPort?2:0]);
    const b=record(cell(end),[exit,end],[[{to:1,m:97}],[]],[2,-1]);
    const c=record(cell(via),[via],[[]],[1]);
    const parts=shared?[file('both',2,a,b),file('via',2,c)]:
        [file('start',2,a),file('end',2,b),file('via',2,c)];
    const dynamic={format:1,index:root,parts,
        cells:{[cell(start)]:0,[cell(end)]:shared?0:1,[cell(via)]:parts.length-1}};
    const mod={exports:{}};
    vm.compileFunction(moduleCode,['module','require'])(mod,()=>dynamic);
    function load(asset){requested.push(asset.name);return files.get(asset.name);}
    return {atlas:mod.exports,requested,load};
}
test('the pinned portal atlas covers MA only and its initial read is bounded',()=>{
    const atlas=require('../js/road-atlas');
    assert.equal(atlas.supports([-71.12,42.35],[-71.8,42.26]),true);
    assert.equal(atlas.supports([-71.12,42.35],[-71.13,42.36]),false);
    assert.equal(atlas.cellFor([-77,38.9]),null);
    assert.equal(atlas.packageFor(0),null);
    assert(index.parts.length>0&&Object.keys(index.cells).length>0);
    const all=[index.index,...index.parts];
    assert.equal(new Set(all.map(p=>p.name)).size,all.length);
    for(const a of all){
        assert.match(a.name,/^atlas-ma-1(?:-\d{3})?\.gz$/);
        assert.match(a.sha256,/^[a-f0-9]{64}$/);
    }
    for(const val of Object.values(index.cells))assert(index.parts[val]);
    const largest=index.parts.map(p=>p.bytes).sort((a,b)=>b-a).slice(0,2);
    assert(index.index.bytes+largest.reduce((a,b)=>a+b,0)<=2*1048576);
});
test('the endpoint shards supply directional hints only, with no detailed middle request',async()=>{
    for(const shared of [true,false]){
        const {atlas,load,requested}=fixture({shared});
        const result=await atlas.plan(start,end,load);
        assert.equal(result?.distanceM,21188);
        assert.equal(result.advisory,true);
        assert.deepEqual(result.cells,[cell(start),cell(via),cell(end)]);
        assert.equal(result.points.length,5);
        assert.deepEqual(requested,shared?['index','both']:['index','start','end']);
        for(const key of ['steps','coordinates','geometry','duration','guidance'])assert(!(key in result));
        assert.equal(await atlas.plan(end,start,load),null);
    }
});
test('expired, unsupported and aborted requests stop before subsequent reads',async()=>{
    const {atlas,load,requested}=fixture();
    const ctrl=new AbortController();
    for(const options of [{deadline:0},{signal:AbortSignal.abort()}]){
        assert.equal(await atlas.plan(start,end,load,options),null);
    }
    for(const p of [null,[-74,38],[NaN,42],[-71.411,42.3],['-71.145',42.3]]){
        assert.equal(await atlas.plan(start,p,load),null);
    }
    assert.deepEqual(requested,[]);
    assert.equal(await atlas.plan(start,end,a=>{ctrl.abort();return load(a);},{signal:ctrl.signal}),null);
    assert.deepEqual(requested,['index']);
});
test('digest mismatch, missing shards and structurally invalid directed edges fail closed',async()=>{
    const {atlas,load,requested}=fixture();
    assert.equal(await atlas.plan(start,end,a=>{
        const d=Buffer.from(load(a));d[12]^=1;return d;
    }),null);
    assert.deepEqual(requested,['index']);
    assert.equal(await atlas.plan(start,end,a=>a.name==='end'?null:load(a)),null);
    for(const option of ['badCost','badTo','badPort']){
        const f=fixture({[option]:true});
        assert.equal(await f.atlas.plan(start,end,f.load),null);
    }
    assert.equal(await atlas.plan([-71.413,42.32],end,load),null);
});
