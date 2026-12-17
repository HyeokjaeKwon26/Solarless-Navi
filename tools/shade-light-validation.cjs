// Paired sensor cross-check. Inputs are read locally and only aggregate results
// are printed. No raw positions, marks, times, or individual sensor values leave the process.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {decode}=require('./analyze-validation.cjs'),D=require('../js/driver-profile');
const {ShadeIndex,ShadeExposure:S}=require('./shade99/baseline.cjs');
global.fflate=require('fflate');
const tiles={};
for(const [key,[n,h]] of Object.entries(ShadeIndex.entries)){
    const bytes=fs.readFileSync('dist-release/shade98/assets/shade-'+key+'.bin');
    assert.equal(bytes.length,n);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),h);
    tiles[key]=bytes;
}
const read=S.reader(tiles),profile=D.normalize({on:true,seat:'left',vehicle:'sedan'});
const median=xs=>{const sorted=xs.slice().sort((a,b)=>a-b);return (sorted[Math.floor(xs.length/2)]+sorted[Math.floor((xs.length-1)/2)])/2;};
const angle=p=>({azimuth:p.sunAzimuth,altitude:p.sunAltitude});
const names=['fixedRoof','v97','lidar','seatOnly','lidarAndSeat'];
function check(seconds){
    const counts=Object.fromEntries(names.map(k=>[k,{same:0,tie:0,opposite:0}]));
    let drives=0,samples=0,pairs=0,windows=0;
    for(const file of process.argv.slice(2)){
        if(!fs.statSync(file).size)continue;
        const {rows,session}=decode(fs.readFileSync(file));
        const first=rows.find(r=>r.valid&&Number.isFinite(r.live?.sunAltitude)&&Number.isFinite(r.live.sunAzimuth));
        if(!first)continue;
        const groups=new Map();
        for(const r of rows){
            const p=r.live;
            if(!r.valid||p?.weather!=='OPEN_METEO_FORECAST'||!r.sensor.lightFresh||!(p.dni>=120)||
                !(p.sunAltitude>0)||![r.lat,r.lng,p.heading,p.sunAzimuth,r.sensor.light?.lux].every(Number.isFinite))continue;
            const month=new Date(r.at).getUTCMonth()+1;
            const hit=sun=>S.ray(read,ShadeIndex,r.lng,r.lat,p.heading,angle(sun),1.5,null,month);
            const fixed=hit(first.live),moving=hit(p);
            if(!fixed||!moving)continue;
            const v97=p.occlusion===1?0:p.dni*Math.sin(p.sunAltitude*Math.PI/180);
            const lidar=v97*(1-moving.blocked);
            const seat=1-(S.cabin(profile,p.heading,angle(p),p.pitch||0)?.blocked||0);
            const k=Math.floor((r.at-session.started)/(seconds*1000));
            if(!groups.has(k))groups.set(k,[]);
            groups.get(k).push({lux:r.sensor.light.lux,fixedRoof:Number(fixed.kind!=='roof'),v97,lidar,
                seatOnly:v97*seat,lidarAndSeat:lidar*seat});
            samples++;
        }
        // Compare only adjacent, populated windows on one trip. No interpolation
        // across outages. Treat ties in prediction as half a concordant pair.
        let last=null,used=false;
        for(const [k,points] of groups){
            if(points.length<Math.ceil(seconds/2))continue;
            const row={k};
            for(const v of [...names,'lux'])row[v]=median(points.map(p=>p[v]));
            windows++;
            if(last&&k===last.k+1&&row.lux!==last.lux){
                used=true;pairs++;
                for(const v of names){
                    const score=(row[v]-last[v])*(row.lux-last.lux);
                    counts[v][score===0?'tie':score>0?'same':'opposite']++;
                }
            }
            last=row;
        }
        if(used)drives++;
    }
    for(const n of names){
        const c=counts[n];
        c.agreementPct=pairs?Math.round(1000*(c.same+c.tie/2)/pairs)/10:null;
    }
    return {seconds,drives,samples,windows,pairs,counts};
}
console.log(JSON.stringify([5,10,20].map(check),null,2));
