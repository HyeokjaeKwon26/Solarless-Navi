// Reproduce the 108 recorded-fix comparison with a single offline PBF pass.
// node tools/replay-device-gps.cjs region.osm.pbf one.zip [two.zip ...]
// Neither the planned line nor any later fixes are sent to the planner.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),{gzipSync}=require('node:zlib');
const {source108,load108}=require('./device-conditions.cjs');
const {decode}=require('./analyze-validation.cjs');
const {extract}=require('./replay-device-corridors.cjs');
const G=require('../js/road-network'),D=require('../js/device-routing');
const M=require('../js/moving-recovery'),P=require('../js/journey-preparation');
const within=(boxes,[x,y],margin=0)=>boxes.some(([s,w,n,e])=>{
    const dy=margin/111195,dx=dy/Math.cos(y*Math.PI/180);
    return x>=w+dx&&x<=e-dx&&y>=s+dy&&y<=n-dy;
});
// Match the original node-in-box selection and then restore full ways,
// referenced nodes and every restriction involving a selected way.
function subset(elements,area){
    const {boxes,bounds}=area;
    const inside=new Set(elements.filter(e=>e.type==='node'&&within(boxes,[e.lon,e.lat])).map(e=>e.id));
    const ways=elements.filter(e=>e.type==='way'&&e.nodes.some(n=>inside.has(n)));
    const ids=new Set(ways.map(e=>e.id)),nodes=new Set(ways.flatMap(e=>e.nodes));
    const data=elements.filter(e=>e.type==='node'?nodes.has(e.id):e.type==='way'?ids.has(e.id):
        e.type==='relation'&&e.members.some(m=>m.type==='way'&&ids.has(m.ref)));
    return {version:1,savedAt:Date.now(),bounds,boxes,elements:data};
}
function compare(packs,trips,{quick=false,onQuery,against109=false,completeOnly=false}={}){
    const ref=against109?'app-v1.3.109':'app-v1.3.108';
    const source=source108(ref);
    source['journey-preparation']=execFileSync('git',['show',ref+':js/journey-preparation.js'],
        {cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true});
    const previous=load108(source),G0=previous('road-network'),D0=previous('device-routing'),P0=previous('journey-preparation');
    const report={records:trips.length,unpaired:0,bytes:{oldRaw:0,oldGzip:0,newRaw:0,newGzip:0},scenarios:{}};
    const byteCount=(pack,k)=>{
        const b=Buffer.from(JSON.stringify(pack));
        assert(b.length<12*1024*1024&&pack.elements.length<=80000);
        report.bytes[k+'Raw']+=b.length;
        report.bytes[k+'Gzip']+=gzipSync(b).length;
    };
    assert.equal(packs.length,trips.length);
    const counts=key=>report.scenarios[key]??={n:0,before:{},sameArea:{},after:{},gains:0,losses:0,
        unmatchedOrHeld:0,destinationChanged:0,changedOutside:0};
    const add=(t,k)=>{t[k]=(t[k]||0)+1;};
    for(const [i,{routes,rows,session}] of trips.entries()){
        const {coordinates:line,mode}=routes[0],p=packs[i],dest=line.at(-1);
        const original=P0.corridor(line),expanded=P.corridor(line);
        assert(original.boxes.every(([s,w,n,e],j)=>{
            const [a,b,c,d]=expanded.boxes[j];return s>=a&&w>=b&&n<=c&&e<=d;
        }));
        assert(expanded.boxes.every(([s,w,n,e])=>p.boxes.some(([a,b,c,d])=>s>=a&&w>=b&&n<=c&&e<=d)));
        const oldPack=subset(p.elements,original),newPack=subset(p.elements,expanded);
        const unpruned=newPack.elements;
        newPack.elements=P.compactCorridor(unpruned);
        byteCount(oldPack,'old');byteCount(newPack,'new');
        report.bytes.unprunedRaw=(report.bytes.unprunedRaw||0)+Buffer.byteLength(JSON.stringify({...newPack,elements:unpruned}));
        report.peakEntries=Math.max(report.peakEntries||0,newPack.elements.length);
        report.peakSize=Math.max(report.peakSize||0,Buffer.byteLength(JSON.stringify(newPack)));
        const build=(graph,pack)=>graph.build(pack,Date.now(),{device:true});
        const engines=[['before',D0,build(G0,oldPack)],['sameArea',D,build(G,oldPack)],['after',D,build(G,newPack)]];
        const rawGraph=build(G,{...newPack,elements:unpruned});
        assert.deepEqual(engines[2][2].edges,rawGraph.edges);
        report.identicalMotorGraphs=(report.identicalMotorGraphs||0)+1;
        function evaluate(key,x,end=dest,at=x.at){
            const start=[x.lng,x.lat],t=counts(key);
            const recovery=M.create(),j=rows.indexOf(x);
            if(key!=='first'){
                for(const r of rows.slice(Math.max(0,j-19),j+1))recovery.observe(r);
            }
            const motion=recovery.request(at),track=motion?.track;
            const pass={};
            if(key==='off')t.forward??={moving:0,before:0,sameArea:0,after:0,gains:0,losses:0};
            function run(engine,g,k){
                if(!start.every(Number.isFinite))return 'missing-fix';
                if(x.accuracy>20)return 'accuracy';
                if(!within(g.pack.boxes,start,45)||!within(g.pack.boxes,end,45))return 'outside';
                let why;
                const options={recovery:key==='off',mode:quick?'fastest':mode,heading:key==='first'?undefined:x.heading,track,
                    dateMs:x.at,detour:'auto',onDecision:r=>{why=r;}};
                const begin=performance.now();
                const result=engine.plan(g,start,end,options);
                const computeMs=performance.now()-begin;
                if(key==='off'&&result){
                    // The same frozen request clock for both engines. Test
                    // approach lead, not OS scheduling, reception or speech.
                    pass[k]=!motion||result.routes.some(r=>motion.check(r,at).allowed);
                    if(pass[k])t.forward[k]++;
                }
                assert(why&&!!result===(why==='ready'));
                if(result)for(const r of result.routes){
                    const line=r.geometry.coordinates,steps=r.legs[0].steps;
                    assert.equal(steps[0].maneuver.type,'depart');
                    assert.equal(steps.at(-1).maneuver.type,'arrive');
                    assert(G.distance(start,line[0])<=12.01&&G.distance(end,line.at(-1))<=18.01);
                    assert.deepEqual(line,steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)));
                    assert(Math.abs(r.duration-steps.reduce((sum,s)=>sum+s.duration,0))<.001);
                }
                if(onQuery)onQuery({key,i,x,g,start,end,options,result,why,engine,computeMs,variant:k});
                return why;
            }
            const [a,,b]=engines.map(([k,engine,g])=>{
                const why=run(engine,g,k);add(t[k],why);return why;
            });
            if(key==='off'){
                if(motion)t.forward.moving++;
                if(pass.before&&!pass.after)t.forward.losses++;
                if(pass.after&&!pass.before)t.forward.gains++;
            }
            t.n++;
            if(!x.valid)t.unmatchedOrHeld++;
            const active=routes.findLast(r=>r.coordinates?.length&&r.at<=at)?.coordinates.at(-1);
            if(active&&G.distance(active,dest)>100){
                t.destinationChanged++;
                if(a==='outside')t.changedOutside++;
            }
            if(a!=='ready'&&b==='ready')t.gains++;
            if(a==='ready'&&b!=='ready')t.losses++;
        }
        const first=rows.find(x=>x.valid&&Number.isFinite(x.lat)&&Number.isFinite(x.lng));
        if(first)evaluate('first',first);
        let last=-Infinity;
        for(const x of rows){
            if(!(x.speed>=8)||x.at-last<30000)continue;
            last=x.at;
            evaluate('moving',x);
        }
        for(const e of session.guidance?.events||[]){
            if(e.kind!=='reroute-start'||e.reason!=='off-route')continue;
            const x=rows.findLast(r=>r.at<=e.at);
            if(!x||e.at-x.at>2000){report.unpaired++;continue;}
            evaluate('off',x,routes.findLast(r=>r.coordinates?.length&&(!completeOnly||!r.truncated)&&r.at<=e.at)?.coordinates.at(-1)??dest,e.at);
        }
    }
    return report;
}
module.exports={compare,subset};
if(require.main===module){
    try{
        const [pbf,...inputs]=process.argv.slice(2).filter(x=>!['--against109','--complete-only'].includes(x));
        const files=inputs.filter(f=>fs.statSync(f).size>0);
        if(!pbf||!files.length)throw Error('INPUTS');
        const trips=files.map(f=>decode(fs.readFileSync(f)));
        console.log(JSON.stringify(compare(extract(pbf,files),trips,{against109:process.argv.includes('--against109'),completeOnly:process.argv.includes('--complete-only')}),null,2));
    }catch{
        console.error('Check GPS ZIPs, local road extract, Python osmium module and baseline source tag.');
        process.exitCode=1;
    }
}
