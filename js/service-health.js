/* Per-service bounded backoff. No automatic retries, endpoint scraping or GPS delay. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.ServiceHealth=factory();})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const WINDOW=100;
    function requestedDelay(value,now){
        const text=String(value??'').trim();
        if(/^\d+$/.test(text)){
            const ms=Number(text)*1000;
            return Number.isSafeInteger(ms)?ms:0;
        }
        // Native Date.parse can interpret malformed numbers (e.g. -1) as dates.
        const date=/[a-z]/i.test(text)?Date.parse(text):NaN;
        return Number.isFinite(date)?Math.max(0,date-now):0;
    }
    function create(clock=()=>Date.now()){
        const states=new Map(),metrics=new Map(),probes=new Set();
        const emptyMetrics=()=>({samples:0,successes:0,timeouts:0,cancelled:0,blocked:0,recent:[]});
        function counters(key){
            if(!metrics.has(key))metrics.set(key,emptyMetrics());
            return metrics.get(key);
        }
        function measure(key,started,ok){
            const m=counters(key);
            const ms=Math.max(0,clock()-started);
            m.latency=m.samples?Math.round(.75*m.latency+.25*ms):ms;
            m.samples++;
            // Durations only. Percentiles are calculated on read, off the request path.
            if(ok){
                m.recent[m.successes%WINDOW]=ms;
                m.successes++;
            }
        }
        function check(key){
            const s=states.get(key),remaining=Math.max(0,(s?.until||0)-clock());
            if(!remaining&&!probes.has(key))return;
            counters(key).blocked++;
            const e=Error('SERVICE_COOLDOWN');
            e.code='SERVICE_COOLDOWN';e.retryAfterMs=remaining;e.service=key;throw e;
        }
        function failure(key,status,retryAfter){
            if(status!==429&&status!==0&&!(status>=500))return;
            const now=clock(),old=states.get(key),count=Math.min(6,(old?.count||0)+1);
            const local=status===429?30000:count>=2?Math.min(60000,2000*2**(count-2)):0;
            const deadline=now+Math.max(local,requestedDelay(retryAfter,now));
            const until=Math.max(old?.until||0,deadline);
            // A late failure may extend a restriction, never shorten it.
            states.set(key,{count,until,status:until>deadline?old.status:status,recover:until>now});
        }
        function success(key){
            const s=states.get(key);
            if(s&&s.until<=clock())states.delete(key);
        }
        async function run(key,operation,options={}){
            check(key);
            const started=clock(),prior=states.get(key),probe=prior?.recover;
            if(probe)probes.add(key);
            try{
                const response=await operation();
                measure(key,started,response.ok);
                // Every failure replaces the state object. Only a success for this
                // exact generation can close it, even when requests overlap.
                if(response.ok){
                    if(states.get(key)===prior)success(key);
                }else failure(key,response.status,response.headers?.get?.('retry-after'));
                return response;
            }catch(e){
                const timeout=e?.name==='TimeoutError'||e?.code==='TIMEOUT'||options.timedOut?.();
                if(timeout){
                    counters(key).timeouts++;
                    measure(key,started,false);failure(key,0);
                }else if(e?.name==='AbortError'||e?.code==='ABORTED'||e?.code==='REQUEST_CANCELLED'){
                    counters(key).cancelled++;
                }else if(e?.code!=='SERVICE_COOLDOWN'){
                    measure(key,started,false);failure(key,e?.status||0,e?.retryAfter);
                }
                throw e;
            }finally{
                if(probe)probes.delete(key);
            }
        }
        function status(key){
            const {recent,...summary}=metrics.get(key)||emptyMetrics();
            const sorted=recent.slice().sort((a,b)=>a-b);
            const rank=p=>sorted[Math.ceil(p*sorted.length)-1]??null;
            const {recover,...state}=states.get(key)||{};
            return {...summary,...state,p50:rank(.50),p95:rank(.95),windowSamples:sorted.length,
                probing:probes.has(key),remainingMs:Math.max(0,(state.until||0)-clock())};
        }
        // Local UI milestones, measured without retaining a query or coordinate.
        function observe(key,ms){
            if((key==='stop-first'||key==='stop-quoted')&&Number.isFinite(ms)&&ms>=0)measure(key,clock()-ms,true);
        }
        return {check,failure,success,run,status,observe};
    }
    const shared=create();
    return {create,shared};
});
