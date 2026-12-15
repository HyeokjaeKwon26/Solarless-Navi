/* Numeric evidence only. Never use sensor proxies as driver labels or navigation inputs. */
(function(root, factory) {
    if(typeof module==='object' && module.exports)module.exports=factory(require('fflate'),require('./eta-progress.js'));
    else root.FieldEvidence=factory(root.fflate,root.EtaProgress);
})(typeof window==='object'?window:globalThis,function(zip,eta){
    'use strict';
    const type='solarless-validation',schema=1;
    const n=(x,places=4)=>Number.isFinite(x)?Number(x.toFixed(places)):null;
    const time=value=>value==null?null:n(new Date(value).getTime(),0);
    function prediction(s,details=true){
        if(!s)return null;
        const scene=s.sceneOcclusion;
        const ground=Object.hasOwn(s,'surface')?s.surface:scene?.surface;
        const occlusion=n(s.occlusionRatio), risk=n(s.glareRisk);
        const model=s.irradiance?.model||null;
        return {geometryIndex:Number.isInteger(s.geometryIndex)?s.geometryIndex:undefined,
            risk,passAt:time(s.passTime),heading:n(s.heading),pitch:n(s.roadPitch??scene?.pitch),
            ...(ground&&details?{groundM:n(ground.z,2),groundSource:ground.source,gradeDeg:n(ground.pitch,2),
                gradeWindowM:n(ground.half*2,1),lateral:ground.lateral,canopy:ground.canopy,
                edgeM:Number.isFinite(ground.boundaryM)?n(ground.boundaryM,1):undefined,
                gradeQuality:ground.quality,gradeReason:ground.reason,
                approachDeg:n(ground.approach,2),exitDeg:n(ground.exit,2),
                horizonDeg:n(ground.horizon,2),nearHorizonDeg:n(ground.nearAngle,2),
                rayAzimuth:n(ground.horizonAzimuth,2),rayComplete:ground.fullRay,eyeM:n(ground.eye,2),
                blocker:ground.obstacle,blockerM:n(ground.obstacleDistance,1),peakM:n(ground.horizonDistance,1),
                groundPair:ground.datum,rebasedBuildings:ground.pairedBuildings,legacyBuildings:ground.legacyBuildings}:{}),
            sunAltitude:n(s.sunAltitude),dni:n(s.irradiance?.dni,1),weather:model,
            occlusion,occlusionAt:time(s.occlusionAt),...(details?{shadeFresh:s.shadeFresh,boundary:s.shadeBoundary}:{}),shade:s.shadeState||null,source:s.shadeSource||null,
            building:scene?.buildingBlocked??null,terrain:scene?.terrainBlocked??null,
            evidence:occlusion!==null && model==='OPEN_METEO_FORECAST'&&!s.shadeBoundary&&!s.peripheralGlare};
    }
    function plan(route,at,mode,limit){
        const a=route?.analyzed;
        if(!a?.segments?.length)return null;
        const count=Math.min(a.segments.length,limit);
        const lastIndex=a.segments[count-1]?.geometryIndex;
        const points=Number.isInteger(lastIndex)?Math.min(lastIndex+2,count+1024):count+1;
        return {at,mode,baseSec:n(route.baseDurationSec,1),initialSec:n(route.durationSec,1),
            timing:route.timeBreakdown?route.routeSteps?.slice(0,600).map(step=>({
                group:step.timingGroup||'other',meters:n(step.distance,1),sec:n(step.duration,2),
                roadSec:n(step.roadDelta,2),controlSec:n(step.controlDelta,2),turnSec:n(step.turnDelta,2)
            })):undefined,
            timeBreakdown:route.timeBreakdown,controlSec:n(route.controlSeconds,1),controls:route.controls?.slice(0,600).map(h=>({at:n(h.at,1),kind:h.kind,type:h.type,source:h.source,seconds:n(h.seconds,1)})),
            segments:a.segments.slice(0,count).map(s=>prediction(s,false)),
            coordinates:(a.coordinates||[]).slice(0,count?points:0).map(([lng,lat])=>[n(lng,6),n(lat,6)]),
            truncated:a.segments.length>count||(a.coordinates?.length||0)>points};
    }
    // The route card uses an edge midpoint. Keep this separate from the point-specific
    // reconstruction. The snapshot lives only for the active plan, never in the exported ZIP.
    function freezeCells(segments,count){
        return segments.slice(0,count).map(s=>{
            const span=s.lightSpan;
            return {p1:s.p1?.slice(),heading:s.heading,seconds:n(s.segmentDurationSec),
                atmosphere:{...s.atmosphereOptions},passAt:time(s.passTime),
                dni:n(s.irradiance?.dni),weather:s.irradiance?.model,
                occlusionRatio:n(s.occlusionRatio),roadPitch:n(s.roadPitch),shadeSource:s.shadeSource,
                shadeBoundary:!!s.shadeBoundary,occlusionAt:time(s.occlusionAt),
                lightSpan:span?{length:span.length,parts:span.parts.map(p=>({...p}))}:null};
        });
    }

    // One factor at a time, with the same irradiance, heading and occlusion. These
    // hypothetical scores never feed back into navigation, route order or warnings.
    function matchPoint(cell,fraction,live,api){
        if(!cell||!Number.isFinite(fraction)||fraction<0||fraction>1||!Number.isFinite(cell.passAt)||
           !Number.isFinite(cell.dni)||!Number.isFinite(cell.heading)||cell.p1?.length!==2||!cell.p1.every(Number.isFinite)||
           !Number.isFinite(live?.sunAltitude)||!Number.isFinite(live?.sunAzimuth))return null;
        const part=cell.lightSpan ? api.RoadLight.current(cell,fraction) : cell;
        const passAt=cell.passAt+Math.round((fraction-.5)*Math.max(0,cell.seconds||0)*1000);
        const sun=api.SunCalc.getPosition(new Date(passAt),cell.p1[0],cell.p1[1],cell.atmosphere);
        const now={altitude:live.sunAltitude,azimuth:live.sunAzimuth};
        const glare=cell.lightSpan ? api.RoadLight.glare : api.SolarPhysics.drivingGlare;
        const score=(position,dni,shade,pitch)=>glare(cell.heading,position,{dni},shade,pitch);
        const shade=n(part.occlusionRatio),pitch=n(part.roadPitch);
        const projected=score(sun,cell.dni,shade,pitch);
        const clock=score(now,cell.dni,shade,pitch);
        const withLight=Number.isFinite(live.dni)?score(now,live.dni,shade,pitch):null;
        const known=shade!==null&&!part.shadeBoundary&&cell.weather==='OPEN_METEO_FORECAST';
        return {passAt,subcell:!!cell.lightSpan,occlusion:shade,shadeAt:time(part.occlusionAt),
            pitch,source:part.shadeSource||null,risk:n(projected.glareRisk),sunAltitude:n(sun.altitude),
            sunAzimuth:n(sun.azimuth),clockRisk:n(clock.glareRisk),lightRisk:n(withLight?.glareRisk),
            flatRisk:n(score(sun,cell.dni,shade,0).glareRisk),openRisk:n(score(sun,cell.dni,0,pitch).glareRisk),
            evidence:known&&!projected.peripheralGlare,clockEvidence:known&&!clock.peripheralGlare};
    }
    function lookup(segments,geometryIndex){
        if(!Number.isInteger(geometryIndex)||!segments)return null;
        const direct=segments[geometryIndex];
        if(direct&&(direct.geometryIndex==null||direct.geometryIndex===geometryIndex))return geometryIndex;
        let lo=0,hi=segments.length-1;
        while(lo<=hi){
            const mid=(lo+hi)>>1,k=segments[mid].geometryIndex;
            if(k===geometryIndex)return mid;
            if(k<geometryIndex)lo=mid+1;
            else hi=mid-1;
        }
        return null;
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
        if(lightFresh && earlier?.lightFresh && previous.valid && !row.resumed && row.route===previous.route && row.at-previous.at<=4000 &&
           row.at>previous.at && light.at>earlier.light.at && light.at-earlier.light.at<=4000 && Number.isFinite(light.lux) && light.lux>=0 &&
           Number.isFinite(earlier.light.lux) && earlier.light.lux>=0 && Math.max(light.lux,earlier.light.lux)>=200){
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
            const p=kind==='guidance'?{risk:r.warningRisk,evidence:r.live?.evidence===true&&r.motion?.visual===true}:r[kind];
            if(!r.valid||!Number.isFinite(p?.risk)||p.evidence!==true){m.excluded++;continue;}
            m[r.glare?(p.risk>.45?'hit':'miss'):(p.risk>.45?'falseAlarm':'correctNegative')]++;
        }
        return m;
    }
    // Candidate evidence is only attached to an existing GPS row. Coordinates
    // follow the archive's precise export switch. Nothing feeds back into routing.
    function impulseCandidate(row,reading,controls){
        const pulse=reading?.impulse;
        if(!pulse||!row.valid||row.resumed||!(row.speed>=7&&row.speed<=70)||
            !(row.accuracy>0&&row.accuracy<=15)||!Number.isFinite(pulse.at)||
            Math.abs(row.at-pulse.at)>1500||!(pulse.peak>=1.85&&pulse.peak<=12))return;
        const progress=Number.isFinite(row.progress)?row.progress+(pulse.at-row.at)*row.speed/3600:null;
        let gap=Infinity;
        if(progress!==null)for(const h of controls||[])if(h.kind==='bump'&&Number.isFinite(h.at))gap=Math.min(gap,Math.abs(h.at-progress));
        return {at:pulse.at,peakMS2:n(pulse.peak,2),mappedWithin20m:progress==null?null:gap<=20};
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
        return {samples:rows.length,impulses:count(r=>r.impulseCandidate),valid:count(r=>r.valid),paired:eligible.length,
            luxReadings:freshLux.size,cameraFrames:freshImages.size,
            brightCenter:count(r=>r.signal==='bright-center'),darker:count(r=>r.signal==='darker'),
            brighter:count(r=>r.signal==='brighter'),labels:count(r=>typeof r.glare==='boolean'),
            medianPassOffsetSec:drift.length?n(drift[Math.floor(drift.length/2)]/1000,1):null,
            groundSamples:count(r=>r.valid&&Number.isFinite(r.live?.groundM)),
            gradeSamples:count(r=>r.valid&&Number.isFinite(r.live?.gradeDeg)),
            terrain:{regional:count(r=>r.valid&&['maState','us3dep','jp10','ca1','nz1'].includes(r.live?.groundSource)),
                lateral:count(r=>r.valid&&(r.live?.lateral?.left||r.live?.lateral?.right||r.live?.lateral?.innerConflict)),
                canopy:count(r=>r.valid&&r.live?.canopy),
                glass:count(r=>r.valid&&(r.live?.glass?.pillar||r.live?.glass?.visor||r.live?.glass?.header)),
                world:count(r=>r.valid&&['world12','world-context'].includes(r.live?.groundSource)),
                road:count(r=>r.valid&&r.live?.groundSource==='road1'),deck:count(r=>r.valid&&r.live?.groundSource==='deck17'),
                held:count(r=>r.valid&&r.live?.gradeQuality==='held'),
                horizon:count(r=>r.valid&&Number.isFinite(r.live?.horizonDeg)),
                paired:count(r=>r.valid&&Number.isFinite(r.live?.previousRisk)&&Number.isFinite(r.live?.trialRisk)),
                thresholdChanges:count(r=>r.valid&&Number.isFinite(r.live?.previousRisk)&&Number.isFinite(r.live?.trialRisk)&&
                    (r.live.previousRisk>.45)!==(r.live.trialRisk>.45))},
            planned:metrics(rows,'planned'),live:metrics(rows,'live'),guidance:metrics(rows,'guidance')};
    }
    // No free text, device identifiers, pixels, search history or destination names.
    function archive(trip,rows,precise){
        const session={schema,type,version:trip.version,code:trip.code,started:trip.started,ended:trip.ended,
            reason:trip.reason,precise:!!precise,
            marks:(trip.marks||[]).map(({at,seq,ageMs,reason})=>({at,seq,ageMs,reason})),
            requestedCamera:trip.camera,vehicle:trip.vehicle,
            validationThreshold:.45,units:'Unix ms, degrees, meters, km/h, lux, hPa, vertical impulse m/s², Y 0-255, exposure ns',
            source:'foreground GPS; rear camera statistics; live marks and post-trip observations',
            summary:summary(rows)};
        if(trip.guidance)session.guidance={...trip.guidance,events:trip.guidance.events.map(({detail,...event})=>
            precise&&detail?{...event,detail}:event)};
        const samples=rows.map(row=>{
            const {lat,lng,street,humpArea,...data}=row;
            if(precise&&humpArea&&row.impulseCandidate)data.humpArea=humpArea;
            if(precise)Object.assign(data,{lat,lng});
            return data;
        });
        const routes=trip.routes.map(({coordinates,...meta},i)=>{
            if(meta.controls?.length&&eta)meta.passages=eta.passages(samples.filter(s=>s.route===i),meta.controls);
            return precise?{...meta,coordinates}:meta;
        });
        const json=value=>zip.strToU8(JSON.stringify(value));
        const csv=[['time_ms','route','segment','valid','speed_kmh','accuracy_m','planned_risk','pass_risk','shown_risk',
            'planned_at','pass_occlusion','lux','center_bright','signal','driver_glare']];
        for(const r of samples)csv.push([r.at,r.route,r.segment,r.valid,r.speed,r.accuracy,r.planned?.risk,r.live?.risk,r.screenRisk,
            r.planned?.passAt,r.live?.occlusion,r.sensor.lightFresh?r.sensor.light.lux:null,
            r.sensor.imageFresh?r.sensor.image.centerBright:null,r.signal,r.glare]);
        return zip.zipSync({'session.json':json(session),'routes.json':json(routes),'samples.json':json(samples),
            'timeline.csv':zip.strToU8(csv.map(a=>a.join(',')).join('\n')+'\n')},{level:3});
    }
    return {type,schema,n,plan,prediction,freezeCells,matchPoint,lookup,mark,classify,impulseCandidate,summary,archive};
});
