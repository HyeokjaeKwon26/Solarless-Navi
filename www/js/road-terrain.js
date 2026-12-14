/* Sparse public road samples. A point is useful only on a compatible carriageway.
 * Coordinates and OSM identifiers stay here, never in the diagnostic export. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.RoadTerrain=api;
})(globalThis,function(root){
    'use strict';
    const RAD=Math.PI/180, M=111195;
    const bearing=(a,b)=>Math.atan2((b[0]-a[0])*Math.cos(a[1]*RAD),b[1]-a[1])/RAD;
    const separation=(a,b)=>Math.abs(((a-b)%360+540)%360-180);
    function unpack(key,bytes,cells){
        const pack=JSON.parse(root.fflate.strFromU8(root.fflate.unzlibSync(bytes)));
        if(pack.v!==1||pack.key!==key||!Array.isArray(pack.points)||pack.points.length>80000)return;
        for(const p of pack.points){
            if(!Array.isArray(p)||!Number.isInteger(p[0])||!Number.isInteger(p[1])||
                !Number.isFinite(p[3])||!Number.isInteger(p[4])||p[4]<0||p[4]>3||!Number.isSafeInteger(p[5]))continue;
            const bin=Math.floor(p[0]/200)+':'+Math.floor(p[1]/200);
            if(!cells.has(bin))cells.set(bin,[]);
            cells.get(bin).push(p);
        }
    }
    function reader(tiles){
        if(!tiles)return null;
        const cells=new Map();
        for(const [key,data] of Object.entries(tiles)){
            try{unpack(key,data,cells);}catch{/* incomplete optional tile */}
        }
        if(!cells.size)return null;
        return (xy,heading)=>{
            if(!Number.isFinite(heading))return null;
            const x=xy[0]*1e6,y=xy[1]*1e6,i=Math.floor(x/200),j=Math.floor(y/200);
            const cos=Math.cos(xy[1]*RAD)*M/1e6,dx=Math.sin(heading*RAD),dy=Math.cos(heading*RAD);
            let best=null,other=null,structure=false;
            const hits=[];
            for(let a=i-1;a<=i+1;a++)for(let b=j-1;b<=j+1;b++){
                const points=cells.get(a+':'+b);
                if(!points)continue;
                for(const p of points){
                    const east=(p[0]-x)*cos,north=(p[1]-y)*M/1e6;
                    const along=dx*east+dy*north,cross=Math.abs(dy*east-dx*north);
                    if(cross>5||Math.abs(along)>11)continue;
                    const angle=separation(p[3],heading),diff=Math.min(angle,180-angle);
                    if(diff>32)continue;
                    if(p[4]&&cross<4&&Math.abs(along)<7)structure=true;
                    const rank=cross+Math.abs(along)*.16+diff*.075;
                    const h={p,along,cross,rank};
                    hits.push(h);
                    if(!best||rank<best.rank)best=h;
                }
            }
            if(!best)return null;
            const [,,height,,flag,id,horizon]=best.p;
            const blocked={flag:flag||3,reason:'ambiguous',z:null};
            if(best.cross>3.5)return structure?blocked:null;
            for(const h of hits){
                if(h.p[5]!==id||h.p[4]!==flag){
                    if(h.rank<=best.rank+1.5&&(h.p[4]!==flag||Math.abs(h.p[2]-height)>10))return blocked;
                    continue;
                }
                if(h.along*best.along>=0||h===best||h.cross>3.5)continue;
                if(!other||Math.abs(h.along)<Math.abs(other.along))other=h;
            }
            if(!flag&&structure)return blocked;
            if(flag>=2||!Number.isFinite(height))return {flag:flag||3,reason:['missing','bridge','tunnel','elevated'][flag],z:null};
            let z=height/10;
            if(other&&Number.isFinite(other.p[2])&&Math.abs(other.along-best.along)<=11.5){
                const span=Math.abs(other.along-best.along);
                if(Math.abs(other.p[2]-height)>.18*span*10+2)return blocked;
                z+=(other.p[2]-height)*Math.abs(best.along)/(span*10);
            }else if(Math.abs(best.along)>2)return flag?{...blocked,reason:'bridge-gap'}:null;
            return {z,id,flag,source:flag?'deck17':'road1',cross:best.cross,horizon:flag?null:horizon};
        };
    }
    function localGrade(read,pos,m,length,excluded,center){
        if(!center||!Number.isFinite(center.z))return null;
        const sample=d=>{
            if(d<0||d>length)return null;
            const point=read(pos(d),bearing(pos(Math.max(0,d-3)),pos(Math.min(length,d+3))));
            if(!point||point.flag!==center.flag||point.id!==center.id||!Number.isFinite(point.z))return null;
            if(!center.flag&&excluded.some(([a,b])=>d>=a&&d<=b))return null;
            return point;
        };
        const at=pos(m);
        function slope(sign,span){
            const tip=sample(m+sign*span),mid=sample(m+sign*span/2);
            if(!tip||!mid)return null;
            const end=pos(m+sign*span);
            const chord=M*Math.hypot((end[0]-at[0])*Math.cos(at[1]*RAD),end[1]-at[1]);
            if(chord<span*.97||Math.abs(tip.z-center.z)>span*.14||
                Math.abs((tip.z+center.z)/2-mid.z)>.35)return null;
            return {angle:Math.atan2((tip.z-center.z)*sign,span)/RAD,heading:bearing(at,end)+(sign<0?180:0)};
        }
        // Only compare samples from a continuous way and level. At crests and
        // bends keep separate approach / exit diagnostics, not a slope through the junction.
        let one=null;
        for(const span of [30,15,10]){
            const left=slope(-1,span),right=slope(1,span);
            const parts={approach:left?.angle??null,exit:right?.angle??null,half:span};
            if(!left||!right){if(left||right)one=parts;continue;}
            if(separation(left.heading,right.heading)>26){
                one={...parts,reason:'bend'};continue;
            }
            if(Math.abs(left.angle-right.angle)>1.7){
                one={...parts,reason:'crest'};continue;
            }
            const mean=(left.angle+right.angle)/2;
            return {...parts,pitch:Math.abs(mean)<.2?0:Math.max(-7,Math.min(7,mean)),
                quality:span>=15?'supported':'short',reason:Math.abs(mean)<.2?'level':'slope'};
        }
        return {...one,pitch:null,quality:'held',reason:one?.reason||'short-support'};
    }
    function nearHorizon(sample,sun,eye){
        const h=sample?.horizon;
        if(!h||h.length!==36||!Number.isFinite(sun.azimuth))return null;
        const i=((sun.azimuth%360)+360)%360/10, a=h[Math.floor(i)],b=h[Math.ceil(i)%36];
        if(![a,b].every(x=>Number.isFinite(x)&&x>-900&&x<900))return null;
        // 1.5 m reference. With unknown obstacle distance the neighbouring
        // azimuth bins give a possible obstruction only, never certified shade.
        return {angle:Math.max(a,b)/10,nominal:eye===1.5};
    }
    return {reader,localGrade,bearing,nearHorizon};
});
