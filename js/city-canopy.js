/* City of Boston, Parks and Recreation / UVM. Direct personal-use queries only.
 * No shipped features, persistent location cache, or user-supplied destinations.
 * Bound decoded bytes independently of the city's HTTP compression. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;else root.CityCanopy=api;
})(globalThis,function(root){
    'use strict';
    const endpoint='https://gisportal.boston.gov/arcgis/rest/services/BPRD/Tree_Canopy_Data_2024/FeatureServer/12/query';
    const key='solarless_boston_trees_2024',cache=new Map(),pending=new Map();
    const max=56000,quota=3,feet=1200/3937;
    let generation=0,enabled=false,cooldown=0;
    try{enabled=root.localStorage?.getItem(key)==='1';}catch{}
    function set(value){
        try{root.localStorage.setItem(key,value?'1':'0');}catch{return false;}
        enabled=!!value;generation++;
        for(const job of pending.values())job.controller.abort();
        pending.clear();cache.clear();return true;
    }
    function blocks(lines){
        const seen=new Set(),boxes=[];
        for(let i=0;i<Math.max(0,...lines.map(l=>l.length))&&boxes.length<32;i++){
            for(const line of lines){
                if(!line[i])continue;
                const [x,y]=line[i];
                if(!(x>=-71.19&&x< -71.04&&y>=42.22&&y<42.41))continue;
                const a=Math.floor(x*250)*.004,b=Math.floor(y/.003)*.003;
                const box=[a,b,a+.004,b+.003].map(v=>v.toFixed(3)).join(',');
                if(!seen.has(box)){seen.add(box);boxes.push(box);}
            }
        }
        return boxes;
    }
    function url(box){
        return endpoint+'?'+new URLSearchParams({f:'json',where:'1=1',geometryType:'esriGeometryEnvelope',
            inSR:'4326',outSR:'4326',geometry:box,outFields:'height,radius',returnGeometry:'true',
            resultRecordCount:'475',geometryPrecision:'6'});
    }
    function parse(data,box){
        if(!Array.isArray(data?.features)||data.exceededTransferLimit||data.features.length>475||
            data.spatialReference?.wkid!==4326)return null;
        const [w,s,e,n]=box.split(',').map(Number),points=[];
        for(const item of data.features){
            const {x,y}=item?.geometry||{};
            const h=Number(item?.attributes?.height)*feet,r=Number(item?.attributes?.radius)*feet;
            if(Number.isFinite(x)&&Number.isFinite(y)&&x>=w&&x<=e&&y>=s&&y<=n&&h>=4&&h<=65&&r>=.8&&r<=20)
                points.push([x,y,h,r]);
        }
        return points;
    }
    async function get(box,signal){
        if(pending.has(box))return pending.get(box).promise;
        const controller=new AbortController(),stop=()=>controller.abort(),token=generation;
        const timer=setTimeout(stop,4200);
        signal?.addEventListener('abort',stop,{once:true});
        const job={controller};
        pending.set(box,job);
        job.promise=(async()=>{
            try{
                const response=await root.fetch(url(box),{credentials:'omit',cache:'no-store',
                    referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal});
                if(!response.ok||!response.body?.getReader||Number(response.headers.get('content-length'))>max){
                    stop();return null;
                }
                const reader=response.body.getReader(),body=new Uint8Array(max);
                let used=0;
                for(;;){
                    const {done,value}=await reader.read();if(done)break;
                    if(value.length+used>max){stop();return null;}
                    body.set(value,used);used+=value.length;
                }
                const result=parse(JSON.parse(new TextDecoder().decode(body.subarray(0,used))),box);
                if(token!==generation||controller.signal.aborted)return null;
                cache.set(box,result||[]);
                if(cache.size>24)cache.delete(cache.keys().next().value);
                return result;
            }catch{return null;}
            finally{
                clearTimeout(timer);signal?.removeEventListener('abort',stop);
                if(pending.get(box)===job)pending.delete(box);
            }
        })();
        return job.promise;
    }
    function start(lines,signal){
        if(!enabled||signal?.aborted||!root.Capacitor?.isNativePlatform?.()||
            root.navigator?.onLine===false||root.navigator?.connection?.saveData)return null;
        const boxes=blocks(lines);
        if(!boxes.length)return null;
        const token=generation,points=[];
        const missing=boxes.filter(box=>!cache.has(box));
        for(const box of boxes)if(cache.has(box))points.push(...cache.get(box));
        const requests=cooldown>Date.now()?0:Math.min(quota,missing.length);
        (async()=>{
            for(let i=0;i<requests&&token===generation&&!signal?.aborted;i++){
                const values=await get(missing[Math.floor(i*missing.length/requests)],signal);
                if(!values){if(!signal?.aborted&&token===generation)cooldown=Date.now()+300000;break;}
                if(token===generation)points.push(...values);
            }
        })().catch(()=>{});
        return {budget:requests*max,snapshot:()=>enabled&&token===generation?points.slice(0,6000):[]};
    }
    const credits=root.document?.getElementById?.('shade-credits');
    if(credits){
        const add=(label,url)=>{
            const p=root.document.createElement('p');
            p.textContent=label;
            if(url&&url.startsWith('https://')){
                const link=root.document.createElement('a');
                link.href=url;link.target='_blank';link.rel='noopener noreferrer';
                link.style.color='inherit';link.textContent=' ↗ '+url;
                p.append(link);
            }
            credits.append(p);
        };
        add('USGS 3DEP · 6 m derivative. City of Cambridge 2024 tree canopy · PDDL 1.0. Optional City of Boston Parks and Recreation / UVM 2024 queries.',
            'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/'+root.ShadeIndex?.tag);
        for(const r of root.ShadeIndex?.regions||[])if(r.attribution)
            add([r.name,r.attribution,r.license].filter(Boolean).join(' · '),r.licenseUrl);
    }
    return {set,enabled:()=>enabled,start,parse,url,blocks};
});
