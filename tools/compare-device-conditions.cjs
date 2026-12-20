// Paired comparison of device candidate availability, not route adoption or
// measured sunlight. Run device-conditions.cjs baseline and candidate first.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {gunzipSync}=require('node:zlib'),{Worker,workerData,isMainThread,parentPort}=require('node:worker_threads');
const {cache,initSpa,sites,times,load108,source108,implementationHash}=require('./device-conditions.cjs');
const rad=Math.PI/180,meters=([lng,lat])=>[(lng+77.03)*111195*Math.cos(38.9*rad),(lat-38.9)*111195];
const weather=[1,.5,.05],shifts=[-300,0,300],pilot=[1,15,22]; // Feb 08:30, June 13:00, Sept 17:00

// Independent 2.5-D wall intersections. Use the same building observations
// for both pools. No app obstacle scores or precomputed horizons are read.
function walls(buildings){
    const grid=new Map();
    const key=(x,y)=>x*10000+y, cell=n=>Math.floor(n/24);
    for(const d of buildings){
        const p=d.polygon.map(([y,x])=>meters([x,y]));
        for(let i=1;i<p.length;i++){
            const [x,y]=p[i-1],[u,v]=p[i];
            const wall={x,y,dx:u-x,dy:v-y,lo:Math.max(0,d.minHeight||0),hi:d.height};
            for(let a=cell(Math.min(x,u));a<=cell(Math.max(x,u));a++)
                for(let b=cell(Math.min(y,v));b<=cell(Math.max(y,v));b++){
                    const k=key(a,b);
                    if(!grid.has(k))grid.set(k,[]);
                    grid.get(k).push(wall);
                }
        }
    }
    return function exposed(x,y,{s,t,z}){
        let cx=cell(x),cy=cell(y);
        const a=Math.sign(s),b=Math.sign(t);
        let nextX=s?(24*(cx+(a>0?1:0))-x)/s:Infinity;
        let nextY=t?(24*(cy+(b>0?1:0))-y)/t:Infinity;
        while(true){
            const list=grid.get(key(cx,cy));
            if(list)for(const w of list){
                const det=s*w.dy-t*w.dx;
                if(Math.abs(det)<1e-7)continue;
                const dist=((w.x-x)*w.dy-(w.y-y)*w.dx)/det;
                if(dist<=0||dist>120||1.5+dist*z>=w.hi||1.5+dist*z<w.lo)continue;
                const along=((w.x-x)*t-(w.y-y)*s)/det;
                if(along>=0&&along<=1)return false;
            }
            if(Math.min(nextX,nextY)>120)return true;
            if(nextX<nextY){cx+=a;nextX+=24/Math.abs(s);}
            else {cy+=b;nextY+=24/Math.abs(t);}
        }
    };
}
function evaluator(physics,buildings){
    const bins=new Map(),exposed=walls(buildings);
    function sky(time){
        const k=Math.floor(time/30000);
        if(bins.has(k))return bins.get(k);
        const at=new Date(k*30000+15000),sun=physics.spaPosition(at,38.9,-77.03);
        const clear=physics.birdClearSky(sun,at),light=weather.map(f=>({dni:clear.dni*f}));
        const ray={s:Math.sin(sun.azimuth*rad),t:Math.cos(sun.azimuth*rad),z:Math.tan(sun.altitude*rad),
            light,risk:new Map(),sun,k};
        bins.set(k,ray);return ray;
    }
    return (paths)=>{
        // Share geometry and per-ray occlusion only inside one OD.
        const points=new Map(),results=new Map();
        function point(x,y){
            const key=x+','+y;
            if(!points.has(key))points.set(key,{x,y,lit:new Map()});
            return points.get(key);
        }
        const samples=paths.map(({line,segments,seconds})=>{
            const xy=line.map(meters),locations=[];
            let elapsed=0;
            function visit(p,dt,heading){
                locations.push({p,dt,heading,at:elapsed+dt/2});
                elapsed+=dt;
            }
            for(let i=0;i<segments.length;i++){
                const [heading,turn,dt]=segments[i],[x,y]=xy[i],[u,v]=xy[i+1];
                // During the turn penalty use the orientation of the approach.
                if(turn)visit(point(x,y),turn,segments[i-1][0]);
                const steps=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)/10));
                for(let k=0;k<steps;k++){
                    const t=(k+.5)/steps;
                    visit(point(x+(u-x)*t,y+(v-y)*t),dt/steps,heading);
                }
            }
            assert(Math.abs(seconds-elapsed)<.01);
            return locations;
        });
        return function evaluate(index,date){
            const k=date+':'+index;
            if(results.has(k))return results.get(k);
            const totals=shifts.map(shift=>{
                const out=[0,0,0,0,0,0];
                for(const {p,dt,heading,at} of samples[index]){
                    const ray=sky(date+1000*(at+shift));
                    if(ray.light[0].dni<80)continue;
                    if(!p.lit.has(ray.k))p.lit.set(ray.k,exposed(p.x,p.y,ray));
                    if(!p.lit.get(ray.k))continue;
                    if(!ray.risk.has(heading))ray.risk.set(heading,ray.light.map(l=>
                        l.dni>=80&&physics.drivingGlare(heading,ray.sun,l,0).glareRisk>.45));
                    const strong=ray.risk.get(heading);
                    for(let w=0;w<3;w++){
                        if(ray.light[w].dni>=80)out[w]+=dt;
                        if(strong[w])out[w+3]+=dt;
                    }
                }
                return out;
            });
            results.set(k,totals);return totals;
        };
    };
}
// The same candidate must meet the threshold at all three times. A gain
// or loss counts one paired OD/time/weather condition at most once.
function availability(base,alternatives,metric){
    return Math.max(0,...alternatives.map(route=>Math.min(...base.map((ref,i)=>ref[metric]-route[i][metric]))));
}
function compare(rows,physics){
    const setup=evaluator(physics,sites()),stats={};
    function record(key,a,b,threshold){
        const r=stats[key]??={n:0,before:0,after:0,gained:0,lost:0};
        r.n++;
        const x=a>=threshold,y=b>=threshold;
        r.before+=+x;r.after+=+y;r.gained+=+(!x&&y);r.lost+=+(x&&!y);
    }
    for(const [old,next] of rows){
        const paths=old.paths.slice(),ids=new Map(paths.map((p,i)=>[JSON.stringify(p.line),i]));
        const remap=next.paths.map(p=>{
            const key=JSON.stringify(p.line);
            if(ids.has(key)){
                const i=ids.get(key);
                assert.deepEqual(paths[i].segments,p.segments);
                return i;
            }
            paths.push(p);return paths.length-1;
        });
        assert.equal(remap[0],0,'fastest changed on paired OD');
        const score=setup(paths),hits=[[false,false],[false,false]];
        for(const [i,date] of times.entries())for(const [j,mode] of ['shade','glare'].entries()){
            const base=score(0,date),a=old.pools[i][j].slice(1).map(k=>score(k,date));
            const b=next.pools[i][j].slice(1).map(k=>score(remap[k],date));
            record(mode+'Multiple',a.length,b.length,1);
            for(let w=0;w<3;w++){
                const metric=3*j+w,oldSec=availability(base,a,metric),newSec=availability(base,b,metric);
                const name=mode+['Clear','Half','Overcast'][w];
                record(name,oldSec,newSec,j?10:30);
                if(w===0){
                    hits[j][0]||=oldSec>=(j?10:30);
                    hits[j][1]||=newSec>=(j?10:30);
                    if(old.i>=400)record(mode+'ClearLater1600',oldSec,newSec,j?10:30);
                }
                if(j===0&&w===0){
                    record('shadeClear10',oldSec,newSec,10);
                    if(old.i<400&&pilot.includes(i)){
                        record('pilotClear30',oldSec,newSec,30);
                        record('pilotClear10',oldSec,newSec,10);
                    }
                }
            }
        }
        for(const [j,mode] of ['shade','glare'].entries()){
            record(mode+'AnyClearOD',+hits[j][0],+hits[j][1],1);
            if(old.i>=400)record(mode+'AnyClearLater1600OD',+hits[j][0],+hits[j][1],1);
        }
    }
    return stats;
}
async function main(){
    const n=Number(process.argv[2]||4);
    assert(Number.isInteger(n)&&n>0&&n<=16);
    const load=variant=>JSON.parse(gunzipSync(fs.readFileSync(path.join(cache,variant+'.json.gz'))));
    const before=load('baseline'),after=load('candidate');
    assert.deepEqual(before.times,times);assert.deepEqual(after.times,times);
    assert.equal(before.meta.variant,'baseline');assert.equal(after.meta.variant,'candidate');
    assert.equal(before.meta.odHash,after.meta.odHash);
    const pairs=[],source=source108();
    assert.equal(before.meta.implementation,implementationHash(source),'rerun baseline');
    assert.equal(after.meta.implementation,implementationHash(null),'rerun candidate after search changes');
    let gained=0,lost=0;
    for(const [i,old] of before.rows.entries()){
        const next=after.rows[i];
        assert.deepEqual(old.q,next.q);
        if(!old.paths.length)gained+=+(next.paths.length>0);
        else if(!next.paths.length)lost++;
        else pairs.push([old,next]);
    }
    const jobs=Array.from({length:n},(_,id)=>new Promise((resolve,reject)=>{
        const rows=pairs.filter((_,i)=>i%n===id);
        const job=new Worker(__filename,{workerData:{rows,source}});
        job.on('message',resolve);job.on('error',reject);
        job.on('exit',code=>{if(code)reject(new Error('worker exit '+code));});
    }));
    const totals={};
    for(const report of await Promise.all(jobs))for(const [key,values] of Object.entries(report)){
        const row=totals[key]??={};
        for(const [k,v] of Object.entries(values))row[k]=(row[k]||0)+v;
    }
    const latency=i=>{
        const a=pairs.flatMap(p=>p[i].millis).sort((x,y)=>x-y);
        return {calls:a.length,p50:Math.round(a[Math.floor(a.length*.5)]*100)/100,
            p95:Math.round(a[Math.floor(a.length*.95)]*100)/100};
    };
    const result={baseline:before.meta,candidate:after.meta,pairedPlanMs:{baseline:latency(0),candidate:latency(1)},
        design:{odTimesWeather:before.rows.length*24*3,pairedOD:pairs.length,admissionGains:gained,
            admissionLosses:lost,pairedConditions:pairs.length*24*3,departureUtc:times.map(t=>new Date(t).toISOString()),
            atmosphericScale:weather,shiftsSec:shifts,shadeSec:30,glareSec:10},availability:totals};
    fs.writeFileSync(path.join(cache,'summary.json'),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
    // Regression gate on identical ODs only. Keep failures separate from
    // misses, so suppressing a viable OD can never improve the denominator.
    if(process.argv.includes('--gate')){
        assert.equal(before.meta.count,2000);
        assert.equal(before.meta.odHash,'7473b689fb905022f1912d31b2fe4164e8032d606391551acf1542a6e93cf894');
        assert.equal(before.meta.accepted,673);
        assert.equal(lost,0);
        assert(gained>0&&after.meta.searches.evaluated>0);
        for(const metric of ['shadeClear','glareClear','shadeHalf','glareHalf']){
            assert.equal(totals[metric].n,pairs.length*times.length);
            assert.equal(totals[metric].lost,0);
            assert(totals[metric].gained>0);
        }
        for(const metric of ['shadeOvercast','glareOvercast']){
            assert.equal(totals[metric].before,0);
            assert.equal(totals[metric].after,0);
        }
    }
}
module.exports={availability,walls};
if(require.main===module){
    if(isMainThread)main().catch(e=>{console.error(e);process.exitCode=1;});
    else{
        initSpa(workerData.source['nrel-spa']);
        parentPort.postMessage(compare(workerData.rows,load108(workerData.source)('solar-physics')));
    }
}
