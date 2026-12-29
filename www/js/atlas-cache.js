// Fetch at most the pinned portal index and the two endpoint groups.
// Never send raw coordinates to the release host or expose the portal path
// to a renderer. The child worker cannot replace an active planner.
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.AtlasCache=factory();
})(globalThis,function(){
    'use strict';
    const limit=2*1048576,life=7*86400000;
    const keys=['atlas-core','atlas-first','atlas-last'];
    function clear(store){for(const k of keys)store.delete(k);store.delete('atlas-stats');}
    function assets(api,index,line){
        if(!line?.length||!api?.supports(line[0],line.at(-1))||!/^road-atlas-[a-z0-9-]+$/.test(index?.tag))return [];
        const first=api.packageFor(api.cellFor(line[0])),last=api.packageFor(api.cellFor(line.at(-1)));
        const selected=[...new Set([index.index,first,last])];
        if(!selected.every(a=>a&&/^atlas-[a-z0-9-]+\.gz$/.test(a.name)&&/^[a-f0-9]{64}$/.test(a.sha256)&&
            Number.isSafeInteger(a.bytes)&&a.bytes>0)||selected.reduce((s,a)=>s+a.bytes,0)>limit)return [];
        return selected;
    }
    async function verified(data,asset){
        if(!(data instanceof ArrayBuffer)||data.byteLength!==asset.bytes)return false;
        const d=await crypto.subtle.digest('SHA-256',data);
        return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join('')===asset.sha256;
    }
    async function readBounded(response,size){
        if(!response.body?.getReader)return response.arrayBuffer();
        const reader=response.body.getReader(),out=new Uint8Array(size);
        let length=0;
        try{
            for(;;){
                const {value,done}=await reader.read();
                if(done)return length===size?out.buffer:null;
                if(value.length>size-length)return null;
                out.set(value,length);length+=value.length;
            }
        }finally{reader.cancel().catch(()=>{});}
    }
    function create(env){
        let pending=null,current=null,points=null,attempted=false,transferring=false;
        function stop(){
            current=null;points=null;attempted=false;
            pending?.abort();pending=null;
        }
        async function start(line){
            if(!line||line!==current||pending||attempted||!env.allowed()||!env.db())return;
            // Existing Massachusetts portals take precedence. Never mix two
            // atlases or silently debit a second batch after a failed download.
            let chosen=assets(env.api,env.index,line);
            const national=!chosen.length;
            if(national)chosen=env.nation?.assets(env.nationIndex,line)||[];
            if(!chosen.length)return;
            const tag=(national?env.nationIndex:env.index).tag;
            const ctrl=pending=new AbortController(),signal=ctrl.signal;
            const ready=()=>!signal.aborted&&line===current&&env.allowed()&&env.db();
            let worker;
            const timer=setTimeout(()=>ctrl.abort(),20000);
            try{
                const db=env.db(),store=db.transaction('packs').objectStore('packs');
                const old=await Promise.all(keys.map(k=>env.req(store.get(k))));
                const good=new Map(),now=Date.now();
                for(const a of chosen){
                    const entry=old.find(o=>o?.sha256===a.sha256&&now>=o.at&&now-o.at<life);
                    if(entry&&await verified(entry.data,a))good.set(a,entry);
                }
                if(!ready())return;
                const need=chosen.filter(a=>!good.has(a));
                if(need.length&&(!env.downloadAllowed()||!env.reserve(need)))return;
                attempted=true;transferring=!!need.length;
                for(const a of need){
                    if(!ready()||!env.downloadAllowed())return;
                    const url='https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+tag+'/'+a.name;
                    const res=await env.fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
                    if(!res.ok||Number(res.headers?.get?.('content-length'))>a.bytes)return;
                    const data=await readBounded(res,a.bytes);
                    if(!await verified(data,a))return;
                    good.set(a,{at:now,sha256:a.sha256,data});
                }
                if(!ready())return;
                if(need.length&&!env.downloadAllowed())return;
                transferring=false;
                // Transfer verified bytes to the worker. Retain only a bounded
                // snapshot until a successful walk warrants changing the cache.
                const blocks=Object.fromEntries(chosen.map(a=>[a.name,need.length?
                    good.get(a).data.slice(0):good.get(a).data]));
                worker=env.worker();
                const result=await new Promise(resolve=>{
                    signal.addEventListener('abort',()=>resolve(null),{once:true});
                    worker.onmessage=e=>resolve(e.data);
                    worker.onerror=worker.onmessageerror=()=>resolve(null);
                    worker.postMessage({start:line[0],end:line.at(-1),blocks,
                        ...(national?{national:true,line:line.slice(0,4096)}:{})},Object.values(blocks));
                });
                if(!ready()||!result?.advisory||!Array.isArray(result.points)||!result.points.length||
                    result.points.length>5000||!result.points.every(p=>Array.isArray(p)&&p.length===2&&
                    p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90))return;
                if(need.length){
                    const tx=db.transaction('packs','readwrite'),out=tx.objectStore('packs');
                    signal.addEventListener('abort',()=>{try{tx.abort();}catch{}},{once:true});
                    const count={bytes:chosen.reduce((s,a)=>s+a.bytes,0),at:Math.min(...chosen.map(a=>good.get(a).at))};
                    const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
                    try{
                        clear(out);
                        chosen.forEach((a,i)=>out.put(good.get(a),keys[i]));
                        out.put(count,'atlas-stats');
                    }catch{tx.abort();}
                    await done;
                    if(!ready())return;
                    env.saved(count);
                }
                points=result.points;
                env.ready?.(result.cells?.length||0);
            }finally{
                clearTimeout(timer);worker?.terminate();
                if(pending===ctrl){pending=null;transferring=false;}
            }
        }
        return {stop,networkChanged(){if(transferring&&!env.downloadAllowed())pending?.abort();},
            select(line){if(current!==line){stop();current=line;}},
            use(line){return current===line?points:null;},
            warm(line=current){return start(line).catch(()=>{});}};
    }
    return {create,assets,verified,clear,life};
});
