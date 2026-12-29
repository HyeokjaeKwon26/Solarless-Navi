// MA geometric portal atlas. A hint for prefetching legal road data only.
// Interior shapes, turn restrictions and access details are deliberately absent.
// Never turn the returned points into a route line, directions or a driving ETA.
(function(root, factory) {
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-atlas-index'));
    else root.RoadAtlas=factory(root.RoadAtlasIndex);
})(globalThis,function(index){
    'use strict';
    const MiB=1048576, signature=0x31544152; // RAT1, little endian
    const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&
        p[0]>=-74&&p[0]<=-69.8&&p[1]>=41&&p[1]<=43;
    const key=(x,y)=>Math.floor(y*111195/5000)*100000+Math.floor(x*82000/5000);
    const packageFor=id=>Number.isSafeInteger(id)?index?.parts?.[index?.cells?.[id]]||null:null;
    function cellFor(point) {
        if(!valid(point))return null;
        const k=key(...point);
        return packageFor(k)?k:null;
    }
    function supports(start,end) {
        return index?.format===1&&cellFor(start)!==null&&cellFor(end)!==null&&
            Math.hypot((end[0]-start[0])*82000,(end[1]-start[1])*111195)>=12000;
    }
    function check(ok){if(!ok)throw Error('ATLAS_INVALID');}
    async function read(asset,load,guard,kind) {
        guard();
        check(asset?.bytes>0&&asset.bytes<=2*MiB);
        const input=await load(asset);
        guard();
        const data=input instanceof Uint8Array?input:new Uint8Array(input);
        check(data.length===asset.bytes&&data.length>=20);
        const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
        check(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')===asset.sha256);
        const size=new DataView(data.buffer,data.byteOffset+data.length-4,4).getUint32(0,true);
        check(size>=32&&size%8===0&&size<=(kind===1?10:1)*MiB);
        const blob=new Uint8Array(size);
        const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
        let count=0;
        try{
            for(;;){
                guard();
                const {done,value}=await stream.read();
                if(done)break;
                check(count+value.length<=size);
                blob.set(value,count);count+=value.length;
            }
            check(count===size);
        }finally{if(count!==size)await stream.cancel().catch(()=>{});}
        guard();
        const head=new Uint32Array(blob.buffer,0,4);
        check(head[0]===signature&&head[1]===kind&&head[3]===0&&head[2]>0&&
            head[2]<=(kind===1?1:1024));
        const records=new Map();
        let offset=16;
        const view=(Type,n)=>{
            const items=new Type(blob.buffer,offset,n);
            offset+=items.byteLength;
            return items;
        };
        for(let i=0;i<head[2];i++){
            const [id,n,m,reserved]=view(Uint32Array,4);
            check(!records.has(id)&&reserved===0&&n>0&&n<=65535&&
                (kind===1?id===0:packageFor(id)===asset));
            const xy=view(Int32Array,2*n),ports=kind===2?view(Int32Array,n):null;
            const row=view(Uint32Array,n+1),to=view(Uint16Array,m);
            offset=(offset+7)&~7;
            const cost=view(Float64Array,m);
            check(!row[0]&&row[n]===m);
            for(let j=0;j<n;j++){
                const k=key(xy[2*j]*1e-7,xy[2*j+1]*1e-7);
                check(row[j]<=row[j+1]&&(kind===1?packageFor(k)!==null:k===id));
            }
            for(let j=0;j<m;j++)check(to[j]<n&&cost[j]>0&&Number.isFinite(cost[j]));
            records.set(id,{xy,ports,row,to,cost,n});
        }
        check(offset===blob.length);
        return records;
    }
    const point=(g,i)=>[g.xy[i*2]*1e-7,g.xy[i*2+1]*1e-7];
    function nearest(g,p,core){
        let best=400,idx=-1;
        for(let i=0;i<g.n;i++){
            const x=g.xy[i*2],y=g.xy[i*2+1],k=g.ports[i];
            check(k===-1||k>=0&&k<core.n&&core.xy[2*k]===x&&core.xy[2*k+1]===y);
            const d=Math.hypot((x*1e-7-p[0])*82000,(y*1e-7-p[1])*111195);
            if(d<best){best=d;idx=i;}
        }
        return idx;
    }
    // One heap slot per node. Local endpoints only seed/recover portals.
    function search(g,seed,guard){
        const dist=new Float64Array(g.n).fill(Infinity),prev=new Int32Array(g.n).fill(-1);
        const heap=new Uint16Array(g.n),pos=new Int32Array(g.n).fill(-1);
        let size=0,settled=0;
        function put(i,v){heap[i]=v;pos[v]=i;}
        function offer(v,cost,parent=-1){
            if(cost>=dist[v])return;
            dist[v]=cost;prev[v]=parent;
            let i=pos[v]===-1?size++:pos[v];
            while(i>0){
                const k=(i-1)>>1;
                if(dist[heap[k]]<=cost)break;
                put(i,heap[k]);i=k;
            }
            put(i,v);
        }
        seed(offer);
        while(size){
            if(!(settled++&511))guard();
            const u=heap[0],last=heap[--size];
            if(size){
                let i=0;
                while(2*i+1<size){
                    let k=2*i+1;
                    if(k+1<size&&dist[heap[k+1]]<dist[heap[k]])k++;
                    if(dist[last]<=dist[heap[k]])break;
                    put(i,heap[k]);i=k;
                }
                put(i,last);
            }
            for(let j=g.row[u];j<g.row[u+1];j++)offer(g.to[j],dist[u]+g.cost[j],u);
        }
        return {dist,prev};
    }
    function corridor(core,origin,goal,start,end,guard){
        const s=nearest(origin,start,core),t=nearest(goal,end,core);
        if(s<0||t<0)return null;
        const a=search(origin,offer=>offer(s,0),guard);
        const b=search(core,offer=>{
            for(let i=0;i<origin.n;i++)if(origin.ports[i]>=0)offer(origin.ports[i],a.dist[i]);
        },guard);
        const c=search(goal,offer=>{
            for(let i=0;i<goal.n;i++)if(goal.ports[i]>=0)offer(i,b.dist[goal.ports[i]]);
        },guard);
        guard();
        if(!Number.isFinite(c.dist[t]))return null;
        let arrival=t;
        while(c.prev[arrival]>=0)arrival=c.prev[arrival];
        const points=[point(goal,t)];
        for(let k=goal.ports[arrival];k>=0;k=b.prev[k])points.push(point(core,k));
        points.push(point(origin,s));
        points.reverse();
        const cells=Array.from(new Set(points.map(cellFor)));
        return {advisory:true,cells,points,distanceM:c.dist[t]};
    }
    async function plan(start,end,load,options={}){
        if(!supports(start,end)||typeof load!=='function'||typeof DecompressionStream!=='function')return null;
        const guard=()=>check(!options.signal?.aborted&&Date.now()<(options.deadline??Infinity));
        try{
            const a=cellFor(start),b=cellFor(end);
            const ai=packageFor(a),bi=packageFor(b);
            if(index.index.bytes+ai.bytes+(ai===bi?0:bi.bytes)>2*MiB)return null;
            const core=(await read(index.index,load,guard,1)).get(0);
            const head=await read(ai,load,guard,2);
            const tail=ai===bi?head:await read(bi,load,guard,2);
            return corridor(core,head.get(a),tail.get(b),start,end,guard);
        }catch{return null;}
    }
    return {cellFor,packageFor,supports,plan};
});
