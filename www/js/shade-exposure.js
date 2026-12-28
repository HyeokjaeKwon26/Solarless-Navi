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
    function tileKeys(lines,index,reserved=0,plans=[]){
        const ids=new Set(),n=index.side;
        let budget=limit-reserved;
        // Spend at most the old cold-start budget. Each candidate has one vote,
        // distributed by its expected uncovered time rather than vertex density.
        if(plans?.length){
            const original=tileKeys(lines,index,reserved);
            budget=[...original].reduce((n,k)=>n+index.entries[k][0],0);
            const scores=new Map();
            for(const segments of plans){
                const local=new Map();
                let total=0;
                for(const s of segments||[]){
                    if(!s.p2||!s.p1||!(s.segmentDurationSec>0&&s.sunAltitude>0&&s.sunAltitude<=75)||
                        s.irradiance?.dni<120||s.occlusionRatio===1)continue;
                    const v=s.segmentDurationSec;
                    total+=v;
                    const p=locate(index,(s.p1[1]+s.p2[1])/2,(s.p1[0]+s.p2[0])/2);
                    if(!p)continue;
                    const k=key(p.id,p.x,p.y,n);
                    local.set(k,(local.get(k)||0)+v);
                }
                for(const [k,v] of local)scores.set(k,(scores.get(k)||0)+v/total);
            }
            if(scores.size){
                for(const [k] of [...scores].sort((a,b)=>b[1]-a[1])){
                    const size=index.entries[k]?.[0];
                    if(size>0&&size<=budget){ids.add(k);budget-=size;}
                    if(ids.size>=6)break;
                }
                return ids.size?ids:original;
            }
        }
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
    function preload(lines,signal,plans){
        const tiles={},index=root.ShadeIndex;
        if(!index||!root.GradeTiles?.load||!root.crypto?.subtle||signal?.aborted||
            !root.Capacitor?.isNativePlatform?.()||root.navigator?.connection?.saveData)return tiles;
        const city=root.CityCanopy?.start(lines,signal);
        // A non-enumerable property cannot be sent to the worker by tile spread.
        if(city)Object.defineProperty(tiles,'city',{value:city});
        const ids=tileKeys(lines,index,city?.budget||0,plans);
        (async()=>{
            for(const k of ids){
                if(signal?.aborted)break;
                const bytes=await root.GradeTiles.load(k,signal,false,{index,file:'/shade-'});
                if(bytes)tiles[k]=bytes;
            }
            // Warm only the low-sun sector. This optional fetch never blocks guidance.
            if(!signal?.aborted&&root.ShadeHorizon&&root.navigator?.connection?.effectiveType!=='2g'){
                for(const plan of plans||[]){
                    const low=plan?.find(s=>s.sunAltitude>0&&s.sunAltitude<12&&s.irradiance?.dni>=120&&
                        Number.isFinite(s.sunAzimuth)&&s.occlusionRatio!==1);
                    if(low){await root.ShadeHorizon.preload(tiles,ids,signal,low.sunAzimuth);break;}
                }
            }
        })().catch(()=>{});
        return tiles;
    }
    // Only the most recent immutable, verified snapshot is retained in each worker.
    // Scope the decoded planes and shared ray geometry to a single request.
    let shared;
    function scope(index,batch){
        if(!batch)return {decoded:new Map()};
        if(!shared||shared.index!==index||shared.batch!==batch)
            shared={index,batch,decoded:new Map(),rays:new Map()};
        return shared;
    }
    function reader(tiles,index=root.ShadeIndex,batch){
        const cache=scope(index,batch).decoded,n=index.side,size=n*n;
        // Nearby rays revisit the same cells many times. Avoid rebuilding a string
        // key and a height record per step. One tile pointer + 512 read-only cells,
        // local to this reader. Misses are never cached across arriving downloads.
        let lastId=-1,lastTx=-1,lastTy=-1,lastBytes=null;
        const recent=Array(512),positions=new Int32Array(512).fill(-1);
        return (id,x,y)=>{
            if(!(x>=0&&y>=0&&x<index.regions[id].w&&y<index.regions[id].h))return null;
            const tx=Math.floor(x/n),ty=Math.floor(y/n);
            if(id!==lastId||tx!==lastTx||ty!==lastTy){
                const k=key(id,x,y,n);
                if(!tiles[k])return null;
                if(!cache.has(k)){
                    let bytes;
                    try{bytes=root.fflate.unzlibSync(tiles[k]);}catch{}
                    const plane=Math.ceil(size/8);
                    cache.set(k,bytes?.length===size*2+plane||bytes?.length===size*2+2*plane?bytes:null);
                }
                lastId=id;lastTx=tx;lastTy=ty;lastBytes=cache.get(k);
                positions.fill(-1);
            }
            const b=lastBytes,i=(Math.floor(y)-ty*n)*n+Math.floor(x)-tx*n;
            if(!b||!b[i])return null;
            const slot=(i+Math.floor(y)*29)&511;
            if(positions[slot]===i)return recent[slot];
            const code=b[size+i];
            const cell={z:(b[i]-1)*2+(index.regions[id].z0??-10),measured:!!(b[size*2+(i>>3)]&(1<<(i&7))),
                tree:code>=4&&code<=100?code:0,roof:code>=132?code-128:0};
            if(code>=101&&code<=124)cell.uncertainHeight=code-97;
            if(b[size*2+Math.ceil(size/8)+(i>>3)]&(1<<(i&7)))cell.newCanopy=true;
            positions[slot]=i;recent[slot]=cell;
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
        // The eye offset moves the observer relative to the roof as well as
        // the street. An explicitly measured header overrides the preset.
        const headroom=roof-Math.max(-20,Math.min(20,Number(profile.eyeOffset)||0))/100;
        const top=pane==='front'?(profile.header||Math.atan2(headroom,front)/rad):Math.atan2(headroom,near?side:across)/rad;
        const angle=Math.atan2(up,pane==='front'?f:Math.abs(y))/rad;
        const visor=pane==='front'&&profile.visor>0&&angle>=profile.visor;
        // Retain residual exposure even above the nominal edge. Allow a 6° transition.
        // Near a pillar's edge the entire disc need not be covered.
        const align=Math.min(profile.left>0?Math.abs(h+profile.left):180,profile.right>0?Math.abs(h-profile.right):180);
        const blocked=Math.max(pillar ? .35*clamp((profile.width/2-align)/1.5) : 0,visor ? .55 : 0,.75*clamp((angle-top)/6));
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
            if(row)for(const t of row){
                const r2=((t.a-x)**2+(t.b-y)**2)/t.rr;
                if(r2<1)height=Math.max(height,t.h*(.65+.35*Math.sqrt(1-r2)));
            }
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
    function ray(read,index,lon,lat,heading,sun,eye,seat,month,lanes=0,city=null,extended=false){
        if(!(sun?.altitude>0&&sun.altitude<=75&&Number.isFinite(sun.azimuth)&&Number.isFinite(heading)&&Number.isFinite(eye)))return null;
        const p=locate(index,lon,lat);
        if(!p)return null;
        const origin=read(p.id,p.x,p.y);
        if(!origin?.measured)return null;
        const r=index.regions[p.id],step=index.step;
        const dx=Math.sin(rad*sun.azimuth),dy=Math.cos(rad*sun.azimuth),slope=Math.tan(rad*sun.altitude);
        const shift=seat==='left'?-.38:seat==='right' ? .38 : 0;
        const cos=Math.cos(rad*heading),sin=Math.sin(rad*heading);
        let leaf=foliage(lat,month);
        const steps=extended?Math.max(12,Math.min(50,Math.ceil(15/slope/step))):12;
        // Near-field samples interpolate the ray, never the occupancy data.
        // One coarse cell cannot count as two independent observations.
        const steep=sun.altitude>=43&&step>=4;
        function overhead(x,y){
            if(!steep)return false;
            let count=0,previous,independent=false,precise=0;
            for(let d=1;d<=Math.min(12,step*2);d+=d<6?1:2){
                const u=x+dx*d/step,v=y+dy*d/step,i=Math.floor(u),j=Math.floor(v);
                const c=read(p.id,i,j);
                if(!c?.measured){count=0;precise=0;continue;}
                const h=origin.z+eye+slope*d-c.z;
                const observed=city&&p.id===0?city(r.west+u/(r.dx||index.dx),r.south+v/(r.dy||index.dy)):0;
                const top=observed||c.tree;
                if(!(top>h+2.5&&h>=Math.max(3,.32*top))){count=0;precise=0;continue;}
                const id=j*r.w+i;
                independent=count>0&&(independent||previous!==id);
                previous=id;count++;precise=observed?precise+1:0;
                if(c.newCanopy)updated=true;
                if(observed)local=true;
                if(count>=2&&(independent||precise>=2))return true;
            }
            return false;
        }
        let updated=false,local=false,uncertain=false;
        function cast(lateral){
            const x=p.x+lateral*cos/step,y=p.y-lateral*sin/step;
            let roof=0,tree=0,hits=0,lastX=Math.floor(x),lastY=Math.floor(y);
            let first=0,end=0,runs=0;
            for(let i=1;i<=steps;i++){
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
                if(top>h+2.5&&h>=Math.max(3,.32*top)){
                    if(!tree||i-end>1)runs++;
                    if(!tree)first=i;
                    end=i;tree++;
                }
            }
            if(lateral===shift&&tree>=2&&root.CanopyLight)
                leaf=root.CanopyLight.weight(r.south+(y+dy*first)/(r.dy||index.dy),month,
                    tree,end-first+1,runs,r.west+(x+dx*first)/(r.dx||index.dx));
            return hits<8?null:roof>=2?'roof':tree>=2?'tree':overhead(x,y)?'near':'none';
        }
        const mid=cast(shift),left=cast(shift-1.8),right=cast(shift+1.8);
        if(!mid||!left||!right)return null;
        const kind=mid===left&&mid===right?mid:'none';
        const weight=k=>k==='roof' ? .55 : k==='tree' ? leaf : k==='near' ? leaf*.7 : 0;
        const result={kind:kind==='near'?'tree':kind,blocked:weight(kind)};
        if(kind==='near')result.near=true;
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
    // Sample along and across the road. Never claim a side lane is available.
    // The centre is mandatory. Missing neighbouring evidence earns no extra credit.
    function probe(read,index,lon,lat,heading,sun,eye,seat,month,lanes=0,city=null,options={}){
        const {accuracy=3.8,horizon,spread=true}=options;
        const a=heading*rad,scale=111195*Math.cos(lat*rad);
        const radius=Math.max(1,Math.min(3,accuracy||3));
        const width=Math.min(radius,lanes>=2?3:1.75);
        const long=sun.altitude>0&&sun.altitude<12;
        const cast=(x,y,n)=>{
            const sky=long&&n<2&&horizon?horizon(x,y,sun.azimuth):null;
            const skip=!city&&eye>=1&&Number.isFinite(sky?.ceiling)&&sun.altitude>sky.ceiling;
            const h=ray(read,index,x,y,heading,sun,eye,seat,month,n,city,long&&!skip);
            if(h&&sky)h.sky=sky;
            return h;
        };
        const mid=cast(lon,lat,lanes);
        if(!mid)return null;
        if(!spread||scale<1||!Number.isFinite(radius))return mid;
        // Five-point discrete position model, not a calibrated probability.
        // Keep the original unweighted estimate for comparing old validation files.
        const precise=Number.isFinite(accuracy)&&accuracy>0&&accuracy<=10;
        const center=precise?Math.max(.2,Math.min(.6,1/(1+accuracy/3))):.2;
        const side=(1-center)/4;
        let weight=center*mid.blocked,mass=mid.blocked>0?center:0,uncertain=!!mid.uncertain;
        let total=mid.blocked,agree=1,known=1,roof=mid.kind==='roof'?mid.blocked:0;
        for(const [east,north] of [[radius,0],[-radius,0],[0,radius],[0,-radius]]){
            // Clamp only the normal component. Avoid sampling a parallel street.
            const lateral=east*Math.cos(a)-north*Math.sin(a);
            const offset=Math.min(width,Math.max(-width,lateral))-lateral;
            const h=cast(lon+(east+offset*Math.cos(a))/scale,lat+(north-offset*Math.sin(a))/111195,0);
            if(!h)continue;
            known++;total+=h.blocked;
            weight+=side*h.blocked;
            if(h.blocked>0)mass+=side;
            uncertain||=!!h.uncertain;
            if(h.kind==='roof')roof+=h.blocked;
            if(h.kind===mid.kind)agree++;
        }
        const estimate=total/5;
        const boundary=agree<5||known<5||!precise||uncertain;
        // Keep a continuous estimate for validation. Route scoring needs consensus
        // and cannot exceed the centre lane minimum or suppress a glare alert.
        const credit=agree>=4&&known===5&&precise&&!uncertain?
            Math.min(mid.blocked,estimate,weight)*(boundary?1-accuracy/20:1):0;
        return {...mid,estimate,roofShare:roof/5,agree,known,boundary,uncertain,blocked:credit,
            shadeSupport:precise&&known===5&&!uncertain?clamp(mass):null,positionEstimate:weight};
    }
    // Validation-only local lookup. Reuse the selected session's verified buffers.
    // Never issue a network request from a GPS fix.
    function observer(){
        let snapshot=null,decoded=null,sky=null;
        return (lon,lat,heading,sun,eye,seat,month,accuracy)=>{
            const index=root.ShadeIndex;
            if(!index||!root.GradeTiles?.cached||!(sun.altitude>0&&sun.altitude<=75))return null;
            const p=locate(index,lon,lat);
            if(!p)return null;
            const k=key(p.id,p.x,p.y,index.side);
            if(!snapshot?.[k]){
                const bytes=root.GradeTiles.cached(index,k);
                if(!bytes)return null;
                snapshot={[k]:bytes};
                for(const dx of [-index.side,0,index.side])for(const dy of [-index.side,0,index.side]){
                    const id=key(p.id,p.x+dx,p.y+dy,index.side);
                    if(id===k||!index.entries[id])continue;
                    const nearby=root.GradeTiles.cached(index,id);
                    if(nearby)snapshot[id]=nearby;
                }
                decoded=reader(snapshot,index);sky=null;
            }
            if(root.ShadeHorizon?.cached?.(snapshot,sun.azimuth))sky=root.ShadeHorizon.reader(snapshot,index);
            return probe(decoded,index,lon,lat,heading,sun,eye,seat,month,0,null,{accuracy,horizon:sky});
        };
    }
    function summarize(segments,context){
        if(!context)return;
        const {profile,tiles}=context;
        const read=tiles&&root.ShadeIndex&&Object.keys(tiles).length?reader(tiles,root.ShadeIndex,context.batch):null;
        const memo=read&&scope(root.ShadeIndex,context.batch).rays;
        if(!read&&!profile?.on)return;
        const city=read?crowns(context.cityTrees):null;
        const horizon=read&&root.ShadeHorizon?.reader(tiles,root.ShadeIndex);
        let refined=0;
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
            let shadow=0,byLane,municipal=false,uncertain=false,edge=false,expected=0;
            if(read&&probes<4800&&!s.sceneOcclusion?.tunnel&&s.sceneOcclusion?.source!=='road-structure'){
                for(let i=0;i<count&&probes<4800;i++){
                    const t=(i+.5)/count,x=a[1]+t*(b[1]-a[1]),y=a[0]+t*(b[0]-a[0]);
                    const n=laneCount(context.approaches,x,y,s.heading);
                    // Reuse exact shared segments. Keep time-shifted rays separate.
                    const k=memo&&[x,y,s.heading,sun.azimuth,sun.altitude,seat,month,n,profile?.eye,context.accuracy].join('/');
                    let hit=memo?.get(k);
                    if(hit===undefined){
                        // Bound extra work independently of trip length and never
                        // spread all 4800 probes on a long intercity route.
                        hit=probe(read,root.ShadeIndex,x,y,s.heading,sun,profile?.on?profile.eye:1.5,seat,month,n,city,
                            {horizon,spread:refined++<480,accuracy:context.accuracy??3.8});
                        if(memo&&memo.size<2048)memo.set(k,hit);
                    }
                    probes++;
                    if(!hit)continue;
                    const seconds=dt/count;
                    expected+=(hit.estimate??hit.blocked)/count;
                    if(hit.boundary)edge=true;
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
            if(shadow||view||byLane||municipal||uncertain||edge)s.shadeTrial={pane:view?.pane||null,obstacle:shadow,cabin:cabinWeight,
                edge,expected,
                byLane,municipal,uncertain};
        }
        if(!(outdoor>0)||(!covered&&!seat&&!unknownSec))return;
        return {outdoor,covered,coverage:clamp(covered/outdoor),tree,roof,glass,glassOnly,
            laneSec,spread,updatedSec,citySec,unknownSec,
            seat,profile:seat?JSON.stringify(profile):'',weighted:Math.max(0,outdoor-tree-roof-glass)};
    }
    // Use a common evidence tier. Partial coverage cannot buy a detour.
    function evidence(routes){
        const estimates=routes.map(r=>r.analyzed?.shadeEstimate);
        if(!estimates.length||!estimates.every(e=>e&&Number.isFinite(e.outdoor)&&e.outdoor>0&&
            Number.isFinite(e.weighted)&&e.weighted>=0&&e.weighted<=e.outdoor&&
            e.profile===estimates[0].profile&&e.seat===estimates[0].seat))return 'missing';
        const coverage=estimates.map(e=>e.coverage);
        if(coverage.every(n=>Number.isFinite(n)&&n>=.70&&n<=1)&&Math.max(...coverage)-Math.min(...coverage)<=.15)return 'aerial';
        if(estimates[0].seat&&estimates.every(e=>Number.isFinite(e.glassOnly)&&e.glassOnly>=0&&e.glassOnly<=e.outdoor))return 'seat';
        return 'limited';
    }
    function comparable(routes,tier=evidence(routes)){
        if(tier!=='aerial'&&tier!=='seat')return null;
        return route=>{
            const e=route.analyzed.shadeEstimate;
            return tier==='aerial'?e.weighted:e.outdoor-e.glassOnly;
        };
    }
    // Compare each proposal with the baseline. A third route's missing tile
    // must not discard an otherwise well-covered pair. This is a conservative
    // allowance for lane variation and unclassified obstacles, not a CI.
    function comparison(base,route){
        const pair=[base,route],tier=evidence(pair),score=comparable(pair,tier);
        if(!score)return {status:tier};
        const savedSec=score(base)-score(route);
        let uncertaintySec=0;
        if(tier==='aerial')for(const r of pair){
            const {spread=0,unknownSec=0}=r.analyzed.shadeEstimate;
            if(![spread,unknownSec].every(v=>Number.isFinite(v)&&v>=0))return {status:'limited'};
            uncertaintySec+=spread+unknownSec;
        }
        const marginSec=savedSec-uncertaintySec;
        const status=marginSec>=30?'stable':savedSec>=30?'uncertain':'comparable';
        return {status,tier,savedSec,marginSec,uncertaintySec};
    }
    // Coarse edge screening is proposal-only. Final decisions still compare
    // complete routes with common evidence and the existing detour ceiling.
    function corridor(tiles,profile,date){
        if(!root.ShadeIndex||!tiles||!Object.keys(tiles).length)return null;
        const read=reader(tiles),memo=new Map(),month=date.getUTCMonth()+1;
        return (p,heading,sun)=>{
            const k=[p[0],p[1],heading,Math.round(sun.azimuth*10),Math.round(sun.altitude*10)].join('/');
            if(memo.has(k))return memo.get(k);
            if(memo.size>=1000)return 0;
            const hit=ray(read,root.ShadeIndex,p[0],p[1],heading,sun,profile?.on?profile.eye:1.5,profile?.on?profile.seat:null,month);
            const value=hit&&!hit.uncertain?hit.blocked:0;
            memo.set(k,value);return value;
        };
    }
    function paired(a,b){
        const estimates=[a,b].map(r=>r.analyzed?.shadeEstimate);
        if(!estimates.every(e=>e?.coverage>=.7&&e.profile===estimates[0].profile&&e.shifts?.length===2))return null;
        if(Math.abs(estimates[0].coverage-estimates[1].coverage)>.15)return null;
        const savings=[];
        for(let i=0;i<2;i++){
            const [x,y]=estimates.map(e=>e.shifts[i]);
            if(!x||!y||![x.weighted,y.weighted,x.coverage,y.coverage].every(Number.isFinite)||
               Math.min(x.coverage,y.coverage)<.70||Math.abs(x.coverage-y.coverage)>.15)return null;
            savings.push(x.weighted-y.weighted);
        }
        return {savings,stable:Math.min(...savings)>0,reversed:Math.max(...savings)<-10};
    }
    return {corridor,paired,locate,tileKeys,preload,reader,cabin,ray,probe,observer,summarize,comparable,comparison,approaches,laneCount,foliage,crowns};
});
