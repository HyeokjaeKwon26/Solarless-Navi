/* Mapzen Terrarium zoom 12. This is an advisory height layer, never an
 * authority on roads, lane access, buildings, or bridge deck elevations. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.WorldTerrain=api;
})(globalThis,function(root){
    'use strict';
    const N=4096,T=256,MAX=270000,cache=new Map(),pending=new Map(),retry=new Map();
    const crc=Uint32Array.from({length:256},(_,i)=>{
        for(let k=0;k<8;k++)i=(i>>>1)^((i&1)?0xedb88320:0);
        return i;
    });
    function position(lon,lat){
        if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>85.05112877||Math.abs(lon)>180)return null;
        const x=(lon+180)/360*N%N,y=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*N/2;
        return {x:x*T-.5,y:y*T-.5,key:Math.floor(x)+'-'+Math.floor(y)};
    }
    function png(buffer,headersOnly=false,scheme='terrarium'){
        const bytes=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer);
        const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
        if(bytes.length>MAX||bytes.length<57||dv.getUint32(0)!==0x89504e47||dv.getUint32(4)!==0x0d0a1a0a)throw Error('PNG');
        const idat=headersOnly?null:new Uint8Array(bytes.length);
        let c=0,length=0,done=false;
        for(let i=8;i+12<=bytes.length;){
            const n=dv.getUint32(i),type=dv.getUint32(i+4),end=i+n+8;
            if(end+4>bytes.length)throw Error('PNG length');
            let sum=-1;
            for(let j=i+4;j<end;j++)sum=(sum>>>8)^crc[(sum^bytes[j])&255];
            if((~sum>>>0)!==dv.getUint32(end))throw Error('PNG checksum');
            if(i===8){
                if(type!==0x49484452||n!==13||dv.getUint32(16)!==T||dv.getUint32(20)!==T||
                    bytes[24]!==8||![2,6].includes(bytes[25])||bytes[26]||bytes[27]||bytes[28])throw Error('PNG format');
                c=bytes[25]===2?3:4;
            }else if(type===0x49444154){
                if(idat)idat.set(bytes.subarray(i+8,end),length);
                length+=n;
            }else if(type===0x49454e44){
                done=n===0&&end+4===bytes.length;break;
            }else if(!(bytes[i+4]&32))throw Error('Unexpected PNG chunk');
            i=end+4;
        }
        if(!done||!length)throw Error('Incomplete PNG');
        if(headersOnly)return true;
        const stride=T*c+1,expected=T*stride;
        const raw=root.fflate.unzlibSync(idat.subarray(0,length),{out:new Uint8Array(expected+1)});
        if(raw.length!==expected)throw Error('Terrarium dimensions');
        const out=new Float32Array(T*T);
        for(let y=0;y<T;y++){
            const filter=raw[y*stride];
            if(filter>4)throw Error('Invalid PNG filter');
            for(let x=0;x<T*c;x++){
                const k=y*stride+x+1;
                const a=x>=c?raw[k-c]:0,b=y?raw[k-stride]:0,d=y&&x>=c?raw[k-stride-c]:0;
                const p=a+b-d,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-d);
                const pred=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:pa<=pb&&pa<=pc?a:pb<=pc?b:d;
                raw[k]+=pred;
                if(x%c===c-1){
                    const j=k-c+1;
                    // GSI DEM uses signed 24-bit centimetres, reserving 0x800000 for no data.
                    const z=scheme==='gsi'?((raw[j]<<24|raw[j+1]<<16|raw[j+2]<<8)>>8)/100:
                        raw[j]*256+raw[j+1]+raw[j+2]/256-32768;
                    out[y*T+Math.floor(x/c)]=z>=-500&&z<=9000&&(c===3||raw[k]===255)?z:NaN;
                }
            }
        }
        return out;
    }
    function reader(tiles){
        if(!tiles)return null;
        const grids=new Map();
        function pixel(x,y){
            x=(x+N*T)%(N*T);
            const key=Math.floor(x/T)+'-'+Math.floor(y/T);
            if(!tiles[key])return NaN;
            if(!grids.has(key)){
                try{grids.set(key,png(tiles[key]));}catch{grids.set(key,null);}
            }
            return grids.get(key)?.[(y%T)*T+(x%T)];
        }
        return function(lon,lat){
            const pos=position(lon,lat);
            if(!pos)return null;
            const x=Math.floor(pos.x),y=Math.floor(pos.y),u=pos.x-x,v=pos.y-y;
            const a=pixel(x,y),b=pixel(x+1,y),c=pixel(x,y+1),d=pixel(x+1,y+1);
            if(!(Math.min(a,b,c,d)>0))return null;
            const z=((1-u)*a+u*b)*(1-v)+((1-u)*c+u*d)*v;
            return Number.isFinite(z)&&z>0?z:null;
        };
    }
    async function get(key,signal){
        if(signal?.aborted)return;
        if(cache.has(key))return cache.get(key);
        if(pending.has(key))return pending.get(key);
        if(retry.get(key)>Date.now())return;
        const manifest=root.WorldTerrainIndex,entry=manifest?.entries?.[key];
        const id='terrarium12:'+(entry?.[1]||key);
        const valid=async body=>{
            if(!body||body.byteLength>MAX)return false;
            if(entry&&!await root.GradeTiles.verify(body,entry))return false;
            try{return png(body,true);}catch{return false;}
        };
        const job=(async()=>{
            const store=root.MapCache?.terrainStore?.(),stored=await store?.get(id);
            if(await valid(stored))return new Uint8Array(stored);
            if(signal?.aborted||root.navigator?.onLine===false)return;
            const ctrl=new AbortController(),stop=()=>ctrl.abort(),timer=setTimeout(stop,5000);
            signal?.addEventListener('abort',stop,{once:true});
            try{
                const url=entry?'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+manifest.tag+'/tile-'+key+'.png':
                    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/'+key.replace('-','/')+'.png';
                const res=await root.fetch(url,{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer'});
                if(!res.ok||Number(res.headers?.get('content-length'))>MAX)throw Error('Terrain request');
                const body=await res.arrayBuffer();
                if(!await valid(body))throw Error('Terrain unavailable');
                try{await store?.put(id,body);}catch{/* cache is optional */}
                return new Uint8Array(body);
            }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
        })().then(bytes=>{
            if(bytes){cache.set(key,bytes);if(cache.size>8)cache.delete(cache.keys().next().value);}
            return bytes;
        }).catch(()=>{
            if(!signal?.aborted){retry.set(key,Date.now()+300000);if(retry.size>48)retry.delete(retry.keys().next().value);}
        }).finally(()=>pending.delete(key));
        pending.set(key,job);return job;
    }
    function preload(lines,signal){
        const out={};
        if(!root.Capacitor?.isNativePlatform?.()||!root.crypto?.subtle||signal?.aborted||
            root.navigator?.connection?.saveData)return out;
        const keys=new Set(),edges=new Set();
        // A centre near the seam uses pixels in both files. Keep the same
        // six-request cap and give actual route tiles priority.
        for(const line of lines)for(const [x,y]of line){
            const pos=position(x,y);
            if(!pos||root.GradeIndex?.entries?.[root.GradeTiles?.position(x,y)?.key])continue;
            keys.add(pos.key);
            const i=Math.floor(pos.x),j=Math.floor(pos.y);
            if((i+1)%T===0||(j+1)%T===0){
                for(const u of [i,i+1])for(const v of [j,j+1]){
                    if(v>=0&&v<N*T)edges.add(Math.floor((u+N*T)%(N*T)/T)+'-'+Math.floor(v/T));
                }
            }
            if(keys.size>=6)break;
        }
        const queue=[...new Set([...keys,...edges])].slice(0,6);
        async function next(){
            while(queue.length&&!signal?.aborted){
                const k=queue.shift(),value=await get(k,signal);
                if(value)out[k]=value;
            }
        }
        for(let i=0;i<2;i++)next().catch(()=>{});
        return out;
    }
    // Sparse on-device validation during free drive, long trips, or a late
    // scene fetch. No continuous network polling or per-fix uploads.
    function observer(){
        const controller=new AbortController(),seen=new Set();
        let key=null,read=null,requested=-Infinity;
        function sample(lon,lat,at){
            if(controller.signal.aborted||!root.Capacitor?.isNativePlatform?.()||
                !root.crypto?.subtle||root.navigator?.connection?.saveData)return null;
            const p=position(lon,lat);
            if(!p)return null;
            if(key===p.key)return read?.(lon,lat)??null;
            if(at-requested<30000||(!seen.has(p.key)&&seen.size>=6))return null;
            requested=at;seen.add(p.key);
            get(p.key,controller.signal).then(bytes=>{
                if(!bytes||controller.signal.aborted)return;
                read=reader({[p.key]:bytes});
                key=p.key;
            }).catch(()=>{});
            return null;
        }
        return {sample,stop(){controller.abort();read=null;}};
    }
    return {position,png,reader,preload,observer};
});
