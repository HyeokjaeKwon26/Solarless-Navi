/* Adaptive solar probes operate on a private distance axis. Never replace navigation geometry. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.RoadLight=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
    'use strict';
    const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
    const RAD=Math.PI/180;
    let raster=null;
    function grid(lon,lat){
        const g=root.BrooklineGrid;
        if(!g)return null;
        const x=(lon-g.west)*g.dx,y=(lat-g.south)*g.dy;
        if(!(x>=0&&y>=0&&x<g.w&&y<g.h))return null;
        if(!raster){
            if(!root.fflate?.unzlibSync||!root.atob)return null;
            const bytes=root.fflate.unzlibSync(Uint8Array.from(root.atob(g.data),c=>c.charCodeAt(0)));
            const n=g.w*g.h;
            if(bytes.length!==4*n+Math.ceil(n/8))return null;
            raster={z:new Uint16Array(bytes.buffer,bytes.byteOffset,n),tree:bytes.subarray(2*n,3*n),
                roof:bytes.subarray(3*n,4*n),measured:bytes.subarray(4*n)};
        }
        const i=Math.floor(y)*g.w+Math.floor(x);
        if(!raster.z[i])return null;
        return {x,y,z:raster.z[i]/10-100,measured:!!(raster.measured[i>>3]&(1<<(i&7)))};
    }
    // Historical returns can contradict "clear". They cannot establish safe shade.
    function obstruction(p,sun,eye,month){
        if(!p?.measured||sun.altitude<=0||sun.altitude>35)return null;
        const g=root.BrooklineGrid,dx=Math.sin(sun.azimuth*RAD),dy=Math.cos(sun.azimuth*RAD);
        const slope=Math.tan(sun.altitude*RAD);
        let foliage=0,building=0;
        for(let i=2;i<=30;i++){
            const x=Math.floor(p.x+dx*i),y=Math.floor(p.y+dy*i);
            if(x<0||x>=g.w||y<0||y>=g.h)break;
            const j=y*g.w+x;
            if(!raster.z[j])continue;
            const height=p.z+eye+slope*i*g.step-(raster.z[j]/10-100)+1.5;
            if(raster.roof[j]&&raster.roof[j]>height)building++;
            if(raster.tree[j]&&raster.tree[j]>height)foliage++;
        }
        if(building>=2)return 'roof';
        if(foliage>=(month>=5&&month<=10?2:4))return 'canopy';
        return null;
    }
    function grade(a,m,b,span){
        if(!a?.measured||!b?.measured||!m?.measured||span<32)return 0;
        const rise=b.z-a.z;
        if(Math.abs(rise)>span*.15||Math.abs((a.z+b.z)/2-m.z)>.9)return 0;
        return clamp(Math.atan2(rise,span)/RAD,-7,7);
    }
    // Preserve every baseline warning. Pitch changes gaze, never the solar ray or irradiance.
    function glare(heading,sun,light,ratio,pitch){
        const baseline=root.SolarPhysics.drivingGlare(heading,sun,light,ratio);
        if(!(pitch>0&&sun.altitude>0&&sun.altitude<=35&&ratio!==1))return baseline;
        const adjusted=root.SolarPhysics.drivingGlare(heading,{...sun,altitude:Math.max(.1,sun.altitude-pitch)},light,ratio);
        return adjusted.glareRisk>baseline.glareRisk?{...adjusted,peripheralGlare:baseline.peripheralGlare||baseline.glareRisk<=.45}:baseline;
    }
    function axisAt(axis,x){
        let l=0,h=axis.length-1;
        while(h-l>1){const m=(l+h)>>1;if(axis[m]<=x)l=m;else h=m;}
        return l;
    }
    function sample(axis,values,m){
        const i=axisAt(axis,m),t=clamp((m-axis[i])/Math.max(1e-8,axis[i+1]-axis[i]),0,1);
        const a=values[i],b=values[i+1];
        return Array.isArray(a)?[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]:a+(b-a)*t;
    }
    function boundaries(length,probe,spacing=20,limit=1200){
        const nodes=[];
        let count=0;
        const at=m=>{count++;return {m,hit:probe(m)};};
        const coarse=[];
        for(let i=0;i<length;i+=spacing)coarse.push(at(i));
        coarse.push(at(length));
        function split(a,b){
            if(count>=limit||a.hit.shadeState===b.hit.shadeState||b.m-a.m<=2.5){
                nodes.push(a);return;
            }
            const mid=at((a.m+b.m)/2);split(a,mid);split(mid,b);
        }
        for(let i=1;i<coarse.length;i++)split(coarse[i-1],coarse[i]);
        nodes.push(coarse.at(-1));
        return nodes;
    }
    // A coarse grid describes surrounding terrain, not the height of a bridge deck.
    // Require support in every quadrant. Never extrapolate at the edge of coverage.
    function groundReader(scene){
        const g=scene.terrainGrid,rows=scene.terrainSamples;
        if(!g?.cells||!rows?.length||!root.SceneShadow?.projectPoint)return ()=>null;
        return (lon,lat)=>{
            const {x,y}=root.SceneShadow.projectPoint(lat,lon,scene.origin),size=g.cellSize||200;
            const i=Math.floor(x/size),j=Math.floor(y/size),radius=Math.ceil(150/size);
            const q=[null,null,null,null];
            for(let b=j-radius;b<=j+radius;b++)for(let a=i-radius;a<=i+radius;a++){
                for(const index of g.cells[a+':'+b]||[]){
                    const s=rows[index],dx=s.x-x,dy=s.y-y,d=dx*dx+dy*dy;
                    if(d>22500||!Number.isFinite(s.elevation))continue;
                    if(d<.01)return s.elevation;
                    const slot=(dx>=0?1:0)+(dy>=0?2:0);
                    if(!q[slot]||q[slot].d>d)q[slot]={z:s.elevation,d};
                }
            }
            if(q.some(v=>!v))return null;
            return q.reduce((s,p)=>s+p.z/p.d,0)/q.reduce((s,p)=>s+1/p.d,0);
        };
    }
    function profile(pos,m,length,excluded,fine,coarse){
        if(excluded.some(([a,b])=>m>=a&&m<=b))return {source:'structure',pitch:null,z:null};
        const xy=pos(m),p=grid(...xy);
        const lidar=(x,y)=>{const cell=grid(x,y);return cell?.measured?cell.z:null;};
        let best=null;
        for(const [source,read,half] of [['lidar4',lidar,20],['3dep10',fine,30],['scene100',coarse,100]]){
            if(!read||(source==='lidar4'&&!p?.measured))continue;
            const z=read(...xy);
            if(!Number.isFinite(z))continue;
            best??={source,z,pitch:null};
            if(m<half||length-m<half||excluded.some(([a,b])=>m+half>=a&&m-half<=b))continue;
            const a=pos(m-half),b=pos(m+half);
            // Avoid manufacturing a straight grade across a corner or a switchback.
            if(Math.hypot((b[0]-a[0])*Math.cos(xy[1]*RAD),b[1]-a[1])*111195<half*1.85)continue;
            const lo=read(...a),hi=read(...b);
            if(!Number.isFinite(lo)||!Number.isFinite(hi)||Math.abs(hi-lo)>half*.30||
                Math.abs((lo+hi)/2-z)>(half===100?3:1.2))continue;
            const pitch=clamp(Math.atan2(hi-lo,2*half)/RAD,-7,7);
            return {source,z,pitch};
        }
        return best;
    }
    function createSampler(input,scene,start,solar,sideBudget=600){
        if(!input||!scene?.origin||!root.SceneShadow?.getSegmentOcclusion||scene.precisionReady===false)return null;
        const {axis,raw,times,anchors}=input,length=axis.at(-1);
        if(!(length>=20&&length<=16000)||raw.length!==axis.length||times.length!==axis.length)return null;
        const pos=m=>sample(axis,raw,m);
        const middle=pos(length/2),sun=solar(start+times.at(-1)*500,middle[1],middle[0]);
        if(!(sun.altitude> -1&&sun.altitude<=35))return null;
        const eye=scene.driverEye||1.5,month=new Date(start).getUTCMonth()+1;
        const fine=input.elevationTiles&&root.GradeTiles?.reader(input.elevationTiles),coarse=groundReader(scene);
        let sideRays=0,gridPoints=0;
        const probe=m=>{
            const [lon,lat]=pos(m);
            const sun=solar(start+sample(axis,times,m)*1000,lat,lon);
            const index=axisAt(anchors,m);
            const hitAt=(lat,lng)=>root.SceneShadow.getSegmentOcclusion([lat,lng],[lat,lng],sun,scene,index);
            const base=hitAt(lat,lon);
            if(!base)throw Error('Missing solar probe');
            if(base.tunnel||sun.altitude<=0)return base;
            const p=grid(lon,lat);
            if(p?.measured)gridPoints++;
            const surface=profile(pos,m,length,input.excluded||[],fine,coarse);
            // Only high-resolution slopes can modify the score. Coarse slopes are diagnostic.
            const pitch=surface?.source==='scene100'?0:surface?.pitch||0;
            let evidence=base.occlusionRatio===0?obstruction(p,sun,eye,month):null;
            let laneConflict=false;
            if(sun.altitude<=20&&(base.occlusionRatio===1||(p?.measured&&base.occlusionRatio===0&&!evidence))){
                // Road-relative offsets supplement the sun-relative envelope in SceneShadow.
                const l=pos(m-4),r=pos(m+4),cos=Math.cos(lat*RAD);
                const angle=Math.atan2((r[0]-l[0])*cos,r[1]-l[1]);
                for(const d of [-1.8,1.8]){
                    const y=lat-d*Math.sin(angle)/111195,x=lon+d*Math.cos(angle)/(111195*cos);
                    if(base.occlusionRatio===0){
                        // Historical trees/roofs in either adjoining lane can make a clear
                        // centre line uncertain. They cannot prove shade or hide a hazard.
                        evidence=obstruction(grid(x,y),sun,eye,month);
                        if(evidence)break;
                        continue;
                    }
                    if(sideRays>=sideBudget){laneConflict=true;break;}
                    sideRays++;
                    const side=hitAt(y,x);
                    if(side?.occlusionRatio!==1||side.tunnel){laneConflict=true;break;}
                }
            }
            const hit={...base,pitch,surface,lidar:evidence,laneConflict};
            if(laneConflict||evidence)Object.assign(hit,{shadeScore:null,shadeState:'uncertain',occlusionRatio:null,
                source:laneConflict?'lane-boundary':'lidar-'+evidence});
            return hit;
        };
        return {probe,length,pos,stats:()=>({sideRays,gridPoints})};
    }
    function prepare(input,scene,start,solar){
        const sampler=createSampler(input,scene,start,solar);
        if(!sampler)return null;
        const {probe,length,pos}=sampler,{axis,times,anchors}=input;
        const nodes=boundaries(length,probe);
        const {sideRays,gridPoints}=sampler.stats();
        // Interior cell edges are half-way between successive probe locations.
        // Split on sharp turns too, without creating sub-0.5 m fragments.
        const cuts=[0,length];
        for(let i=1;i<nodes.length;i++)cuts.push((nodes[i-1].m+nodes[i].m)/2);
        const sorted=cuts.concat(anchors).sort((a,b)=>a-b);
        const distances=[0];
        for(const x of sorted)if(x-distances.at(-1)>=.75&&length-x>=.75)distances.push(x);
        distances.push(length);
        const coordinates=distances.map(pos),lookup=distances.map(x=>sample(axis,times,x));
        // A hairpin can fold a nonzero distance into a sub-0.5 m chord.
        // Both analyzers skip such chords, which would shift all later indexes.
        for(let i=1;i<coordinates.length;i++){
            const [x,y]=coordinates[i-1],[lon,lat]=coordinates[i];
            if(Math.hypot((lon-x)*Math.cos(y*RAD),lat-y)*111195<.51)return null;
        }
        let j=0;
        const hits=[];
        for(let i=1;i<distances.length;i++){
            const mid=(distances[i-1]+distances[i])/2;
            while(j+1<nodes.length&&mid>(nodes[j].m+nodes[j+1].m)/2)j++;
            hits.push(nodes[j].hit);
        }
        return {coordinates,lookup,hits,meta:{distances,probes:nodes.length,sideRays,gridPoints,
            canopy:nodes.filter(n=>n.hit.lidar==='canopy').length,roof:nodes.filter(n=>n.hit.lidar==='roof').length,
            conflicts:nodes.filter(n=>n.hit.laneConflict).length}};
    }
    function safePrepare(...args){
        try{return prepare(...args);}catch{return null;}
    }
    // Map the fine shadow transitions onto one unmodified OSRM edge. Keep a
    // five-metre safety margin near clear/unknown transitions for live guidance.
    function slices(distances,segments,start,end){
        if(end<=start||segments.length!==distances.length-1)return null;
        const out=[];
        let i=axisAt(distances,Math.max(0,start-5));
        for(;i<segments.length&&distances[i]<end+5;i++){
            const p=segments[i];
            out.push({from:distances[i]-start,to:distances[i+1]-start,ratio:p.occlusionRatio,
                source:p.shadeSource,pitch:p.sceneOcclusion?.pitch||0,surface:p.sceneOcclusion?.surface||null,at:+new Date(p.passTime)});
        }
        return {length:end-start,parts:out};
    }
    function current(s,fraction){
        const span=s?.lightSpan;
        if(!span)return s;
        const x=span.length*clamp(fraction||0,0,1);
        const p=span.parts.find(v=>x>=v.from&&x<v.to)||span.parts.at(-1);
        if(!p)return s;
        const edge=p.ratio===1&&p.source!=='tunnel'&&span.parts.some(v=>v.from<x+5&&v.to>x-5&&v.ratio!==1);
        const ratio=edge?null:p.ratio;
        return {...s,occlusionRatio:ratio,occlusionAt:p.at,roadPitch:p.pitch,surface:p.surface,shadeSource:edge?'boundary':p.source,
            confirmedShade:ratio===1,shadeBoundary:edge,shadeState:ratio===1?'confirmed-shade':ratio===0?'confirmed-clear':'uncertain',
            lightKey:p.from+'|'+ratio};
    }
    return {groundReader,profile,prepare:safePrepare,createSampler,boundaries,grade,grid,glare,obstruction,slices,current};
});
