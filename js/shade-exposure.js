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
    // Bucket by degree once per catalog. The same resolver runs in the worker.
    const spatial=new WeakMap();
    function regionsAt(index,lon,lat){
        if(index.regions.length<=8)return index.regions.keys();
        const code=(x,y)=>Math.floor(x)*512+Math.floor(y);
        let buckets=spatial.get(index);
        if(!buckets){
            buckets=new Map();
            index.regions.forEach((r,i)=>{
                for(let x=Math.floor(r.west);x<=r.west+r.w/(r.dx||index.dx);x++)
                    for(let y=Math.floor(r.south);y<=r.south+r.h/(r.dy||index.dy);y++){
                        const k=code(x,y);
                        if(!buckets.has(k))buckets.set(k,[]);
                        buckets.get(k).push(i);
                    }
            });
            spatial.set(index,buckets);
        }
        return buckets.get(code(lon,lat))||[];
    }
    function locate(index,lon,lat){
        if(!index||!Number.isFinite(lon)||!Number.isFinite(lat))return null;
        for(const id of regionsAt(index,lon,lat)){
            const r=index.regions[id];
            const x=(lon-r.west)*(r.dx||index.dx),y=(lat-r.south)*(r.dy||index.dy);
            if(x>=0&&x<r.w&&y>=0&&y<r.h&&(!index.entries||index.entries[key(id,x,y,index.side)]))return {id,x,y};
        }
        return null;
    }
    const key=(id,x,y,n)=>id+'-'+Math.floor(x/n)+'-'+Math.floor(y/n);
    function tileKeys(lines,index,reserved=0){
        const ids=new Set(),n=index.side;
        let budget=limit-reserved;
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
        const city=root.CityCanopy?.start(lines,signal);
        // A non-enumerable property cannot be sent to the worker by tile spread.
        if(city)Object.defineProperty(tiles,'city',{value:city});
        const ids=tileKeys(lines,index,city?.budget||0);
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
                const plane=Math.ceil(size/8);
                cache.set(k,bytes?.length===size*2+plane||bytes?.length===size*2+2*plane?bytes:null);
            }
            const b=cache.get(k),i=Math.floor(y)%n*n+Math.floor(x)%n;
            if(!b||!b[i])return null;
            const code=b[size+i];
            const cell={z:(b[i]-1)*2+(index.regions[id].z0??-10),measured:!!(b[size*2+(i>>3)]&(1<<(i&7))),
                tree:code>=4&&code<=100?code:0,roof:code>=132?code-128:0};
            if(code>=101&&code<=124)cell.uncertainHeight=code-97;
            if(b[size*2+Math.ceil(size/8)+(i>>3)]&(1<<(i&7)))cell.newCanopy=true;
            return cell;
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
    // Temperate deciduous proxy; unknown tropical species get a neutral weight.
    function foliage(lat,month){
        if(!Number.isInteger(month)||month<1||month>12)return .08;
        if(Math.abs(lat)<23.5)return .24;
        const m=lat<0?(month+5)%12+1:month;
        const late=Math.abs(lat)>52?1:0;
        return m>=5+late&&m<=9 ? .42 : m>=4+late&&m<=10 ? .22 : .08;
    }
    // Spatially index direct, opt-in city trees in metres. No point coordinates
    // are written to validation records. Empty responses never erase older trees.
    function crowns(points){
        if(!points?.length)return null;
        const bins=new Map(),sx=82300,sy=111195;
        for(const [x,y,h,r] of points){
            if(![x,y,h,r].every(Number.isFinite)||h<4||h>65||r<=0||r>20)continue;
            const a=x*sx,b=y*sy;
            for(let u=Math.floor((a-r)/12);u<=Math.floor((a+r)/12);u++)
                for(let v=Math.floor((b-r)/12);v<=Math.floor((b+r)/12);v++){
                    const k=u*1000000+v;
                    if(!bins.has(k))bins.set(k,[]);
                    bins.get(k).push({a,b,h,rr:r*r});
                }
        }
        return (lon,lat)=>{
            const x=lon*sx,y=lat*sy;
            const row=bins.get(Math.floor(x/12)*1000000+Math.floor(y/12));
            let height=0;
            if(row)for(const t of row)if((t.a-x)**2+(t.b-y)**2<t.rr)height=Math.max(height,t.h);
            return height;
        };
    }
    // Only an intersection with approach-lane metadata can supply a lane count.
    // Do not extrapolate it to the full road, or infer the vehicle's lane.
    function approaches(steps){
        const hints=[];
        for(const step of steps||[]){
            const m=step.maneuver,q=step.intersections?.[0],n=q?.lanes?.length;
            if(!(n>=2&&n<=6&&Number.isFinite(m?.bearing_before)&&m.type!=='depart'&&
                q.location?.length===2&&m.location?.length===2&&
                Math.abs(q.location[0]-m.location[0])<.0001&&Math.abs(q.location[1]-m.location[1])<.0001))continue;
            hints.push([q.location[0],q.location[1],m.bearing_before,n]);
            if(hints.length>=128)break;
        }
        return hints;
    }
    function laneCount(hints,lon,lat,heading){
        if(!hints?.length)return 0;
        const angle=heading*rad,ux=Math.sin(angle),uy=Math.cos(angle);
        let nearest=40,lanes=0;
        for(const [x,y,b,n] of hints){
            if(Math.abs(y-lat)>.00045||Math.cos((b-heading)*rad)<.94)continue;
            const e=(x-lon)*111195*Math.cos(lat*rad),d=(y-lat)*111195,t=e*ux+d*uy;
            if(t>=0&&t<nearest&&Math.abs(e*uy-d*ux)<6){nearest=t;lanes=n;}
        }
        return lanes;
    }
    function ray(read,index,lon,lat,heading,sun,eye,seat,month,lanes=0,city=null){
        if(!(sun?.altitude>0&&sun.altitude<=75&&Number.isFinite(sun.azimuth)&&Number.isFinite(heading)&&Number.isFinite(eye)))return null;
        const p=locate(index,lon,lat);
        if(!p)return null;
        const origin=read(p.id,p.x,p.y);
        if(!origin?.measured)return null;
        const r=index.regions[p.id],step=index.step;
        const dx=Math.sin(rad*sun.azimuth),dy=Math.cos(rad*sun.azimuth),slope=Math.tan(rad*sun.altitude);
        const shift=seat==='left'?-.38:seat==='right' ? .38 : 0;
        const cos=Math.cos(rad*heading),sin=Math.sin(rad*heading);
        const leaf=foliage(lat,month);
        let updated=false,local=false,uncertain=false;
        function cast(lateral){
            const x=p.x+lateral*cos/step,y=p.y-lateral*sin/step;
            let roof=0,tree=0,hits=0,lastX=Math.floor(x),lastY=Math.floor(y);
            for(let i=1;i<=12;i++){
                const cx=x+dx*i,cy=y+dy*i,col=Math.floor(cx),row=Math.floor(cy);
                if(col===lastX&&row===lastY)continue;
                lastX=col;lastY=row;
                const cell=read(p.id,col,row);
                if(!cell)continue;
                hits++;
                const h=origin.z+eye+slope*i*step-cell.z;
                if(h>0&&cell.roof>h+2.5)roof++;
                const crown=city&&p.id===0?city(r.west+cx/(r.dx||index.dx),r.south+cy/(r.dy||index.dy)):0;
                const top=crown||cell.tree;
                if(cell.newCanopy)updated=true;
                if(crown)local=true;
                if(cell.uncertainHeight>h+2.5)uncertain=true;
                if(top>h+2.5&&h>=Math.max(3,.32*top))tree++;
            }
            return hits<8?null:roof>=2?'roof':tree>=2?'tree':'none';
        }
        const mid=cast(shift),left=cast(shift-1.8),right=cast(shift+1.8);
        if(!mid||!left||!right)return null;
        const kind=mid===left&&mid===right?mid:'none';
        const weight=k=>k==='roof' ? .55 : k==='tree' ? leaf : 0;
        const result={kind,blocked:weight(kind)};
        if(Number.isInteger(lanes)&&lanes>=2&&lanes<=6){
            const byLane=[];
            for(let i=0;i<lanes;i++){
                const k=cast(shift+3.25*(i-(lanes-1)/2));
                if(!k){byLane.length=0;break;}
                byLane.push(weight(k));
            }
            if(byLane.length)result.byLane=byLane;
            // Credit only the common minimum. Never steer a user across lanes for shade.
            result.blocked=Math.min(result.blocked,...byLane);
        }
        return {...result,updated,local,uncertain};
    }
    function summarize(segments,context){
        if(!context)return;
        const {profile,tiles}=context;
        const read=tiles&&root.ShadeIndex&&Object.keys(tiles).length?reader(tiles):null;
        if(!read&&!profile?.on)return;
        const city=read?crowns(context.cityTrees):null;
        let outdoor=0,covered=0,tree=0,roof=0,glass=0,glassOnly=0,probes=0;
        let laneSec=0,spread=0,updatedSec=0,citySec=0,unknownSec=0;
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
            let shadow=0,byLane,municipal=false,uncertain=false;
            if(read&&probes<4800&&!s.sceneOcclusion?.tunnel&&s.sceneOcclusion?.source!=='road-structure'){
                for(let i=0;i<count&&probes<4800;i++){
                    const t=(i+.5)/count,x=a[1]+t*(b[1]-a[1]),y=a[0]+t*(b[0]-a[0]);
                    const n=laneCount(context.approaches,x,y,s.heading);
                    const hit=ray(read,root.ShadeIndex,x,y,s.heading,sun,profile?.on?profile.eye:1.5,seat,month,n,city);
                    probes++;
                    if(!hit)continue;
                    const seconds=dt/count;
                    if(!hit.uncertain||hit.blocked>0)covered+=seconds;
                    if(hit.byLane){
                        byLane=hit.byLane;
                        laneSec+=seconds;
                        spread+=seconds*(Math.max(...byLane)-Math.min(...byLane));
                    }
                    if(hit.local)citySec+=seconds;
                    if(hit.updated||hit.local){updatedSec+=seconds;municipal=true;}
                    if(hit.uncertain){unknownSec+=seconds;uncertain=true;}
                    const w=hit.blocked/count;
                    if(hit.kind==='tree')tree+=dt*w;
                    if(hit.kind==='roof')roof+=dt*w;
                    shadow+=w;
                }
            }
            glass+=dt*(1-shadow)*cabinWeight;
            if(shadow||view||byLane||municipal||uncertain)s.shadeTrial={pane:view?.pane||null,obstacle:shadow,cabin:cabinWeight,
                byLane,municipal,uncertain};
        }
        if(!(outdoor>0)||(!covered&&!seat&&!unknownSec))return;
        return {outdoor,covered,coverage:clamp(covered/outdoor),tree,roof,glass,glassOnly,
            laneSec,spread,updatedSec,citySec,unknownSec,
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
    return {locate,tileKeys,preload,reader,cabin,ray,summarize,comparable,approaches,laneCount,foliage,crowns};
});
