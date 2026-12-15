/* A proposal never owns navigation. Only explicit acceptance can commit it. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.LiveAlternatives=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    function eligible(s,now){
        const urban=s.congested&&s.accuracy<=20&&s.delay>=30&&Number.isFinite(s.speed)&&s.speed>=0;
        const buffer=urban?Math.max(275,s.speed/3.6*20):500;
        return s.live&&!s.free&&s.realtime&&s.snapped&&!s.busy&&!s.constrained&&
            s.route&&s.end&&s.start&&s.accuracy>0&&s.accuracy<=35&&now>=s.fixAt&&now-s.fixAt<=10000&&
            s.meters>=1000&&s.turn>buffer&&Number.isFinite(s.progress);
    }
    const horizons = new WeakMap();
    function glareAhead(route, progress, now) {
        const refreshed=route?.remainingForecast;
        const useRefresh=refreshed && now>=refreshed.at && now-refreshed.at<=600000 && progress>=refreshed.progressMeters;
        const analysis=useRefresh ? refreshed.analyzed : route?.analyzed;
        const segments=analysis?.segments;
        if(!Number.isFinite(progress)||!Number.isFinite(analysis?.startTimestamp)||!segments?.length)return false;
        const offset=progress-(useRefresh?refreshed.progressMeters:0);
        let runs=horizons.get(segments);
        if (!runs) {
            runs=[];
            let meters=0, seconds=0, run=null;
            for(const s of segments) {
                const a=s.p1,b=s.p2,dt=s.segmentDurationSec;
                if(!a||!b||!Number.isFinite(dt)||dt<0) {runs=[];break;}
                const length=111195*Math.hypot(b[0]-a[0],(b[1]-a[1])*Math.cos((a[0]+b[0])*Math.PI/360));
                if(!Number.isFinite(length)){runs=[];break;}
                if(dt>0 && s.glareRisk>.45 && !s.confirmedShade) {
                    if(!run)run={at:seconds,meters};
                    if(seconds+dt-run.at>=45 && runs.at(-1)!==run)runs.push(run);
                }else if(dt>0)run=null;
                meters+=length;seconds+=dt;
            }
            horizons.set(segments,runs);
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
    function rank(base,r,fastest,s,metrics,times,reasons){
        const reject=reason=>{reasons?.set(r,reason);return null;};
        if(!base||!r||base.traffic?.blocked||r.traffic?.blocked||r.offline||!r.analyzed||
            r.weatherMode!==base.weatherMode||!(r.durationSec>0)||!(base.durationSec>0))return reject('incompatible-data');
        if(base.analysisMode!==r.analysisMode || base.analyzed.analysisMode!==r.analyzed.analysisMode)return reject('different-analysis');
        const current=times?.current??base.durationSec, alternative=times?.alternative??r.durationSec;
        const quickest=times?.fastest??fastest.durationSec;
        if(![current,alternative,quickest].every(n=>Number.isFinite(n)&&n>0) ||
            alternative>Math.min(current,quickest)+60*s.budget || alternative>current*1.35)return reject('quoted-detour');
        const saved=current-alternative;
        if(!(r.durationSec<=Math.min(base.durationSec,fastest.durationSec)+60*s.budget)||
            r.durationSec>base.durationSec*1.35)return reject('profile-detour');
        const a=metrics(base.analyzed),b=metrics(r.analyzed);
        const glare=a.strongSeconds-b.strongSeconds;
        const sun=base.analyzed.sunlitTimeSeconds-r.analyzed.sunlitTimeSeconds;
        const energy=base.analyzed.directSolarEnergyWhM2,after=r.analyzed.directSolarEnergyWhM2;
        const safer=glare>=60&&glare>=a.strongSeconds*.25&&b.longestSeconds<=a.longestSeconds&&b.burden<a.burden;
        const continuous=a.longestSeconds-b.longestSeconds;
        const shorterStretch=continuous>=60 && continuous>=.3*a.longestSeconds &&
            glare>=-15 && b.burden<a.burden;
        const cooler=sun>=120&&energy>0&&after<=energy*.8;
        // Personal time estimates must still save a minute at the conservative
        // ends of the observed ranges before a time-only offer is shown.
        const robustSaving=(times?.lowCurrent??current)-(times?.highAlternative??alternative);
        const queueGain=s.congested&&saved>=90&&saved>=current*.15&&robustSaving>=60;
        const faster=(queueGain||saved>=120&&saved>=current*.1)&&(!(times?.personal||s.delay>0)||robustSaving>=60);
        if(s.mode==='glareFree'&&(glare< -15||b.longestSeconds>a.longestSeconds+15))return reject('worse-glare');
        if(s.mode==='shade'&&(sun< -30||after>energy*1.1))return reject('worse-sun');
        let reason=faster?'time':null;
        if(s.mode==='glareFree'&&safer)reason='glare';
        else if(s.mode==='glareFree'&&shorterStretch)reason='continuous';
        else if(s.mode==='shade'&&cooler)reason='sun';
        if(!reason)return reject('insufficient-gain');
        const benefit=reason==='continuous'?continuous:reason==='sun'?sun:glare;
        return {route:r,reason,saved,glare,sun,continuous,personal:!!times?.personal,
            score:reason==='time'?saved:600+benefit+saved*.25};
    }
    function create(api){
        let session,started,attempts,last,request,offer;
        const seen=new Set();
        function clear(){
            request?.abort();request=null;
            if(offer){offer=null;api.display(null);}
        }
        function valid(s,base){
            return eligible(s,api.now())&&s.session===base.session&&s.route===base.route&&s.mode===base.mode&&
                s.toll===base.toll&&s.budget===base.budget&&s.end.lat===base.end.lat&&s.end.lng===base.end.lng&&
                (!base.congested||s.congested)&&s.progress>=base.progress-15&&s.progress-base.progress<=650;
        }
        function current(){
            if(!offer)return false;
            const s=api.state();
            return api.now()<offer.until&&valid(s,offer.base)&&api.aligned(offer.route,s,offer.base);
        }
        async function tick(){
            const s=api.state(),now=api.now();
            if(session!==s.session){
                clear();session=s.session;started=now;attempts=0;last=-Infinity;seen.clear();
            }
            if(offer){if(!current())clear();return;}
            if(request){if(!valid(s,request.base))clear();return;}
            const backlog=s.congested&&s.delay>=30;
            if(!eligible(s,now)||attempts>=3||now-last<(backlog?180000:300000))return;
            const early=s.delay>=40||s.incident||(s.mode==='glareFree'&&s.glare>.45);
            if(now-started<30000)return;
            const upcoming=s.mode==='glareFree' && glareAhead(s.route,s.progress,now);
            if(now-started<(upcoming?30000:backlog?60000:early?90000:300000))return;
            const remaining=api.remaining();
            if(!remaining||remaining.duration<(backlog?180:240))return;
            const base={...s,start:{...s.start},end:{...s.end}};
            const controller=new AbortController();
            controller.base=base;request=controller;attempts++;last=now;
            const timer=setTimeout(()=>controller.abort(),12000);
            try{
                const result=await api.search(base,remaining,controller.signal);
                const fresh=api.state();
                if(!result||controller.signal.aborted||!valid(fresh,base)||api.now()-now>=12000)return;
                const {baseline,data}=result;
                const quotes=new Map();
                const quote=r=>{
                    if(!quotes.has(r)){
                        let q=api.quote?.(r,base,r===baseline)||{seconds:r.durationSec};
                        if(r!==baseline&&s.congested&&s.delay>0&&!q.personal&&!(r.traffic?.coverage>0)){
                            const common=Math.round(s.delay*commonApproach(baseline,r));
                            q={...q,seconds:q.seconds+common,high:(q.high??q.seconds)+common,sharedDelay:common};
                        }
                        quotes.set(r,q);
                    }
                    return quotes.get(r);
                };
                const current=quote(baseline),fastest=quote(data.routes.fastest);
                const reasons=new Map();
                const seconds=api.availableSeconds?.(data.routes.fastest.durationSec);
                const limits=Number.isFinite(seconds)?{...s,budget:Math.min(s.budget,seconds/60)}:s;
                const best=data.routes.all.filter(r=>{
                    if(seen.has(api.key(r)))reasons.set(r,'already-offered');
                    else if(!api.aligned(r,fresh,base))reasons.set(r,'origin-moved');
                    else if(['shade','glareFree'].includes(s.mode)&&r.durationSec>baseline.durationSec&&api.timing?.(baseline,r,s.mode)===false)
                        reasons.set(r,'solar-timing');
                    else if(s.mode==='simple'&&!api.simple(baseline,r))reasons.set(r,'comfort-threshold');
                    return !reasons.has(r);
                })
                    .map(r=>{
                        const q=quote(r);
                        return rank(baseline,r,data.routes.fastest,limits,api.metrics,{current:current.seconds,alternative:q.seconds,
                            fastest:fastest.seconds,lowCurrent:current.low,highAlternative:q.high,personal:current.personal||q.personal},reasons);
                    }).filter(Boolean)
                    .sort((a,b)=>b.score-a.score||b.saved-a.saved)[0];
                globalThis.FieldJournal?.trace?.('offer',data,baseline,best,s,now,quote,reasons);
                if(!best)return;
                seen.add(api.key(best.route));
                offer={...best,data,base,until:api.now()+25000};
                api.display(best,remaining.coordinates);
            }catch(error){
                if(!controller.signal.aborted)api.failed?.(error);
            }finally{
                clearTimeout(timer);
                if(request===controller)request=null;
            }
        }
        function accept(){
            if(!current()){clear();return;}
            const {data,route}=offer;
            globalThis.FieldJournal?.trace?.('add','offer-accepted',{path:globalThis.FieldJournal.trace('path',route)});
            clear();
            return api.commit(data,route);
        }
        return {tick,clear,accept};
    }
    return {create,eligible,rank,glareAhead,commonApproach};
});
