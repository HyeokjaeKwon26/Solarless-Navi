/* Local road-network evidence; never fabricate a connection across nearby roads. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'));else root.NearbyRoads=factory(root.RoadGraph);})(typeof window!=='undefined'?window:globalThis,function(roads){
    'use strict';
    const snapshots=new WeakMap();
    const angle=(a,b)=>Math.abs((a-b+540)%360-180);
    // Use only consecutive fixes at steady cadence, including faster phone GPS.
    // The filter runs warm but is never applied on a clean track or across a gap.
    function observe(fix,prior,dt){
        const raw=[fix.lng,fix.lat],heading=fix.heading;
        if(!raw.every(Number.isFinite)||!Number.isFinite(heading)||!(fix.speedKmh>=8))return null;
        const start={raw,heading,point:raw,v:[0,0],window:[],active:false};
        if(!prior||dt<.2||dt>1.2||angle(heading,prior.heading)>20||
            prior.dt&&(dt<prior.dt*.8||dt>prior.dt*1.25))return start;
        const ahead=prior.point.map((x,i)=>x+dt*prior.v[i]);
        if(roads.distance(ahead,raw)>45)return start;
        const delta=raw.map((x,i)=>x-ahead[i]);
        const point=ahead.map((x,i)=>x+.55*delta[i]),v=prior.v.map((x,i)=>x+.18*delta[i]/dt);
        const velocity=raw.map((x,i)=>(x-prior.raw[i])/dt);
        const window=prior.window.slice(-8);
        if(prior.velocity)window.push(roads.distance(raw,prior.raw.map((x,i)=>x+dt*prior.velocity[i])));
        const median=window.length===9?window.slice().sort((a,b)=>a-b)[4]:0;
        const limit=Math.min(5,fix.accuracy,fix.speedKmh/3.6/3);
        return {raw,heading,point,v,velocity,dt,window,limit,active:median>=17||prior.active&&median>10};
    }
    // Costs are in metres. Keep at most five paths and forget their absolute
    // cost. A disconnected observation can still start a new path immediately.
    function rank(list,graph,prior,moved,dt,filtered){
        for(const c of list){
            const length=c.edge.length??(c.edge.a&&c.edge.b?roads.distance(c.edge.a,c.edge.b):0);
            c.offset=c.t*length;
            c.remain=length-c.offset;
            let transition=prior.length?12:0;
            for(const p of prior){
                const same=p.edge===c.edge.id;
                if(!same&&!(p.to===c.edge.from&&graph.edges[p.edge]&&graph.permitted(graph.edges[p.edge],c.edge)))continue;
                const along=same?c.offset-p.offset:p.remain+c.offset;
                if(!Number.isFinite(along)||along< -8)continue;
                if(p===prior[0]&&along>=1&&Math.abs(along-moved)<=8)c.continues=true;
                transition=Math.min(transition,p.cost*.82+Math.abs(along-moved)*4/(8+dt));
            }
            const offset=filtered&&c.edge.a&&c.edge.b?roads.projection(filtered,c.edge.a,c.edge.b).distance:c.distance;
            c.cost=offset+c.difference*.12+transition;
        }
        const ranked=list.slice().sort((a,b)=>a.cost-b.cost);
        const best=ranked[0],other=ranked.find(c=>c.edge.way!==best.edge.way&&roads.distance(c.point,best.point)>5);
        return {best,margin:other?other.cost-best.cost:Infinity,
            paths:ranked.slice(0,5).map(c=>({edge:c.edge.id,to:c.edge.to,offset:c.offset,remain:c.remain,cost:c.cost-best.cost}))};
    }
    function assess(graph,fix,snap,previous={}){
        const fallback={status:'unavailable',at:fix.timestamp,candidates:[],hold:false};
        if(!Number.isFinite(fix.accuracy)||fix.accuracy<=0||fix.accuracy>35||!Number.isFinite(fix.timestamp))return fallback;
        const elapsed=(fix.timestamp-previous.at)/1000;
        const motion=fallback.motion=observe(fix,previous.motion,elapsed);
        if(!graph||fix.timestamp>graph.pack.savedAt+7*86400000)return fallback;
        const speed=Number(fix.speedKmh)||0,heading=speed>=8?fix.heading:undefined;
        const continuity=elapsed>0&&elapsed<=8&&previous.packSavedAt===graph.pack.savedAt;
        const list=graph.nearby([fix.lng,fix.lat],heading).map(c=>{
            const prior=continuity?previous.candidates||[]:[];
            const connected=prior.some(p=>p.edge===c.edge.id||p.to===c.edge.from&&graph.edges[p.edge]&&graph.permitted(graph.edges[p.edge],c.edge));
            const diff=Number.isFinite(heading)?Math.abs((heading-c.edge.heading+540)%360-180):0;
            return {...c,difference:Number.isFinite(heading)?diff:null,score:c.distance+diff*.12+(prior.length&&!connected?18:0),connected};
        }).sort((a,b)=>a.score-b.score).slice(0,6);
        if(!list.length)return fallback;
        const tracking=continuity&&elapsed<=4&&motion&&previous.motion&&previous.paths;
        const moved=tracking?roads.distance(previous.motion.raw,motion.raw):0;
        const filtered=motion?.active&&roads.distance(motion.point,motion.raw)<=10?motion.point:null;
        const ranked=rank(list,graph,tracking||[],moved,elapsed,filtered);
        const best=list[0],other=list.find(c=>c.edge.way!==best.edge.way&&roads.distance(c.point,best.point)>5);
        const margin=other?other.score-best.score:Infinity;
        const aligned=!!other&&Number.isFinite(heading)&&Math.abs((best.edge.heading-other.edge.heading+540)%360-180)<25;
        const lateral=aligned&&Math.abs((heading-best.edge.heading+540)%360-180)<25&&best.distance<=3&&margin>=6;
        const streak=lateral ? (continuity&&previous.way===best.edge.way&&best.connected ?
            Math.min(4,(previous.streak||0)+1) : 1) : 0;
        // Require sustained moving fixes on the same legal road. A midpoint stays ambiguous.
        const supported=streak>=3&&snap.isSnapped&&snap.distMeters<=3;
        const routePoint=Number.isFinite(snap.lng)&&Number.isFinite(snap.lat)?[snap.lng,snap.lat]:null;
        // Only clear a marginal parallel-road hold when raw measurements,
        // legal path history and the selected route all agree on the same road.
        // A midpoint, service road, heading change or genuine separation wins.
        const centered=!!(aligned&&best===ranked.best&&best.difference<=15&&best.distance<=2&&
            margin>=4&&fix.accuracy<=10&&snap.isSnapped&&snap.distMeters<=2&&routePoint&&
            roads.distance(routePoint,best.point)<=2&&!best.edge.service&&!other.edge.service);
        const run=centered?(tracking&&elapsed>=.45&&elapsed<=2&&moved>=2&&previous.way===best.edge.way&&
            best.continues&&angle(heading,previous.motion.heading)<=15?Math.min(3,(previous.run||0)+1):1):0;
        const weak=!!other&&margin<Math.max(6,fix.accuracy*.6)&&!supported;
        const resolved=weak&&run>=3&&ranked.margin>=8;
        const ambiguous=weak&&!resolved;
        const separated=routePoint&&roads.distance(best.point,routePoint)>Math.max(10,fix.accuracy);
        const parallel=routePoint&&lateral&&roads.distance(best.point,routePoint)>Math.max(6,fix.accuracy*.7)&&
            best.distance+Math.max(5,fix.accuracy*.5)<snap.distMeters;
        const conflict=!!(snap.isSnapped&&(parallel||separated&&best.distance+Math.max(6,fix.accuracy*.5)<snap.distMeters));
        const service=!!(best.edge.service&&best.distance<=5&&margin>=4&&fix.accuracy<=12);
        const driveway=service&&separated&&snap.distMeters>=10;
        // A matched through road should not win against a distinct access
        // road merely because the driver is crawling without a bearing.
        const hold=!!(ambiguous||conflict||driveway);
        return {status:ambiguous?'ambiguous':driveway?'access':conflict?'conflict':'supported',hold,service,at:fix.timestamp,packSavedAt:graph.pack.savedAt,
            streak,way:best.edge.way,point:best.point,connected:best.connected,
            motion,paths:ranked.paths,run,resolved,preferred:ranked.best.edge.way,
            margin:Number.isFinite(ranked.margin)?Math.round(ranked.margin):null,
            candidates:list.map(c=>({edge:c.edge.id,to:c.edge.to,score:c.score,kind:c.edge.highway,distance:c.distance,difference:c.difference,connected:c.connected}))};
    }
    // Marker only. Keep the raw projection for turn timing, ETA, arrival,
    // off-route checks and subsequent fixes. Never cross a segment boundary.
    function marker(route,snap,nearby,next){
        const motion=nearby.motion;
        if(!motion?.active||!snap.isSnapped||nearby.hold||snap.stationary||snap.distMeters>10||
            !(snap.remainingMeters>65)||angle(motion.heading,snap.heading)>12||
            next(route,snap)?.distanceFromCar<=65)return null;
        const points=route.analyzed.coordinates,i=snap.segmentIndex;
        const p=roads.projection(motion.point,points[i],points[i+1]);
        if(p.t<=0||p.t>=1||p.distance>10)return null;
        const offset=roads.distance(p.point,[snap.lng,snap.lat]);
        if(offset<.5||offset>motion.limit)return null;
        return {lng:p.point[0],lat:p.point[1],offset};
    }
    function nativeSnapshot(graph){
        if(!graph)return null;
        if(snapshots.has(graph))return snapshots.get(graph);
        // Bounded snapshot of the saved area; route matching continues normally outside it.
        if(graph.edges.length>12000)return null;
        const byFrom=new Map();
        for(const e of graph.edges){if(!byFrom.has(e.from))byFrom.set(e.from,[]);byFrom.get(e.from).push(e);}
        // Legal successors use shared OSM nodes and the same turn restrictions
        // as foreground matching. Build once per graph, never on each GPS fix.
        const snapshot={expiresAt:graph.pack.savedAt+7*86400000,edges:graph.edges.map(e=>[...e.a,...e.b,e.heading,e.way]),
            successors:graph.edges.map(e=>(byFrom.get(e.to)||[]).filter(n=>graph.permitted(e,n)).map(n=>n.id))};
        if(snapshot.successors.reduce((n,row)=>n+row.length,0)>120000)return null;
        snapshots.set(graph,snapshot);return snapshot;
    }
    return {assess,marker,nativeSnapshot};
});
