(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./journey-policy'),require('./road-network'),require('./solar-physics'));else root.RouteComparison=factory(root.JourneyPolicy,root.RoadGraph,root.SolarPhysics);})(typeof window!=='undefined'?window:globalThis,function(Journey,Roads,Solar){
    'use strict';
    // Sensitivity checks reuse the analysed rays. No new weather, shadow or
    // route requests. These nine cases are stress tests, not probabilities.
    const glareCache=new WeakMap();
    function glareScenarios(route){
        const a=route?.analyzed,segments=a?.segments,origin=segments?.[0]?.p1;
        const seconds=route?.passage?.durationSec??route?.durationSec;
        if(!Solar?.spaPosition||!Solar.drivingGlare||!origin||!Number.isFinite(a.startTimestamp)||
            !Number.isFinite(origin[0])||!Number.isFinite(origin[1])||!(Number.isFinite(seconds)&&seconds>0))return null;
        const mid=a.startTimestamp+seconds*500;
        const cached=glareCache.get(a);
        if(cached?.mid===mid&&cached.segments===segments)return cached.scores;
        const [sun,early,late]=[0,-180000,180000].map(ms=>Solar.spaPosition(mid+ms,origin[0],origin[1]));
        if([sun,early,late].some(p=>p.model==='UNAVAILABLE'||!Number.isFinite(p.azimuth)||!Number.isFinite(p.altitude)))return null;
        const settings=[[0,sun,1],[-10,sun,1],[10,sun,1],[0,early,1],[0,late,1],
            [0,sun,.35],[0,sun,1.25],[-10,late,.35],[10,late,.35]].map(([heading,p,scale])=>
            ({heading,scale,azimuth:p.azimuth-sun.azimuth,altitude:p.altitude-sun.altitude}));
        const scores=settings.map(()=>0);
        let probes=0,total=0;
        for(const s of segments){
            const dt=s.segmentDurationSec,dni=s.irradiance?.dni;
            if(dt===0)continue;
            if(!Number.isFinite(dt)||dt<0||!Number.isFinite(dni)||dni<0||!Number.isFinite(s.sunAltitude)||
                !Number.isFinite(s.sunAzimuth)||!Number.isFinite(s.heading))return null;
            total+=dt;
            if(!dni||s.occlusionRatio===1)continue;
            const pitch={pitchDeg:s.roadPitch||0};
            for(let i=0;i<settings.length;i++){
                const c=settings[i],altitude=s.sunAltitude+c.altitude,azimuth=(s.sunAzimuth+c.azimuth+360)%360;
                const heading=(s.heading+c.heading+360)%360;
                // At <=1200 W/m² and road pitch <=7°, neither direct nor
                // peripheral glare crosses .45 outside this broad cone.
                if(altitude<=0||altitude>55||Math.abs((azimuth-heading+540)%360-180)>55)continue;
                // Never report a truncated long-route test as a success.
                if(++probes>12288){glareCache.set(a,{segments,mid,scores:null});return null;}
                const light={dni:Math.min(1200,dni*c.scale),model:s.irradiance.model};
                if(Solar.drivingGlare(heading,{azimuth,altitude},light,s.occlusionRatio??0,pitch).glareRisk>.45)scores[i]+=dt;
            }
        }
        if(!total)return null;
        glareCache.set(a,{segments,mid,scores});
        return scores;
    }
    function glareCheck(base,candidate){
        const a=glareScenarios(base),b=a&&glareScenarios(candidate);
        if(!a||!b)return {status:'insufficient'};
        const gains=a.map((v,i)=>v-b[i]),worstSec=Math.min(...gains);
        const supporting=gains.filter(n=>n>=10).length;
        // A dimmer beam can eliminate glare on both roads. A material
        // increase on the detour is a different reason to keep the baseline.
        const status=worstSec< -10?'reversal':gains[0]>=10&&supporting>=5?'stable':'sensitive';
        return {status,worstSec,supporting,scenarios:gains.length,weakSun:gains[5]<10};
    }
    function overlap(a,b){
        const points=a?.analyzed?.coordinates||[],other=b?.analyzed?.coordinates||[];
        if(points.length<2||other.length<2)return null;
        const segments=other.slice(1),stride=Math.max(1,Math.ceil(points.length/100));let count=0,shared=0;
        for(let i=0;i<points.length;i+=stride){count++;if(segments.some((p,j)=>Roads.projection(points[i],other[j],p).distance<25))shared++;}
        return shared/count;
    }
    function rows(routes,baseline,quality){
        return (routes||[]).slice(0,12).map(route=>({id:route.id,durationSec:route.passage?.durationSec??route.durationSec,distanceMeters:route.distanceMeters,
            ...quality(route.raw||route),shared:overlap(route,baseline),solar:Journey.solarTradeoff(baseline,route)}));
    }
    function groups(routes){
        const map=new Map();
        for(const route of (routes||[]).slice(0,16)){
            const p=route.analyzed?.coordinates;if(!p?.length)continue;
            // Only identical rounded geometry is folded; similar roads are not
            // merged just because their durations happen to be equal.
            const key=p.map(v=>v.slice(0,2).map(n=>Number(n).toFixed(6)).join(',')).join(';');
            if(!map.has(key))map.set(key,{route,members:[]});map.get(key).members.push(route);
        }return [...map.values()];
    }
    function differences(route,baseline){
        const a=route?.analyzed?.coordinates||[],b=baseline?.analyzed?.coordinates||[],stride=Math.max(1,Math.ceil((a.length-1)/600)),otherStride=Math.max(1,Math.ceil((b.length-1)/600));
        const lines=[];for(let j=0;j<b.length-1;j+=otherStride)lines.push([b[j],b[Math.min(j+otherStride,b.length-1)]]);
        const sections=[];
        for(let i=0;i<a.length-1;i+=stride){
            const end=Math.min(i+stride,a.length-1),p=a[i],q=a[end],heading=Roads.bearing(p,q);
            const shared=[p,[(p[0]+q[0])/2,(p[1]+q[1])/2],q].every(point=>lines.some(([x,y])=>Math.abs((heading-Roads.bearing(x,y)+540)%360-180)<25&&Roads.projection(point,x,y).distance<25));
            const last=sections.at(-1);if(last&&last.shared===shared)last.coordinates.push(...a.slice(i+1,end+1));else sections.push({shared,coordinates:a.slice(i,end+1)});
        }return sections;
    }
    // Explain one specific forecast point, never an entire road. Judgement
    // relies on complete polylines, not the simplified comparison thumbnail.
    function avoidedPoint(base,alternative,presentation){
        const path=alternative?.analyzed?.coordinates,segments=base?.analyzed?.segments;
        if(!segments?.length||!path?.length||path.length<2||!presentation)return null;
        let elapsed=0;
        const points=[];
        for(const s of segments){
            const dt=Number(s.segmentDurationSec);
            if(!(dt>0&&Number.isFinite(dt)))continue;
            const risk=presentation.assessment(s).warningRisk;
            if(risk>.45&&s.p1?.length>=2&&s.p2?.length>=2){
                const p=[(s.p1[1]+s.p2[1])/2,(s.p1[0]+s.p2[0])/2];
                if(p.every(Number.isFinite)&&Math.abs(s.p1[1]-s.p2[1])<180)
                    points.push({p,seconds:elapsed+dt/2,priority:risk*dt});
            }
            elapsed+=dt;
        }
        // Bound work to three point queries, even for an intercity drive.
        for(const {p,seconds} of points.sort((a,b)=>b.priority-a.priority).slice(0,3)){
            if(path.some((q,i)=>i&&!(Roads.projection(p,path[i-1],q).distance>45)))continue;
            const names=new Set();
            for(const step of base.routeSteps||[]){
                const line=step.geometry?.coordinates;
                if(step.name&&line?.some((q,i)=>i&&Roads.projection(p,line[i-1],q).distance<12))
                    names.add(step.name);
            }
            return {seconds,name:names.size===1?[...names][0]:null};
        }
        return null;
    }
    return {overlap,rows,groups,differences,avoidedPoint,glareCheck};
});
