// Local validation replays are read-only. Never publish trip coordinates, raw light or timestamps.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {decode}=require('./analyze-validation.cjs');
const D=require('../js/detour-policy');
const {ShadeIndex,ShadeExposure:S}=require('./shade99/baseline.cjs');
global.fflate=require('fflate');
const dir='dist-release/shade98',round=x=>Math.round(x*100)/100;
const mean=a=>a.length?round(a.reduce((s,x)=>s+x,0)/a.length):null;
const median=a=>a.length?a.slice().sort((a,b)=>a-b)[a.length>>1]:null;
function field(files){
    const prior={fflate:global.fflate,atob};prior.self=prior;
    for(const name of ['brookline-grid','road-light']){
        const source=require('node:child_process').execFileSync('git',['show','app-v1.3.97:js/'+name+'.js'],{encoding:'utf8',maxBuffer:4e6});
        require('node:vm').runInNewContext(source,prior);
    }
    const tiles={};
    for(const [key,[n,h]] of Object.entries(ShadeIndex.entries)){
        const b=fs.readFileSync(path.join(dir,'assets','shade-'+key+'.bin'));
        assert.equal(b.length,n);assert.equal(crypto.createHash('sha256').update(b).digest('hex'),h);tiles[key]=b;
    }
    const read=S.reader(tiles),data={files:0,empty:0,all:0,valid:0,usable:0,direct:0,obstacles:0,tree:0,roof:0,
        markers:0,markersWithObstacle:0,dimDrives:0,dimSamples:0,legacyCovered:0};
    // Compare sensor brightness only inside the same trip and forecast regime.
    // Unknown model output never enters the unblocked group.
    const contrasts=[];
    for(const f of files){
        if(!fs.statSync(f).size){data.empty++;continue;}
        const {rows,session}=decode(fs.readFileSync(f));
        const series=[],byModel=new Map();
        data.files++;data.all+=rows.length;
        data.markers+=session.marks.length;
        let direct=0;
        for(const r of rows){
            const p=r.live;
            if(!r.valid||!p||![p.sunAzimuth,p.sunAltitude,p.heading,p.dni,r.lat,r.lng].every(Number.isFinite))continue;
            data.valid++;
            const hit=S.ray(read,ShadeIndex,r.lng,r.lat,p.heading,{altitude:p.sunAltitude,azimuth:p.sunAzimuth},
                session.vehicle?.on?session.vehicle.eye:1.5,null,new Date(r.at).getUTCMonth()+1);
            if(p.sunAltitude<=0||p.dni<120||p.occlusion===1)continue;
            data.direct++;direct++;
            if(prior.RoadLight.grid(r.lng,r.lat)?.measured&&p.sunAltitude<=35)data.legacyCovered++;
            if(!hit)continue;
            data.usable++;
            if(hit.blocked){data.obstacles++;data[hit.kind]++;series.push(r.at);}
            const lux=r.sensor.light?.lux;
            if(!r.sensor.lightFresh||!Number.isFinite(lux)||lux<0)continue;
            const group=p.weather;
            if(!byModel.has(group))byModel.set(group,[[],[]]);
            byModel.get(group)[+!!hit.blocked].push(lux);
        }
        for(const m of session.marks)if(series.some(at=>at>=m.at-10000&&at<=m.at+2000))data.markersWithObstacle++;
        if(!direct)data.dimDrives++;
        for(const [model,[open,obstacle]] of byModel)if(open.length>=20&&obstacle.length>=20)
            contrasts.push({model,open:open.length,obstacle:obstacle.length,openMedianLux:median(open),obstacleMedianLux:median(obstacle)});
    }
    data.dimSamples=data.valid-data.direct;
    return {...data,contrasts};
}
function roads(){
    const stats={cases:0,candidates:0,common:0,choices:0,changed:0,seatChanged:0,fastChanges:0,glareChanges:0,
        withLidar:0,withObstacles:0,commonLidar:0,withProfiles:0,seatWins:0,seatLosses:0,
        sameHeightChanges:0,profileGlareChanges:0};
    const rows=[],read=(v,r)=>JSON.parse(fs.readFileSync(path.join(dir,v+'-'+r+'.json')));
    for(const region of ['NE','SO','MW','WE','KR']){
        const before=read(97,region),height=read('97L',region),after=read(98,region),personal=read('98L',region);
        assert.equal(before.length,18);assert.equal(after.length,18);assert.equal(personal.length,18);
        for(const [i,row] of after.entries()){
            const old=before[i],seat=personal[i],id=row.id+' '+row.when;
            for(const other of [old,height[i],seat]){
                assert.equal(other.id+' '+other.when,id);
                assert.deepEqual(row.all.map(r=>[r.id,r.seconds]),other.all.map(r=>[r.id,r.seconds]));
            }
            stats.cases++;
            stats.candidates+=row.all.length;
            stats.changed+=+(row.shade.id!==old.shade.id);
            stats.seatChanged+=+(seat.shade.id!==old.shade.id);
            stats.sameHeightChanges+=+(seat.shade.id!==height[i].shade.id);
            stats.profileGlareChanges+=+(seat.choice.id!==height[i].choice.id);
            stats.fastChanges+=+(row.fast.id!==old.fast.id);
            stats.glareChanges+=+(row.choice.id!==old.choice.id);
            const cap=row.fast.seconds+D.limit('auto',row.fast.seconds)+.001;
            const all=row.all.filter(r=>r.seconds<=cap&&row.comparable.includes(r.id)&&seat.comparable.includes(r.id));
            assert.ok(all.length>0);
            const scores=all.map(r=>{
                const a=seat.all.find(t=>t.id===r.id),b=old.all.find(t=>t.id===r.id);
                assert.ok(Math.abs(r.sun-b.sun)<.01&&Math.abs(r.glare-b.glare)<.01&&Math.abs(r.energy-b.energy)<.001);
                const prev=height[i].all.find(t=>t.id===r.id);
                assert.ok(Math.abs(a.sun-prev.sun)<.01&&Math.abs(a.glare-prev.glare)<.01);
                const driver=a.estimate?.weighted??a.sun;
                return {id:r.id,seconds:r.seconds,outdoor:r.sun,energy:r.energy,driver,score:r.estimate?.weighted??r.sun,
                    fixed:r.fixed,seatEnergy:a.sun>0?a.energy*driver/a.sun:0};
            });
            const pick=key=>scores.find(x=>x.id===key);
            const best=cost=>scores.slice().sort((a,b)=>cost(a)-cost(b)||a.seconds-b.seconds)[0];
            assert.ok(pick(old.shade.id)&&pick(row.shade.id)&&pick(seat.shade.id));
            stats.common+=all.length;stats.choices+=+(all.length>1);
            stats.withLidar+=+all.some(r=>r.estimate?.covered>0);
            stats.withObstacles+=+all.some(r=>r.estimate?.tree+r.estimate?.roof>0);
            stats.commonLidar+=+(all.length>1&&!!S.comparable(all.map(r=>({analyzed:{shadeEstimate:r.estimate}}))));
            stats.withProfiles+=+scores.some(r=>r.driver<r.outdoor);
            const driverDelta=pick(old.shade.id).driver-pick(seat.shade.id).driver;
            stats.seatWins+=+(driverDelta>.01);stats.seatLosses+=+(driverDelta<-.01);
            const strategies={fast:pick(row.fast.id),v97:pick(old.shade.id),v97Sedan:pick(height[i].shade.id),
                v98:pick(row.shade.id),left:pick(seat.shade.id),
                densoSeat:best(r=>r.seatEnergy),turner:best(r=>r.energy),solarHarvest:best(r=>-r.energy)};
            // Concepts, not authors' implementations. Fixed-time metrics require
            // all candidates to have an archived scene.
            if(scores.every(r=>r.fixed&&r.fixed.distance>0)){
                strategies.densoRoad=best(r=>r.seconds/row.fast.seconds+r.fixed.sunny/r.fixed.distance);
                strategies.annoki=best(r=>r.fixed.sunny);
                strategies.coolWalk=best(r=>r.fixed.distance+r.fixed.sunny);
            }
            rows.push({id,choices:scores.length,strategies});
        }
    }
    const summary={};
    for(const k of ['fast','densoRoad','annoki','coolWalk','densoSeat','turner','solarHarvest','v97','v97Sedan','v98','left']){
        const xs=rows.filter(r=>r.choices>1&&r.strategies[k]&&r.strategies.annoki);
        const avg=f=>mean(xs.map(r=>f(r.strategies[k])));
        summary[k]={n:xs.length,time:avg(r=>r.seconds),outdoor:avg(r=>r.outdoor),weighted:avg(r=>r.score),driver:avg(r=>r.driver),
            energy:avg(r=>r.energy),fixedSunlitMeters:avg(r=>r.fixed.sunny)};
    }
    const changed=rows.filter(({strategies:s})=>s.v97.id!==s.left.id||s.v98.id!==s.v97.id).map(({id,strategies:s})=>({id,
        seconds:[s.v97,s.v98,s.left].map(r=>r.seconds),outdoor:[s.v97,s.v98,s.left].map(r=>round(r.outdoor)),
        driver:[s.v97,s.v98,s.left].map(r=>round(r.driver))}));
    return {stats,summary,changed};
}
const result={field:field(process.argv.slice(2)),...(!process.env.FIELD_ONLY?roads():{})};
console.log(JSON.stringify(result,null,2));
