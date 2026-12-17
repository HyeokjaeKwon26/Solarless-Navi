// Offline paired validation only. No coordinates, sensor series or trip ids in output.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {decode}=require('../analyze-validation.cjs'),{hash}=require('./merge.cjs');
const files=process.argv.slice(2);
const drives=files.filter(f=>fs.statSync(f).size).map(f=>decode(fs.readFileSync(f)));
assert.ok(drives.length);
function load(version,folder){
    const ctx={fflate:require('fflate')};
    for(const name of ['shade-index','shade-exposure']){
        const fn='js/'+name+'.js';
        const src=version===98?require('node:child_process').execFileSync('git',['show','app-v1.3.98:'+fn],{encoding:'utf8'}):fs.readFileSync(fn,'utf8');
        vm.runInNewContext(src,ctx);
    }
    const S=ctx.ShadeExposure,index=folder?JSON.parse(fs.readFileSync(folder+'/shade.json')):ctx.ShadeIndex;
    const tiles={};
    for(const [key,[n,sha]] of Object.entries(index.entries)){
        const bytes=fs.readFileSync((folder||'dist-release/shade'+version+'/assets')+'/shade-'+key+'.bin');
        assert.equal(bytes.length,n);assert.equal(hash(bytes),sha);tiles[key]=bytes;
    }
    const read=S.reader(tiles,index);
    return (r,eye=1.5)=>{
        const p=r.live;
        return S.ray(read,index,r.lng,r.lat,p.heading,{altitude:p.sunAltitude,azimuth:p.sunAzimuth},
            eye,null,new Date(r.at).getUTCMonth()+1);
    };
}
const median=xs=>{
    const sorted=xs.slice().sort((a,b)=>a-b);
    return (sorted[sorted.length>>1]+sorted[(sorted.length-1)>>1])/2;
};
const models={v98:load(98),newCodeOldData:load(99,'dist-release/shade98/assets'),v99:load(99,'dist-release/shade99/verified-tiles')};
if(process.env.SHADE_INTERNAL==='1')models.bostonResearchOnly=load(99,'dist-release/shade99/ma/internal/assets');
const report={drives:drives.length,empty:files.length-drives.length,samples:0,valid:0,direct:0,marks:0,
    paired:[5,10,20].map(seconds=>({seconds,gained:0,lost:0,unchanged:0,ties:0})),models:{}};
for(const name of Object.keys(models))report.models[name]={supported:0,tree:0,roof:0,changedFrom98:0,markOverlap:0,updated:0,contrasts:[],
    sensor:[5,10,20].map(seconds=>({seconds,samples:0,drives:0,pairs:0,same:0,tied:0}))};
for(const {session,rows} of drives){
    report.samples+=rows.length;report.marks+=session.marks.length;
    const selected=[];
    for(const r of rows){
        const p=r.live;
        if(!r.valid||!p||![p.sunAzimuth,p.sunAltitude,p.heading,p.dni,r.lat,r.lng].every(Number.isFinite))continue;
        report.valid++;
        if(p.sunAltitude<=0||p.dni<120)continue;
        if(p.occlusion!==1)report.direct++;
        const hits={};
        for(const [name,ray] of Object.entries(models))hits[name]=ray(r,session.vehicle?.on?session.vehicle.eye:1.5);
        selected.push({r,p,hits});
    }
    const oldPairs=new Map();
    for(const [name,data] of Object.entries(report.models)){
        const times=[],strata=new Map(),lights=[];
        for(const {r,p,hits} of selected){
            const h=hits[name],lux=r.sensor.light?.lux;
            const fresh=r.sensor.lightFresh&&Number.isFinite(lux)&&lux>=0;
            if(fresh&&p.weather==='OPEN_METEO_FORECAST'&&hits.v98&&hits.v99&&h)
                lights.push([r.at-session.started,lux,p.occlusion===1?0:p.dni*Math.sin(p.sunAltitude*Math.PI/180)*(1-h.blocked)]);
            if(p.occlusion===1)continue;
            if(h?.blocked!==hits.v98?.blocked||h?.kind!==hits.v98?.kind)data.changedFrom98++;
            if(!h)continue;
            data.supported++;
            if(h.updated)data.updated++;
            if(h.blocked){data[h.kind]++;times.push(r.at);}
            if(!fresh)continue;
            if(!strata.has(p.weather))strata.set(p.weather,[[],[]]);
            strata.get(p.weather)[Number(h.blocked>0)].push(lux);
        }
        for(const mark of session.marks)if(times.some(at=>at>=mark.at-10000&&at<=mark.at+2000))data.markOverlap++;
        for(const [open,shade] of strata.values())if(open.length>=20&&shade.length>=20)
            data.contrasts.push({open:open.length,shade:shade.length,openLux:median(open),shadeLux:median(shade)});
        for(const d of data.sensor){
            const bins=new Map();
            for(const [ms,lux,value] of lights){
                const key=Math.floor(ms/1000/d.seconds);
                if(!bins.has(key))bins.set(key,[[],[]]);
                const b=bins.get(key);b[0].push(lux);b[1].push(value);
            }
            let prev;
            const before=d.pairs;
            d.samples+=lights.length;
            for(const [key,[luxes,values]] of bins){
                if(luxes.length<Math.ceil(d.seconds/2))continue;
                const lux=median(luxes),value=median(values);
                if(prev&&prev.key===key-1&&lux!==prev.lux){
                    const sign=(lux-prev.lux)*(value-prev.value);
                    d.pairs++;d.same+=+(sign>0);d.tied+=+(sign===0);
                    const index=d.seconds+'-'+key;
                    if(name==='v98')oldPairs.set(index,Math.sign(sign));
                    if(name==='v99'){
                        const old=oldPairs.get(index),p=report.paired.find(x=>x.seconds===d.seconds);
                        assert.ok(Number.isFinite(old));
                        if(!sign||!old)p.ties++;
                        else if(Math.sign(sign)===old)p.unchanged++;
                        else if(sign>0)p.gained++;
                        else p.lost++;
                    }
                }
                prev={key,lux,value};
            }
            if(before<d.pairs)d.drives++;
            d.agreementPct=d.pairs?Math.round(1000*(d.same+d.tied/2)/d.pairs)/10:null;
        }
    }
}
const out=process.env.SHADE_INTERNAL==='1'?'dist-release/shade99/internal-comparison.json':'dist-release/shade99/field.json';
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
