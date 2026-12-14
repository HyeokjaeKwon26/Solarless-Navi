// Advisory bare-earth heights only. A sample never crosses vertical datums.
// Canada and NZ use pinned DTM windows. Japan uses live GSI DEM tiles only.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.RegionalTerrain=api;
})(globalThis,function(root){
    'use strict';
    const N=2**22,MISSING=-32768,cache=new Map(),pending=new Map(),retry=new Map();
    const grids=new WeakMap(),snapshots=new WeakMap();
    function position(lon,lat){
        if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>85||Math.abs(lon)>180)return null;
        return {x:(lon+180)/360*N-.5,y:(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*N/2-.5};
    }
    function windowFor(key){
        const match=/^(ca1|nz1|jp10)-(\d{1,7})-(\d{1,7})$/.exec(key);
        if(!match)return null;
        const id=match[1],x=+match[2],y=+match[3],side=id==='jp10'?256:1024;
        if(x+side>N||y+side>N||side===256&&(x%256||y%256))return null;
        return {id,x,y,side,key};
    }
    function inJapan(lon,lat){
        // A coarse tile eligibility check, not a national boundary.
        return lon>=139&&lon<=146&&lat>=34&&lat<=45.6||
            lon>=132&&lon<139&&lat>=32.5&&lat<=37.6||
            lon>=129.4&&lon<132&&lat>=30&&lat<=34.2||
            lon>=127&&lon<=129.8&&lat>=26&&lat<=30;
    }
    function decode(bytes,w){
        if(!ArrayBuffer.isView(bytes)||bytes.BYTES_PER_ELEMENT!==1)return null;
        if(grids.has(bytes))return grids.get(bytes);
        let z=null;
        try{
            if(w.id==='jp10'){
                z=root.WorldTerrain.png(bytes,false,'gsi');
                for(let i=0;i<z.length;i++)z[i]=z[i]>=-100&&z[i]<=3800?z[i]*10:MISSING;
            }
            else{
                const n=w.side*w.side;
                const raw=root.fflate.unzlibSync(bytes,{out:new Uint8Array(n*2+1)});
                if(raw.length!==n*2)throw Error('DTM grid');
                z=new Int16Array(n);
                for(let i=0;i<n;i++)z[i]=(i%w.side?z[i-1]:0)+raw[i]+raw[i+n]*256;
            }
        }catch{z=null;}
        grids.set(bytes,z);
        return z;
    }
    function covers(w,p){
        return p.x>=w.x&&p.x<w.x+w.side-1&&p.y>=w.y&&p.y<w.y+w.side-1;
    }
    function interpolate(dx,dy,a,b,c,d){
        if(Math.min(a,b,c,d)===MISSING)return null;
        const h=((a+(b-a)*dx)*(1-dy)+(c+(d-c)*dx)*dy)/10;
        return Number.isFinite(h)?h:null;
    }
    function windowsFor(tiles){
        // preload appends keys. Worker snapshots stay immutable during a job.
        const keys=Object.keys(tiles),cached=snapshots.get(tiles);
        if(cached?.count===keys.length)return cached.windows;
        const windows=keys.sort().map(windowFor).filter(Boolean);
        snapshots.set(tiles,{count:keys.length,windows});
        return windows;
    }
    function height(p,tiles,windows,id){
        const x=Math.floor(p.x),y=Math.floor(p.y),dx=p.x-x,dy=p.y-y;
        for(const w of windows){
            if(w.id!==id||!covers(w,p)||!tiles[w.key])continue;
            const z=decode(tiles[w.key],w);
            if(!z)continue;
            const i=(y-w.y)*w.side+(x-w.x);
            const h=interpolate(dx,dy,z[i],z[i+1],z[i+w.side],z[i+w.side+1]);
            if(h!==null)return h;
        }
        if(id==='jp10'&&(x%256===255||y%256===255)){
            // Only bridge a GSI seam if all four cells have the same source.
            const pixel=(i,j)=>{
                const w=windows.find(w=>w.id===id&&i>=w.x&&i<w.x+256&&j>=w.y&&j<w.y+256);
                if(!w||!tiles[w.key])return MISSING;
                return decode(tiles[w.key],w)?.[(j-w.y)*256+i-w.x]??MISSING;
            };
            return interpolate(dx,dy,pixel(x,y),pixel(x+1,y),pixel(x,y+1),pixel(x+1,y+1));
        }
        return null;
    }
    function reader(tiles,id){
        const windows=tiles?windowsFor(tiles):[];
        if(!id)id=windows[0]?.id;
        return (lon,lat)=>{
            const p=position(lon,lat);
            return p?height(p,tiles,windows,id):null;
        };
    }
    function source(lon,lat,tiles){
        const p=position(lon,lat);
        if(!p||!tiles)return null;
        const windows=windowsFor(tiles);
        let checked;
        for(const {id} of windows){
            if(checked===id)continue;
            if(height(p,tiles,windows,id)!==null)return id;
            checked=id;
        }
        return null;
    }
    async function readBody(res,limit){
        if(!res.ok||Number(res.headers?.get('content-length'))>limit)throw Error('Terrain request');
        const stream=res.body?.getReader?.();
        if(!stream)return res.arrayBuffer();
        const out=new Uint8Array(limit);
        let size=0;
        try{
            for(;;){
                const {done,value}=await stream.read();
                if(done)return size===limit?out.buffer:out.buffer.slice(0,size);
                if(size+value.length>limit){await stream.cancel();throw Error('Terrain response length');}
                out.set(value,size);
                size+=value.length;
            }
        }finally{stream.releaseLock();}
    }
    async function get(key,signal){
        if(signal?.aborted)return;
        if(cache.has(key))return cache.get(key);
        if(pending.has(key))return pending.get(key);
        if(retry.get(key)>Date.now())return;
        const w=windowFor(key),jp=w.id==='jp10';
        const index=root.RegionalTerrainIndex,entry=index?.entries?.[key];
        if(jp?!root.WorldTerrain?.png:!entry||entry[0]>1800000||!root.GradeTiles?.verify)return;
        const job=(async()=>{
            const store=jp?null:root.MapCache?.terrainStore?.();
            const id=jp?null:'regional:'+entry[1];
            if(store){
                try{
                    const prev=await store.get(id);
                    if(prev&&await root.GradeTiles.verify(prev,entry))return new Uint8Array(prev);
                }catch{/* optional cache */}
            }
            if(signal?.aborted||root.navigator?.onLine===false)return;
            const controller=new AbortController(),stop=()=>controller.abort(),timer=setTimeout(stop,5000);
            signal?.addEventListener('abort',stop,{once:true});
            try{
                const url=jp?'https://cyberjapandata.gsi.go.jp/xyz/dem_png/14/'+w.x/256+'/'+w.y/256+'.png':
                    'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+'/'+key+'.z';
                const res=await root.fetch(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
                const limit=jp?270000:entry[0];
                const body=await readBody(res,limit);
                if(body.byteLength>limit||!jp&&!await root.GradeTiles.verify(body,entry))throw Error('DTM checksum');
                const bytes=new Uint8Array(body);
                if(jp)root.WorldTerrain.png(bytes,true,'gsi');
                try{await store?.put(id,body);}catch{/* optional cache */}
                return bytes;
            }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
        })().then(bytes=>{
            if(bytes&&!jp){
                cache.set(key,bytes);
                if(cache.size>4)cache.delete(cache.keys().next().value);
            }
            return bytes;
        }).catch(()=>{
            if(!signal?.aborted){
                retry.set(key,Date.now()+300000);
                if(retry.size>24)retry.delete(retry.keys().next().value);
            }
        }).finally(()=>pending.delete(key));
        pending.set(key,job);
        return job;
    }
    function preload(lines,signal){
        const out={};
        if(!root.Capacitor?.isNativePlatform?.()||!root.crypto?.subtle||signal?.aborted||
            root.navigator?.connection?.saveData)return out;
        const keys=new Set(),windows=Object.keys(root.RegionalTerrainIndex?.entries||{}).map(windowFor).filter(Boolean);
        let id;
        routes:for(const line of lines)for(const [lon,lat]of line){
            if(!(lon>125&&lat>=26&&lat<=46||lon>165&&lat<-34&&lat>-48||lon<-50&&lat>=41&&lat<=64))continue;
            const p=position(lon,lat);
            if(!p)continue;
            if((!id||id==='jp10')&&inJapan(lon,lat)){
                id='jp10';
                const x=Math.floor((p.x+.5)/256)*256,y=Math.floor((p.y+.5)/256)*256;
                keys.add(id+'-'+x+'-'+y);
            }else for(const w of windows){
                if((!id||id===w.id)&&covers(w,p)){id=w.id;keys.add(w.key);break;}
            }
            if(keys.size>=3)break routes;
        }
        const queue=[...keys];
        async function next(){
            while(queue.length&&!signal?.aborted){
                const key=queue.shift(),value=await get(key,signal);
                if(value&&!signal?.aborted)out[key]=value;
            }
        }
        for(let i=0;i<Math.min(2,keys.size);i++)next().catch(()=>{});
        return out;
    }
    return {reader,source,preload};
});
