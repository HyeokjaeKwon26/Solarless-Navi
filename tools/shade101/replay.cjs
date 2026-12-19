// Same records, stored DNI, timestamps and five-second windows on both sides.
// No trip ids, coordinates, timestamps or spoken text in the output.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {decode}=require('../analyze-validation.cjs');
const {replay}=require('../replay-glare-motion.cjs');
const E=require('../../js/field-evidence');
global.fflate=require('fflate');
global.CanopyLight=require('../../js/canopy-light');
const H=global.ShadeHorizon=require('../../js/shade-horizon');
const S=global.ShadeExposure=require('../../js/shade-exposure');
const base='dist-release/shade99/verified-tiles/',dir='dist-release/shade101/assets/';
const index=global.ShadeIndex=JSON.parse(fs.readFileSync(base+'shade.json'));
function prior(name){
    const mod={exports:{}};
    require('node:vm').compileFunction(require('node:child_process').execFileSync('git',
        ['show','app-v1.3.100:js/'+name+'.js'],{encoding:'utf8'}),['module'])(mod);
    return mod.exports;
}
const before=prior('shade-exposure'),motion=prior('glare-motion');
function verified(file,[size,hash]){
    const b=fs.readFileSync(file);assert.equal(b.length,size);
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'),hash);return b;
}
const tiles={};
for(const [id,spec] of Object.entries(index.entries))tiles[id]=verified(base+'shade-'+id+'.bin',spec);
const sky=new Map();
function horizon(lon,lat,az){
    const p=S.locate(index,lon,lat);if(!p)return null;
    const k=p.id+'-'+Math.floor(p.x/index.side)+'-'+Math.floor(p.y/index.side);
    const group=k+'-'+(Math.floor(((az%360+360)%360)/15+.5+4)%24>>3);
    if(!H.index.entries[group])return null;
    if(!sky.has(group))sky.set(group,H.reader({[k]:tiles[k],['h:'+group]:verified(dir+'horizon-'+group+'.bin',H.index.entries[group])},index));
    return sky.get(group)?.(lon,lat,az);
}
const read=S.reader(tiles,index),old=before.reader(tiles,index);
const results={trips:0,empty:0,rows:0,valid:0,paired:0,unpaired:0,directional:0,edges:0,
    observedLabels:0,dayFrames:0,marks:0,cues:[0,0],warnings:[0,0],sampleWarnings:[0,0],byTrip:[]};
const median=a=>{a.sort((a,b)=>a-b);return (a[(a.length-1)>>1]+a[a.length>>1])/2;};
const methods=['baseline','position','direction','combined'];
const sensitivity=process.argv.includes('--sensitivity');
const files=process.argv.slice(2).filter(s=>s!=='--sensitivity');
const windows=[0,1000,2000,3000,4000].map(offset=>[5000,offset,3]).concat([[3000,0,2],[10000,0,5]]);
const audits=windows.slice(0,sensitivity?windows.length:1).map(([width,offset,min])=>({width,offset,min,pairs:[],byTrip:[]}));
assert.ok(files.length,'Pass private validation ZIP files as arguments');
function stats(a){
    const up=a.filter(p=>p.lux>0),big=a.filter(p=>p.big);
    const count=(list,key)=>list.reduce((v,p)=>v+(1+Math.sign(p.lux*p[key]))/2,0);
    const out={pairs:a.length,up:up.length,big:big.length};
    for(const key of methods)out[key]=[count(a,key),count(up,key),count(big,key)];
    return out;
}
function evaluate(samples,{width,offset,min,pairs,byTrip}){
    const bins=new Map();
    for(const sample of samples){
        const k=Math.floor((sample.elapsed-offset)/width);
        if(!bins.has(k))bins.set(k,[]);
        bins.get(k).push(sample);
    }
    const trip=[];
    let prev;
    for(const [k,bin] of bins){
        if(bin.length<min)continue;
        const q={k};for(const key of ['lux',...methods])q[key]=median(bin.map(x=>x[key]));
        if(prev?.k===k-1&&prev.lux!==q.lux){
            const diff={big:Math.max(q.lux,prev.lux)>=1.5*Math.min(q.lux,prev.lux)};
            for(const key of ['lux',...methods])diff[key]=q[key]-prev[key];
            trip.push(diff);
        }
        prev=q;
    }
    if(trip.length)byTrip.push(stats(trip));
    pairs.push(...trip);
}
for(const file of files.sort()){
    const zip=fs.readFileSync(file);
    if(!zip.length){results.empty++;continue;}
    const {rows,session}=decode(zip);
    results.trips++;results.rows+=rows.length;
    const projected=[replay(rows,motion),replay(rows)];
    const samples=[];
    for(const [i,r] of rows.entries()){
        const p=r.live;
        if(r.glare===true)results.marks++;
        if(typeof r.glare==='boolean')results.observedLabels++;
        projected.forEach((pr,j)=>{
            if(pr[i]?.warningRisk>.45)results.sampleWarnings[j]++;
            if(r.glare!==true)return;
            if(pr[i]?.warningRisk>.45)results.warnings[j]++;
            if(pr[i]?.cue)results.cues[j]++;
        });
        if(!r.valid)continue;
        results.valid++;
        if(p?.sunAltitude>0&&r.sensor.imageFresh)results.dayFrames++;
        if(!(p?.sunAltitude>0&&p.dni>=120&&p.weather==='OPEN_METEO_FORECAST'&&r.sensor.lightFresh&&
            [p.heading,p.sunAzimuth,r.lat,r.lng,r.sensor.light?.lux].every(Number.isFinite)&&r.sensor.light.lux>=0))continue;
        const args=[index,r.lng,r.lat,p.heading,{altitude:p.sunAltitude,azimuth:p.sunAzimuth},
            session.vehicle?.on?session.vehicle.eye:1.5,null,new Date(r.at).getUTCMonth()+1];
        const a=before.ray(old,...args);
        const b=S.probe(read,...args,0,null,{accuracy:r.accuracy,horizon});
        if(!a||!b){results.unpaired++;continue;}
        results.paired++;
        if(b.sky)results.directional++;
        if(b.boundary)results.edges++;
        const direct=p.occlusion===1?0:p.dni*Math.sin(p.sunAltitude*Math.PI/180);
        samples.push({elapsed:r.at-session.started,lux:r.sensor.light.lux,
            baseline:direct*(1-a.blocked),position:direct*(1-b.estimate),
            direction:E.ambient(p,a.blocked),combined:E.ambient(p,b.estimate)});
    }
    for(const config of audits)evaluate(samples,config);
}
results.byTrip=audits[0].byTrip;
results.total=stats(audits[0].pairs);
if(sensitivity)results.windows=audits.map(({width,offset,min,pairs,byTrip})=>({
    widthMs:width,offsetMs:offset,minSamples:min,total:stats(pairs),byTrip
}));
results.definition='Each array counts correct directions for all pairs, rising pairs and large (1.5x) pairs. Ties receive 0.5.';
console.log(JSON.stringify(results,null,2));
