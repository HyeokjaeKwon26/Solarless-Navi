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
    // Sensitivity bounds, not measured transmission. Only the Brookline
    // historical lidar grid contains canopy height. Keep sparse returns explicit.
    function canopyEnvelope(month,count,height,first){
        if(!(count>0&&height>0&&first>0&&month>=1&&month<=12))return null;
        const season=month>=5&&month<=9?'leaf':month===4||month===10?'transition':'bare';
        const [min,max]=season==='leaf'?[.2,.75]:season==='bare'?[.6,.95]:[.35,.9];
        const layers=Math.min(3,count);
        return {season,cells:count,heightM:height,firstM:first,
            low:Math.round(min**layers*1000)/1000,high:Math.round(max**layers*1000)/1000};
    }
    function obstruction(p,sun,eye,month,audit=null){
        if(!p?.measured||sun.altitude<=0||sun.altitude>35)return null;
        const g=root.BrooklineGrid,dx=Math.sin(sun.azimuth*RAD),dy=Math.cos(sun.azimuth*RAD);
        const slope=Math.tan(sun.altitude*RAD);
        let foliage=0,building=0,tallest=0,first=0;
        for(let i=2;i<=30;i++){
            const x=Math.floor(p.x+dx*i),y=Math.floor(p.y+dy*i);
            if(x<0||x>=g.w||y<0||y>=g.h)break;
            const j=y*g.w+x;
            if(!raster.z[j])continue;
            const height=p.z+eye+slope*i*g.step-(raster.z[j]/10-100)+1.5;
            if(raster.roof[j]&&raster.roof[j]>height)building++;
            if(raster.tree[j]&&raster.tree[j]>height){
                foliage++;
                if(audit&&(raster.measured[j>>3]&(1<<(j&7)))){
                    first||=i*g.step;tallest=Math.max(tallest,raster.tree[j]);
                    audit.cells=(audit.cells||0)+1;
                }
            }
        }
        if(audit&&tallest&&!building)audit.canopy=canopyEnvelope(month,audit.cells,tallest,first);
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
    function glare(heading,sun,light,ratio,pitch,trial=false){
        const baseline=root.SolarPhysics.drivingGlare(heading,sun,light,ratio);
        if(!(pitch>0&&sun.altitude>0&&sun.altitude<=35&&ratio!==1))return baseline;
        const adjusted=trial?root.SolarPhysics.drivingGlare(heading,sun,light,ratio,{pitchDeg:pitch}):
            root.SolarPhysics.drivingGlare(heading,{...sun,altitude:Math.max(.1,sun.altitude-pitch)},light,ratio);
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
        const points=new Set([0,length]);
        for(let i=spacing;i<length;i+=spacing)points.add(i);
        // Include the two tangents instead of spreading a straight grade over a corner.
        for(const m of (probe.extra||[])){
            if(points.size>=limit-100)break;
            if(m>0&&m<length)points.add(m);
        }
        for(const m of [...points].sort((a,b)=>a-b))coarse.push(at(m));
        function split(a,b){
            if(count>=limit||(a.hit.shadeState===b.hit.shadeState&&
                (probe.legacy||a.hit.surface?.source===b.hit.surface?.source&&
                !(Math.abs(a.hit.pitch-b.hit.pitch)>1.5)))||b.m-a.m<=2.5){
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
    function profile(pos,m,length,excluded,fine,coarse,world=null){
        if(excluded.some(([a,b])=>m>=a&&m<=b))return {source:'structure',pitch:null,z:null};
        const xy=pos(m),p=grid(...xy);
        const lidar=(x,y)=>{const cell=grid(x,y);return cell?.measured?cell.z:null;};
        let best=null;
        for(const [source,read,half] of [['lidar4',lidar,20],['3dep10',fine,30],['world12',world,75],['scene100',coarse,100]]){
            if(!read||(source==='lidar4'&&!p?.measured))continue;
            const z=read(...xy);
            if(!Number.isFinite(z)||(source==='world12'&&z<=0))continue;
            best??={source,z,pitch:null};
            if(m<half||length-m<half||excluded.some(([a,b])=>m+half>=a&&m-half<=b))continue;
            const a=pos(m-half),b=pos(m+half);
            // Avoid manufacturing a straight grade across a corner or a switchback.
            if(Math.hypot((b[0]-a[0])*Math.cos(xy[1]*RAD),b[1]-a[1])*111195<half*1.85)continue;
            const lo=read(...a),hi=read(...b);
            if(!Number.isFinite(lo)||!Number.isFinite(hi)||Math.abs(hi-lo)>half*.30||
                (source==='world12'&&(lo<=0||hi<=0||Math.abs(hi-lo)>half*.20))||
                Math.abs((lo+hi)/2-z)>(half===100?3:1.2))continue;
            const pitch=clamp(Math.atan2(hi-lo,2*half)/RAD,-7,7);
            return {source,z,pitch};
        }
        return best;
    }
    // Evaluate a sun-aligned ray in the same height system as its origin.
    // Fine data is optional; never stitch absolute heights from different DEMs.
    function terrainRay(read,xy,z,eye,sun){
        if(!read||!Number.isFinite(z)||!(sun.altitude>0&&sun.altitude<=35))return null;
        const dx=Math.sin(sun.azimuth*RAD)/(111195*Math.cos(xy[1]*RAD));
        const dy=Math.cos(sun.azimuth*RAD)/111195,tan=Math.tan(sun.altitude*RAD);
        let angle=-Infinity,distance=null,margin=-Infinity,complete=true;
        for(let d=10;d<=4500;d+=d<200?5:d<500?10:d<2000?30:100){
            const ground=read(xy[0]+dx*d,xy[1]+dy*d);
            if(!Number.isFinite(ground)){complete=false;break;}
            const rise=ground-z-eye,theta=Math.atan2(rise,d)/RAD;
            if(theta>angle){angle=theta;distance=d;}
            if(d>=30)margin=Math.max(margin,rise-tan*d);
        }
        return distance==null?null:{angle,distance,margin:Number.isFinite(margin)?margin:null,complete};
    }
    function resolveSurface(pos,m,length,excluded,fine,coarse,roads,world=null){
        const old=profile(pos,m,length,excluded,fine,coarse);
        const xy=pos(m),area=excluded.find(([a,b])=>m>=a&&m<=b);
        const heading=roads&&root.RoadTerrain.bearing(pos(Math.max(0,m-3)),pos(Math.min(length,m+3)));
        const match=roads?.(xy,heading);
        const held=reason=>({source:'structure',pitch:null,z:null,reason,quality:'held'});
        if(area&&!(area[2]==='bridge'&&match?.flag===1))return {old,surface:held(area[2]||'structure')};
        if(match?.flag&&!Number.isFinite(match.z))return {old,surface:held(match.reason)};
        if(match&&Number.isFinite(match.z)){
            const result=root.RoadTerrain.localGrade(roads,pos,m,length,excluded,match);
            // A sharp disagreement can be a stacked roadway, not a steep grade.
            const ground=fine?.(...xy);
            if(!match.flag&&Number.isFinite(ground)&&Math.abs(ground-match.z)>3)
                return {old,surface:held('level-conflict')};
            return {old,match,surface:{source:match.source,z:match.z,...result}};
        }
        if(world&&(!old||old.source==='scene100')){
            const w=profile(pos,m,length,excluded,null,null,world);
            if(w?.source==='world12')return {old,surface:{...w,half:75,quality:'regional',
                reason:w.pitch==null?'geometry':'slope'}};
        }
        if(!old)return {old,surface:null};
        const half={lidar4:20,'3dep10':30,scene100:100}[old.source];
        const quality=old.source==='scene100'?'diagnostic':old.pitch==null?'held':'supported';
        const reason=old.pitch!=null?'slope':m<half||m+half>length?'end':'geometry';
        return {old,surface:{...old,half,quality,reason}};
    }
    function verticalFrame(surface,match,xy,fine,coarse,sun,eye,world){
        if(!surface||!Number.isFinite(surface.z))return null;
        if(surface.source==='world12'){
            const ray=terrainRay(world,xy,surface.z,eye,sun);
            // Mixed-resolution global terrain may contradict a clear ray,
            // but cannot replace a surveyed base or establish shade.
            return ray?{ray,advisory:true}:null;
        }
        const precise=surface.source!=='scene100'&&Number.isFinite(fine?.(...xy));
        const roadZ=precise?surface.z:surface.source==='scene100'?surface.z:null;
        const ground=precise?fine:surface.source==='scene100'?coarse:null;
        const ray=precise?terrainRay(ground,xy,roadZ,eye,sun):null;
        const near=match&&root.RoadTerrain.nearHorizon(match,sun,eye);
        if(!ray&&!near&&!ground)return null;
        return {roadZ,ground,ray,near};
    }
    function createSampler(input,scene,start,solar,sideBudget=600){
        if(!input||!scene?.origin||!root.SceneShadow?.getSegmentOcclusion||scene.precisionReady===false)return null;
        const {axis,raw,times,anchors}=input,length=axis.at(-1);
        if(!(length>=20&&length<=16000)||raw.length!==axis.length||times.length!==axis.length)return null;
        const pos=m=>sample(axis,raw,m);
        const middle=pos(length/2),sun=solar(start+times.at(-1)*500,middle[1],middle[0]);
        if(!(sun.altitude> -1&&sun.altitude<=35))return null;
        const eye=scene.driverEye||1.5,month=new Date(start).getUTCMonth()+1;
        const local=input.elevationTiles&&root.GradeTiles?.reader(input.elevationTiles),coarse=groundReader(scene);
        const high=!input.legacy&&input.usFineTiles&&root.UsFine?.reader(input.usFineTiles);
        const us=!input.legacy&&input.usTiles&&root.GradeTiles?.reader(input.usTiles,root.GradeTiles.usLayout);
        const ma=!input.legacy&&input.maTiles&&input.maLayout&&root.GradeTiles?.reader(input.maTiles,input.maLayout);
        const regional=!input.legacy&&input.regionalTiles&&root.RegionalTerrain;
        const readers=new Map();
        const world=input.worldTiles&&root.WorldTerrain?.reader(input.worldTiles);
        const roads=input.roadTiles&&root.RoadTerrain?.reader(input.roadTiles);
        let sideRays=0,gridPoints=0;
        const probe=m=>{
            const [lon,lat]=pos(m);
            const sun=solar(start+sample(axis,times,m)*1000,lat,lon);
            const index=axisAt(anchors,m);
            const xy=[lon,lat];
            // Bind the entire slope and horizon to one elevation datum, including at tile edges.
            let fine=local,selected=null;
            if(high&&Number.isFinite(high(...xy))&&Number.isFinite(high(...pos(Math.max(0,m-30))))&&Number.isFinite(high(...pos(Math.min(length,m+30))))){
                fine=high;selected='usFine';
            }
            else if(ma&&!roads&&Number.isFinite(ma(...xy))){fine=ma;selected='maState';}
            else if(!input.legacy&&(us||ma||regional)&&!Number.isFinite(local?.(...xy))){
                if(us&&Number.isFinite(us(...xy))){fine=us;selected='us3dep';}
                else if(ma&&Number.isFinite(ma(...xy))){fine=ma;selected='maState';}
                else if(regional){
                    const id=regional.source(lon,lat,input.regionalTiles);
                    if(id){
                        if(!readers.has(id))readers.set(id,regional.reader(input.regionalTiles,id));
                        selected=id;fine=readers.get(id);
                    }
                }
            }
            const {old,surface,match}=input.legacy
                ? {surface:profile(pos,m,length,input.excluded||[],fine,coarse)}
                : resolveSurface(pos,m,length,input.excluded||[],fine,coarse,roads,world);
            if(selected&&surface?.source==='3dep10'){
                surface.source=selected;
                if(selected==='maState')surface.quality='regional';
            }
            const frame=input.legacy?null:verticalFrame(surface,match,xy,fine,coarse,sun,eye,world);
            const hitAt=(y,x,datum)=>root.SceneShadow.getSegmentOcclusion([y,x],[y,x],sun,scene,index,datum);
            const baseline=hitAt(lat,lon,null);
            if(!baseline)throw Error('Missing solar probe');
            if(baseline.tunnel||sun.altitude<=0)return baseline;
            const revised=frame?hitAt(lat,lon,frame):baseline;
            const p=grid(lon,lat);
            if(p?.measured)gridPoints++;
            const pitch=surface?.source==='scene100'?0:surface?.pitch||0;
            const base={...revised};
            const angles=[frame?.ray?.angle,frame?.near?.angle].filter(Number.isFinite);
            const horizon=angles.length?Math.max(...angles):null;
            const conflict=Number.isFinite(horizon)&&horizon>=sun.altitude-.5;
            // Unverified terrain or a new height alone cannot declare shade.
            // Keep the paired result for audit even when it conflicts with the old ray.
            if(!input.legacy&&(surface?.source==='structure'||(conflict&&base.occlusionRatio===0)||
               (base.occlusionRatio!==baseline.occlusionRatio&&
                (base.occlusionRatio===1||baseline.occlusionRatio==null)))){
                Object.assign(base,{occlusionRatio:null,shadeScore:null,shadeState:'uncertain',
                    source:surface?.source==='structure'?'road-structure':'height-conflict'});
            }
            if(surface&&!input.legacy){
                const u=revised.uncertainty;
                Object.assign(surface,{legacyPitch:old?.source==='scene100'?0:old?.pitch||0,
                    legacyRatio:baseline.occlusionRatio,pairedRatio:revised.occlusionRatio,
                    datum:surface.source==='world12'?'world12':frame?.ground?(surface.source==='scene100'?'scene100':selected||'3dep'):'legacy',
                    horizon,nearAngle:frame?.near?.angle??null,horizonAzimuth:sun.azimuth,
                    horizonDistance:frame?.near&&frame.near.angle===horizon?null:frame?.ray?.distance??null,
                    fullRay:!!frame?.ray?.complete,obstacleDistance:u?.nearestBlockM??null,
                    pairedBuildings:u?.pairedBuildings??0,legacyBuildings:u?.legacyBuildings??0,
                    obstacle:revised.buildingBlocked?'building':revised.terrainBlocked?'terrain':
                        conflict?'possible-terrain':u?.buildingUncertain?'possible-building':null,
                    eye});
            }
            const audit=!input.legacy&&surface?{}:null;
            let evidence=base.occlusionRatio===0?obstruction(p,sun,eye,month,audit):null;
            let laneConflict=false,innerHeld=false;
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
                    if(sideRays>=sideBudget){laneConflict=true;innerHeld=true;break;}
                    sideRays++;
                    const side=hitAt(y,x,null);
                    if(side?.occlusionRatio!==1||side.tunnel){laneConflict=true;break;}
                }
            }
            if(surface&&!input.legacy){
                // At low sun check plausible eye heights against the same road
                // elevation. A conflict can only withdraw a positive shade claim.
                if(sun.altitude<=25&&base.occlusionRatio!=null&&!scene.terrainOnly&&!laneConflict){
                    const checkEye=base.occlusionRatio===1?2.1:1.1;
                    if(sideRays<sideBudget&&Math.abs(checkEye-eye)>.05){
                        sideRays++;
                        const alt=root.SceneShadow.getSegmentOcclusion([lat,lon],[lat,lon],sun,{...scene,driverEye:checkEye},index,frame);
                        surface.eyeConflict=alt?.occlusionRatio!==base.occlusionRatio;
                        if(surface.eyeConflict)laneConflict=true;
                    }
                }
                if(audit.canopy)surface.canopy=audit.canopy;
                // A sensitivity envelope about the map centreline, never an
                // inference about the occupied lane. Bound work across all probes.
                if(sun.altitude<=20&&!scene.terrainOnly&&base.occlusionRatio!=null){
                    const l=pos(m-4),r=pos(m+4),cos=Math.cos(lat*RAD);
                    const angle=Math.atan2((r[0]-l[0])*cos,r[1]-l[1]);
                    let left=0,right=0,count=0;
                    const offsets=base.occlusionRatio===1?[-3.6,3.6]:[-1.8,1.8,-3.6,3.6];
                    for(const d of offsets){
                        if(sideRays>=sideBudget||cos<.01)break;
                        const y=lat-d*Math.sin(angle)/111195,x=lon+d*Math.cos(angle)/(111195*cos);
                        sideRays++;count++;
                        // Shift the entire observer, including its vertical frame.
                        const z=frame?.ground?.(x,y);
                        const f=Number.isFinite(z)&&!match?.flag?{roadZ:z,ground:frame.ground}:null;
                        const side=hitAt(y,x,f);
                        if(side?.tunnel||side?.occlusionRatio!==base.occlusionRatio||
                            (base.occlusionRatio===0&&obstruction(grid(x,y),sun,eye,month))){
                            if(d<0)left||=-d;else right||=d;
                        }
                    }
                    surface.lateral={left,right,count,complete:count===offsets.length&&!innerHeld,innerConflict:laneConflict&&!innerHeld};
                    if(left||right)laneConflict=true;
                }
                if(laneConflict||evidence)surface.legacyRatio=null;
                surface.probeM=m;
            }
            const hit={...base,pitch,surface,lidar:evidence,laneConflict,terrainTrial:!input.legacy};
            if(laneConflict||evidence)Object.assign(hit,{shadeScore:null,shadeState:'uncertain',occlusionRatio:null,
                source:laneConflict?'lane-boundary':'lidar-'+evidence});
            return hit;
        };
        probe.legacy=input.legacy;
        if(roads&&!input.legacy){
            probe.extra=[];
            const bearing=root.RoadTerrain.bearing;
            for(let i=1;i+1<raw.length;i++){
                const delta=bearing(raw[i-1],raw[i])-bearing(raw[i],raw[i+1]);
                if(Math.cos(delta*RAD)<.90)probe.extra.push(axis[i]-8,axis[i],axis[i]+8);
            }
        }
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
    function safePrepare(input,...args){
        // Hold the display, timing and original sampling grid fixed until
        // independent road tests validate the candidate. Replay can opt in.
        if(!input?.shadowOnly){
            try{return prepare(input,...args);}catch{return null;}
        }
        let live;
        try{live=prepare({...input,legacy:true,roadTiles:null,worldTiles:null},...args);}catch{return null;}
        if(!live||!input.compareTerrain)return live;
        try{
            const trial=prepare(input,...args);
            if(!trial)return live;
            const a=live.meta.distances,b=trial.meta.distances;
            live.hits=live.hits.map((hit,i)=>{
                const mid=(a[i]+a[i+1])/2;
                const candidate=trial.hits[axisAt(b,mid)];
                if(!candidate?.surface)return hit;
                const surface={...candidate.surface,legacyPitch:hit.pitch||0,legacyRatio:hit.occlusionRatio,
                    trialPitch:candidate.pitch,trialRatio:candidate.occlusionRatio,shadow:true,
                    offsetM:candidate.surface.probeM-mid};
                return {...hit,surface};
            });
        }catch{/* A failed comparison must not alter guidance. */}
        return live;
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
                source:p.shadeSource,pitch:p.sceneOcclusion?.pitch||0,terrainTrial:p.sceneOcclusion?.terrainTrial,surface:p.sceneOcclusion?.surface||null,at:+new Date(p.passTime)});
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
        // Distance to the closest observed change, bounded by the exported span.
        let boundaryM=Infinity;
        if(p.surface?.shadow)for(const v of span.parts){
            if(!v.surface?.shadow||v.surface.trialRatio===p.surface.trialRatio)continue;
            boundaryM=Math.min(boundaryM,Math.max(0,v.from-x,x-v.to));
        }
        const currentSurface=Number.isFinite(boundaryM)?{...p.surface,boundaryM}:p.surface;
        return {...s,occlusionRatio:ratio,occlusionAt:p.at,roadPitch:p.pitch,terrainTrial:p.terrainTrial,surface:currentSurface,shadeSource:edge?'boundary':p.source,
            confirmedShade:ratio===1,shadeBoundary:edge,shadeState:ratio===1?'confirmed-shade':ratio===0?'confirmed-clear':'uncertain',
            lightKey:p.from+'|'+ratio};
    }
    return {canopyEnvelope,terrainRay,resolveSurface,groundReader,profile,prepare:safePrepare,createSampler,boundaries,grade,grid,glare,obstruction,slices,current};
});
