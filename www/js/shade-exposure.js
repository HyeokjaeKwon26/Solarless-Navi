/* Historical obstacle and driver-seat sensitivity. This layer cannot clear a glare
 * alert, report confirmed shade, or mutate navigation geometry or route times. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.ShadeExposure=api;
})(globalThis,function(root){
    'use strict';
    const rad=Math.PI/180, limit=1200000;
    const clamp=x=>Math.max(0,Math.min(1,x));
    function locate(index,lon,lat){
        if(!index||!Number.isFinite(lon)||!Number.isFinite(lat))return null;
        for(const [id,r] of index.regions.entries()){
            const x=(lon-r.west)*index.dx,y=(lat-r.south)*index.dy;
            if(x>=0&&x<r.w&&y>=0&&y<r.h)return {id,x,y};
        }
        return null;
    }
    const key=(id,x,y,n)=>id+'-'+Math.floor(x/n)+'-'+Math.floor(y/n);
    function tileKeys(lines,index){
        const ids=new Set(),n=index.side;
        let budget=limit;
        // Share a single budget across all routes, round robin from the start.
        for(let i=0;i<Math.max(0,...lines.map(l=>l.length))&&ids.size<6;i++)for(const line of lines){
            if(!line[i]||ids.size>=6)continue;
            const p=locate(index,...line[i]);
            if(!p)continue;
            const k=key(p.id,p.x,p.y,n),size=index.entries[k]?.[0];
            if(!ids.has(k)&&size>0&&size<=budget){ids.add(k);budget-=size;}
        }
        return ids;
    }
    function preload(lines,signal){
        const tiles={},index=root.ShadeIndex;
        if(!index||!root.GradeTiles?.load||!root.crypto?.subtle||signal?.aborted||
            !root.Capacitor?.isNativePlatform?.()||root.navigator?.connection?.saveData)return tiles;
        const ids=tileKeys(lines,index);
        (async()=>{
            for(const k of ids){
                if(signal?.aborted)break;
                const bytes=await root.GradeTiles.load(k,signal,false,{index,file:'/shade-'});
                if(bytes)tiles[k]=bytes;
            }
        })().catch(()=>{});
        return tiles;
    }
    function reader(tiles,index=root.ShadeIndex){
        const cache=new Map(),n=index.side,size=n*n;
        return (id,x,y)=>{
            if(!(x>=0&&y>=0&&x<index.regions[id].w&&y<index.regions[id].h))return null;
            const k=key(id,x,y,n);
            if(!tiles[k])return null;
            if(!cache.has(k)){
                let bytes;
                try{bytes=root.fflate.unzlibSync(tiles[k]);}catch{}
                cache.set(k,bytes?.length===size*2+Math.ceil(size/8)?bytes:null);
            }
            const b=cache.get(k),i=Math.floor(y)%n*n+Math.floor(x)%n;
            if(!b||!b[i])return null;
            const code=b[size+i];
            return {z:(b[i]-1)*2-10,measured:!!(b[size*2+(i>>3)]&(1<<(i&7))),
                tree:code>=4&&code<128?code:0,roof:code>=132?code-128:0};
        };
    }
    // Project the ray into a pitched cabin. Side panes have different distances
    // from the observer. Dimensions are presets, never measured bodywork.
    function cabin(profile,heading,sun,pitch=0){
        if(!profile?.on||!['left','right'].includes(profile.seat)||
           ![heading,sun?.altitude,sun?.azimuth,pitch].every(Number.isFinite)||
           sun.altitude<=0||sun.altitude>=90||Math.abs(pitch)>15)return null;
        const az=(sun.azimuth-heading)*rad,el=sun.altitude*rad,a=pitch*rad;
        const x=Math.cos(el)*Math.cos(az),y=Math.cos(el)*Math.sin(az),z=Math.sin(el);
        const f=x*Math.cos(a)+z*Math.sin(a),up=z*Math.cos(a)-x*Math.sin(a);
        const near=(y<0)===(profile.seat==='left');
        const [front,side,across,roof]=profile.vehicle==='truck'?[.92,.42,1.6,.42]:
            profile.vehicle==='suv'?[.82,.38,1.36,.34]:[.76,.34,1.26,.28];
        const sideD=(near?side:across)/Math.max(1e-8,Math.abs(y));
        const pane=f>0&&front/f<=sideD?'front':f<0&&1.5/-f<sideD?'rear':y<0?'left':'right';
        // Rear glass and head restraints vary too much for these presets.
        if(pane==='rear'||up<=0)return {pane,blocked:0};
        const h=Math.atan2(y,f)/rad;
        const pillar=f>0&&((profile.left>0&&Math.abs(h+profile.left)<profile.width/2)||
            (profile.right>0&&Math.abs(h-profile.right)<profile.width/2));
        const top=pane==='front'?(profile.header||Math.atan2(roof,front)/rad):Math.atan2(roof,near?side:across)/rad;
        const angle=Math.atan2(up,pane==='front'?f:Math.abs(y))/rad;
        const visor=pane==='front'&&profile.visor>0&&angle>=profile.visor;
        // Retain residual exposure even above the nominal edge. Allow a 6° transition.
        const blocked=Math.max(pillar ? .35 : 0,visor ? .55 : 0,.75*clamp((angle-top)/6));
        return {pane,blocked,angle,top};
    }
    function ray(read,index,lon,lat,heading,sun,eye,seat,month){
        if(!(sun?.altitude>0&&sun.altitude<=75&&Number.isFinite(sun.azimuth)&&Number.isFinite(heading)))return null;
        const p=locate(index,lon,lat);
        if(!p)return null;
        const origin=read(p.id,p.x,p.y);
        if(!origin?.measured)return null;
        const dx=Math.sin(rad*sun.azimuth),dy=Math.cos(rad*sun.azimuth),slope=Math.tan(rad*sun.altitude);
        const shift=seat==='left'?-.38:seat==='right' ? .38 : 0;
        let roofVotes=0,treeVotes=0,covered=0;
        for(const lateral of [shift,shift-1.8,shift+1.8]){
            const x=p.x+lateral*Math.cos(rad*heading)/index.step;
            const y=p.y-lateral*Math.sin(rad*heading)/index.step;
            let roof=0,tree=0,hits=0,lastX=Math.floor(x),lastY=Math.floor(y);
            for(let i=1;i<=12;i++){
                const col=Math.floor(x+dx*i),row=Math.floor(y+dy*i);
                if(col===lastX&&row===lastY)continue;
                lastX=col;lastY=row;
                const cell=read(p.id,col,row);
                if(!cell)continue;
                hits++;
                // Conservative clearance for quantised ground and changing road level.
                const h=origin.z+eye+slope*i*index.step-cell.z;
                if(h>0&&cell.roof>h+2.5)roof++;
                if(cell.tree>h+2.5&&h>=Math.max(3,.32*cell.tree))tree++;
            }
            if(hits>=8)covered++;
            if(roof>=2)roofVotes++;
            if(tree>=2)treeVotes++;
        }
        if(covered<3)return null;
        const leaf=month>=5&&month<=9,transition=month===4||month===10;
        const kind=roofVotes===3?'roof':treeVotes===3?'tree':'none';
        // Strategy weights for ranking, not measured glass/leaf transmission.
        const blocked=kind==='roof' ? .55 : kind==='tree' ? (leaf ? .42 : transition ? .22 : .08) : 0;
        return {kind,blocked};
    }
    function summarize(segments,context){
        if(!context)return;
        const {profile,tiles}=context;
        const read=tiles&&root.ShadeIndex&&Object.keys(tiles).length?reader(tiles):null;
        if(!read&&!profile?.on)return;
        let outdoor=0,covered=0,tree=0,roof=0,glass=0,glassOnly=0,probes=0;
        const seat=profile?.on&&['left','right'].includes(profile.seat)?profile.seat:null;
        for(const s of segments){
            const dt=s.segmentDurationSec;
            if(!(dt>0&&s.sunAltitude>0&&s.irradiance?.dni>=120)||s.occlusionRatio===1)continue;
            const sun={azimuth:s.sunAzimuth,altitude:s.sunAltitude};
            const view=cabin(profile,s.heading,sun,s.sceneOcclusion?.pitch??s.roadPitch??0);
            const cabinWeight=view?.blocked||0;
            glassOnly+=cabinWeight*dt;
            outdoor+=dt;
            const [a,b]=[s.p1,s.p2];
            const length=111195*Math.hypot(a[0]-b[0],(a[1]-b[1])*Math.cos(a[0]*rad));
            const count=read?Math.min(8,Math.max(1,Math.ceil(length/12))):1;
            const month=new Date(s.passTime).getUTCMonth()+1;
            let shadow=0;
            if(read&&probes<4800&&!s.sceneOcclusion?.tunnel&&s.sceneOcclusion?.source!=='road-structure'){
                for(let i=0;i<count;i++){
                    const t=(i+.5)/count;
                    const hit=ray(read,root.ShadeIndex,a[1]+t*(b[1]-a[1]),a[0]+t*(b[0]-a[0]),s.heading,
                        sun,profile?.on?profile.eye:1.5,seat,month);
                    probes++;
                    if(!hit)continue;
                    covered+=dt/count;
                    const w=hit.blocked/count;
                    if(hit.kind==='tree')tree+=dt*w;
                    if(hit.kind==='roof')roof+=dt*w;
                    shadow+=w;
                }
            }
            glass+=dt*(1-shadow)*cabinWeight;
            if(shadow||view)s.shadeTrial={pane:view?.pane||null,obstacle:shadow,cabin:cabinWeight};
        }
        if(!(outdoor>0)||(!covered&&!seat))return;
        return {outdoor,covered,coverage:clamp(covered/outdoor),tree,roof,glass,glassOnly,
            seat,profile:seat?JSON.stringify(profile):'',weighted:Math.max(0,outdoor-tree-roof-glass)};
    }
    // Use a common evidence tier. Partial coverage cannot buy a detour.
    function comparable(routes){
        const estimates=routes.map(r=>r.analyzed?.shadeEstimate);
        if(!estimates.length||!estimates.every(e=>e&&e.outdoor>0&&Number.isFinite(e.weighted)&&
            e.profile===estimates[0].profile))return null;
        const coverage=estimates.map(e=>e.coverage);
        const aerial=Math.min(...coverage)>=.70&&Math.max(...coverage)-Math.min(...coverage)<=.15;
        if(!aerial&&!estimates[0].seat)return null;
        return route=>{
            const e=route.analyzed.shadeEstimate;
            return aerial?e.weighted:e.outdoor-e.glassOnly;
        };
    }
    return {locate,tileKeys,preload,reader,cabin,ray,summarize,comparable};
});
