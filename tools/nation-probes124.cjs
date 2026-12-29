// Offline stress probes. Synthetic straight lines test data selection and
// resource ceilings only. Do not infer real roads or drive success rates.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {places,pairs}=require('../tests/fixtures/nation124.json');
const N=require('../js/nation-atlas'),index=require('../js/nation-index'),G=require('../js/road-network');
const A=require('../js/auto-roads'),D=require('../js/road-districts');
const {createHash}=require('node:crypto');
const groups=['withinState','interstate','transcontinental','korea','jeju','alaska','hawaii','bridgeAndTunnel'];
function line([a,b]){
    const s=places[a].slice(0,2),e=places[b].slice(0,2);
    const count=Math.ceil(G.distance(s,e)/1250);
    return Array.from({length:count+1},(_,i)=>i===count?e:s.map((x,k)=>x+(e[k]-x)*i/count));
}
function sample(){
    return groups.flatMap(k=>pairs[k].slice(0,['transcontinental','korea','alaska','hawaii'].includes(k)?2:1)).map(line);
}
module.exports={sample};
function percentiles(a){
    a.sort((x,y)=>x-y);
    return {n:a.length,p50:a[Math.ceil(.5*a.length)-1],p95:a[Math.ceil(.95*a.length)-1],max:a.at(-1)};
}
async function main(folder){
    const data=new Map(),report={assumptions:'Straight synthetic lines, no network, no routing or GPS assertions',regions:{}};
    for(const {files} of Object.values(index.regions))for(const a of Object.values(files)){
        const buf=fs.readFileSync(path.join(folder,a.name));
        assert.equal(buf.length,a.bytes);assert.equal(createHash('sha256').update(buf).digest('hex'),a.sha256);
        data.set(a.name,buf);
    }
    for(const key of groups)for(const ab of pairs[key]){
        for(const od of [ab,ab.slice().reverse()]){
            const points=line(od),start=points[0],end=points.at(-1);
            const k=N.area(start,end);assert(k);
            const row=report.regions[k]??={planned:0,inputs:0,withFeeders:0,windows:0,supplemented:0,offered:0,bytes:[],ms:[]};
            row.inputs++;
            const chosen=N.assets(index,points);
            assert(chosen.length>1&&chosen.length<=3);
            const payload=chosen.reduce((s,f)=>s+f.bytes,0);
            assert(payload<=2097152);row.bytes.push(payload);
            const blocks=Object.fromEntries(chosen.map(f=>[f.name,data.get(f.name)]));
            const began=performance.now();
            const hint=await N.advise(start,end,blocks,points.slice(0,4096),{deadline:Date.now()+1500});
            row.ms.push(+(performance.now()-began).toFixed(2));
            if(!hint)continue;
            row.planned++;
            if(hint.feeders)row.withFeeders++;
            assert.equal(hint.advisory,true);assert(!hint.distanceM&&!hint.duration&&!hint.routes);
            let count=0;
            for(let p=7000;p<49000&&p<G.distance(start,end)-150;p+=7000){
                const window=A.plan(points,p,[]);
                if(!window)continue;
                row.windows++;
                const extra=D.supplement(window,hint.points);
                if(extra){
                    assert.equal(extra.boxes.length,window.boxes.length+1);
                    assert.deepEqual(extra.boxes.slice(0,-1),window.boxes);
                    assert(extra.boxes.length<=32&&extra.need.length<=128);
                    count++;row.supplemented++;
                }
            }
            if(count)row.offered++;
        }
    }
    for(const row of Object.values(report.regions)){
        row.bytes=percentiles(row.bytes);row.ms=percentiles(row.ms);
        assert.equal(row.planned,row.inputs);
    }
    console.log(JSON.stringify(report,null,2));
}
if(require.main===module)main(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
