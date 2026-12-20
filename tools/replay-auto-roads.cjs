// Private, offline replay only. Feed a local OSM extract and complete ZIPs.
// No provider requests or raw positions in the output.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{gzipSync}=require('node:zlib');
const {decode}=require('./analyze-validation.cjs'),{subset}=require('./replay-device-gps.cjs');
const A=require('../js/auto-roads'),D=require('../js/device-routing'),G=require('../js/road-network');
const M=require('../js/moving-recovery');
const intact=r=>r.coordinates?.length>1&&!r.truncated;
function area(trips){
    const shapes=trips.flatMap(t=>t.routes.filter(intact)).flatMap(r=>A.windowAt(r.coordinates)?.boxes||[]);
    const boxes=[...new Set(shapes.map(b=>b.join(',')))].map(s=>s.split(',').map(Number));
    const bounds=[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
        Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
    return {boxes,bounds};
}
function replay(trips,source){
    const boxes=new Set(source.boxes.map(b=>b.join(',')));
    for(const box of area(trips).boxes)assert(boxes.has(box.join(',')),'Extract does not cover the requested window');
    const highway=/^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$/;
    const motor=source.elements.filter(e=>e.type!=='way'||highway.test(e.tags?.highway));
    const first={trips:0,requests:0,repeatRequests:0,maxBody:0,maxDisk:0,raw:0,gzip:0,off:0,returned:0};
    const edits={considered:0,incomplete:0,reuse:0,partial:0,replace:0,failed:0,deltaBytes:0,fullBytes:0,partialBytes:0,partialFullBytes:0};
    const payload=need=>({elements:subset(motor,{boxes:need}).elements});
    const size=obj=>Buffer.byteLength(JSON.stringify(obj));
    for(const {routes,session,rows} of trips){
        let pack;
        for(const [i,r] of routes.entries()){
            if(!intact(r)){edits.incomplete++;continue;}
            const change=A.plan(r.coordinates,0,[pack],r.at);
            if(!change)continue;
            const full=A.plan(r.coordinates,0,[],r.at);
            if(i)edits.considered++;
            if(i)edits.fullBytes+=size(payload(full.need));
            if(!change.need.length){edits.reuse++;continue;}
            const data=payload(change.need),bytes=size(data);
            if(i){
                edits.deltaBytes+=bytes;
                if(change.src){
                    edits.partial++;edits.partialBytes+=bytes;edits.partialFullBytes+=size(payload(full.need));
                    for(const b of change.need)for(const old of pack.boxes)
                        assert(b[0]>=old[2]||b[1]>=old[3]||b[2]<=old[0]||b[3]<=old[1]);
                }else edits.replace++;
            }
            let next;
            try{
                assert(bytes<=4194304);
                next=A.merge(change.src,data,change.boxes,r.at);
                // Stand-in for the production digest. No synthetic value is persisted.
                next.sha256='0'.repeat(64);assert(size(next)<=3145728);
            }catch(e){if(!i)throw e;edits.failed++;continue;}
            pack=next;
            if(i)continue;
            first.trips++;first.requests++;first.raw+=bytes;
            first.maxBody=Math.max(first.maxBody,bytes);
            const stored=gzipSync(JSON.stringify(pack)).length;
            first.gzip+=stored;first.maxDisk=Math.max(first.maxDisk,stored);
            if(A.plan(r.coordinates,0,[pack],r.at).need.length)first.repeatRequests++;
            const graph=G.build(pack,r.at,{device:true});
            for(const event of session.guidance?.events||[]){
                if(event.kind!=='reroute-start'||event.reason!=='off-route')continue;
                const x=rows.findLast(v=>v.at<=event.at);
                if(!x||event.at-x.at>2000)continue;
                first.off++;
                const j=rows.indexOf(x),m=M.create();
                for(const z of rows.slice(Math.max(0,j-19),j+1))m.observe(z);
                const end=routes.findLast(v=>v.coordinates?.length&&v.at<=event.at)?.coordinates.at(-1)??r.coordinates.at(-1);
                const start=[x.lng,x.lat];
                const fits=([lng,lat])=>pack.boxes.some(([s,w,n,e])=>{
                    const dy=45/111195,dx=dy/Math.cos(lat*Math.PI/180);
                    return lng>w+dx&&lng<e-dx&&lat>s+dy&&lat<n-dy;
                });
                if(x.accuracy>20||!fits(start)||!fits(end))continue;
                const result=D.plan(graph,start,end,{mode:'fastest',heading:x.heading,detour:'auto',
                    dateMs:x.at,track:m.request(event.at)?.track,recovery:true});
                if(result?.routes?.length)first.returned++;
            }
        }
    }
    assert.equal(first.repeatRequests,0);
    return {first,edits};
}
module.exports={area,replay};
if(require.main===module){
    const [pbf,...files]=process.argv.slice(2);
    if(!pbf||!files.length)throw Error('Specify PBF and local ZIP files');
    const trips=files.filter(f=>fs.statSync(f).size>0).map(f=>decode(fs.readFileSync(f)));
    const out=spawnSync(process.env.PYTHON||'python',[path.join(__dirname,'extract-device-corridors.py'),pbf],
        {input:JSON.stringify([area(trips)]),maxBuffer:384*1024*1024,stdio:['pipe','pipe','inherit'],windowsHide:true});
    if(out.status!==0)throw Error('LOCAL_PBF_EXTRACTION_FAILED');
    console.log(JSON.stringify(replay(trips,JSON.parse(out.stdout.toString())),null,2));
}
