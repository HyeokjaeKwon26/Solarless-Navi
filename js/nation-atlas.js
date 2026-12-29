// Directional OSM border crossings for choosing optional road downloads.
// Cells can contain disconnected streets. No cell transition certifies a turn,
// access permission, distance, ETA or even internal connectivity.
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./nation-bounds'));
    else root.NationAtlas=factory(root.NationBounds);
})(typeof self!=='undefined'?self:globalThis,function(rings){
    'use strict';
    const boxes={kr:[124,32,132,39],ak:[-192,51,-129,72],hi:[-178,18,-154,29],us:[-126,24,-66,50]};
    const DX=[1,1,0,-1,-1,-1,0,1],DY=[0,1,1,1,0,-1,-1,-1],limit=2097152;
    const wrap=x=>x>160?x-360:x;
    const scaleLat=y=>Math.cos(y*Math.PI/180);
    function region(p){
        if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>180)return null;
        const x=wrap(p[0]),y=p[1];
        for(const k of Object.keys(boxes)){
            const [w,s,e,n]=boxes[k];
            if(x>=w&&x<e&&y>=s&&y<n)return k;
        }
        return null;
    }
    const polygons=new WeakMap();
    function unpack(row){
        if(polygons.has(row))return polygons.get(row);
        const s=row[4],coords=[];
        let p=0;
        function step(){
            let n=0,b,shift=0;
            do{
                if(p>=s.length||shift>25)throw Error('BOUNDS');
                b=s.charCodeAt(p++)-63;n|=(b&31)<<shift;shift+=5;
            }while(b&32);
            return (n>>1)^-(n&1);
        }
        let a=0,b=0;
        while(p<s.length)coords.push((a+=step())/10000,(b+=step())/10000);
        const out=new Float64Array(coords);
        polygons.set(row,out);return out;
    }
    // Conservative admission before any regional file request. The buffered
    // coastline is approximate and is never used for directions or road law.
    function admitted(k,[x,y]){
        for(const row of rings?.[k]||[]){
            if(x<row[0]||x>row[2]||y<row[1]||y>row[3])continue;
            const p=unpack(row);
            let hit=false;
            for(let i=2;i<p.length;i+=2)
                if((p[i+1]>y)!==(p[i-1]>y)&&x<(p[i-2]-p[i])*(y-p[i+1])/(p[i-1]-p[i+1])+p[i])hit=!hit;
            if(hit)return true;
        }
        return false;
    }
    function area(start,end){
        const k=region(start);
        if(!k||region(end)!==k)return null;
        if(111195*Math.hypot((wrap(start[0])-wrap(end[0]))*scaleLat((start[1]+end[1])/2),
            start[1]-end[1])<12000)return null;
        return admitted(k,start)&&admitted(k,end)?k:null;
    }
    function feeder(k,x,y){
        const [w,s]=boxes[k];
        return 'feeder-'+k+'-'+Math.floor((wrap(x)-w)/3)+'-'+Math.floor((y-s)/3);
    }
    function assets(index,line){
        if(!Array.isArray(line)||line.length<2||line.length>50000||index?.format!==1||
            !/^road-atlas-nation-v[1-9][0-9]*$/.test(index.tag))return [];
        const k=area(line[0],line.at(-1)),files=k&&index.regions?.[k]?.files;
        if(!files)return [];
        const get=name=>files[name]?.name===name+'.gz'?files[name]:null;
        const first=get(feeder(k,...line[0])),last=get(feeder(k,...line.at(-1)));
        if(!first||!last)return [];
        const chosen=[get('nation-'+k),first];
        // Prefer the next adjacent feeder on the approved line. The device's
        // first few cache windows rarely reach the far end of a long trip.
        for(let i=1;i<line.length;i++){
            const p=line[i];
            if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||
                Math.abs(p[0])>180||Math.abs(p[1])>90)return [];
            if(chosen.length===2){
                const key=feeder(k,p[0],p[1]),b=get(key);
                if(!b&&files[key])return [];
                if(b&&b!==first)chosen.push(b);
            }
        }
        return chosen.every(a=>a&&/^(nation|feeder)-(us|ak|hi|kr)(-\d+-\d+)?\.gz$/.test(a.name)&&
            /^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.bytes)&&a.bytes>0)&&
            chosen.reduce((n,a)=>n+a.bytes,0)<=limit?chosen:[];
    }
    // Never inflate into an unbounded buffer, even before parsing the header.
    async function decode(bytes,k,scale,guard){
        if(!bytes||!bytes.byteLength||bytes.byteLength>limit)throw Error('SIZE');
        const [w,s,e,n]=boxes[k];
        const max=24+8*(scale===10?(e-w)*(n-s)*100:90000);
        const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
        let total=0;
        const raw=new Uint8Array(max);
        try{
            for(;;){
                guard();
                const {value,done}=await reader.read();
                if(done)break;
                if(total+value.length>max)throw Error('LENGTH');
                raw.set(value,total);total+=value.length;
            }
        }finally{reader.cancel().catch(()=>{});}
        const v=new DataView(raw.buffer);
        const x=v.getInt32(8,true),y=v.getInt32(12,true),width=v.getInt32(16,true),height=v.getInt32(20,true);
        if(v.getUint32(0,true)!==0x3141524e||v.getInt32(4,true)!==scale||x<w*scale||y<s*scale||
            width<1||height<1||x+width>e*scale||y+height>n*scale||total!==24+8*width*height||
            (scale===10?total!==max:width>300||height>300||(x-w*100)%300||(y-s*100)%300))throw Error('FORMAT');
        return {x,y,width,height,n:width*height,scale,bytes:raw.subarray(24,total)};
    }
    function crossing(g,id,dir,a){
        if(a>191||!(a&63))throw Error('OFFSET');
        const x=g.x+id%g.width,y=g.y+Math.floor(id/g.width),bin=((a&63)-.5)/63;
        const lon=(x+(DX[dir]===0?bin:DX[dir]>0?1:0))/g.scale;
        return [lon< -180?lon+360:lon,(y+(DY[dir]===0?bin:DY[dir]>0?1:0))/g.scale];
    }
    // Flat, decreasing-key A* queue, one slot per cell. The heuristic only
    // lower-bounds grid steps. Class preferences are never converted to time.
    function walk(g,start,end,guard){
        const {width:w,height:h,n,bytes}=g;
        const at=p=>(Math.floor(p[1]*10)-g.y)*w+Math.floor(wrap(p[0])*10)-g.x;
        const source=at(start),goal=at(end),tx=goal%w,ty=Math.floor(goal/w);
        if(source===goal||Math.min(source,goal)<0||Math.max(source,goal)>=n)return null;
        const prev=new Int8Array(n).fill(-1),cost=new Int32Array(n).fill(2147483647);
        const pos=new Int32Array(n).fill(-1),heap=new Int32Array(n),score=new Int32Array(n);
        let len=0,expanded=0;
        function place(i,k){pos[k]=i;heap[i]=k;}
        function add(k,value,d){
            cost[k]=value;prev[k]=d;
            const dx=Math.abs(k%w-tx),dy=Math.abs(Math.floor(k/w)-ty);
            score[k]=value+10*Math.max(dx,dy)+4*Math.min(dx,dy);
            let i=pos[k]===-1?len++:pos[k];
            while(i>0){
                const parent=(i-1)>>1,next=heap[parent];
                if(score[next]<=score[k])break;
                place(i,next);i=parent;
            }
            place(i,k);
        }
        add(source,0,-1);
        while(len){
            if((expanded++&511)===0)guard();
            const k=heap[0],last=heap[--len];pos[k]=-2;
            if(k===goal)break;
            if(len){
                let i=0;
                while(2*i+1<len){
                    let j=2*i+1;
                    if(j+1<len&&score[heap[j+1]]<score[heap[j]])j++;
                    if(score[last]<=score[heap[j]])break;
                    place(i,heap[j]);i=j;
                }
                place(i,last);
            }
            for(let d=0;d<8;d++){
                const a=bytes[d*n+k];
                if(!a)continue;
                const x=k%w+DX[d],y=Math.floor(k/w)+DY[d],next=x+w*y;
                if(x<0||x>=w||y<0||y>=h||!(a&63)||a>191)throw Error('EDGE');
                const v=cost[k]+(d%2?14:10)+(2-(a>>6))*3;
                if(pos[next]!==-2&&v<cost[next])add(next,v,d);
            }
        }
        if(prev[goal]===-1)return null;
        const cells=[],points=[];
        for(let k=goal;;){
            cells.push([g.x+k%w,g.y+Math.floor(k/w)]);
            if(k===source)break;
            if(cells.length>4000||prev[k]<0)return null;
            const d=prev[k];
            k-=DY[d]*w+DX[d];
            points.push(crossing(g,k,d,bytes[d*n+k]));
        }
        return {advisory:true,cells:cells.reverse(),points:points.reverse()};
    }
    const clock=opts=>()=>{if(opts.signal?.aborted||Date.now()>(opts.deadline??Infinity))throw Error('BUDGET');};
    async function plan(start,end,bytes,opts={}){
        const k=area(start,end);
        if(!k)return null;
        const guard=clock(opts);
        try{return walk(await decode(bytes,k,10,guard),start,end,guard);}
        catch{return null;}
    }
    // Keep only real feeder crossings close to the approved trip. Do not turn
    // the coarse path into a polyline or invent a road between nearby cells.
    async function nearby(k,blocks,line,opts){
        const guard=clock(opts),grids=new Map();
        for(const [name,b] of Object.entries(blocks)){
            if(!name.startsWith('feeder-'+k+'-'))continue;
            const g=await decode(b,k,100,guard);
            if(feeder(k,(g.x+.5)/100,(g.y+.5)/100)+'.gz'!==name)throw Error('WRONG_TILE');
            grids.set(name,g);
        }
        const found=new Set(),out=[[],[],[]];
        let walked=0;
        function visit(x,y){
            const scale=scaleLat(y);
            const r=Math.min(4,Math.ceil(.8/scale));
            const col=Math.floor(x*100),row=Math.floor(y*100);
            for(let j=row-1;j<=row+1;j++)for(let i=col-r;i<=col+r;i++){
                const g=grids.get(feeder(k,(i+.5)/100,(j+.5)/100)+'.gz');
                if(!g||i<g.x||i>=g.x+g.width||j<g.y||j>=g.y+g.height)continue;
                const id=(j-g.y)*g.width+i-g.x;
                for(let d=0;d<8;d++){
                    const a=g.bytes[d*g.n+id];
                    if(!a)continue;
                    const p=crossing(g,id,d,a);
                    const distance=111195*Math.hypot((wrap(p[0])-x)*scale,p[1]-y);
                    if(distance>850||distance<290)continue;
                    const key=Math.round(wrap(p[0])*5000)*1000000+Math.round(p[1]*5000);
                    if(!found.has(key)){found.add(key);out[a>>6].push(p);}
                }
            }
        }
        for(let i=1;i<line.length&&walked<130000&&found.size<1300;i++){
            guard();
            const [a,b]=line[i-1],[c,d]=line[i],x=wrap(a),dx=wrap(c)-x;
            const size=111195*Math.hypot(dx*scaleLat(b),d-b);
            if(!Number.isFinite(size)||size>11000)break;
            const parts=Math.max(1,Math.ceil(size/320));
            for(let t=0;t<parts;t++)visit(x+dx*t/parts,b+(d-b)*t/parts);
            walked+=size;
        }
        return out[2].concat(out[1],out[0]);
    }
    async function advise(start,end,blocks,line,opts={}){
        try{
            const k=area(start,end);
            if(!k||!Array.isArray(line)||line.length>4096)return null;
            const hint=await plan(start,end,blocks['nation-'+k+'.gz'],opts);
            if(!hint)return null;
            const points=await nearby(k,blocks,line,opts);
            return {advisory:true,cells:hint.cells,points:points.concat(hint.points).slice(0,5000),feeders:points.length};
        }catch{return null;}
    }
    return {region,area,assets,plan,advise};
});
