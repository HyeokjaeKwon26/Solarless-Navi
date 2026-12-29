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
            occlusion,occlusionAt:time(s.occlusionAt),...(details?{shadeFresh:s.shadeFresh,boundary:s.shadeBoundary,
                ...(s.irradiance?.weather?.volatile?{volatile:true}:{}),...(s.peripheralGlare?{peripheralGlare:true}:{})}:{}),shade:s.shadeState||null,source:s.shadeSource||null,
            building:scene?.buildingBlocked??null,terrain:scene?.terrainBlocked??null,
            evidence:occlusion!==null && model==='OPEN_METEO_FORECAST'&&s.shadeFresh!==false&&!s.irradiance?.weather?.volatile&&!s.shadeBoundary&&!s.peripheralGlare};
    }
    function plan(route,at,mode,limit){
        const a=route?.analyzed;
        if(!a?.segments?.length)return null;
        const count=Math.min(a.segments.length,limit);
        const lastIndex=a.segments[count-1]?.geometryIndex;
        const points=Number.isInteger(lastIndex)?Math.min(lastIndex+2,count+1024):count+1;
        // Distances along the route only. No provider payload, street identifiers or lookup keys.
        const t=route.traffic,spans=t?.observedRanges;
        const coverage=t?.coverage>0?{coverage:t.coverage,
            observedRanges:Array.isArray(spans)&&spans.length<=128?spans.map(([a,b])=>[n(a,1),n(b,1)]):undefined}:undefined;
        const clockContext={offline:!!route.offline,staticTiming:!!route.staticTiming,traffic:coverage,
            remainingForecast:route.remainingForecast?.traffic?.coverage>0?{traffic:{coverage:route.remainingForecast.traffic.coverage}}:undefined};
        return {at,mode,clockContext,baseSec:n(route.baseDurationSec,1),initialSec:n(route.durationSec,1),
            passageSec:n(route.passage?.durationSec,1),passageEarlySec:n(route.passage?.spreadSec,1),passageLateSec:n(route.passage?.lateSec,1),
            ...(a.shadeEstimate?{shadeEstimate:a.shadeEstimate}:{}),
            timing:route.timeBreakdown?route.routeSteps?.slice(0,600).map(step=>({
                group:step.timingGroup||'other',meters:n(step.distance,1),sec:n(step.duration,2),
                ...(step.waits?.length?{waits:step.waits.slice(0,100).map(w=>({at:n(w.at,1),seconds:n(w.seconds,2)}))}:{}),
                roadSec:n(step.roadDelta,2),controlSec:n(step.controlDelta,2),turnSec:n(step.turnDelta,2),
                ...(step.priorWaits?.length?{priorWaits:step.priorWaits.slice(0,100).map(w=>({at:n(w.at,1),seconds:n(w.seconds,2)}))}:{}),
                ...(step.priorDelta||step.typicalDelta?{priorSec:n(step.priorDelta,2),typicalSec:n(step.typicalDelta,2)}:{})
            })):undefined,
            timeBreakdown:route.timeBreakdown,controlSec:n(route.controlSeconds,1),controls:route.controls?.slice(0,600).map(h=>({at:n(h.at,1),kind:h.kind,type:h.type,source:h.source,...(h.typical?{typical:true}:{}),seconds:n(h.seconds,1),samples:h.samples||undefined})),
            segments:a.segments.slice(0,count).map(s=>prediction(s,false)),
            coordinates:(a.coordinates||[]).slice(0,count?points:0).map(([lng,lat])=>[n(lng,6),n(lat,6)]),
            truncated:a.segments.length>count||(a.coordinates?.length||0)>points};
    }
    // For successive analyses of the same geometry, retain distinct clocks,
    // controls and point-level forecasts. Never borrow another revision's risk.
    function storePlan(plans,p,remaining){
        if(plans.length>=64)return {index:-1,cost:0,partial:true};
        const {coordinates,segments,...meta}=p;
        const same=!p.truncated&&coordinates.length>1?plans.findIndex(q=>!q.truncated&&
            q.coordinates?.length===coordinates.length&&coordinates.every(([x,y],i)=>
                q.coordinates[i][0]===x&&q.coordinates[i][1]===y)):-1;
        if(same>=0){
            const revision={...meta,geometryFrom:same,sampledForecast:true,segments:[]};
            return {index:plans.push(revision)-1,cost:0,partial:false};
        }
        const cost=Math.min(remaining,segments.length);
        const partial=cost<segments.length||p.truncated;
        const item=cost===segments.length?p:{...meta,segments:segments.slice(0,cost),
            coordinates:coordinates.slice(0,cost?Math.min(cost+1024,(segments[cost-1]?.geometryIndex??cost-1)+2):0),
            sampledForecast:true,truncated:true};
        return {index:plans.push(item)-1,cost,partial};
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
        const score=(position,dni,shade,pitch,model=cell.weather)=>glare(cell.heading,position,{dni,model},shade,
            cell.lightSpan?pitch:{pitchDeg:pitch??0});
        const shade=n(part.occlusionRatio),pitch=n(part.roadPitch);
        const projected=score(sun,cell.dni,shade,pitch);
        const clock=score(now,cell.dni,shade,pitch);
        const withLight=Number.isFinite(live.dni)?score(now,live.dni,shade,pitch,live.weather):null;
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
    function mark(reading,t,row,previous){
        const s=reading||{};
        let image=s.image||null;
        // Numeric backup from the same aim, only when the last capture missed
        // its deadline. Keep the original clock, never extend the matching window.
        if(image?.previousSun){
            const {previousSun:prior,...latest}=image;
            image=latest;
            if(row?.at===t && previous && latest.target==='stale' &&
               prior.aimAt===previous.at && prior.at!==previous.sensor?.image?.at &&
               Number.isFinite(latest.at) && latest.at-prior.aimAt>1200 &&
               prior.at>=prior.aimAt && latest.at>prior.at && latest.at-prior.at<=1200 &&
               row.accuracy>0 && row.accuracy<=15 && row.speed>=8 &&
               frame(prior,row,previous)){
                image={...prior,skippedStaleAt:latest.at};
            }
        }
        return {status:s.paused?'paused':s.cameraState||'unavailable',lightAvailable:s.lightAvailable===true,
            light:s.light||null,image,pose:s.pose||null,pressure:s.pressure||null,
            lightFresh:fresh(s.light,t,2500),imageFresh:fresh(image,t,1500)};
    }
    // Look for a rapid change, not a universal lux threshold. A windshield,
    // the mount and phone autoexposure can all change this signal.
    function classify(row,previous){
        if(!row.valid)return 'unknown';
        const {image,light,imageFresh,lightFresh}=row.sensor;
        const earlier=previous?.sensor;
        const night=r=>Number.isFinite(r?.live?.sunAltitude)&&r.live.sunAltitude<=0;
        if(night(row))return imageFresh&&image.centerBright>=.08&&image.brightFraction<.92
            ?'night-bright-center':lightFresh||imageFresh?'night-observed':'unknown';
        const camera=rearSignal(row);
        if(camera)return 'rear-'+camera;
        if(lightFresh && earlier?.lightFresh && previous.valid && !night(previous) && !row.resumed && row.route===previous.route && row.at-previous.at<=4000 &&
           row.at>previous.at && light.at>earlier.light.at && light.at-earlier.light.at<=4000 && Number.isFinite(light.lux) && light.lux>=0 &&
           Number.isFinite(earlier.light.lux) && earlier.light.lux>=0 && Math.max(light.lux,earlier.light.lux)>=200){
            const ratio=(light.lux+1)/(earlier.light.lux+1);
            if(ratio<.35)return 'darker';
            if(ratio>2.85)return 'brighter';
        }
        if(imageFresh && image.centerBright>=.08 && image.brightFraction<.92)return 'bright-center';
        return lightFresh||imageFresh?'observed':'unknown';
    }
    // Auxiliary directional irradiance in W/m², not lux or driver glare risk.
    function ambient(p,blocked){
        if(![p?.sunAltitude,p?.heading,p?.sunAzimuth,p?.dni,blocked].every(Number.isFinite)||
            p.sunAltitude<=0||p.dni<0||blocked<0||blocked>1)return null;
        const rad=Math.PI/180,alt=p.sunAltitude*rad;
        return n((p.occlusion===1?0:p.dni)*(1-blocked)*
            (Math.sin(alt)+Math.abs(Math.cos(alt)*Math.cos((p.sunAzimuth-p.heading)*rad))),2);
    }
    // A bright patch can be glare, reflection or a cloud. It is never a driver label.
    function frame(image,row,previous){
        if(!row?.valid||!(row.live?.sunAltitude>0)||image?.target!=='projected'||
            ![image.aimAt,image.at,image.sunContrast,image.sunClip,image.ringClip].every(Number.isFinite)||
            Math.abs(image.aimAt-image.at)>1200||Math.abs(row.at-image.at)>1500)return;
        const aimed=previous?.at===image.aimAt&&!row.resumed&&previous.route===row.route?previous:row;
        if(aimed.at!==image.aimAt||!aimed.valid||![aimed.heading,row.heading].every(Number.isFinite)||
            Math.abs(((aimed.heading-row.heading+540)%360)-180)>8)return;
        return {offsetMs:image.at-row.at,clock:image.clock,exposureMatched:Number.isFinite(image.relativeY),
            signal:image.ringClip>.3?'diffuse':image.sunClip>.03&&image.sunContrast>=20?'localized':
                image.sunClip>.03?'ambiguous':'no-peak'};
    }
    // Only driver judgements can score a prediction. A projected camera patch
    // can corroborate forward brightness, never decide glare or shade at the seat.
    function rearSignal(row){
        const f=row?.sensor?.image;
        if(!row?.valid||!row.sensor?.imageFresh||!(row.live?.sunAltitude>0)||!row.solarFrame||
            f?.target!=='projected'||!Number.isFinite(f.at)||!Number.isFinite(row.at)||
            Math.abs(f.at-row.at)>1500||!Number.isFinite(f.aimAt)||Math.abs(f.aimAt-f.at)>1200||
            !Number.isFinite(f.sunContrast)||![f.sunClip,f.ringClip].every(v=>Number.isFinite(v)&&v>=0&&v<=1))return null;
        return ['localized','no-peak','diffuse','ambiguous'].includes(row.solarFrame.signal)?row.solarFrame.signal:null;
    }
    function validation(rows){
        const rear={localized:0,'no-peak':0,diffuse:0,ambiguous:0,unique:0,usable:0,recovered:0,
            outside:0,unaligned:0,stale:0,other:0};
        const driver={glare:0,noGlare:0,unsure:0,unrated:0,paired:0,withPeak:0,withoutPeak:0,
            seatRatings:0,reviewed:0,liveMarks:0};
        const frames=new Set();
        for(const r of rows){
            if(!r.valid)continue;
            const rated=typeof r.glare==='boolean';
            if(rated){
                driver[r.glare?'glare':'noGlare']++;
                driver[r.reviewMethod==='live'?'liveMarks':'reviewed']++;
            }else driver[r.glare===null?'unsure':'unrated']++;
            if(['sun','partial','shadow'].includes(r.sunLabel))driver.seatRatings++;
            const f=r.sensor?.image;
            if(!Number.isFinite(f?.at)||frames.has(f.at)||!(r.live?.sunAltitude>0))continue;
            frames.add(f.at);rear.unique++;
            const result=rearSignal(r);
            if(!result){
                if(!r.sensor.imageFresh||f.target==='stale'||Math.abs(f.at-r.at)>1500||Math.abs(f.at-f.aimAt)>1200)rear.stale++;
                else if(f.target==='outside-or-unknown')rear.outside++;
                else if(f.target==='unaligned')rear.unaligned++;
                else rear.other++;
                continue;
            }
            rear[result]++;
            if(result==='diffuse'||result==='ambiguous')continue;
            rear.usable++;
            if(Number.isFinite(f.skippedStaleAt))rear.recovered++;
            if(rated){
                driver.paired++;
                if(r.glare)driver[result==='localized'?'withPeak':'withoutPeak']++;
            }
        }
        return {reference:'driver',support:'rear-sun-window',ambient:'context-only',
            driver,rear,passage:metrics(rows,'live')};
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
    // Link only a short burst, anchored at its first peak so adjacent humps
    // cannot merge through a chain of intermediate measurements.
    function impulsePassages(rows){
        const groups=[];
        for(const [index,row] of rows.entries()){
            const h=row.impulseCandidate;
            if(!h||!Number.isFinite(h.at))continue;
            const last=groups.at(-1),dt=last?(h.at-last.at)/1000:Infinity;
            const gap=last&&Number.isFinite(row.progress)&&Number.isFinite(last.start)?
                Math.abs(row.progress-last.start):Infinity;
            const merge=last&&!row.resumed&&row.route===last.route&&h.mappedWithin20m===last.mapped&&
                dt>=0&&dt<=2.5&&gap<=Math.min(16,5+dt*row.speed/3.6)&&
                (!Number.isFinite(row.heading)||!Number.isFinite(last.heading)||Math.abs((row.heading-last.heading+540)%360-180)<35);
            if(merge){
                last.indices.push(index);
                last.peak=Math.max(last.peak,h.peakMS2);
            }else groups.push({at:h.at,route:row.route,start:row.progress,heading:row.heading,mapped:h.mappedWithin20m,
                peak:h.peakMS2,indices:[index]});
        }
        return groups;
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
            impulsePassages:impulsePassages(rows).length,matched:count(r=>r.valid&&!!r.matched),
            nightBrightCenter:count(r=>r.signal==='night-bright-center'),
            luxReadings:freshLux.size,cameraFrames:freshImages.size,
            sunLabels:count(r=>r.valid&&['sun','shadow','partial'].includes(r.sunLabel)),
            sunFrames:count(r=>r.valid&&!!r.solarFrame),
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
    // Compare signal onsets, not every frame of a persistent cue. The screen
    // observation has its own clock. Never infer that a prediction was rendered.
    function markTiming(rows,marks=[]){
        const index=new Map(),events=[],contexts=new Map();
        let prev=null,channel=null,display=null,block=0;
        for(const r of rows){
            if(!r.valid||!Number.isFinite(r.at)||!Number.isInteger(r.route)||r.route<0){
                prev=null;continue;
            }
            if(!prev||r.route!==prev.route||r.at<=prev.at||r.at-prev.at>2500){
                block++;channel=display=null;
            }
            const kind=r.warningRisk>.45?'strong':r.motion?.cue?'visual':null;
            if(kind&&kind!==channel)events.push({kind,at:r.at,block});
            channel=kind;
            const d=r.display;
            const visible=d&&Number.isFinite(d.at)&&d.at>=r.at&&d.at-r.at<=2500&&
                typeof d.kind==='string'&&!['off','none',''].includes(d.kind);
            const shown=visible?(d.kind==='warning'?'strong':'visual'):null;
            if(shown&&display!==shown)events.push({kind:shown,at:d.at,block,screen:true});
            display=shown;
            if(Number.isInteger(r.seq))index.set(r.seq,{r,block});
            if(d)contexts.set(block,true);
            prev=r;
        }
        const samples=marks.slice(0,600).map((m,i)=>({m,i})).sort((a,b)=>a.m.at-b.m.at);
        const matched=new Array(samples.length),used=new Set();
        for(const {m,i} of samples){
            const item=index.get(m.seq),r=item?.r;
            if(!r||r.glare!==true||r.live?.evidence!==true||!Number.isFinite(m.at)||m.at<r.at||m.at-r.at>2500){
                matched[i]={eligible:false};continue;
            }
            const pair=screen=>{
                let best;
                for(const e of events){
                    if(!!e.screen!==screen||e.block!==item.block||used.has(e)||m.at<e.at||m.at-e.at>8000)continue;
                    if(!best||e.at>best.at)best=e;
                }
                if(!best)return null;
                used.add(best);return {kind:best.kind,leadMs:Math.round(m.at-best.at)};
            };
            matched[i]={eligible:true,predicted:pair(false),rendered:pair(true),screenRecorded:contexts.has(item.block)};
        }
        const eligible=matched.filter(x=>x.eligible);
        const windows=[2000,4000,8000].map(ms=>{
            const count=k=>eligible.filter(x=>x[k]&&x[k].leadMs<=ms);
            return {ms,strong:count('predicted').filter(x=>x.predicted.kind==='strong').length,
                signals:count('predicted').length,shown:count('rendered').length};
        });
        return {eligible:eligible.length,matched,windows};
    }
    // Mutually exclusive measured time, not a prediction. Do not turn a
    // disconnected stop or a missing fix into assumed road congestion.
    function elapsedParts(rows,plans=[]){
        const totals={moving:0,junction:0,stopped:0,pause:0,gap:0};
        let previous=null,controls=null,index=0;
        for(const r of rows){
            const list=plans[r.route]?.controls;
            if(controls!==list||r.progress<previous?.progress){controls=list;index=0;}
            let near=r.eta?.inputs?.nearControl;
            if(near==null&&Number.isFinite(r.progress)&&Array.isArray(list)){
                while(index<list.length&&list[index].at<r.progress-5)index++;
                for(let j=index;j<list.length&&list[j].at<=r.progress+55;j++){
                    if(['signal','stop','all','rail','yield'].includes(list[j].kind)){near=true;break;}
                }
            }
            const sample={at:r.at,route:r.route,valid:r.valid,speed:r.speed,progress:r.progress,
                nearControl:!!near,interrupted:r.paused===true||r.reason==='temporary-stop'};
            if(previous&&r.at>previous.at){
                const part=r.resumed||!eta?.interval?'gap':eta.interval(previous,sample);
                totals[part]+=r.at-previous.at;
            }
            previous=sample;
        }
        return Object.fromEntries(Object.entries(totals).map(([k,v])=>[k+'Sec',n(v/1000,1)]));
    }
    // Count only the observed stationary portion at a recognised off-road
    // stop. A long wait, access road or missing GPS alone proves nothing.
    function etaAudit(session,rows){
        const {started,ended}=session;
        if(!Number.isFinite(started)||!Number.isFinite(ended)||ended<=started)return;
        const stopped=r=>r.paused===true&&(r.pauseReason==='fuel'||r.pauseReason==='parking')&&
            r.speed>=0&&r.speed<=4.5&&Number.isFinite(r.speed)&&r.accuracy>0&&r.accuracy<=10;
        let last,personalMs=0,bin=-1,samples=0,withPrior=0,withoutPrior=0;
        const arrival=session.reason==='arrived'&&!session.guidance?.events?.some(e=>
            e.kind==='reroute-start'&&e.reason==='destination-change');
        for(const r of rows){
            if(!Number.isFinite(r.at)||r.at<started||r.at>ended||last&&r.at<=last.at)continue;
            if(last&&!r.resumed&&r.at-last.at<=4000&&last.route===r.route&&
               last.pauseReason===r.pauseReason&&stopped(last)&&stopped(r))personalMs+=r.at-last.at;
            last=r;
            const value=r.eta,t=Math.floor((r.at-started)/10000);
            if(!arrival||bin===t||!r.valid||!value?.paceEligible||value.laterLegSec>0||
               !Number.isFinite(value.beforePeakSec)||!Number.isFinite(value.hudSec))continue;
            bin=t;samples++;
            const truth=(ended-r.at)/1000;
            withPrior+=Math.abs(value.hudSec-truth);withoutPrior+=Math.abs(value.beforePeakSec-truth);
        }
        return {elapsedSec:n((ended-started)/1000,1),observedPersonalSec:n(personalMs/1000,1),
            excludingObservedSec:n((ended-started-personalMs)/1000,1),
            ...(samples?{live:{samples,withPeakMae:n(withPrior/samples,1),withoutPeakMae:n(withoutPrior/samples,1)}}:{})};
    }
    // Derived only at review/export. No polling, wake lock, new sensor or
    // periodic work. Gaps include the recording policy and are not GNSS rates.
    function deviceSummary(rows,events=[]){
        const intervals=[],age=[],accuracy=[];
        let last=null,high=null,thermal=null,first=null,previous=null,drain=0,seconds=0;
        for(const r of rows){
            if(!Number.isFinite(r.at))continue;
            if(!r.resumed&&last!==null&&r.at>last)intervals.push(r.at-last);
            last=r.at;
            if(r.valid&&r.accuracy>0&&Number.isFinite(r.accuracy))accuracy.push(r.accuracy);
            if(r.valid&&Number.isFinite(r.display?.at)&&r.display.at>=r.at)age.push(r.display.at-r.at);
        }
        function flush(){
            if(first&&previous.at-first.at>=300000&&first.percent>=previous.percent){
                seconds+=(previous.at-first.at)/1000;drain+=first.percent-previous.percent;
            }
            first=previous=null;
        }
        for(const e of events){
            if(e.kind!=='power'||!Number.isFinite(e.at))continue;
            if(Number.isFinite(e.temperatureC))high=Math.max(high??-Infinity,e.temperatureC);
            if(Number.isInteger(e.thermal))thermal=Math.max(thermal??0,e.thermal);
            if(e.plugged!==false||e.charging!==false||!Number.isFinite(e.percent)||e.percent<0||e.percent>100){flush();continue;}
            if(previous&&(e.at<previous.at||e.at-previous.at>120000||e.percent>previous.percent))flush();
            first??=e;previous=e;
        }
        flush();
        const p95=xs=>xs.length?n(xs.sort((a,b)=>a-b)[Math.ceil(xs.length*.95)-1],1):null;
        return {intervalP95Ms:p95(intervals),accuracyP95M:p95(accuracy),displayP95Ms:p95(age),
            displaySamples:age.length,peakTemperatureC:high,peakThermal:thermal,
            unpluggedSec:Math.round(seconds),batteryDropPoints:seconds?n(drain,1):null};
    }
    // Compare the seconds leading up to each mark, allowing a short reaction
    // delay. Unlabelled samples are not negatives. Keep only non-location data.
    function review(rows,marks=[]){
        const events=marks.slice(0,600).map(mark=>{
            const window=rows.filter(r=>r.valid&&r.live&&r.at>=mark.at-10000&&r.at<=mark.at+2000);
            const peak=window.reduce((a,b)=>!a||b.live.risk>a.live.risk?b:a,null);
            if(!peak)return {seq:mark.seq??null,samples:0};
            const p=peak.live;
            const lux=window.filter(r=>r.sensor?.lightFresh&&Number.isFinite(r.sensor.light?.lux)).map(r=>r.sensor.light.lux);
            const advice=window.some(r=>r.warningRisk>.45&&r.motion?.visual===true);
            return {seq:mark.seq??null,samples:window.length,offsetMs:peak.at-mark.at,
                peak:n(p.risk),warning:advice,weather:p.weather==='OPEN_METEO_FORECAST',
                dni:n(p.dni),sunAltitude:n(p.sunAltitude),headingGap:Number.isFinite(p.sunAzimuth)&&Number.isFinite(p.heading)?
                    n(Math.abs((p.sunAzimuth-p.heading+540)%360-180)):null,
                grade:n(p.pitch),terrain:p.terrain===true,building:p.building===true,unknown:p.occlusion==null,
                luxRange:lux.length?[Math.min(...lux),Math.max(...lux)]:null};
        });
        const labels={hit:0,miss:0,falseAlarm:0,correctNegative:0,unknown:0};
        let possible=0,warning=0;
        for(const r of rows){
            if(!r.valid)continue;
            const high=r.warningRisk>.45;
            if(high)warning++;
            else if(r.screenRisk>.45)possible++;
            if(typeof r.glare!=='boolean')continue;
            if(!Number.isFinite(r.warningRisk)||r.motion?.visual!==true){labels.unknown++;continue;}
            labels[r.glare?(high?'hit':'miss'):(high?'falseAlarm':'correctNegative')]++;
        }
        return {events,labels,possible,warning,timing:markTiming(rows,marks)};
    }
    // Summarize observations without using the phone sensor as a substitute for
    // a person. Count the UI state and TTS requests separately from delivery.
    function channels(rows){
        const lightTimes=new Set(),frames=new Set();
        const glare={hit:0,miss:0,falseAlarm:0,correctNegative:0,unknown:0};
        const seat={sun:0,partial:0,shadow:0,unknown:0},camera={localized:0,diffuse:0,ambiguous:0,'no-peak':0};
        let obstacles=0,boundaries=0,sky=0,requests=0;
        for(const r of rows){
            if(!r.valid)continue;
            if(r.glareRequest)requests++;
            const kind=r.display?.kind;
            if(typeof r.glare==='boolean'){
                if(!kind||kind==='off')glare.unknown++;
                else glare[r.glare?(kind==='warning'?'hit':'miss'):(kind==='warning'?'falseAlarm':'correctNegative')]++;
            }
            if(Object.hasOwn(seat,r.sunLabel))seat[r.sunLabel]++;
            if(r.sensor?.lightFresh&&Number.isFinite(r.sensor.light?.at))lightTimes.add(r.sensor.light.at);
            const f=r.sensor?.image;
            if(Number.isFinite(f?.at)&&!frames.has(f.at)&&Object.hasOwn(camera,r.solarFrame?.signal)){
                frames.add(f.at);camera[r.solarFrame.signal]++;
            }
            if(r.live?.obstacle){
                obstacles++;
                if(r.live.obstacle.edge)boundaries++;
                if(r.live.obstacle.sky)sky++;
            }
        }
        return {glare,seat,camera,lightReadings:lightTimes.size,obstacles,boundaries,sky,requests};
    }
    // No free text, device identifiers, pixels, search history or destination names.
    // Keep unprompted reports, model-directed reviews and fixed time
    // samples apart. No lux or image is ever converted to a driver's rating.
    // Descriptive only. Do not use event-triggered reports to infer a false alarm rate.
    function reviewErrors(rows){
        const out={strong:0,mild:0,missed:0,excess:0,edges:0,weather:0,gps:0,unknown:0};
        for(const r of rows){
            if(!r.valid||typeof r.glare!=='boolean')continue;
            if(r.glare&&['strong','mild'].includes(r.glareStrength))out[r.glareStrength]++;
            const p=r.live;
            if(!p?.evidence||!Number.isFinite(p.risk)){out.unknown++;continue;}
            if((p.risk>.45)===r.glare)continue;
            out[r.glare?'missed':'excess']++;
            if(p.obstacle?.edge||p.boundary)out.edges++;
            if(p.beam?.volatile)out.weather++;
            if(r.accuracy>10)out.gps++;
        }
        return out;
    }
    function calibration(rows){
        const make=()=>({rated:0,unknown:0,hit:0,miss:0,falseAlarm:0,correctNegative:0,unscored:0,
            seatRated:0,seatUnknown:0,partial:0,matched:0,mismatched:0,unresolved:0});
        const groups={interval:make(),targeted:make(),driver:make(),other:make()};
        const group=tag=>tag==='interval'?groups.interval:
            ['alert','quiet','random','shade-edge','shade-interior','rear-peak','rear-quiet'].includes(tag)?
                groups.targeted:groups.other;
        for(const r of rows){
            const p=r.live;
            if(Object.hasOwn(r,'glare')){
                const out=r.reviewMethod==='live'?groups.driver:group(r.glareSample);
                if(typeof r.glare!=='boolean')out.unknown++;
                else{
                    out.rated++;
                    if(!r.valid||r.reviewMethod==='revised'||!p?.evidence||!Number.isFinite(p.risk))out.unscored++;
                    else out[r.glare?(p.risk>.45?'hit':'miss'):(p.risk>.45?'falseAlarm':'correctNegative')]++;
                }
            }
            if(!r.sunLabel)continue;
            const out=group(r.sunSample);
            if(!['sun','shadow','partial'].includes(r.sunLabel)){out.seatUnknown++;continue;}
            out.seatRated++;
            if(r.sunLabel==='partial'){out.partial++;continue;}
            // The obstacle ray is an outdoor proxy; no seat claim in weak light,
            // at transitions, or where there was no confident obstacle reading.
            const hit=p?.obstacle;
            if(!r.valid||!(p?.sunAltitude>0&&p.dni>=120)||p.weather!=='OPEN_METEO_FORECAST'||
                (hit?.known!==true&&hit?.known!==5)||hit.edge||p.boundary||!Number.isFinite(hit.estimate)||
                (hit.estimate>.2&&hit.estimate<.8))out.unresolved++;
            else out[(hit.estimate>=.8)===(r.sunLabel==='shadow')?'matched':'mismatched']++;
        }
        return groups;
    }
    function archive(trip,rows,precise){
        const session={schema,type,version:trip.version,code:trip.code,started:trip.started,ended:trip.ended,
            reason:trip.reason,precise:!!precise,
            marks:(trip.marks||[]).map(({at,seq,ageMs,reason})=>({at,seq,ageMs,reason})),
            requestedCamera:trip.camera,cameraYaw:trip.cameraYaw,alignment:trip.alignment,vehicle:trip.vehicle,
            validation:validation(rows),calibration:calibration(rows),reviewErrors:reviewErrors(rows),
            validationThreshold:.45,units:'Unix ms, degrees, meters, km/h, lux, hPa, vertical impulse m/s², Y 0-255, exposure ns',
            source:'foreground GPS; rear camera statistics; live marks and post-trip observations',
            elapsedParts:elapsedParts(rows,trip.routes),etaAudit:etaAudit(trip,rows),deviceSummary:deviceSummary(rows,trip.guidance?.events),
            summary:summary(rows),exposureReview:review(rows,trip.marks),channels:channels(rows)};
        if(trip.guidance)session.guidance={...trip.guidance,events:trip.guidance.events.map(({detail,...event})=>
            precise&&detail?{...event,detail}:event)};
        const samples=rows.map(row=>{
            const {lat,lng,street,humpArea,...data}=row;
            if(precise&&humpArea&&row.impulseCandidate)data.humpArea=humpArea;
            if(precise)Object.assign(data,{lat,lng});
            return data;
        });
        for(const [i,pass] of impulsePassages(samples).entries()){
            for(const j of pass.indices)samples[j].impulsePass=i;
        }
        const routes=trip.routes.map(({coordinates,...meta},i)=>{
            if(meta.controls?.length&&eta)meta.passages=eta.passages(samples.filter(s=>s.route===i),meta.controls);
            return precise?{...meta,coordinates}:meta;
        });
        const json=value=>zip.strToU8(JSON.stringify(value));
        const csv=[['time_ms','route','segment','valid','speed_kmh','accuracy_m','planned_risk','pass_risk','shown_risk',
            'planned_at','pass_occlusion','lux','center_bright','signal','driver_glare','driver_seat','rear_sun','rear_time_ms']];
        for(const r of samples)csv.push([r.at,r.route,r.segment,r.valid,r.speed,r.accuracy,r.planned?.risk,r.live?.risk,r.screenRisk,
            r.planned?.passAt,r.live?.occlusion,r.sensor.lightFresh?r.sensor.light.lux:null,
            r.sensor.imageFresh?r.sensor.image.centerBright:null,r.signal,r.glare,
            ['sun','shadow','partial','unknown'].includes(r.sunLabel)?r.sunLabel:null,rearSignal(r),
            rearSignal(r)?r.sensor.image.at:null]);
        return zip.zipSync({'session.json':json(session),'routes.json':json(routes),'samples.json':json(samples),
            'timeline.csv':zip.strToU8(csv.map(a=>a.join(',')).join('\n')+'\n')},{level:3});
    }
    return {elapsedParts,etaAudit,markTiming,deviceSummary,reviewErrors,type,schema,n,ambient,frame,channels,calibration,validation,rearSignal,plan,storePlan,prediction,freezeCells,matchPoint,lookup,mark,classify,impulseCandidate,impulsePassages,summary,review,archive};
});
