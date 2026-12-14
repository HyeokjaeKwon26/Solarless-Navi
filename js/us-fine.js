// A pack is verified by GradeTiles.load before sampling. Inflate only needed cells.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.UsFine=api;
})(globalThis,function(root){
    'use strict';
    function covered(index,pos){
        if(!pos)return false;
        const mask=index.presence?.[pos.key];
        if(!mask)return !index.presence;
        const col=Math.floor((pos.x-.5)*9/index.span),row=Math.floor((pos.y-.5)*9/index.span);
        const bit=row*9+col;
        const code='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(mask[Math.floor(bit/6)]);
        return code>=0&&!!(code&(1<<(bit%6)));
    }
    function pack(lon,lat,index=root.UsFineIndex){
        if(!index||!Number.isFinite(lon)||!Number.isFinite(lat))return null;
        const pos=root.GradeTiles?.position(lon,lat,index);
        const name=covered(index,pos)&&index.cells?.[pos.key]?.[0];
        return name&&index.entries?.[name]?name:null;
    }
    function reader(packs,index=root.UsFineIndex){
        const decoded=new Map(),side=(index?.span||0)+2;
        function readCell(key){
            const part=index.cells?.[key];
            if(!part)return null;
            const [name,start,size]=part;
            const bytes=packs[name];
            if(!bytes||bytes.byteLength!==index.entries?.[name]?.[0])return null;
            const cached=decoded.get(key);
            if(cached?.bytes===bytes){
                decoded.delete(key);
                decoded.set(key,cached);
                return cached.z;
            }
            if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(size)||size<1||
                start+size>bytes.byteLength)return null;
            decoded.delete(key);
            if(decoded.size>=2)decoded.delete(decoded.keys().next().value);
            let z=null;
            try{
                const body=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
                z=root.GradeTiles.decode(body.subarray(start,start+size),side);
            }catch{/* Fail closed and allow the next available terrain layer. */}
            decoded.set(key,{bytes,z});
            return z;
        }
        return (lon,lat)=>{
            if(!packs||!index||!Number.isFinite(lon)||!Number.isFinite(lat))return null;
            const p=root.GradeTiles?.position(lon,lat,index);
            if(!covered(index,p))return null;
            const z=readCell(p.key);
            if(!z)return null;
            const x=Math.floor(p.x),y=Math.floor(p.y),i=y*side+x;
            const a=z[i],b=z[i+1],c=z[i+side],d=z[i+side+1];
            if(Math.min(a,b,c,d)===-32768)return null;
            const dx=p.x-x,dy=p.y-y;
            return ((a+(b-a)*dx)*(1-dy)+(c+(d-c)*dx)*dy)/index.units;
        };
    }
    return {pack,reader};
});
