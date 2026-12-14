// Read only pinned, public grid cells. No location or trip data in the request body.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.GradeTiles=api;
})(globalThis,function(root){
    'use strict';
    const side=902,N=side*side,cache=new Map(),pending=new Map(),retry=new Map();
    function position(lon,lat){
        const u=(lon+72)*10800,v=(43-lat)*10800;
        if(!(u>=0&&u<10800&&v>=0&&v<10800))return null;
        const i=Math.floor(u/900),j=Math.floor(v/900);
        return {key:i+'-'+j,x:u-i*900+.5,y:v-j*900+.5};
    }
    function decode(bytes){
        const raw=root.fflate.unzlibSync(bytes);
        if(raw.length!==2*N)throw Error('Invalid terrain grid');
        const z=new Int16Array(N);
        for(let j=0;j<N;j++)z[j]=(j%side?z[j-1]:0)+raw[j]+(raw[j+N]<<8);
        return z;
    }
    function reader(tiles){
        const decoded=new Map();
        return (lon,lat)=>{
            const p=position(lon,lat);
            if(!p||!tiles?.[p.key])return null;
            if(!decoded.has(p.key)){
                try{decoded.set(p.key,decode(tiles[p.key]));}catch{decoded.set(p.key,null);}
            }
            const z=decoded.get(p.key);
            if(!z)return null;
            const i=Math.floor(p.x),j=Math.floor(p.y),k=j*side+i,dx=p.x-i,dy=p.y-j;
            const a=z[k],b=z[k+1],c=z[k+side],d=z[k+side+1];
            if(Math.min(a,b,c,d)<=-32768)return null;
            return ((a+(b-a)*dx)*(1-dy)+(c+(d-c)*dx)*dy)/4;
        };
    }
    async function verify(body,entry){
        if(body?.byteLength!==entry[0])return false;
        const digest=new Uint8Array(await root.crypto.subtle.digest('SHA-256',body));
        return Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')===entry[1];
    }
    async function load(cell,signal,roads=false){
        const index=roads?root.RoadTerrainIndex:root.GradeIndex,entry=index.entries[cell];
        const key=(roads?'road:':'dem:')+cell;
        if(!entry||signal?.aborted)return;
        if(cache.has(key))return cache.get(key);
        if(pending.has(key))return pending.get(key);
        if(retry.get(key)>Date.now())return;
        const id=(roads?'road1:':'3dep:')+entry[1],store=root.MapCache?.terrainStore?.();
        const job=(async()=>{
            const prev=await store?.get(id);
            if(await verify(prev,entry))return new Uint8Array(prev);
            if(signal?.aborted||root.navigator?.onLine===false)return;
            const ctrl=new AbortController(),stop=()=>ctrl.abort(),timeout=setTimeout(stop,5500);
            signal?.addEventListener('abort',stop,{once:true});
            try{
                const url='https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+(roads?'/road-':'/dem-')+cell+'.bin';
                const res=await root.fetch(url,{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer'});
                if(!res.ok||Number(res.headers?.get('content-length'))>entry[0])throw Error('DEM response');
                const body=await res.arrayBuffer();
                if(!await verify(body,entry))throw Error('DEM checksum');
                try{await store?.put(id,body);}catch{/* cache is optional */}
                return new Uint8Array(body);
            }finally{clearTimeout(timeout);signal?.removeEventListener('abort',stop);}
        })().then(bytes=>{
            if(bytes){cache.set(key,bytes);if(cache.size>10)cache.delete(cache.keys().next().value);}
            return bytes;
        }).catch(()=>{if(!signal?.aborted)retry.set(key,Date.now()+300000);}).finally(()=>pending.delete(key));
        pending.set(key,job);
        return job;
    }
    // Begin alongside the scene fetch. A slow terrain server must never hold up a route.
    function preload(lines,signal,roads=null){
        const tiles={};
        if(!root.GradeIndex||!root.crypto?.subtle||!root.Capacitor?.isNativePlatform?.()||
            root.navigator?.connection?.saveData||signal?.aborted)return tiles;
        const keys=new Set();
        for(const line of lines)for(const [x,y] of line){
            const p=position(x,y);
            if(p&&keys.size<4)keys.add(p.key);
        }
        // Two concurrent requests shared by both layers. Alternate route starts so
        // an earlier candidate cannot take the entire road budget for itself.
        const extra=new Set(),index=root.RoadTerrainIndex;
        if(roads&&index){
            let budget=1800000;
            const n=lines.reduce((max,l)=>Math.max(max,l.length),0);
            for(let i=0;i<n&&extra.size<6;i++)for(const line of lines){
                if(i>=line.length||extra.size>=6)continue;
                const [lon,lat]=line[i],key=Math.floor((lon+72)*40+1e-10)+'-'+Math.floor((43-lat)*40+1e-10);
                const size=index.entries[key]?.[0];
                if(!extra.has(key)&&size>0&&size<=budget){extra.add(key);budget-=size;}
            }
        }
        const list=[...keys].map(k=>[k,false]);
        list.splice(1,0,...[...extra].slice(0,1).map(k=>[k,true]));
        for(const k of [...extra].slice(1))list.push([k,true]);
        async function next(){
            while(list.length&&!signal?.aborted){
                const [key,isRoad]=list.shift(),bytes=await load(key,signal,isRoad);
                if(bytes)(isRoad?roads:tiles)[key]=bytes;
            }
        }
        for(let i=0;i<2;i++)next().catch(()=>{});
        return tiles;
    }
    return {position,reader,verify,preload};
});
