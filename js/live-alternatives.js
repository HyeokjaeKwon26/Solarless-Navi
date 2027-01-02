/* A proposal never owns navigation. Only explicit acceptance can commit it. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./route-watch'));
    else root.LiveAlternatives=factory(root.RouteWatch);
})(typeof window!=='undefined'?window:globalThis,function(watch){
    'use strict';
    const travel=r=>r.passage?.durationSec??r.durationSec;
    function eligible(s,now){
        const urban=s.congested&&s.accuracy<=20&&s.delay>=30&&Number.isFinite(s.speed)&&s.speed>=0;
        const buffer=urban?Math.max(275,s.speed/3.6*20):500;
        return s.live&&!s.free&&s.realtime&&s.snapped&&!s.busy&&!s.constrained&&
            s.route&&s.end&&s.start&&s.accuracy>0&&s.accuracy<=35&&now>=s.fixAt&&now-s.fixAt<=10000&&
            s.meters>=1000&&s.turn>buffer&&Number.isFinite(s.progress);
    }
    const horizons = new WeakMap();
    const shadeHorizons=new WeakMap();
    function glareAhead(route, progress, now, mode='glareFree') {
        const refreshed=route?.remainingForecast;
        const useRefresh=refreshed && now>=refreshed.at && now-refreshed.at<=600000 && progress>=refreshed.progressMeters;
        const analysis=useRefresh ? refreshed.analyzed : route?.analyzed;
        const segments=analysis?.segments;
        if(!Number.isFinite(progress)||!Number.isFinite(analysis?.startTimestamp)||!segments?.length)return false;
        const offset=progress-(useRefresh?refreshed.progressMeters:0);
        const cache=mode==='shade'?shadeHorizons:horizons;
        let runs=cache.get(segments);
        if (!runs) {
            runs=[];
            let meters=0, seconds=0, run=null;
            for(const s of segments) {
                const a=s.p1,b=s.p2,dt=s.segmentDurationSec;
                if(!a||!b||!Number.isFinite(dt)||dt<0) {runs=[];break;}
                const length=111195*Math.hypot(b[0]-a[0],(b[1]-a[1])*Math.cos((a[0]+b[0])*Math.PI/360));
                if(!Number.isFinite(length)){runs=[];break;}
                const exposed=mode==='shade'?s.sunAltitude>0&&s.irradiance?.dni>=250&&
                    s.occlusionRatio===0&&!(s.shadeTrial?.obstacle>0||s.shadeTrial?.cabin>.4):s.glareRisk>.45;
                if(dt>0 && exposed && !s.confirmedShade) {
                    if(!run)run={at:seconds,meters};
                    if(seconds+dt-run.at>=45 && runs.at(-1)!==run)runs.push(run);
                }else if(dt>0)run=null;
                meters+=length;seconds+=dt;
            }
            cache.set(segments,runs);
        }
        let lo=0,hi=runs.length;
        while(lo<hi){const mid=(lo+hi)>>>1;if(runs[mid].meters<offset+250)lo=mid+1;else hi=mid;}
        for(let i=lo;i<runs.length && runs[i].meters-offset<=2500;i++){
            const lead=(analysis.startTimestamp-now)/1000+runs[i].at;
            if(lead>150)break;
            if(lead>=25)return true;
        }
        return false;
    }

    // Compare equal distances from the same origin, independent of vertex
    // spacing. An alternative cannot save the queue it still has to cross.
    function commonApproach(a,b){
        function sample(line){
            if(!line?.length)return [];
            const points=[];
            let distance=0,next=50;
            for(let i=1;i<line.length&&next<=900;i++){
                const [x,y]=line[i-1],[u,v]=line[i];
                const len=111195*Math.hypot((u-x)*Math.cos(y*Math.PI/180),v-y);
                if(!Number.isFinite(len)||len<=0)continue;
                while(next<=distance+len&&next<=900){
                    const t=(next-distance)/len;
                    points.push([x+t*(u-x),y+t*(v-y)]);next+=50;
                }
                distance+=len;
            }
            return points;
        }
        const x=sample(a?.analyzed?.coordinates),y=sample(b?.analyzed?.coordinates);
        if(!x.length||!y.length)return 1;
        let shared=0;
        for(let i=0;i<Math.min(x.length,y.length);i++){
            const [u,v]=x[i];
            if(111195*Math.hypot((u-y[i][0])*Math.cos(v*Math.PI/180),v-y[i][1])>35)break;
            shared++;
        }
        return shared/Math.min(x.length,y.length);
    }
    // Linear interpolation between 10/20/30/60/120/180 minutes remaining.
    function minimumSaving(t,congested=false){
        return Math.ceil(Math.max(congested?90:60,Math.min(300,.05*t+30,t/30+60,t/60+120)));
    }
    // A distant afternoon forecast alone cannot justify spending more time now.
    // Compare the same first hour on both sides, trimming the crossing segment.
    function horizon(analysis,cap=3600){
        let left=cap,sun=0,energy=0,strong=0,run=0,longest=0;
        const threshold=globalThis.WeatherRadiation?.DIRECT_SUN_DNI_THRESHOLD_WM2??120;
        for(const s of analysis?.segments||[]){
            const dt=s.segmentDurationSec;
            if(!(dt>=0&&Number.isFinite(dt)))return null;
            if(!dt)continue;
            const t=Math.min(left,dt);
            if(!Number.isFinite(s.glareRisk)||!Number.isFinite(s.sunAltitude))return null;
            if(s.glareRisk>.45){strong+=t;run+=t;longest=Math.max(longest,run);}else run=0;
            if(s.sunAltitude>0){
                if(!Number.isFinite(s.irradiance?.dni)||!Number.isFinite(s.directSolarEnergyWhM2))return null;
                if(s.irradiance.dni>=threshold&&s.occlusionRatio!==1)sun+=t;
                energy+=s.directSolarEnergyWhM2*t/dt;
            }
            left-=t;
            if(left<=.001)return {sun,energy,strong,longest};
        }
        return null;
    }
    function nextFork(s){
        const turns=s.maneuvers;
        if(!turns?.length||!Number.isFinite(s.progress)||!(s.speed>=15))return null;
        const perSec=s.speed/3.6;
        let lo=0,hi=turns.length;
        while(lo<hi){const m=(lo+hi)>>>1;if(turns[m].progressMeters<s.progress+perSec*180)lo=m+1;else hi=m;}
        for(let i=lo;i<turns.length&&i<lo+64;i++){
            const m=turns[i],d=m.progressMeters-s.progress;
            if(d>perSec*600)break;
            if(d>500&&['fork','off ramp','on ramp','merge','motorway junction'].includes(m.type))return m.progressMeters;
        }
        return null;
    }
    function reevaluation(){
        let route,session,anchor,checkedFork,day,solarAt=-Infinity,dusk=false,shiftSince;
        function observe(s,now,solar){
            if(route!==s.route||session!==s.session){
                route=s.route;session=s.session;anchor=checkedFork=day=shiftSince=null;solarAt=-Infinity;dusk=false;
            }
            const eta=s.displayedLegSeconds??s.remainingSec;
            const arrival=Number.isFinite(eta)&&eta>0?now+eta*1000:null;
            if(anchor==null)anchor=arrival;
            if(arrival!=null&&Math.abs(arrival-anchor)>=180000)shiftSince??=now;
            else shiftSince=null;
            if(solar&&now-solarAt>=60000&&Number.isFinite(s.start.lat)&&Number.isFinite(s.start.lng)){
                solarAt=now;
                const altitude=globalThis.SunCalc?.getPosition(new Date(now),s.start.lat,s.start.lng)?.altitude;
                if(Number.isFinite(altitude)){
                    if(day&&altitude<=0)dusk=true;
                    day=altitude>0;
                    if(day)dusk=false;
                }
            }
            const fork=nextFork(s);
            return {trigger:solar&&dusk?'sunset':shiftSince!=null&&now-shiftSince>=10000?'eta-shift':
                fork!=null&&fork!==checkedFork?'fork':null,
                checked(){anchor=arrival;shiftSince=null;dusk=false;if(fork!=null)checkedFork=fork;}};
        }
        return {observe};
    }
    function rank(base,r,fastest,s,metrics,times,reasons){
        const reject=reason=>{reasons?.set(r,reason);return null;};
        if(!base||!r||base.traffic?.blocked||r.traffic?.blocked||r.offline||!r.analyzed||
            r.weatherMode!==base.weatherMode||!(r.durationSec>0)||!(base.durationSec>0))return reject('incompatible-data');
        if(base.analysisMode!==r.analysisMode || base.analyzed.analysisMode!==r.analyzed.analysisMode)return reject('different-analysis');
        const current=times?.current??travel(base), alternative=times?.alternative??travel(r);
        const quickest=times?.fastest??travel(fastest);
        if(![current,alternative,quickest].every(n=>Number.isFinite(n)&&n>0) ||
            alternative>Math.min(current,quickest)+60*s.budget || alternative>current*1.35)return reject('quoted-detour');
        const saved=current-alternative;
        // A transient queue or an optimistic personal correction must not
        // buy an otherwise excessive diversion during active guidance.
        if(!(r.durationSec<=Math.min(base.durationSec,fastest.durationSec)+60*s.budget)||
            r.durationSec>base.durationSec*1.35)return reject('profile-detour');
        const extraSec=Math.max(0,-saved,r.durationSec-base.durationSec);
        if(extraSec>(s.additionalSec??Infinity))return reject('trip-allowance');
        const a=metrics(base.analyzed),b=metrics(r.analyzed);
        const glare=a.strongSeconds-b.strongSeconds;
        const sun=base.analyzed.sunlitTimeSeconds-r.analyzed.sunlitTimeSeconds;
        const energy=base.analyzed.directSolarEnergyWhM2,after=r.analyzed.directSolarEnergyWhM2;
        const safer=glare>=60&&glare>=a.strongSeconds*.25&&b.longestSeconds<=a.longestSeconds&&b.burden<a.burden;
        const continuous=a.longestSeconds-b.longestSeconds;
        const shorterStretch=continuous>=60 && continuous>=.3*a.longestSeconds &&
            glare>=-15 && b.burden<a.burden;
        const shadeMetric=s.mode==='shade'?globalThis.ShadeExposure?.comparable?.([base,r]):null;
        const shade=s.mode==='shade'?globalThis.ShadeExposure?.comparison?.(base,r):null;
        const weighted=shadeMetric?shadeMetric(base)-shadeMetric(r):null;
        const cooler=energy>0&&sun>=0&&((sun>=120&&after<=energy*.8&&!(weighted<0))||
            ((shade?.marginSec??weighted)>=90&&after<=energy&&continuous>=-10&&glare>=-10));
        // Personal time estimates must still save a minute at the conservative
        // ends of the observed ranges before a time-only offer is shown.
        const robustSaving=(times?.lowCurrent??current)-(times?.highAlternative??alternative);
        const minimum=minimumSaving(current,s.congested);
        const faster=saved>=minimum&&robustSaving>=60;
        if(s.mode==='glareFree'&&(glare< -15||b.longestSeconds>a.longestSeconds+15))return reject('worse-glare');
        if(s.mode==='shade'&&(sun< -30||weighted< -30||after>energy*1.1))return reject('worse-sun');
        let reason=faster?'time':null;
        if(s.mode==='glareFree'&&safer)reason='glare';
        else if(s.mode==='glareFree'&&shorterStretch)reason='continuous';
        else if(s.mode==='shade'&&cooler)reason='sun';
        if(s.mode==='glareFree'&&reason&&reason!=='time'&&Number.isFinite(s.glareWeight)){
            const w=s.glareWeight;
            if(w===0||(a.burden-b.burden+continuous)*w<=Math.max(0,-saved)*(100-w))reason=faster?'time':null;
        }
        if(!reason)return reject(saved>=minimum&&robustSaving<60?'eta-overlap':'insufficient-gain');
        if(reason!=='time'&&Math.min(current,alternative)>3600){
            const x=horizon(base.analyzed),y=horizon(r.analyzed);
            const nearby=x&&y&&(reason==='sun'?x.sun-y.sun>=90&&y.energy<=x.energy:
                reason==='continuous'?x.longest-y.longest>=60&&y.strong<=x.strong+15:
                x.strong-y.strong>=60&&y.longest<=x.longest);
            if(!nearby){
                if(!faster)return reject('distant-benefit');
                reason='time';
            }
        }
        if(saved<0&&reason!=='time'){
            const status=s.mode==='shade'?shade?.status:globalThis.RouteComparison?.glareCheck?.(base,r)?.status;
            if(status&&status!=='stable')return reject('uncertain-benefit');
        }
        const friction=globalThis.JourneyUpgrades?.friction?.(base,r)||0;
        if(reason==='time'&&saved-friction<minimum)return reject('driving-complexity');
        const benefit=reason==='continuous'?continuous:reason==='sun'?(weighted??sun):glare;
        if(reason!=='time'&&benefit+Math.min(0,saved)*.25<=friction)return reject('driving-complexity');
        return {route:r,reason,minimum,extraSec,saved,glare,sun,weighted,continuous,personal:!!times?.personal,
            score:(reason==='time'?saved:600+benefit+saved*.25)-friction};
    }
    // The initial rank still requires the full margin. Do not re-probe the network,
    // count repeated timer ticks as new observations, or keep a stale benefit alive.
    function retention(minimum){
        let weak=0,last=-Infinity,since=null;
        return (gain,fix,now)=>{
            if(!Number.isFinite(gain)||gain<=minimum/2)return false;
            if(gain>=minimum){weak=0;since=null;}
            else{
                if(since===null)since=now;
                if(fix>last)weak++;
            }
            last=Math.max(last,fix);
            return weak<3&&(since===null||now-since<5000);
        };
    }
    function monitorGain(best,base,metrics){
        const {reason,route}=best;
        const weighted=reason==='sun'&&best.weighted>=90;
        const min=reason==='time'?(best.minimum??(base.congested?90:120)):reason==='sun'?(weighted?90:120):60;
        const key=reason==='time'?'saved':reason==='sun'?(weighted?'weighted':'sun'):reason;
        const initial=best[key],keep=retention(min);
        let forecast=base.route.remainingForecast,gain=initial;
        return (s,now)=>{
            // A disappearing delay cannot still be credited as a time saving.
            if(reason==='time'&&Number.isFinite(base.delay)&&Number.isFinite(s.delay)){
                gain=initial-Math.max(0,base.delay-s.delay);
            }else if(reason!=='time'&&s.route.remainingForecast!==forecast){
                forecast=s.route.remainingForecast;
                const a=forecast?.analyzed,b=route.analyzed;
                if(!a||forecast.at<base.fixAt||forecast.progressMeters<base.progress-15)return null;
                if(reason==='sun'){
                    if(weighted){
                        const check=globalThis.ShadeExposure?.comparison?.({analyzed:a},route);
                        gain=check?.status==='stable'?check.marginSec:null;
                    }else gain=a.sunlitTimeSeconds-b.sunlitTimeSeconds;
                }else{
                    const field=reason==='continuous'?'longestSeconds':'strongSeconds';
                    gain=metrics(a)[field]-metrics(b)[field];
                }
                // Reassess only on an existing forecast refresh. No credit for a
                // larger gain from two routes with slightly different start points.
                gain=Number.isFinite(gain)?Math.min(initial,gain):null;
            }
            return keep(gain,s.fixAt,now)?{key,gain,actionable:gain>=min}:null;
        };
    }
    function create(api){
        let session,started,lastProbeMeters=-Infinity,lastTrigger='',last=-Infinity,request,offer,voice=null,failed=0;
        const seen=new Map(),calls=[],monitor=watch.monitor(),review=reevaluation();
        const trace=(method,...args)=>globalThis.FieldJournal?.trace?.(method,...args);
        function clear(reason='cancelled'){
            if(request)trace('add','offer-skipped',{request:request.id,reason:typeof reason==='string'?reason:'cancelled'});
            request?.abort();request=null;voice=null;
            if(offer){
                trace('resolveOffer',offer.id,typeof reason==='string'?reason:'kept');
                offer=null;api.display(null);
            }
        }
        function valid(s,base){
            return eligible(s,api.now())&&s.session===base.session&&s.route===base.route&&s.mode===base.mode&&
                s.toll===base.toll&&s.budget===base.budget&&s.end.lat===base.end.lat&&s.end.lng===base.end.lng&&
                (!base.congested||s.congested)&&s.progress>=base.progress-15&&s.progress-base.progress<=650;
        }
        function current(forAction=true){
            if(!offer)return false;
            const s=api.state(),now=api.now();
            if(now>=offer.until||!valid(s,offer.base)||!api.aligned(offer.route,s,offer.base)||
                (offer.split&&!watch.safe(offer.split,offer.base,{...s,observedAt:now})))return false;
            const result=offer.benefit(s,now);
            if(!result)return false;
            const {key,gain}=result;
            if(Math.round(offer[key])!==Math.round(gain)||offer.rechecking!==!result.actionable){
                offer[key]=gain;offer.rechecking=!result.actionable;api.refresh?.();
            }
            return !forAction||result.actionable;
        }
        function listen(){
            if(!current())return null;
            voice={id:offer.id,expires:Math.min(offer.until,api.now()+12000)};
            return voice;
        }
        const listening=()=>!!(voice&&offer&&voice.id===offer.id&&api.now()<voice.expires);
        function respond(token,action){
            if(!token||token!==voice||!listening())return false;
            voice=null;
            if(!current()){clear('stale');return false;}
            if(action==='keep'){clear('voice-kept');return true;}
            if(action==='switch')return accept('voice');
            return false;
        }
        async function tick(){
            const s=api.state(),now=api.now();
            if(session!==s.session){
                clear('session');session=s.session;started=now;lastProbeMeters=-Infinity;last=-Infinity;seen.clear();failed=0;
            }
            const evidence=monitor.observe(s,now);
            const pending=offer?.base||request?.base;
            if(pending&&((evidence.clearing&&(pending.slow||pending.congested||pending.delay>=40))||
                (s.sky&&pending.sky&&s.sky!==pending.sky&&['glareFree','shade'].includes(s.mode)))){
                clear(evidence.clearing?'queue-cleared':'sky-changed');return;
            }
            if(offer){
                if(now>=offer.until)clear('expired');
                else if(!listening()&&!current(false))clear('stale');
                else if(listening()&&offer.split&&!watch.safe(offer.split,offer.base,{...s,observedAt:now}))clear('stale');
                return;
            }
            if(request){if(!valid(s,request.base))clear();return;}
            if(!eligible(s,now))return;
            const solar=['glareFree','shade'].includes(s.mode);
            const event=review.observe(s,now,solar);
            if(now-started<30000)return;
            while(calls.length&&now-calls[0]>=3600000)calls.shift();
            if(calls.length>=(s.reduced?5:12))return;
            const backlog=s.congested&&s.delay>=30;
            const upcoming=solar&&glareAhead(s.route,s.progress,now,s.mode);
            const trigger=s.incident?'incident':backlog?'queue':evidence.creeping?'slow-progress':
                s.delay>=60?'delayed':solar&&evidence.skyChanged?'weather':evidence.clearing?'cleared':upcoming?'sun-ahead':event.trigger||(
                s.mode==='glareFree'&&s.glare>.45?'glare':s.delay>=40?'pace':'periodic');
            const urgent=['queue','incident','slow-progress','delayed','weather','cleared','sun-ahead','fork','eta-shift','sunset'].includes(trigger);
            // Space repeat checks across the hour instead of exhausting the budget in the first queue.
            const interval=s.reduced?720000:trigger!==lastTrigger&&urgent?(backlog?180000:120000):
                trigger==='periodic'&&s.meters>=30000?480000:300000;
            const first=upcoming?30000:urgent?60000:trigger==='periodic'?300000:90000;
            if(now-started<first||now-last<Math.max(interval,failed?Math.min(900000,120000*2**failed):0))return;
            // No repeated network work while parked at the same point.
            if(calls.length>=3&&s.progress<lastProbeMeters+120&&trigger===lastTrigger)return;
            const remaining=api.remaining();
            if(!remaining||remaining.duration<(urgent?180:240))return;
            const base={...s,start:{...s.start},end:{...s.end},trigger,slow:evidence.creeping};
            event.checked();
            calls.push(now);lastProbeMeters=s.progress;lastTrigger=trigger;
            const controller=new AbortController();
            controller.base=base;controller.id='offer-'+now;request=controller;last=now;
            trace('add','offer-search',{request:controller.id,trigger,attemptsLastHour:calls.length,remainingSec:Math.round(remaining.duration),reduced:!!s.reduced});
            const timer=setTimeout(()=>controller.abort(),12000);
            try{
                const result=await api.search(base,remaining,controller.signal);
                const fresh=api.state();
                if(!result||controller.signal.aborted||!valid(fresh,base)||api.now()-now>=12000){
                    if(request===controller)trace('add','offer-skipped',{request:'offer-'+now,reason:controller.signal.aborted?'timeout':result?'stale':base.noAlternative||'no-result'});
                    return;
                }
                failed=0;
                const {baseline,data}=result;
                const quotes=new Map();
                const quote=r=>{
                    if(!quotes.has(r)){
                        let q=api.quote?.(r,base,r===baseline)||{seconds:travel(r)};
                        if(r!==baseline&&s.congested&&s.delay>0&&!q.personal&&!(r.traffic?.coverage>0)){
                            const common=sharedDelay(s,baseline,r,q.signalSec);
                            q={...q,seconds:q.seconds+common,high:(q.high??q.seconds)+common,sharedDelay:common};
                        }
                        quotes.set(r,q);
                    }
                    return quotes.get(r);
                };
                const current=quote(baseline),fastest=quote(data.routes.fastest);
                const reasons=new Map();
                const seconds=api.availableSeconds?.(travel(data.routes.fastest));
                const limits=Number.isFinite(seconds)?{...s,budget:Math.min(s.budget,seconds/60)}:s;
                const shapes=new Map();
                const best=data.routes.all.filter(r=>{
                    // Two bypasses may share their last ten turns. Prefer the branch fingerprint.
                    if(!remaining.coordinates?.length&&seen.has(api.key(r)))reasons.set(r,'already-offered');
                    else if(!api.aligned(r,fresh,base))reasons.set(r,'origin-moved');
                    else if(['shade','glareFree'].includes(s.mode)&&
                        (travel(r)>travel(baseline)||quote(r).seconds>current.seconds)&&api.timing?.(baseline,r,s.mode)===false)
                        reasons.set(r,'solar-timing');
                    else if(s.mode==='simple'&&!api.simple(baseline,r))reasons.set(r,'comfort-threshold');
                    if(!reasons.has(r)&&remaining.coordinates?.length){
                        const split=watch.separate(remaining.coordinates,r.analyzed?.coordinates);
                        if(!split)reasons.set(r,'same-road');
                        else if(!watch.safe(split,base,{...fresh,observedAt:api.now()}))reasons.set(r,'late-fork');
                        else if(seen.has(split.key))reasons.set(r,'same-bypass');
                        else shapes.set(r,split);
                    }
                    return !reasons.has(r);
                })
                    .map(r=>{
                        const q=quote(r);
                        return rank(baseline,r,data.routes.fastest,limits,api.metrics,{current:current.seconds,alternative:q.seconds,
                            fastest:fastest.seconds,lowCurrent:current.low,highAlternative:q.high,personal:current.personal||q.personal},reasons);
                    }).filter(Boolean)
                    .sort((a,b)=>b.score-a.score||b.saved-a.saved)[0];
                trace('offer',data,baseline,best,base,now,quote,reasons);
                if(!best)return;
                const split=shapes.get(best.route);
                if(split)split.progress=base.progress;
                seen.set(split?.key??api.key(best.route),now);
                while(seen.size>128)seen.delete(seen.keys().next().value);
                offer={...best,split,data,base,rechecking:false,benefit:monitorGain(best,base,api.metrics),id:'offer-'+now,until:api.now()+25000};
                api.display(offer,remaining.coordinates);
            }catch(error){
                if(request===controller){
                    trace('add','offer-skipped',{request:controller.id,reason:controller.signal.aborted?'timeout':'search-failed',code:error?.code});
                    failed=Math.min(4,failed+1);if(!controller.signal.aborted)api.failed?.(error);}
            }finally{
                clearTimeout(timer);
                if(request===controller)request=null;
            }
        }
        function accept(source){
            if(!current()){clear('stale');return false;}
            const {data,route,id,extraSec}=offer;
            trace('add','offer-accepted',{request:id,path:trace('path',route),method:source==='voice'?'voice':'button'});
            clear('accepted');
            return api.commit(data,route,extraSec)??true;
        }
        return {tick,clear,accept,listen,listening,respond,endListening:token=>{if(token===voice)voice=null;}};
    }
    // A detour can diverge immediately yet rejoin the very same inbound queue.
    // Keep this observation separate from the usual wait already in each route.
    function sharedDelay(s,baseline,candidate,prior=0){
        const {approach,queueCost=0,prior:included=0}=s.congestion||{};
        const available=Math.max(0,s.delay-included);
        const local=Math.min(available,queueCost);
        const overlap=commonApproach(baseline,candidate);
        const located=h=>h&&[h.lat,h.lon,h.bearing].every(Number.isFinite);
        const same=local>0&&located(approach)&&candidate.controls?.some(h=>
            h.kind==='signal'&&h.at>=0&&h.at<=900&&located(h)&&
            Math.abs((h.bearing-approach.bearing+540)%360-180)<35&&
            Math.hypot(h.lat-approach.lat,(h.lon-approach.lon)*Math.cos(h.lat*Math.PI/180))*111195<25);
        const common=(available-local)*overlap+local*(same?1:overlap);
        return Math.round(Math.max(0,common-Math.max(0,prior-included)));
    }
    return {create,eligible,rank,minimumSaving,horizon,nextFork,reevaluation,glareAhead,commonApproach,sharedDelay,retention,monitorGain};
});
