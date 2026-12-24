// A bounded second look at an unresolved diversion, driven by actual GPS events.
// No timers, new location subscription, estimated positions or network calls.
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.RecoveryWindow=factory();
})(globalThis,function(){
    'use strict';
    function create({now=Date.now,allowed,observe,attempt,valid,review,trace=()=>{},initialAt,signal}){
        const start=now();
        let last=initialAt,tries=0,active=false,busy=false,hold,deliver,epoch=0;
        const result=new Promise(resolve=>{deliver=resolve;});
        function stop(){
            active=false;epoch++;hold=null;
            signal?.removeEventListener('abort',stop);
        }
        function arm(deferred){
            if(signal?.aborted||now()-start>7000||tries>=3)return;
            hold=deferred;active=true;signal?.addEventListener('abort',stop,{once:true});
        }
        async function tick(){
            if(!active||busy)return;
            const t=now();
            if(t-start>7000||t<start||!allowed()){stop();return;}
            const current=observe(t),p=current?.origin;
            // Reserve a final chance for a turn resolving a few seconds later.
            if(!p||!Number.isFinite(p.at)||!(p.at>last)||t-p.at>1500||p.at>t+300||
                !(p.accuracy>0&&p.accuracy<=10&&p.speed>=7&&p.speed<160)||
                !Number.isFinite(p.heading)||p.heading<0||p.heading>=360||
                (tries===1&&p.at-last<850)||(tries===2&&t-start<4900)||!valid(p))return;
            const token=epoch;
            busy=true;last=p.at;tries++;
            try{
                const plan=await attempt(current,tries);
                if(!active||token!==epoch||!allowed()||now()-start>7000)return;
                const routes=plan?.routes?.filter(r=>{
                    if(!r.device||!r.geometry?.coordinates?.length||!r.legs?.[0]?.steps?.length||!(r.duration>0))return false;
                    const v=current.check(r,now());
                    return v.allowed&&!v.positionOnly;
                });
                if(!routes?.length||plan.waypoints?.length!==2)return;
                const selected={plan:{...plan,routes},motion:current};
                if(review&&!await review(selected))return;
                if(!active||token!==epoch||!allowed()||now()-start>7000)return;
                // A newer fix can arrive while the worker is busy. A deferred
                // handoff requires an exact origin, so keep the remaining tries.
                if(hold&&observe(now())?.origin?.at!==p.at)return;
                const next=hold;stop();
                trace({phase:next?'deferred':'pending',attempt:tries,elapsedMs:now()-start});
                if(next)next(selected);else deliver(selected);
            }catch{/* A failed local attempt can never suppress the current route. */}
            finally{busy=false;if(tries>=3)stop();}
        }
        return {arm,stop,tick,result,get active(){return active;}};
    }
    // Keep this payload independent of GPS history, route geometry and engine objects.
    function summary(reason,trace={},elapsedMs=0){
        const tag=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(x)?x:'unknown';
        const stats={reason:tag(reason),stage:tag(trace.stage),cause:tag(trace.detail),
            elapsedMs:Math.max(0,Math.min(60000,Math.round(elapsedMs)||0))};
        for(const k of ['attempts','expanded','chainHops','boundNodes','boundMs','leadPruned','tailEdges','offered','workerMs']){
            if(Number.isFinite(trace[k]))stats[k]=Math.max(0,Math.min(1000000,Math.round(trace[k])));
        }
        if(trace.boundCache)stats.boundCache=tag(trace.boundCache);
        if(trace.hintResult)stats.hintResult=tag(trace.hintResult);
        if(trace.branchKind)stats.branchKind=tag(trace.branchKind);
        if(typeof trace.leadEarly==='boolean')stats.leadEarly=trace.leadEarly;
        stats.reused=!!trace.branchHit;
        return stats;
    }
    return {create,summary};
});
