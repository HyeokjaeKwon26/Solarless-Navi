/* Foreground-only field trials. Writes are serialized off the navigation path. */
(function(root){
    'use strict';
    const E=root.FieldEvidence, limit=7200, maxPlans=12000, keep=5;
    const plugin=()=>root.Capacitor?.Plugins?.FieldValidation;
    // Pre-fix trips may be the only intact copy after a zero-byte export.
    // Leave those records in their original stores until explicitly removed.
    const protectedTrip=trip=>!Number.isInteger(trip.code)||trip.code<78;
    const pref='solarless_field_optin_v1';
    let transit=false;
    let enabled=false,camera=false,active=null,db,queue=Promise.resolve(),error='',pip=false;
    try{enabled=localStorage.getItem(pref)==='on';}catch{}
    const mountKey='solarless_rear_mount_v1';
    let yaw=0,alignment='default',previewGuard=()=>true,preview=null,cameraGeneration=0;
    const validAngle=v=>Number.isInteger(v)&&Math.abs(v)<=45;
    try{
        const saved=JSON.parse(localStorage.getItem(mountKey));
        if(validAngle(saved?.yaw)&&['preview','manual'].includes(saved.method)){
            yaw=saved.yaw;alignment=saved.method;
        }
    }catch{}
    function setYaw(v,method='manual'){
        if(active||preview||!validAngle(v))return false;
        yaw=v;alignment=method;
        try{localStorage.setItem(mountKey,JSON.stringify({yaw,method}));}catch{return false;}
        return true;
    }
    function previewBlocked(){
        return !enabled||!camera||active||hidden()||previewGuard()||
            document.body.classList.contains('battery-saver-active')||powerSnapshot?.mode==='reduced';
    }
    function cancelPreview(){
        if(!preview)return;
        const token=preview;preview=null;clearInterval(token.guard);
        try{plugin()?.cancelPreview?.()?.catch(()=>{});}catch{}
        notify();
    }
    async function align(ko){
        if(preview||previewBlocked())return 'blocked';
        const token=preview={};
        token.guard=setInterval(()=>{if(preview===token&&previewBlocked())cancelPreview();},350);
        notify();
        let result;
        try{
            result=await plugin().previewRear({parked:true,ko,yaw});
        }catch(e){result={reason:e.message==='POWER'?'power':'unavailable'};}
        finally{clearInterval(token.guard);}
        if(preview!==token)return 'cancel';
        preview=null;
        let reason=result?.reason||'unavailable';
        if(previewBlocked())reason='blocked';
        else if(reason==='applied'){
            if(!validAngle(result.yaw))reason='unavailable';
            else if(!setYaw(result.yaw,'preview'))reason='temporary';
        }
        notify();
        return reason;
    }
    function status(){return {enabled,camera,yaw,alignment,preview:!!preview,error,running:!!active,count:active?.count||0,marks:active?.marks.length||0,
        sensor:active?.sensor,paused:hidden(),started:active?.id,keep,limit};}
    function notify(){root.dispatchEvent(new Event('field-status'));}
    function hidden(){return pip||document.hidden||document.body.classList.contains('pip-mode');}
    function stopSensors(){try{plugin()?.stop()?.catch(()=>{});}catch{}}
    function trace(method,...args){
        try{return active?.trace?.[method](...args);}catch{if(active)active.traceErrors=(active.traceErrors||0)+1;}
    }
    // Only a small allow-list of power data, never the whole device-health response.
    let powerSnapshot;
    function power(h,profile,source,manual,suppressed){
        const before=powerSnapshot;
        powerSnapshot={mode:profile.mode,trigger:profile.trigger,reason:profile.reason,manual,suppressed,
            percent:E.n(h?.batteryPercent,1),charging:h?.charging??null,plugged:h?.externalPowerConnected??null,
            thermal:E.n(h?.thermalStatus,0),temperatureC:E.n(h?.batteryTemperatureC,1),system:h?.powerSaveMode??null};
        if(!active)return;
        const changed=!before||['mode','reason','trigger','thermal','charging','plugged','system'].some(k=>before[k]!==powerSnapshot[k]);
        if(changed||source==='button'||Date.now()-active.powerAt>=60000){
            trace('add','power',{...powerSnapshot,source,previous:before?.mode??null});
            active.powerAt=Date.now();
        }
    }
    function observe(s){
        if(!s.trace)return;
        const el=document.getElementById('mobile-turn-banner');
        if(el&&root.MutationObserver){
            let queued=false;
            s.refresh=()=>{
                if(queued||hidden())return;
                queued=true;
                root.requestAnimationFrame(()=>{
                    queued=false;
                    if(s===active&&!hidden())trace('banner',document);
                });
            };
            s.observer=new root.MutationObserver(s.refresh);
            s.observer.observe(el,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','data-hold','style','class']});
            s.refresh();
        }
        const pipPlugin=root.Capacitor?.Plugins?.Pip;
        if(pipPlugin?.validationSpeech&&pipPlugin?.addListener){
            Promise.resolve(pipPlugin.addListener('validationSpeech',event=>{
                if(active===s&&event.timestamp>=s.id)trace('voice',event);
            })).then(handle=>{
                if(active!==s)return handle.remove();
                s.speech=handle;
                return pipPlugin.validationSpeech({enabled:true});
            }).catch(()=>{s.traceErrors=(s.traceErrors||0)+1;});
        }
    }
    function detach(s){
        s.observer?.disconnect();
        if(s.speech){
            root.Capacitor?.Plugins?.Pip?.validationSpeech({enabled:false})?.catch(()=>{});
            s.speech.remove()?.catch(()=>{});
        }
    }
    root.addEventListener('solarless:voice',event=>trace('voice',event.detail));
    function report(){
        error='storage';
        if(active){detach(active);active=null;stopSensors();}
        notify();
    }
    function connect(){
        if(db)return db;
        db=new Promise((resolve,reject)=>{
            const req=indexedDB.open('solarless-field-1',1);
            req.onupgradeneeded=()=>{
                req.result.createObjectStore('trips',{keyPath:'started'});
                req.result.createObjectStore('points',{keyPath:['id','seq']});
                req.result.createObjectStore('plans',{keyPath:'id'});
            };
            req.onerror=()=>reject(req.error);
            req.onsuccess=()=>resolve(req.result);
        });
        return db;
    }
    async function transact(fn,write=false){
        const database=await connect();
        return new Promise((resolve,reject)=>{
            const tx=database.transaction(['trips','points','plans'],write?'readwrite':'readonly');
            tx.onabort=()=>reject(tx.error);
            tx.onerror=()=>reject(tx.error);
            const get=name=>tx.objectStore(name);
            const result=fn(get('trips'),get('points'),get('plans'));
            tx.oncomplete=()=>resolve(result?.result);
        });
    }
    const eventRange=id=>IDBKeyRange.bound(['guide',id,0],['guide',id,1e8]);
    const range=id=>IDBKeyRange.bound([id,0],[id,limit]);
    const remove=id=>transact((trips,points,plans)=>{
        trips.delete(id);points.delete(range(id));plans.delete(id);plans.delete(eventRange(id));
    },true);
    const list=()=>transact(trips=>trips.getAll()).then(rows=>rows.reverse());
    function write(job){queue=queue.then(job).catch(report);}
    function checkpoint(s,mark){
        // A tap can fall on either side of a 10-fix checkpoint. Include the linked
        // row and trip metadata in one transaction even if that row was flushed.
        // Keep in-flight rows available to late sensor replies.
        const batch=mark?s.buffer.slice():s.buffer.splice(0);
        if(mark?.row&&!batch.includes(mark.row))batch.push(mark.row);
        const savePlans=s.changed;
        s.changed=false;
        const meta={started:s.id,ended:s.ended||null,reason:s.reason||'interrupted',code:root.BuildInfo.versionCode,
            version:root.BuildInfo.versionName,vehicle:s.vehicle,count:s.count,camera:s.requestedCamera,
            cameraYaw:s.requestedCamera?yaw:undefined,alignment:s.requestedCamera?alignment:undefined,marks:s.marks.slice()};
        const events=s.trace?.flush(),chunk=s.chunk++;
        if(s.trace)meta.guidance={...s.trace.stats(),errors:s.traceErrors||0};
        const routes=savePlans?s.plans.slice():null;
        write(()=>transact((trips,points,plans)=>{
            if(events?.length)plans.put({id:['guide',s.id,chunk],events});
            if(routes)plans.put({id:s.id,routes});
            for(const point of batch)points.put(point);
            trips.put(meta);
        },true));
    }
    function setEnabled(on){
        try{localStorage.setItem(pref,on?'on':'off');}catch{report();return;}
        enabled=on;
        if(!on){transit=false;cameraGeneration++;camera=false;cancelPreview();finish('disabled');}
        else error='';
        notify();
    }
    async function setCamera(on){
        const generation=++cameraGeneration;
        cancelPreview();
        camera=false;
        if(on && enabled && !active){
            try{
                const allowed=await plugin().enableRear();
                if(generation!==cameraGeneration)return false;
                camera=allowed.granted===true && enabled && !active;
            }catch{}
        }
        notify();return camera;
    }
    function setRoute(route,mode,decision){
        const s=active;
        if(!s||s.last===route&&s.mode===mode)return;
        s.mode=mode;
        const coords=route?.analyzed?.coordinates;
        if(s.last && coords && s.last.durationSec===route.durationSec &&
           s.last.passage?.durationSec===route.passage?.durationSec && s.last.passage?.spreadSec===route.passage?.spreadSec &&
           s.last.passage?.lateSec===route.passage?.lateSec &&
           s.last.analyzed?.weatherRetrievedAt===route.analyzed.weatherRetrievedAt &&
           s.last.analyzed?.weatherMode===route.analyzed.weatherMode &&
           s.last.analysisTier===route.analysisTier && s.last.analyzed.avgGlareRisk===route.analyzed.avgGlareRisk && s.last.analyzed?.coordinates?.length===coords.length &&
           coords.every((p,i)=>s.last.analyzed.coordinates[i][0]===p[0]&&s.last.analyzed.coordinates[i][1]===p[1])){
            s.last=route;trace('select',route,mode,s.index,decision);return;
        }
        s.last=route;
        s.index=-1;s.cells=null;s.forecast=null;
        if(!route){trace('select',route,mode,-1,decision);return;}
        const plan=E.plan(route,Date.now(),mode,maxPlans);
        if(!plan){trace('select',route,mode,-1,decision);return;}
        // The live snapshot has its own lifetime. An exhausted archive budget
        // must never disable new point comparisons, even after the 64th change.
        s.cells=E.freezeCells(route.analyzed.segments,plan.segments.length);
        s.forecast=plan.segments;
        const saved=E.storePlan(s.plans,plan,s.remaining);
        s.remaining-=saved.cost;
        s.index=saved.index;
        if(saved.index<0||saved.partial)trace('add','plan-limit',{plan:saved.index,remaining:s.remaining});
        trace('select',route,mode,s.index,decision);
        if(s.index>=0)s.changed=true;
    }
    async function read(row){
        const l=row?.live;
        const aim=camera&&row?.valid&&row.accuracy<=15&&l?.sunAltitude>0&&Number.isFinite(l.sunAzimuth)&&
            row.speed>=8&&Number.isFinite(row.heading)?
            {at:row.at,yaw:((l.sunAzimuth-row.heading-yaw+540)%360)-180,altitude:l.sunAltitude}:undefined;
        try{return await plugin()?.read({active:true,aim,impulses:!document.body.classList.contains('battery-saver-active'),
            camera:camera&&!document.body.classList.contains('battery-saver-active')&&powerSnapshot?.mode!=='reduced'});}catch{return null;}
    }
    function begin(route,mode,decision){
        cancelPreview();
        if(!enabled)return;
        try{
            if(active)finish('replaced');
            const id=Date.now();
            const s=active={id,transit:transit?root.TransitTrial?.create():null,trace:root.GuidanceTrace?.create(),chunk:0,plans:[],remaining:maxPlans,index:-1,buffer:[],count:0,
                requestedCamera:camera,vehicle:root.DriverProfile.get(),changed:true,marks:[]};
            s.powerAt=id;
            if(powerSnapshot)trace('add','power',{...powerSnapshot,source:'start',previous:null});
            setRoute(route,mode,decision);
            observe(s);
            checkpoint(s);
            write(async()=>{
                const recent=(await list()).filter(trip=>!protectedTrip(trip));
                for(const old of recent.slice(keep))await remove(old.started);
            });
            if(!hidden())read().then(value=>{if(active===s&&value&&!s.count){s.sensor=value;notify();}});
            notify();
        }catch{report();}
    }
    async function markGlare(){
        const s=active;
        if(!enabled||!s||hidden())return 'inactive';
        const at=Date.now();
        const last=s.marks.at(-1);
        if(last&&at-last.at<2000)return 'duplicate';
        if(s.marks.length>=600)return 'limit';
        const r=s.previous;
        const lag=r?at-r.at:null;
        const trusted=r?.valid===true&&lag>=0&&lag<=2500&&r.accuracy>0&&r.accuracy<=15&&
            (r.snapDistance==null||r.snapDistance<=15)&&Number.isFinite(r.lat)&&Number.isFinite(r.lng);
        const mark={at,seq:trusted?r.seq:null,ageMs:lag,reason:trusted?'linked':
            !r?'no-fix':!r.valid?'held':lag<0||lag>2500?'stale':'uncertain'};
        s.marks.push(mark);
        if(trusted){r.glare=true;r.reviewMethod='live';}
        checkpoint(s,{row:trusted?r:null});
        await queue;
        if(error)return 'storage';
        return trusted?'saved':'time-only';
    }
    function finish(reason){
        const s=active;
        if(!s)return;
        trace('finishOffers',reason,Date.now());
        detach(s);
        active=null;
        s.transit?.suspend();
        s.terrain?.stop();
        stopSensors();
        s.ended=Date.now();s.reason=reason;
        checkpoint(s);
        notify();
    }
    function passage(route,snap,at,lat,lng,heading,index){
        const date=new Date(at);
        let segment,sun;
        if(!route){
            sun=root.SunCalc.getPosition(date,lat,lng);
            const irradiance=root.SolarPhysics.birdClearSky(sun,date,{});
            segment={...root.SolarPhysics.drivingGlare(heading,sun,irradiance,null),irradiance,passTime:at,heading};
        }else{
            const source=route.analyzed.segments?.[index];
            if(!source)return null;
            const p=(route.remainingForecast?.analyzed||route.analyzed).weatherProfile;
            const age=at-Number(p?.weatherRetrievedAt);
            // Recompute just this cell with the fix time, never rewrite the route forecast.
            segment=root.ShadowRouter.refreshGlareSegments([source],0,snap.t||0,date,age>=0&&age<=1800000?p:null)[0];
            if(source.terrainObservations){
                const sample=root.RoadLight.current({lightSpan:source.terrainObservations},snap.t||0);
                segment.surface=sample.surface;
            }
            sun={altitude:segment.sunAltitude,azimuth:segment.sunAzimuth};
        }
        const result={...E.prediction(segment),sunAltitude:E.n(sun.altitude),sunAzimuth:E.n(sun.azimuth)};
        const weather=segment.irradiance?.weather;
        if(weather?.timing)result.beam={timing:weather.timing,instant:E.n(weather.instant,1),
            centered:E.n(weather.centered,1),mean:E.n(weather.meanDni,1),
            directShare:E.n(weather.beamShare,2),cloud:E.n(weather.cloudCover,1),volatile:weather.volatile};
        const g=segment.surface,model=root.SolarPhysics;
        const glass=root.DriverProfile?.obstruction?.(segment.heading,sun,g?.trialPitch??segment.roadPitch??0);
        if(glass)result.glass=glass;
        const cabin=root.ShadeExposure?.cabin(root.DriverProfile?.get?.(),segment.heading,sun,segment.roadPitch??0);
        if(cabin)result.cabin={pane:cabin.pane,blocked:E.n(cabin.blocked,3)};
        if(segment.shadeTrial){
            const trial=segment.shadeTrial;
            result.plannedObstacle=E.n(trial.obstacle,3);
            if(trial.byLane)result.laneShade=trial.byLane;
            if(trial.municipal)result.cityCanopy=true;
            if(trial.uncertain)result.unclassifiedObstacle=true;
        }
        if(g&&Number.isFinite(segment.heading)&&segment.irradiance){
            // Shadow comparison only. Use identical time, light and road bearing.
            const pitchDeg=g.trialPitch??segment.roadPitch??0;
            result.viewAngle=E.n(model.sunViewAngleDegrees(segment.heading,sun,pitchDeg),2);
            if(g.shadow){
                result.trialOcclusion=segment.shadeFresh&&!segment.shadeBoundary?E.n(g.trialRatio):null;
                result.spatialRisk=E.n(model.drivingGlare(segment.heading,sun,segment.irradiance,segment.occlusionRatio,{pitchDeg}).glareRisk);
                result.trialRisk=E.n(root.RoadLight.glare(segment.heading,sun,segment.irradiance,result.trialOcclusion,pitchDeg,true).glareRisk);
                result.probeOffsetM=E.n(g.offsetM,1);
                result.previousRisk=E.n(segment.glareRisk);
                result.previousPitch=E.n(segment.roadPitch,2);
                result.previousOcclusion=E.n(segment.occlusionRatio);
            }
        }
        return result;
    }
    function shown(at,assessment){
        const row=active?.previous;
        if(row?.at===at&&row.valid){
            row.screenRisk=E.n(assessment?.risk);
            row.warningRisk=E.n(assessment?.warningRisk);
            row.screenUncertain=!!assessment?.uncertain;
            const m=assessment?.motion;
            if(m)row.motion={input:m.input,dose:E.n(m.dose,2),smooth:m.smooth,flank:m.flank,base:E.n(m.base),course:E.n(m.course),gap:E.n(m.gap,1),rotating:m.rotating,
                sweep:m.sweep,exposureMs:m.exposureMs,cabin:m.cabin,exit:m.exit,
                raised:m.raised,reason:m.reason,preview:m.preview,cue:assessment.cue,arc:m.arc,holdMs:m.holdMs,
                visual:!!root.AlertSettings?.allows('glare','visual'),voiceEnabled:!!root.AlertSettings?.allows('glare','voice')};
        }
    }
    function displayed(assessment,visible,warning){
        const row=active?.previous;
        if(!row?.valid||row.at!==assessment?.motion?.at||row.display||hidden())return;
        row.display={at:Date.now(),kind:visible?(warning?'warning':assessment.cue||'possible'):
            root.AlertSettings?.allows('glare','visual')?'none':'off'};
    }
    function spoken(id,at){
        const r=active?.previous;
        if(r?.valid&&at>=r.at&&at-r.at<=4000)r.glareRequest={at,id};
    }
    function etaUpdate(route,base,hud,delta,pace,meters,eligible,policy,extra=0){
        const s=active,r=s?.previous;
        if(r?.valid&&s.last===route&&r.route===s.index&&Number.isFinite(hud)&&Date.now()-r.at<=4000)
            r.eta={baseSec:Math.round(base),hudSec:Math.round(hud),paceSec:Math.round(delta),
                beforePeakSec:Number.isFinite(policy?.prior)?Math.round(Math.max(30+extra,hud-policy.prior)):undefined,
                inputs:policy?.inputs,localPaceSec:E.n(pace,1),remainingM:E.n(meters,1),paceEligible:!!eligible,
                approachLimited:!!policy?.limited,recovering:!!policy?.clearing,laterLegSec:E.n(extra,1),
                components:root.EtaProgress?.contributions?.(base,hud,delta,pace,extra,policy),
                lateSignalSec:E.n(policy?.late,1),signalReserveSec:E.n(policy?.reserve,1),signalBlocked:!!policy?.signalBlocked,signalClusters:policy?.signalClusters};
    }
    function sample({at,lat,lng,speed,accuracy,heading,sign,route,snap,mode,blocked,altitude,altitudeAccuracy,paused,pauseReason}){
        const s=active;
        if(!s||hidden()||!Number.isFinite(at)||at<=s.lastAt+800||s.count>=limit)return;
        s.lastAt=at;
        try{
            setRoute(route,mode);
            const valid=!blocked&&(!route||!!snap?.isSnapped)&&Number.isFinite(accuracy)&&accuracy>0&&accuracy<=35&&Math.abs(Date.now()-at)<4000;
            const index=valid&&route?E.lookup(route.analyzed?.segments,snap.segmentIndex):null;
            const planned=s.forecast?.[index]||null;
            const row={id:s.id,seq:s.count++,at,paused:paused===true||undefined,resumed:s.resumed||undefined,lat:E.n(lat,6),lng:E.n(lng,6),speed:E.n(speed,1),
                pauseReason:paused&&['fuel','parking'].includes(pauseReason)?pauseReason:undefined,
                accuracy:E.n(accuracy,1),heading:E.n(heading,1),valid,reason:blocked?'held':snap?.reason||null,
                screen:s.trace?.sample(),sign,route:s.index,segment:index,geometryIndex:valid&&route?snap.segmentIndex:null,
                snapDistance:valid?E.n(snap?.distMeters,1):null,progress:valid?E.n(snap?.progressMeters,1):null,
                fraction:valid?E.n(snap?.t):null,planned,live:null,screenRisk:null,
                altitude:E.n(altitude,1),altitudeAccuracy:E.n(altitudeAccuracy,1),
                sensor:E.mark(null,at),signal:'unknown'};
            if(s.transit)try{
                row.transit=s.transit.sample([lng,lat],heading,speed,root.RoadPack?.graph,
                    valid&&!hidden()&&accuracy<=15&&navigator.onLine!==false&&!navigator.connection?.saveData&&
                    !document.body.classList.contains('battery-saver-active')&&powerSnapshot?.mode!=='reduced');
            }catch{s.transit.suspend();}
            try{
                if(valid){
                    row.live=passage(route,snap,at,lat,lng,heading,index);
                    if(row.live?.sunAltitude>0&&row.live.dni>=120&&powerSnapshot?.mode!=='reduced'&&
                        !document.body.classList.contains('battery-saver-active')){
                        try{
                            const v=s.vehicle,live=row.live;
                            s.observeShade??=root.ShadeExposure?.observer?.();
                            const hit=s.observeShade?.(lng,lat,live.heading,{azimuth:live.sunAzimuth,altitude:live.sunAltitude},
                                v?.on?v.eye:1.5,v?.on?v.seat:null,new Date(at).getUTCMonth()+1,accuracy);
                            if(hit)live.obstacle={kind:hit.kind,estimate:E.n(hit.estimate,3),credit:E.n(hit.blocked,3),
                                agree:hit.agree,known:hit.known,edge:hit.boundary,sky:hit.sky,
                                support:E.n(hit.shadeSupport,3),positionEstimate:E.n(hit.positionEstimate,3)};
                            live.ambient=E.ambient(live,hit?.estimate??live.plannedObstacle);
                        }catch{/* no extra network or sensor fallback */}
                    }
                    // An isolated world pixel is terrain context only. It
                    // cannot identify a road level, deck, grade, or exposure.
                    if(row.live&&!row.live.groundSource&&row.live.sunAltitude>0&&row.live.sunAltitude<=35&&
                        !document.body.classList.contains('battery-saver-active')&&root.WorldTerrain?.observer){
                        try{
                            s.terrain??=root.WorldTerrain.observer();
                            const z=s.terrain.sample(lng,lat,at);
                            if(Number.isFinite(z))Object.assign(row.live,{groundM:E.n(z,2),
                                groundSource:'world-context',gradeQuality:'diagnostic'});
                        }catch{/* optional coverage only */}
                    }
                }
            }catch{row.reason='prediction-unavailable';}
            if(valid&&route){
                try{
                    if(s.cells?.[index]&&row.live)row.matched=E.matchPoint(s.cells[index],snap.t,row.live,root);
                    if(!row.matched)row.comparisonGap=!planned?'missing-plan':!row.live?'missing-live':'missing-input';
                }catch{row.comparisonGap='comparison-failed';}
                try{row.street=String(root.NavigationGuidance.roadAt(route,snap)?.name||'').slice(0,100);}catch{}
            }
            s.resumed=false;
            s.buffer.push(row);
            const previous=s.previous;
            s.previous=row;
            // A delayed plugin reply cannot attach to a later point or another trip.
            read(row).then(value=>{
                if(active!==s||!s.buffer.includes(row)||hidden())return;
                row.sensor=E.mark(value,at,row,previous);
                const image=row.sensor.image;
                if(image&&row.sensor.imageFresh&&image.at!==previous?.sensor?.image?.at)
                    row.solarFrame=E.frame(image,row,previous);
                const candidate=E.impulseCandidate(row,value,route&&root.RoadControls?.onRoute?.(route));
                if(candidate){
                    row.impulseCandidate=candidate;
                    const area=root.SpeedHumps?.section?.(row.lng,row.lat,row.street);
                    if(area)row.humpArea=area;
                }
                row.signal=E.classify(row,previous);
                s.sensor=value;
                if(s.buffer.length>=10)checkpoint(s);
                notify();
            }).catch(()=>{});
            if(s.buffer.length>=16)checkpoint(s);
            if(s.count>=limit)finish('limit');
        }catch{report();}
    }
    async function load(id){
        await queue;
        const [trip,rows,plans,chunks]=await Promise.all([transact(t=>t.get(id)),
            transact((t,p)=>p.getAll(range(id))),transact((t,p,r)=>r.get(id)),transact((t,p,r)=>r.getAll(eventRange(id)))]);
        if(trip?.guidance)trip.guidance={...trip.guidance,events:chunks.flatMap(c=>c.events)};
        if(!trip)throw Error('NO_TRIP');
        trip.routes=plans?.routes||[];
        // Classify in fix order even if native replies arrived out of order.
        if(rows.some(r=>r.resumed||r.geometryIndex!==undefined))
            rows.forEach((r,i)=>{r.signal=E.classify(r,rows[i-1]);});
        return {trip,rows};
    }
    async function save(trip,rows,precise){
        if(trip.count!==rows.length || (!rows.length&&!trip.marks?.length))throw Error('INCOMPLETE_TRIP');
        const data=E.archive(trip,rows,precise);
        if(plugin()?.saveZip){
            if(data.length>9*1024*1024)throw Error('INVALID_ARCHIVE');
            const digest=await root.crypto.subtle.digest('SHA-256',data);
            const sha256=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
            let raw='';
            for(let i=0;i<data.length;i+=16384)raw+=String.fromCharCode(...data.subarray(i,i+16384));
            const result=await plugin().saveZip({base64:btoa(raw),bytes:data.length,sha256});
            if(result?.saved===false)return {cancelled:true};
            if(result?.saved!==true || result.verified!==true || result.bytes!==data.length || result.sha256!==sha256)
                throw Error('ZIP_NOT_VERIFIED');
            return {verified:true,bytes:result.bytes};
        }
        if(root.Capacitor?.isNativePlatform?.())throw Error('NO_EXPORT_PLUGIN');
        if(!root.showSaveFilePicker)throw Error('NO_SAVE_PICKER');
        let file;
        try{
            file=await root.showSaveFilePicker({
                suggestedName:'SolarLess-Validation-'+trip.started+'.zip',
                types:[{description:'ZIP',accept:{'application/zip':['.zip']}}]
            });
        }catch(e){
            if(e?.name==='AbortError')return {cancelled:true};
            throw e;
        }
        const stream=await file.createWritable();
        try{await stream.write(data);await stream.close();}
        catch(e){try{await stream.abort();}catch{}throw e;}
        const saved=await file.getFile();
        if(saved.size!==data.length)throw Error('ZIP_NOT_VERIFIED');
        const copy=new Uint8Array(await saved.arrayBuffer());
        if(copy.length!==data.length||copy.some((v,i)=>v!==data[i]))throw Error('ZIP_NOT_VERIFIED');
        return {verified:true,bytes:copy.length};
    }
    function pause(){
        if(hidden())cancelPreview();
        if(!active)return;
        trace('change','visibility',{hidden:hidden()});
        if(hidden())trace('turnFrame',null);
        if(!hidden())active.refresh?.();
        if(hidden()){active.transit?.suspend();stopSensors();checkpoint(active);active.previous=null;active.sensor=null;active.resumed=true;}
        notify();
    }
    document.addEventListener('visibilitychange',pause);
    root.addEventListener('pagehide',()=>{cancelPreview();if(active){stopSensors();checkpoint(active);active.previous=null;active.sensor=null;active.resumed=true;}});
    root.addEventListener('solarless:pipmode',event=>{pip=!!event.detail?.inPip;pause();});
    root.FieldJournal={transitEnabled:()=>transit,setTransit(on){if(!active)transit=!!(enabled&&on);},trace,power,select(route,mode,decision){try{setRoute(route,mode,decision);}catch{report();}},etaUpdate,status,setEnabled,setCamera,begin,finish,sample,shown,markGlare,running:()=>!!active,
        list:async()=>{await queue;return list();},load,save,protectedTrip,
        remove:async id=>{await queue;if(id!==active?.id)await remove(id);},
        displayed,spoken,setYaw,align,cancelPreview,setPreviewGuard(check){previewGuard=check;},
        label:async(row,value,method,group,strength)=>{
            if(strength!=null&&(value!==true||!['mild','strong'].includes(strength)))throw Error('INVALID_RATING');
            const patch=typeof value==='string'?{sunLabel:value,sunSample:group}:
                {glare:value,reviewMethod:method,glareSample:group,glareStrength:value===true?(strength??row.glareStrength??null):null};
            const next={...row,...patch};
            await transact((t,p)=>p.put(next),true);
            Object.assign(row,patch);
        }};
})(window);
