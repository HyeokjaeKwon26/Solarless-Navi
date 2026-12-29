#!/usr/bin/env node
// From a project checkout: node tools/nation-holdout124.cjs ASSET_DIR [cities1000.zip]
// Freeze all draws before reading the atlas. No endpoint names, IDs or tracks in the report.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {gunzipSync}=require('node:zlib'),assert=require('node:assert/strict');
const {unzipSync}=require('../js/fflate');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const file=f=>path.join(__dirname,f);
const folder=path.resolve(process.argv[2]);
const rawFixture=fs.readFileSync(file('../tests/fixtures/nation124.json'));
const fx=JSON.parse(rawFixture),excluded=new Set(Object.values(fx.places).map(p=>p[2]));
const seed='nation124-holdout-v1';
const km=(a,b)=>{
    const [x,y]=a.p,[X,Y]=b.p,d=Math.PI/180;
    return 12742*Math.asin(Math.sqrt(Math.sin((Y-y)*d/2)**2+Math.cos(y*d)*Math.cos(Y*d)*Math.sin((X-x)*d/2)**2));
};
async function input(){
    const zip=fs.readFileSync(process.argv[3]);
    assert.equal(sha(zip),fx.source.zipSHA256);
    const places=[];
    for(const line of Buffer.from(unzipSync(zip)['cities1000.txt']).toString('utf8').split('\n')){
        const r=line.split('\t');
        if(!['US','KR'].includes(r[8])||r[6]!=='P'||['PPLX','PPLL','PPLH'].includes(r[7])||
            excluded.has(+r[0])||+r[14]<=0)continue;
        const k=r[8]==='KR'?'kr':['AK','HI'].includes(r[10])?r[10].toLowerCase():'us';
        places.push({k,id:+r[0],state:r[10],p:[+r[5],+r[4]],pop:+r[14]});
    }
    return places.sort((a,b)=>a.id-b.id);
}
function sample(places){
    const used=new Set(),draws=[];
    function take(group,pool,n,filter=()=>true){
        let i=0,t=0;
        const pick=()=>pool[crypto.createHash('sha256').update(seed+'|'+group+'|'+pool[0].id+'|'+i++).digest().readUInt32LE()%pool.length];
        while(t<n){
            assert(i<2000000,'insufficient candidates in '+group);
            const a=pick(),b=pick(),id=Math.min(a.id,b.id)+'-'+Math.max(a.id,b.id);
            if(used.has(id)||a.id===b.id||!filter(a,b)||km(a,b)<12)continue;
            used.add(id);t++;draws.push({group,a,b});
        }
    }
    const pool=k=>places.filter(p=>p.k===k),us=pool('us'),kr=pool('kr');
    const states=[...new Set(us.map(p=>p.state))].filter(k=>k!=='DC').sort();
    assert.equal(states.length,48);
    for(const state of states)take('smallTownWithinState',us.filter(p=>p.state===state),4,
        (a,b)=>Math.min(a.pop,b.pop)<=10000);
    take('nearStateLine',us,180,(a,b)=>a.state!==b.state&&km(a,b)<=75);
    take('longInterstate',us,130,(a,b)=>a.state!==b.state&&km(a,b)>=500);
    take('koreaSmallTown',kr,130,(a,b)=>Math.min(a.pop,b.pop)<=10000);
    take('alaska',pool('ak'),60);
    take('hawaii',pool('hi'),60);
    assert.equal(used.size,752);
    const original=draws.slice();
    // Post hoc diagnostic, never pooled with the original directions.
    take('koreaAllPopulations',kr,130);
    return {original,supplement:draws.slice(original.length)};
}
function readGrid(k,manifest){
    const id='nation-'+k,info=manifest.regions[k].files[id];
    const zipped=fs.readFileSync(path.join(folder,''+id+'.gz'));
    assert.equal(sha(zipped),info.sha256);
    const raw=gunzipSync(zipped),[scale,x,y,w,h]=[4,8,12,16,20].map(i=>raw.readInt32LE(i));
    const g=raw.subarray(24),n=w*h,dirs=[1,w+1,w,w-1,-1,-w-1,-w,1-w];
    assert(scale===10&&g.length===8*n&&raw.toString('ascii',0,4)==='NRA1');
    const cell=([a,b])=>Math.floor((k==='ak'&&a>0?a-360:a)*10)-x+w*(Math.floor(b*10)-y);
    function explain(start,end){
        const s=cell(start),e=cell(end);
        if(s===e)return 'sameCell';
        if(!dirs.some((_,d)=>g[d*n+s])||!dirs.some((off,d)=>g[d*n+e-off]))return 'absentEndpointCrossing';
        const q=new Int32Array(n),seen=new Uint8Array(n);
        seen[s]=1;q[0]=s;
        for(let i=0,t=1;i<t;i++)for(let d=0;d<8;d++){
            const u=q[i],v=u+dirs[d];
            if(!g[d*n+u]||seen[v])continue;
            if(v===e)return 'missedReachableGrid';
            seen[v]=1;q[t++]=v;
        }
        return 'disconnectedGrid';
    }
    function verify(start,end,hint){
        assert(hint.advisory===true&&!hint.steps&&!hint.geometry&&!hint.eta);
        assert(hint.cells.length===hint.points.length+1&&hint.points.length>0);
        const ids=hint.cells.map(([a,b])=>a-x+w*(b-y));
        assert.equal(ids[0],cell(start));assert.equal(ids.at(-1),cell(end));
        for(let i=1;i<ids.length;i++){
            const d=dirs.indexOf(ids[i]-ids[i-1]);assert(d>=0&&g[d*n+ids[i-1]]);
        }
    }
    return {bytes:Uint8Array.from(zipped).buffer,explain,verify};
}
async function main(){

    const fixture=file('../tests/fixtures/nation-holdout124.json');
    let batch;
    if(process.argv[3]){
        const places=await input(),pairs=sample(places),kr=places.filter(q=>q.k==='kr');
        batch={credit:fx.source.credit,eligible:places.length,kr:kr.length,small:kr.filter(q=>q.pop<=10000).length,...pairs};
        if(process.argv[4]==='--save')fs.writeFileSync(fixture,JSON.stringify(batch)+'\n');
    }else batch=JSON.parse(fs.readFileSync(fixture));
    const {original:draws,supplement}=batch;
    assert.equal(draws.length,752);assert.equal(supplement.length,130);
    for(const {a,b} of draws.concat(supplement))assert(!excluded.has(a.id)&&!excluded.has(b.id));
    const digest=sha(JSON.stringify(draws.map(({group,a,b})=>[group,a.id,b.id])));
    assert.equal(digest,'694217e4e4eafa50ebd244ebc911d8084439a3399acbd2da71db9ae3018fa7a7');
    const N=require('../js/nation-atlas.js');
    const manifestBytes=fs.readFileSync(path.join(folder,'nation-manifest.json'));
    const manifest=JSON.parse(manifestBytes),grids={};
    for(const k of ['us','kr','hi','ak'])grids[k]=readGrid(k,manifest);
    const counts=()=>({pairs:0,directions:0,hints:0,withheld:0,bothWithheld:0,oneWithheld:0,
        reasons:{outsideAdmission:0,sameCell:0,absentEndpointCrossing:0,disconnectedGrid:0,missedReachableGrid:0}});
    const all=counts(),groups={},extra=counts(),jejuWithheld={koreaSmallTown:0,koreaAllPopulations:0};
    for(const {group,a,b} of draws.concat(supplement)){
        const rows=group==='koreaAllPopulations'?[extra]:[all,groups[group]??=counts()];
        const grid=grids[a.k];let held=0;
        for(const [start,end] of [[a.p,b.p],[b.p,a.p]]){
            const hint=await N.plan(start,end,grid.bytes);
            if(hint!==null)grid.verify(start,end,hint);
            const reason=hint?null:!N.area(start,end)?'outsideAdmission':grid.explain(start,end);
            if(!hint)held++;
            for(const row of rows){
                row.directions++;
                if(hint)row.hints++;
                else {row.withheld++;row.reasons[reason]++;}
            }
        }
        for(const row of rows){row.pairs++;if(held===2)row.bothWithheld++;if(held===1)row.oneWithheld++;}
        if(a.k==='kr'&&held===2&&(a.state==='01')!==(b.state==='01'))jejuWithheld[group]++;
    }
    for(const row of [all,extra,...Object.values(groups)]){
        row.withheldPct=+(100*row.withheld/row.directions).toFixed(2);
        assert.equal(row.hints+row.withheld,row.directions);
    }
    function koreaSummary(pairs){
        const frequencies={};
        for(const {a,b} of pairs)for(const q of [a,b])frequencies[q.id]=(frequencies[q.id]||0)+1;
        return {distinctEndpoints:Object.keys(frequencies).length,maxUsesOfOneEndpoint:Math.max(...Object.values(frequencies)),
            jejuToOtherRegionPairs:pairs.filter(({a,b})=>(a.state==='01')!==(b.state==='01')).length};
    }
    const result={scope:'Post-development, stratified public place probes. Absence of a hint may be appropriate for islands, borders and remote settlements. Grid connectivity does not establish driving access, accuracy, or ETA.',
        source:{credit:fx.source.credit,url:fx.source.cities,zipSHA256:fx.source.zipSHA256,lastModifiedUTC:fx.source.lastModifiedUTC,
            exclusionFixtureSHA256:sha(rawFixture),excludedIDs:excluded.size,manifestTag:manifest.tag,manifestSHA256:sha(manifestBytes),
            plannerSHA256:sha(fs.readFileSync(file('../js/nation-atlas.js'))),
            boundsSHA256:sha(fs.readFileSync(file('../js/nation-bounds.js'))),runnerSHA256:sha(fs.readFileSync(__filename))},
        selection:{seed,digest,eligiblePlaces:batch.eligible,distinctPlaces:new Set(draws.flatMap(r=>[r.a.id,r.b.id])).size,
            criteria:'GeoNames US/KR populated places with positive population except PPLX, PPLL, PPLH and all fixture IDs. SHA-256 pseudorandom draws on ID-sorted lists before opening atlas. Distinct unordered pairs at least 12 km apart, tested both ways. Endpoints may recur. Four per contiguous state and 130 in Korea with at least one place <=10,000. Different states within 75 km or at least 500 km apart. Alaska and Hawaii sampled independently without filtering islands.',
            reasons:'First applicable per direction: area rejects endpoint(s), same grid cell, no outbound/inbound grid crossing, no directed grid connection by independent BFS, or reachable grid missed by planner. No individual coordinates recorded.'},
        all,groups,
        koreaSensitivity:{note:'Only two eligible small towns remained in Korea, concentrating the original draw. The extra 130 pairs drop the 10,000 cap, exclude every primary pair and are post hoc. Neither cohort represents national usage.',
            eligiblePlaces:batch.kr,eligibleSmallPlaces:batch.small,
            original:{...koreaSummary(draws.filter(q=>q.a.k==='kr')),jejuToOtherRegionBothWithheld:jejuWithheld.koreaSmallTown},
            additional:{...koreaSummary(supplement),jejuToOtherRegionBothWithheld:jejuWithheld.koreaAllPopulations,...extra}}};
    console.log(JSON.stringify(result,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
