(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'));else root.JourneyPreparation=factory(root.RoadGraph);})(typeof window!=='undefined'?window:globalThis,function(roads){
    'use strict';
    const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=75;
    function samples(coords,spacing=100){
        if(!Array.isArray(coords)||coords.length<2||coords.length>50000||!coords.every(valid))throw Error('INVALID_ROUTE');
        let total=0,next=0;const points=[];
        for(let i=1;i<coords.length;i++){const a=coords[i-1],b=coords[i],length=roads.distance(a,b);if(length>10000)throw Error('INVALID_ROUTE');
            while(next<=total+length&&length>0){if(points.length>=2000)throw Error('ROUTE_TOO_LONG');const t=(next-total)/length;points.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);next+=spacing;}total+=length;}
        points.push(coords.at(-1));return {points,total};
    }
    // Save a short exit beyond a missed turn while keeping all original
    // coverage. Spend at most 6% of the nominal strip on extra rectangles
    // (before overlap); pack byte, road count and expiry limits are unchanged.
    function branchBoxes(coords,boxes,total){
        const budget=Math.min(4,32-boxes.length,Math.floor(total*700*.06/(320*320)));
        if(budget<1)return;
        const {points}=samples(coords,50),choices=[];
        for(let i=2;i+2<points.length;i++){
            const a=points[i-2],p=points[i],b=points[i+2];
            if(roads.distance(a,p)<85||roads.distance(p,b)<85)continue;
            const inDir=roads.bearing(a,p),outDir=roads.bearing(p,b);
            const angle=Math.abs((inDir-outDir+540)%360-180);
            if(angle<43||angle>135)continue;
            const incoming=inDir*Math.PI/180,outgoing=outDir*Math.PI/180;
            const lat=p[1]+(285*Math.cos(incoming)+40*Math.cos(outgoing))/111195;
            const k=111195*Math.cos(lat*Math.PI/180);
            const lng=p[0]+(285*Math.sin(incoming)+40*Math.sin(outgoing))/k;
            const h=160/111195,w=160/k;
            if(lng-w< -180||lng+w>180||Math.abs(lat)+h>75)continue;
            const box=[lat-h,lng-w,lat+h,lng+w];
            const inside=(x,y,b)=>x>b[1]&&y>b[0]&&x<b[3]&&y<b[2];
            // Require a continuous overlap including the 45 m safety margins.
            if(!boxes.some(([s,w,n,e])=>Math.min(n,box[2])-Math.max(s,box[0])>95/111195&&
                Math.min(e,box[3])-Math.max(w,box[1])>95/k))continue;
            const exit=[lng+95*Math.sin(incoming)/k,lat+95*Math.cos(incoming)/111195];
            if(boxes.some(b=>inside(...exit,b)))continue;
            choices.push({box,p,weight:Math.abs(angle-90)});
        }
        let used=[];
        for(const c of choices.sort((a,b)=>a.weight-b.weight)){
            if(used.some(p=>roads.distance(c.p,p)<450))continue;
            boxes.push(c.box);used.push(c.p);
            if(used.length===budget)break;
        }
    }
    // A start on an access road can need an extra block. At a sharp
    // change of bearing cover the inside of the dogleg so a driver on the
    // connecting grid can rejoin either arm. Never shrink existing boxes.
    // No extra request, and no repeated expansion where two turns overlap.
    function recoveryMargins(points,boxes){
        const grown=new Set();
        const budget=Math.ceil(points.length*1.25);
        function extend(i,side,pad){
            const key=i*4+side;
            if(grown.has(key)||grown.size>=budget)return;
            const lat=points[i][1],longitude=side%2===1;
            const scale=longitude?Math.cos(lat*Math.PI/180):1;
            const value=boxes[i][side]+(side<2?-1:1)*pad/(111195*scale);
            if(Math.abs(value)>(longitude?180:75))return;
            grown.add(key);boxes[i][side]=value;
        }
        for(let i=0;i<Math.min(3,points.length);i++)
            for(let side=0;side<4;side++)extend(i,side,100);
        for(let i=3;i+1<points.length;i++){
            const a=points[i-1],b=points[i],c=points[i+1];
            if(roads.distance(a,b)<250||roads.distance(b,c)<250)continue;
            const before=roads.bearing(a,b),after=roads.bearing(b,c);
            const turn=(after-before+540)%360-180;
            if(Math.abs(turn)<45||Math.abs(turn)>=135)continue;
            for(const k of [i-1,i+1,i-2,i+2]){
                if(k<=2||k>=points.length)continue;
                const normal=((k<i?before:after)+90*Math.sign(turn))*Math.PI/180;
                const x=Math.sin(normal),y=Math.cos(normal);
                if(Math.abs(x)>.35)extend(k,x>0?3:1,220);
                if(Math.abs(y)>.35)extend(k,y>0?2:0,220);
            }
        }
    }
    // Corridor-only storage. Preserve every referenced restriction member,
    // tagged node, address, named path and shared junction. A sidewalk with
    // geometry alone does not contribute to the motor graph or place index.
    function compactCorridor(elements){
        const omit=/^(footway|steps|path|cycleway|bridleway|pedestrian|corridor)$/;
        const member=new Set(),kept=new Set(),dropped=new Set();
        for(const e of elements)if(e.type==='relation')for(const m of e.members||[]){
            if(m.type==='way')member.add(m.ref);
            if(m.type==='node')kept.add(m.ref);
        }
        const ways=elements.filter(e=>{
            if(e.type!=='way')return true;
            const t=e.tags||{};
            const skip=omit.test(t.highway)&&!member.has(e.id)&&!t.name&&!t.ref&&
                !t.amenity&&!t.shop&&!t['addr:housenumber']&&!t['addr:street'];
            for(const id of e.nodes||[])(skip?dropped:kept).add(id);
            return !skip;
        });
        return ways.filter(e=>e.type!=='node'||!dropped.has(e.id)||kept.has(e.id)||Object.keys(e.tags||{}).length>0);
    }
    function corridor(coords){const {points,total}=samples(coords,500);if(total>12000)throw Error('CORRIDOR_LIMIT');
        const boxes=points.map(([lng,lat])=>{const dy=350/111195,dx=dy/Math.cos(lat*Math.PI/180);if(lng-dx< -180||lng+dx>180)throw Error('INVALID_ROUTE');return [lat-dy,lng-dx,lat+dy,lng+dx];});
        branchBoxes(coords,boxes,total);
        if(total>=4500)recoveryMargins(points,boxes);
        return {boxes,bounds:[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))],total};
    }
    function coverage(coords,graph){const {points,total}=samples(coords);let covered=0,missing=[];
        points.forEach((p,i)=>{if(graph?.nearby(p).length)covered++;else if(missing.length<12)missing.push(Math.round(Math.min(total,i*100)));});
        return {samples:points.length,covered,missing,ratio:covered/points.length,total};
    }
    const equalPoint = (a,b) => a && b && a[0] === b[0] && a[1] === b[1];
    const angle = (a,b) => Math.abs((a-b+540)%360-180);

    function remainingRoute(raw, start, options, now) {
        const fix = start.courseFix;
        if (!fix || !options.graph || !Number.isFinite(fix.at) || now < fix.at || now-fix.at > 10000
            || !Number.isFinite(fix.accuracy) || fix.accuracy <= 0 || fix.accuracy > 10
            || !Number.isFinite(fix.heading) || fix.heading < 0 || fix.heading >= 360
            || !Number.isFinite(fix.speed) || fix.speed < 2 || start.lat !== fix.lat || start.lng !== fix.lng) return null;
        const point = [fix.lng,fix.lat];
        const nearby = options.graph.nearby(point);
        const edge = nearby.find(hit => hit.distance <= 5 && angle(fix.heading,hit.edge.heading) <= 25);
        if (!edge || (options.tollFree && edge.edge.toll)) return null;
        const sameRoadSection = other => other.way === edge.edge.way && (
            other.from === edge.edge.from && other.to === edge.edge.to ||
            other.from === edge.edge.to && other.to === edge.edge.from);
        if (nearby.some(hit => !sameRoadSection(hit.edge) && hit.distance <= edge.distance+fix.accuracy+3)) return null;

        // Only resume when the per-step geometry is a continuous, exact partition
        // of the saved overview. This also verifies our new turn distances.
        const steps = [], overview = raw.geometry.coordinates;
        for (const [index,leg] of raw.legs.entries()) {
            if (!Array.isArray(leg?.steps) || !leg.steps.length) return null;
            if (index) {
                // OSRM places arrive/depart markers at generated via points. Join
                // only a straight continuation on the same named road, preserving
                // the departure step's geometry, distance and travel time.
                const arrival = steps.at(-1), departure = leg.steps[0];
                const before = arrival?.maneuver, after = departure?.maneuver;
                if (before?.type !== 'arrive' || after?.type !== 'depart'
                    || !equalPoint(before.location,after.location)
                    || !arrival.name || arrival.name !== departure.name
                    || !Number.isFinite(before.bearing_before) || !Number.isFinite(after.bearing_after)
                    || angle(before.bearing_before,after.bearing_after)>25
                    || arrival.distance !== 0 || arrival.duration !== 0
                    || !arrival.geometry?.coordinates?.length
                    || !arrival.geometry.coordinates.every(p=>equalPoint(p,before.location))) return null;
                steps.pop();
            }
            for (const step of leg.steps) steps.push(step);
        }
        if (steps.at(-1)?.maneuver?.type !== 'arrive') return null;
        let cursor = 0, match = null;
        for (const [index,step] of steps.entries()) {
            const coords = step.geometry?.coordinates;
            if (!Array.isArray(coords) || !coords.length || !equalPoint(coords[0],overview[cursor])
                || !equalPoint(step.maneuver?.location,coords[0])
                || !Number.isFinite(step.distance) || step.distance < 0
                || !Number.isFinite(step.duration) || step.duration < 0) return null;
            let length = 0;
            for (let i=1; i<coords.length; i++) {
                const a=coords[i-1], b=coords[i];
                if (equalPoint(a,b)) continue;
                if (!equalPoint(b,overview[++cursor])) return null;
                const meters = roads.distance(a,b);
                const hit = roads.projection(point,a,b);
                if (hit.distance <= Math.min(7,fix.accuracy+2)) {
                    // Multiple nearby segments, including a later pass over the same
                    // road, can't establish unique progress from this observation.
                    if (match || angle(roads.bearing(a,b),fix.heading)>25
                        || roads.projection(edge.point,a,b).distance>4) return null;
                    match = {index,i,point:hit.point,progress:length+meters*hit.t};
                }
                length += meters;
            }
            if (match?.index === index) match.length=length;
        }
        if (!match || cursor !== overview.length-1 || match.length-match.progress < 25) return null;
        const step = steps[match.index];
        const fraction = (match.length-match.progress)/match.length;
        const coordinates = [match.point,...step.geometry.coordinates.slice(match.i)];
        const depart = {name:step.name,mode:step.mode,geometry:{type:'LineString',coordinates},
            distance:step.distance*fraction,duration:step.duration*fraction,
            maneuver:{type:'depart',location:match.point,bearing_after:Math.round(fix.heading)%360},intersections:[]};
        const remaining = [depart,...steps.slice(match.index+1)];
        const path = coordinates.slice();
        for (const next of remaining.slice(1)) for (const p of next.geometry.coordinates)
            if (!equalPoint(p,path.at(-1))) path.push(p);
        const distance = remaining.reduce((sum,s)=>sum+s.distance,0);
        const duration = remaining.reduce((sum,s)=>sum+s.duration,0);
        if (!(distance>0 && duration>0)) return null;
        return {geometry:{type:'LineString',coordinates:path},legs:[{steps:remaining,distance,duration}],
            distance,duration,offline:true,preparedJourney:true,resumedJourney:true,traffic:null};
    }
    function savedRoute(saved,start,end,options={},now=Date.now()){
        if(!saved||!Number.isFinite(saved.at)||!valid(saved.destination)||now<saved.at||now-saved.at>86400000||options.tollFree&&!saved.avoidTolls)return null;
        const raw=saved.raw,coords=raw?.geometry?.coordinates;if(!Array.isArray(coords)||coords.length<2||coords.length>50000||!coords.every(valid)||!Number.isFinite(raw.duration)||raw.duration<=0||!Number.isFinite(raw.distance)||raw.distance<=0||!raw.legs?.[0]?.steps?.length)return null;
        if (!valid([start?.lng,start?.lat]) || !valid([end?.lng,end?.lat]) || roads.distance([end.lng,end.lat],saved.destination)>5) return null;
        if (roads.distance([start.lng,start.lat],coords[0])>15) return remainingRoute(raw,start,options,now);
        if(Number.isFinite(options.heading)&&Math.abs((options.heading-roads.bearing(coords[0],coords[1])+540)%360-180)>60)return null;
        return {...raw,traffic:null,offline:true,preparedJourney:true};
    }
    return {samples,corridor,compactCorridor,coverage,savedRoute};
});
