/* Bounded, user-requested driving detour quotes; POI pins are not verified entrances. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RouteDetours=factory();})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    // Shared with normal routing: the public demo permits at most 1 request/s.
    // Reserve launch slots, not response completion, and skip cancelled work.
    function createRoutingFetch(fetcher,clock=()=>performance.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
        const waiting=[];
        let draining=false,last=-Infinity;
        const nextSlotMs=()=>Math.max(0,1000-(clock()-last));
        async function drain(){
            draining=true;
            try{
                while(waiting.length){
                    const delay=nextSlotMs();
                    if(delay){await sleep(Math.ceil(delay));continue;}
                    // Decide at launch, so even a sleeping detour quote yields
                    // its slot to an active diversion. Never interrupt a fetch.
                    const i=waiting.findIndex(e=>e.urgent);
                    const [job]=waiting.splice(i<0?0:i,1);
                    job.detach();
                    if(job.options.signal?.aborted){job.reject(Error('REQUEST_CANCELLED'));continue;}
                    last=clock();
                    const launch=()=>fetcher(job.url,job.options);
                    try {job.resolve(globalThis.ServiceHealth?.shared ? globalThis.ServiceHealth.shared.run('routing',launch,{timedOut:()=>job.options.signal?.reason?.name==='TimeoutError'}) : launch());}
                    catch(error){job.reject(error);}
                }
            }catch(error){
                for(const job of waiting.splice(0)){job.detach();job.reject(error);}
            }finally{draining=false;}
        }
        function request(url,options={},urgent=false){
            return new Promise((resolve,reject)=>{
                const signal=options.signal;
                if(signal?.aborted)return reject(Error('REQUEST_CANCELLED'));
                const job={url,options,urgent,resolve,reject,detach:()=>signal?.removeEventListener('abort',cancel)};
                function cancel(){
                    const i=waiting.indexOf(job);
                    if(i>=0){waiting.splice(i,1);reject(Error('REQUEST_CANCELLED'));}
                }
                signal?.addEventListener('abort',cancel,{once:true});
                waiting.push(job);
                if(!draining)void drain();
            });
        }
        request.nextSlotMs=nextSlotMs;
        return request;
    }
    const routingFetch=createRoutingFetch((...args)=>fetch(...args));
    const point=p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&Math.abs(p.lat)<=85&&Math.abs(p.lng)<=180;
    function url(start,end,via,options={}){
        if(!point(start)||!point(end)||via&&!point(via))throw Error('COORDINATES');
        const points=via?[start,via,end]:[start,end];
        let value='https://router.project-osrm.org/route/v1/driving/'+points.map(p=>`${p.lng},${p.lat}`).join(';')+'?overview=full&geometries=geojson&steps=true&alternatives=false&continue_straight=false';
        if(options.tollFree)value+='&exclude=toll';
        if(Number.isFinite(options.heading)&&options.heading>=0)value+='&bearings='+`${Math.round(options.heading%360)},60`+';'.repeat(points.length-1);
        return value;
    }
    function validate(data,via){
        const r=data?.routes?.[0],n=via?3:2;
        if(data?.code!=='Ok'||!r||!Number.isFinite(r.duration)||r.duration<=0||!Number.isFinite(r.distance)||r.distance<=0||
            !Array.isArray(r.geometry?.coordinates)||r.geometry.coordinates.length<2||!r.geometry.coordinates.every(p=>Array.isArray(p)&&point({lng:p[0],lat:p[1]}))||
            !Array.isArray(r.legs)||r.legs.length!==n-1||r.legs.some(l=>!l||!Array.isArray(l.steps)||l.steps.some(s=>!s||typeof s!=='object'))||!Array.isArray(data.waypoints)||data.waypoints.length!==n||
            data.waypoints.some(w=>!Number.isFinite(w.distance)||w.distance<0||w.distance>60))throw Error('ACCESS_UNVERIFIED');
        return r;
    }
    async function request(start,end,via,options){
        const controller=new AbortController(),abort=()=>controller.abort();
        options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
        const timer=setTimeout(()=>controller.abort(new DOMException('Route quote timeout','TimeoutError')),10000);
        try{
            const response=await (options.fetcher||routingFetch)(url(start,end,via,options),{signal:controller.signal});
            if(!response.ok)throw Error(response.status===429?'RATE_LIMIT':'NETWORK');
            const text=await response.text();if(text.length>2000000)throw Error('SIZE');
            return validate(JSON.parse(text),via);
        }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
    }
    // Parent cancellation and a deadline also bound waits for a shared, non-abortable feed.
    // Never cancel other consumers of that feed.
    async function bounded(parent,ms,work){
        const controller=new AbortController(),signal=controller.signal;
        if(parent?.aborted)throw new DOMException('Cancelled','AbortError');
        const abort=()=>controller.abort();
        parent?.addEventListener('abort',abort,{once:true});
        const timeout=new DOMException('Deadline expired','TimeoutError');
        let expired=false;
        const timer=setTimeout(()=>{expired=true;controller.abort(timeout);},ms);
        let stop;
        const ended=new Promise((_,reject)=>{
            stop=()=>reject(expired?timeout:new DOMException('Cancelled','AbortError'));
            signal.addEventListener('abort',stop,{once:true});
        });
        try{return await Promise.race([ended,work(signal,()=>expired)]);}
        finally{
            clearTimeout(timer);
            signal.removeEventListener('abort',stop);
            parent?.removeEventListener('abort',abort);
        }
    }
    function quote(base,via){return {extraSeconds:Math.max(0,via.duration-base.duration),extraMeters:Math.max(0,via.distance-base.distance),
        uturns:via.legs.reduce((n,l)=>n+(l.steps||[]).filter(s=>s.maneuver?.modifier==='uturn').length,0),baseSeconds:base.duration,viaSeconds:via.duration};}
    // Only the last verified direct route, held in memory. Never reuse a quote
    // across a changed route, heading, endpoint, toll policy or network adapter.
    let lastBase=null;
    async function direct(start,end,options){
        if(!options.baseRevision)return request(start,end,null,options);
        const key=url(start,end,null,options),now=Date.now(),old=lastBase;
        if(old&&old.key===key&&old.revision===options.baseRevision&&old.adapter===options.fetcher&&
            now>=old.at&&now-old.at<45000)return old.route;
        const route=await request(start,end,null,options);
        if(!options.signal?.aborted&&(!options.isCurrent||options.isCurrent())&&route.geometry.coordinates.length<20000){
            lastBase={key,route,revision:options.baseRevision,at:now,adapter:options.fetcher};
        }
        return route;
    }
    async function rank(items,start,end,options={}){
        const rows=items.map(item=>({...item,detour:null})),routes=[];
        if(!rows.length)return rows;
        const current=()=>!options.signal?.aborted&&(!options.isCurrent||options.isCurrent());
        let base;
        if(!current())return [];
        try{base=await direct(start,end,options);}catch{return rows;}
        for(const row of rows.slice(0,3)){
            if(!current())return [];
            try{const r=await request(start,end,row,options);routes.push({row,r});}
            catch(e){if(e.code==='SERVICE_COOLDOWN'||e.message==='RATE_LIMIT'||options.signal?.aborted)break;}
        }
        if(!current())return [];
        let allowed;
        try{allowed=options.inspect?await options.inspect([base,...routes.map(v=>v.r)]):[base,...routes.map(v=>v.r)].map(()=>true);}catch{return rows;}
        if(!current())return [];
        if(!Array.isArray(allowed)||!allowed[0])return rows;
        routes.forEach(({row,r},i)=>{if(allowed[i+1])row.detour={...quote(base,r),...(r.legs[0]?.duration>0?{arriveSec:r.legs[0].duration}:{})};else row.blocked=true;});
        return rows.sort((a,b)=>(a.detour?.extraSeconds??Infinity)-(b.detour?.extraSeconds??Infinity)||(a.detour?.uturns??Infinity)-(b.detour?.uturns??Infinity));
    }
    return {url,validate,quote,rank,request,routingFetch,createRoutingFetch,bounded};
});
