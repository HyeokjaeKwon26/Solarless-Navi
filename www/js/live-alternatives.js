/* A proposal never owns navigation. Only explicit acceptance can commit it. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.LiveAlternatives=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    function eligible(s,now){
        return s.live&&!s.free&&s.realtime&&s.snapped&&!s.busy&&!s.constrained&&
            s.route&&s.end&&s.start&&s.accuracy>0&&s.accuracy<=35&&now>=s.fixAt&&now-s.fixAt<=10000&&
            s.meters>=1000&&s.turn>500&&Number.isFinite(s.progress);
    }
    function rank(base,r,fastest,s,metrics){
        if(!base||!r||base.traffic?.blocked||r.traffic?.blocked||r.offline||!r.analyzed||
            r.weatherMode!==base.weatherMode||!(r.durationSec>0)||!(base.durationSec>0))return null;
        const saved=base.durationSec-r.durationSec;
        if(!(r.durationSec<=Math.min(base.durationSec,fastest.durationSec)+60*s.budget)||
            r.durationSec>base.durationSec*1.35)return null;
        const a=metrics(base.analyzed),b=metrics(r.analyzed);
        const glare=a.strongSeconds-b.strongSeconds;
        const sun=base.analyzed.sunlitTimeSeconds-r.analyzed.sunlitTimeSeconds;
        const energy=base.analyzed.directSolarEnergyWhM2,after=r.analyzed.directSolarEnergyWhM2;
        const safer=glare>=60&&glare>=a.strongSeconds*.25&&b.longestSeconds<=a.longestSeconds&&b.burden<a.burden;
        const cooler=sun>=120&&energy>0&&after<=energy*.8;
        const faster=saved>=120&&saved>=base.durationSec*.1;
        if(s.mode==='glareFree'&&(glare< -15||b.longestSeconds>a.longestSeconds+15))return null;
        if(s.mode==='shade'&&(sun< -30||after>energy*1.1))return null;
        const reason=s.mode==='glareFree'&&safer?'glare':s.mode==='shade'&&cooler?'sun':faster?'time':null;
        if(!reason)return null;
        return {route:r,reason,saved,glare,sun,score:reason==='time'?saved:600+(reason==='glare'?glare:sun)+saved*.25};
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
                s.progress>=base.progress-15&&s.progress-base.progress<=650;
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
            if(!eligible(s,now)||attempts>=3||now-last<300000)return;
            const early=s.delay>=40||s.incident||(s.mode==='glareFree'&&s.glare>.45);
            if(now-started<(early?90000:300000))return;
            const remaining=api.remaining();
            if(!remaining||remaining.duration<240)return;
            const base={...s,start:{...s.start},end:{...s.end}};
            const controller=new AbortController();
            controller.base=base;request=controller;attempts++;last=now;
            const timer=setTimeout(()=>controller.abort(),12000);
            try{
                const result=await api.search(base,remaining,controller.signal);
                const fresh=api.state();
                if(!result||controller.signal.aborted||!valid(fresh,base)||api.now()-now>=12000)return;
                const {baseline,data}=result;
                const best=data.routes.all.filter(r=>!seen.has(api.key(r))&&api.aligned(r,fresh,base)&&
                    (s.mode!=='simple'||api.simple(baseline,r)))
                    .map(r=>rank(baseline,r,data.routes.fastest,s,api.metrics)).filter(Boolean)
                    .sort((a,b)=>b.score-a.score||b.saved-a.saved)[0];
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
            clear();
            return api.commit(data,route);
        }
        return {tick,clear,accept};
    }
    return {create,eligible,rank};
});
