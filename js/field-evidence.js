/* Numeric evidence only. Never use sensor proxies as driver labels or navigation inputs. */
(function(root, factory) {
    if(typeof module==='object' && module.exports)module.exports=factory(require('fflate'));
    else root.FieldEvidence=factory(root.fflate);
})(typeof window==='object'?window:globalThis,function(zip){
    'use strict';
    const type='solarless-validation',schema=1;
    const n=(x,places=4)=>Number.isFinite(x)?Number(x.toFixed(places)):null;
    const time=value=>value==null?null:n(new Date(value).getTime(),0);
    function prediction(s){
        if(!s)return null;
        const scene=s.sceneOcclusion;
        const occlusion=n(s.occlusionRatio), risk=n(s.glareRisk);
        const model=s.irradiance?.model||null;
        return {risk,passAt:time(s.passTime),heading:n(s.heading),pitch:n(s.roadPitch??scene?.pitch),
            sunAltitude:n(s.sunAltitude),dni:n(s.irradiance?.dni,1),weather:model,
            occlusion,occlusionAt:time(s.occlusionAt),shade:s.shadeState||null,source:s.shadeSource||null,
            building:scene?.buildingBlocked??null,terrain:scene?.terrainBlocked??null,
            evidence:occlusion!==null && model==='OPEN_METEO_FORECAST'&&!s.shadeBoundary&&!s.peripheralGlare};
    }
    function plan(route,at,mode,limit){
        const a=route?.analyzed;
        if(!a?.segments?.length)return null;
        const count=Math.min(a.segments.length,limit);
        return {at,mode,segments:a.segments.slice(0,count).map(prediction),
            coordinates:(a.coordinates||[]).slice(0,count?count+1:0).map(([lng,lat])=>[n(lng,6),n(lat,6)]),
            truncated:a.segments.length>count};
    }
    function fresh(reading,t,limit){
        return Number.isFinite(reading?.at)&&Math.abs(t-reading.at)<=limit;
    }
    function mark(reading,t){
        const s=reading||{};
        return {status:s.paused?'paused':s.cameraState||'unavailable',lightAvailable:s.lightAvailable===true,
            light:s.light||null,image:s.image||null,pose:s.pose||null,pressure:s.pressure||null,
            lightFresh:fresh(s.light,t,2500),imageFresh:fresh(s.image,t,1500)};
    }
    // Look for a rapid change, not a universal lux threshold. A windshield,
    // the mount and phone autoexposure can all change this signal.
    function classify(row,previous){
        if(!row.valid)return 'unknown';
        const {image,light,imageFresh,lightFresh}=row.sensor;
        const earlier=previous?.sensor;
        if(lightFresh && earlier?.lightFresh && previous.valid && row.at-previous.at<=4000 &&
           row.at>previous.at && light.at>earlier.light.at && Number.isFinite(light.lux) &&
           Number.isFinite(earlier.light.lux) && Math.max(light.lux,earlier.light.lux)>=200){
            const ratio=(light.lux+1)/(earlier.light.lux+1);
            if(ratio<.35)return 'darker';
            if(ratio>2.85)return 'brighter';
        }
        if(imageFresh && image.centerBright>=.08 && image.brightFraction<.92)return 'bright-center';
        return lightFresh||imageFresh?'observed':'unknown';
    }
    function metrics(rows,kind){
        const m={hit:0,miss:0,falseAlarm:0,correctNegative:0,excluded:0};
        for(const r of rows){
            if(typeof r.glare!=='boolean')continue;
            const p=r[kind];
            if(!r.valid||!Number.isFinite(p?.risk)||p.evidence!==true){m.excluded++;continue;}
            m[r.glare?(p.risk>.45?'hit':'miss'):(p.risk>.45?'falseAlarm':'correctNegative')]++;
        }
        return m;
    }
    function summary(rows){
        const count=fn=>rows.filter(fn).length;
        const eligible=rows.filter(r=>r.valid&&Number.isFinite(r.planned?.risk)&&Number.isFinite(r.planned.passAt)&&Number.isFinite(r.live?.risk));
        const drift=eligible.map(r=>Math.abs(r.at-r.planned.passAt)).sort((a,b)=>a-b);
        const freshLux=new Set(),freshImages=new Set();
        for(const r of rows){
            if(r.sensor.lightFresh)freshLux.add(r.sensor.light.at);
            if(r.sensor.imageFresh)freshImages.add(r.sensor.image.at);
        }
        return {samples:rows.length,valid:count(r=>r.valid),paired:eligible.length,
            luxReadings:freshLux.size,cameraFrames:freshImages.size,
            brightCenter:count(r=>r.signal==='bright-center'),darker:count(r=>r.signal==='darker'),
            brighter:count(r=>r.signal==='brighter'),labels:count(r=>typeof r.glare==='boolean'),
            medianPassOffsetSec:drift.length?n(drift[Math.floor(drift.length/2)]/1000,1):null,
            planned:metrics(rows,'planned'),live:metrics(rows,'live')};
    }
    // No free text, device identifiers, pixels, search history or destination names.
    function archive(trip,rows,precise){
        const session={schema,type,version:trip.version,code:trip.code,started:trip.started,ended:trip.ended,
            reason:trip.reason,precise:!!precise,requestedCamera:trip.camera,vehicle:trip.vehicle,
            validationThreshold:.45,units:'Unix ms, degrees, meters, km/h, lux, hPa, Y 0-255, exposure ns',
            source:'foreground GPS; rear camera sensor coordinates; driver labels collected after trip',
            summary:summary(rows)};
        const samples=rows.map(row=>{
            const {lat,lng,street,...data}=row;
            if(precise)Object.assign(data,{lat,lng});
            return data;
        });
        const routes=trip.routes.map(({coordinates,...meta})=>precise?{...meta,coordinates}:meta);
        const json=value=>zip.strToU8(JSON.stringify(value));
        const csv=[['time_ms','route','segment','valid','speed_kmh','accuracy_m','planned_risk','pass_risk','shown_risk',
            'planned_at','pass_occlusion','lux','center_bright','signal','driver_glare']];
        for(const r of samples)csv.push([r.at,r.route,r.segment,r.valid,r.speed,r.accuracy,r.planned?.risk,r.live?.risk,r.screenRisk,
            r.planned?.passAt,r.live?.occlusion,r.sensor.lightFresh?r.sensor.light.lux:null,
            r.sensor.imageFresh?r.sensor.image.centerBright:null,r.signal,r.glare]);
        return zip.zipSync({'session.json':json(session),'routes.json':json(routes),'samples.json':json(samples),
            'timeline.csv':zip.strToU8(csv.map(a=>a.join(',')).join('\n')+'\n')},{level:3});
    }
    return {type,schema,n,plan,prediction,mark,classify,summary,archive};
});
