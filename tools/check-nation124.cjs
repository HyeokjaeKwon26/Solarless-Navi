#!/usr/bin/env node
// node tools/check-nation124.cjs ASSET_DIRECTORY
// node tools/check-nation124.cjs --fixture     (check sampling only)
// Public place probes, no network. Grid reachability is independent of the
// planner, but uses its same coarse data. Neither proves real driving access.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {gunzipSync}=require('node:zlib'), {createHash}=require('node:crypto');
const {places,pairs,koreanRegions,source}=require('../tests/fixtures/nation124.json');

const positive=['withinState','interstate','transcontinental','korea','jeju','alaska','hawaii','bridgeAndTunnel'];
const negative=['disconnected','nearWater','crossAtlas','abroad','border','short'];
const bounds={us:[-126,24,-66,50],kr:[124,32,132,39],ak:[-192,51,-129,72],hi:[-178,18,-154,29]};
const area=key=>key.split('/')[0];
const atlas=key=>area(key)==='US.AK'?'ak':area(key)==='US.HI'?'hi':
    key.startsWith('US.')?'us':key.startsWith('KR.')?'kr':null;
const point=key=>places[key].slice(0,2);
const longitude=x=>x>=168?x-360:x;
const cell=([x,y])=>[Math.floor(longitude(x)*10), Math.floor(y*10)];
const isPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&
    Math.abs(p[0])<=180&&Math.abs(p[1])<=90;
function km([x,y],[X,Y]){
    const d=Math.PI/180;
    const h=Math.sin((Y-y)*d/2)**2+Math.cos(y*d)*Math.cos(Y*d)*Math.sin((X-x)*d/2)**2;
    return 12742*Math.asin(Math.sqrt(h));
}
function validateSample(){
    const ids=new Set(),used=new Set(),unique=new Set(),areas=new Set();
    const states='AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
    assert.equal(Object.keys(koreanRegions).length,17);
    assert.deepEqual(Object.keys(pairs).sort(),[...positive,...negative].sort());
    for(const [key,row] of Object.entries(places)){
        assert(row.length===3&&isPoint(point(key))&&Number.isSafeInteger(row[2])&&row[2]>0,key);
        assert(!ids.has(row[2]),key);ids.add(row[2]);
    }
    for(const [category,group] of Object.entries(pairs)){
        assert(group.length,category);
        for(const pair of group){
            const [a,b]=pair,id=pair.slice().sort().join('|');
            assert(pair.length===2&&a!==b&&places[a]&&places[b]&&!unique.has(id),id);
            unique.add(id);used.add(a);used.add(b);
            assert.equal(km(point(a),point(b))<12,category==='short',id);
            if(positive.includes(category)){
                assert(atlas(a)&&atlas(a)===atlas(b),id);
                assert.notDeepEqual(cell(point(a)),cell(point(b)),id);
                areas.add(area(a));areas.add(area(b));
            }
            if(category==='withinState')assert.equal(area(a),area(b),id);
            if(category==='interstate')assert.notEqual(area(a),area(b),id);
            if(category==='crossAtlas')assert.notEqual(atlas(a),atlas(b),id);
        }
    }
    assert.equal(used.size,ids.size);
    assert.deepEqual(areas,new Set([...states.map(k=>'US.'+k),...Object.keys(koreanRegions)]));
    assert.deepEqual(new Set(pairs.withinState.map(([a])=>area(a))),
        new Set(states.filter(k=>!['DC','AK','HI'].includes(k)).map(k=>'US.'+k)));
    const longPairs=positive.reduce((n,k)=>n+pairs[k].length,0);
    assert(longPairs>=200);
    return {places:used.size,uniquePairs:unique.size,longPairs,negativePairs:unique.size-longPairs,
        states:50,dc:true,koreanRegions:17,credit:source.credit};
}

// NRA1 stores eight unsigned byte planes from E to NE to N and around.
// Index the original planes directly, without any app routing helpers.
const vectors=[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
function readAtlas(folder,region){
    const compressed=fs.readFileSync(path.join(folder,'nation-'+region+'.gz'));
    const [x,y,X,Y]=bounds[region].map(n=>n*10),w=X-x,h=Y-y,size=w*h;
    const blob=gunzipSync(compressed,{maxOutputLength:24+8*size});
    assert.equal(blob.toString('ascii',0,4),'NRA1');
    assert.deepEqual([4,8,12,16,20].map(i=>blob.readInt32LE(i)),[10,x,y,w,h]);
    assert.equal(blob.length,24+8*size);
    const planes=blob.subarray(24);
    function index([u,v]){
        assert(Number.isInteger(u)&&Number.isInteger(v)&&x<=u&&u<X&&y<=v&&v<Y,'cell outside '+region);
        return (v-y)*w+u-x;
    }
    const shifts=vectors.map(([dx,dy])=>dy*w+dx);
    for(let j=0;j<planes.length;j++){
        if(!planes[j])continue;
        const i=j%size,k=Math.floor(j/size);
        assert(planes[j]<=191&&(planes[j]&63)>0,'invalid crossing byte');
        index([x+i%w+vectors[k][0],y+Math.floor(i/w)+vectors[k][1]]);
    }
    // For null results, distinguish absent directed connections from missed
    // paths in the compressed grid. A represented path can still cross water.
    function reachable(start,end){
        const a=index(cell(start)),b=index(cell(end)),seen=new Uint8Array(size),q=new Int32Array(size);
        seen[a]=1;q[0]=a;
        for(let i=0,last=1;i<last;i++){
            const u=q[i];
            if(u===b)return true;
            for(let k=0;k<8;k++){
                if(!planes[k*size+u])continue;
                const v=u+shifts[k];
                if(!seen[v]){seen[v]=1;q[last++]=v;}
            }
        }
        return false;
    }
    function verify(start,end,out){
        assert.equal(out.advisory,true);
        for(const key of ['steps','geometry','coordinates','duration','eta','turns'])
            assert(!(key in out),'guidance field '+key);
        assert(Array.isArray(out.cells)&&out.cells.length>1,'missing corridor cells');
        assert.deepEqual(out.cells[0],cell(start));
        assert.deepEqual(out.cells.at(-1),cell(end));
        assert(Array.isArray(out.points)&&out.points.length===out.cells.length-1&&out.points.every(isPoint),'invalid points');
        assert.equal(new Set(out.cells.map(c=>c.join(','))).size,out.cells.length,'loop in corridor cells');
        for(let i=1;i<out.cells.length;i++){
            const a=out.cells[i-1],b=out.cells[i];
            assert(Array.isArray(b)&&b.length===2);
            const u=index(a);index(b);
            const k=vectors.findIndex(([dx,dy])=>a[0]+dx===b[0]&&a[1]+dy===b[1]);
            const evidence=planes[k*size+u];
            assert(k>=0&&evidence,'no directed crossing '+a+' -> '+b);
            // Check the shared side and occupied bin for each degree grid
            // transition. A diagonal transition has one shared corner.
            const [px,py]=out.points[i-1];
            for(const [j,value] of [longitude(px),py].entries()){
                const expected=a[j]===b[j]?a[j]+((evidence&63)-.5)/63:Math.max(a[j],b[j]);
                assert(Math.abs(value*10-expected)<1e-8,'incorrect crossing '+a+' -> '+b);
            }
        }
    }
    return {bytes:Uint8Array.from(compressed).buffer,verify,reachable,
        sha256:createHash('sha256').update(compressed).digest('hex')};
}

async function main(){
    const folder=process.argv[2],sample=validateSample();
    if(folder==='--fixture'){
        console.log(JSON.stringify({fixtureOnly:true,sample},null,2));return;
    }
    assert(folder,'Usage: node tools/check-nation124.cjs ASSET_DIRECTORY | --fixture');
    const N=require('../js/nation-atlas.js'),grids={},assets={};
    const file=path.join(folder,'nation-manifest.json');
    const manifest=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
    for(const key of Object.keys(bounds)){
        const grid=grids[key]=readAtlas(folder,key);
        assets[key]={bytes:grid.bytes.byteLength,sha256:grid.sha256};
        if(manifest){
            const id='nation-'+key,record=manifest.regions[key].files[id];
            assert.deepEqual(manifest.regions[key].bounds,bounds[key]);
            assert.equal(record.name,id+'.gz');
            assert.equal(record.bytes,assets[key].bytes);
            assert.equal(record.sha256,assets[key].sha256);
        }
    }
    const failures=[],categories={},origins={},foreignBounds={},suppressed=[],misses=[],foreignAdmitted=[];
    function checkRegion(name,p,expected){
        const actual=N.region(p);
        if(actual!==expected)failures.push({name,expected,actual});
    }
    for(const key of Object.keys(places)){
        const p=point(key);
        if(atlas(key))checkRegion(key,p,atlas(key));
        else {
            // A bounding rectangle may include foreign settlements. Record
            // these separately. They still may not produce a domestic hint.
            const hit=N.region(p);
            if(hit!==null)foreignBounds[key]=hit;
            if(!Object.values(bounds).some(([x,y,X,Y])=>x<=p[0]&&p[0]<X&&y<=p[1]&&p[1]<Y))
                checkRegion(key,p,null);
        }
    }
    const controls=[
        ['identical','us',[-71.05,42.35],[-71.05,42.35]],
        ['below12km','kr',[126.98,37.50],[126.98,37.60790]],
        ['shortAcrossCell','us',[-71.0001,42.36],[-70.9999,42.36]],
        ['sameCellOver12km','us',[-74.099,40.701],[-74.001,40.799]],
        ['emptyOcean','us',[-73.31,31.37],[-70.52,31.85]],
        ['oceanToLand','kr',[130.35,35.70],point('KR.10/Busan')],
        ['dateLine','ak',[179.8,52.55],[-179.8,52.55]]
    ];
    for(const [name,,a,b] of controls){
        if(name==='below12km'){
            // Move the end a few metres within the same Seoul cell. A
            // disconnected grid would otherwise pass the rejection test.
            const above=[126.98,37.60793];
            assert(km(a,b)<12&&km(a,above)>12);
            assert.deepEqual(cell(b),cell(above));
            for(const [p,q] of [[a,above],[above,a]]){
                const hint=await N.plan(p,q,grids.kr.bytes);
                if(!hint)failures.push({name:'above12km',start:p,end:q});
                else grids.kr.verify(p,q,hint);
            }
        }
        if(name==='sameCellOver12km'){
            assert(km(a,b)>12);
            assert.deepEqual(cell(a),cell(b));
        }
    }
    checkRegion('positiveAleutianLongitude',[179.8,52.55],'ak');
    for(const p of [null,[],[NaN,42],[-71,Infinity],[181,52],[0,-91],[0,0],[37.5,127]])
        checkRegion('invalid or unsupported '+JSON.stringify(p),p,null);

    let hints=0,held=0,crossings=0;
    async function probe(category,a,b,grid,start,end,want,compare){
        const row=categories[category]??={expected:want?'hint':'null',tested:0,hints:0,held:0};
        const id=a+' -> '+b;
        row.tested++;
        const origin=want?(origins[area(a)]??={tested:0,hints:0}):null;
        if(origin)origin.tested++;
        try{
            const admitted=typeof N.area==='function'?N.area(start,end)!==null:undefined;
            if(admitted&&(category==='border'||category==='abroad'))foreignAdmitted.push(id);
            const out=await N.plan(start.slice(),end.slice(),grid.bytes);
            if(out===null){
                row.held++;
                if(!want)held++;
                const connected=compare&&grid.reachable(start,end);
                if(want)misses.push({category,id,admitted,connected,
                    reason:admitted===false?'admission rejected':connected?'directed path present':'no directed grid path'});
                else if(connected)suppressed.push(id);
                return;
            }
            row.hints++;
            if(!want){failures.push({category,id,reason:'unexpected hint'});return;}
            grid.verify(start,end,out);
            origin.hints++;hints++;crossings+=out.points.length;
        }catch(err){failures.push({category,id,reason:err.message});}
    }
    for(const [category,group] of Object.entries(pairs)){
        const want=positive.includes(category);
        for(const [u,v] of group){
            for(const [a,b] of [[u,v],[v,u]]){
                // Even unsupported foreign-to-foreign requests receive a
                // valid payload, so a missing buffer cannot explain a null.
                const grid=grids[atlas(a)||atlas(b)||'us'];
                await probe(category,a,b,grid,point(a),point(b),want,
                    want||category==='disconnected'||category==='nearWater');
            }
        }
    }
    for(const [name,region,start,end] of controls){
        await probe('synthetic',name,'forward',grids[region],start,end,false,false);
        await probe('synthetic',name,'reverse',grids[region],end,start,false,false);
    }
    const report={sample,assets,checkedManifest:manifest?.tag??null,
        scope:'Directed advisory hints only. No driving, turn, ETA or detailed road validation.',
        expectedHintDirections:2*sample.longPairs,verifiedGridHints:hints,verifiedCrossingOccurrences:crossings,
        expectedNullDirections:2*(sample.negativePairs+controls.length),observedExpectedNulls:held,
        categories,positiveDirectionsByOrigin:Object.fromEntries(Object.entries(origins).sort()),
        foreignBounds,foreignAdmitted,withheldDespiteGridConnection:suppressed,misses,failures};
    console.log(JSON.stringify(report,null,2));
    if(failures.length||misses.length)process.exitCode=1;
}
main().catch(err=>{console.error(err);process.exitCode=1;});
