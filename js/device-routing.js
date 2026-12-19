/* Foreground, motorcar-only routes on a complete local OSM area. All paths
 * pass the same directed edge/coverage gate, including solar alternatives.
 * The ordinary route analyser still handles weather, ETA, and final ranking. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(
        require('./road-network'), require('./sun-paths'), require('./detour-policy'), require('./solar-physics'));
    else root.DeviceRouting = factory(root.RoadGraph, root.SunPaths, root.DetourPolicy, root.SolarPhysics);
})(typeof self !== 'undefined' ? self : globalThis, function (G, S, policy, physics) {
    'use strict';
    const turn = (a,b) => ((b.heading-a.heading+540)%360)-180;
    const delay = (a,b) => Math.abs(turn(a,b))>40 ? 3 : 0;
    const valid = p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[1])<=75&&Math.abs(p[0])<180;
    const cache = new WeakMap();

    // Keep a margin on every side. For corridors use the actual union of
    // downloaded boxes, never the (possibly mostly empty) bounding rectangle.
    function coverage(pack) {
        const boxes = pack.boxes || [pack.bounds];
        if (!Array.isArray(boxes)||!boxes.length||boxes.length>32) return null;
        const areas=[];
        for (const b of boxes) {
            if (!Array.isArray(b)||b.length!==4||!b.every(Number.isFinite)||
                    b[0]<-76||b[2]>76||b[1]<-180||b[3]>=180||b[0]>=b[2]||b[1]>=b[3]) return null;
            const dy=45/111195, dx=dy/Math.cos(Math.max(Math.abs(b[0]),Math.abs(b[2]))*Math.PI/180);
            areas.push([b[0]+dy,b[1]+dx,b[2]-dy,b[3]-dx]);
        }
        const inside=(p,b)=>p[1]>b[0]&&p[0]>b[1]&&p[1]<b[2]&&p[0]<b[3];
        const covered=p=>areas.some(b=>inside(p,b));
        // Retry only: cover the complete segment with overlapping intervals
        // of the inset boxes. Even a sub-sample gap invalidates the edge.
        covered.segment=(a,b)=>{
            const dx=b[0]-a[0],dy=b[1]-a[1],spans=[];
            for(const box of areas){
                if(inside(a,box)&&inside(b,box))return true;
                let lo=0,hi=1;
                if(dx){
                    const x=(box[1]-a[0])/dx,y=(box[3]-a[0])/dx;
                    lo=Math.max(lo,Math.min(x,y));hi=Math.min(hi,Math.max(x,y));
                }else if(a[0]<=box[1]||a[0]>=box[3])continue;
                if(dy){
                    const x=(box[0]-a[1])/dy,y=(box[2]-a[1])/dy;
                    lo=Math.max(lo,Math.min(x,y));hi=Math.min(hi,Math.max(x,y));
                }else if(a[1]<=box[0]||a[1]>=box[2])continue;
                if(hi>lo)spans.push([lo,hi]);
            }
            if(!covered(a)||!covered(b))return false;
            let end=0;
            for(const span of spans.sort((l,r)=>l[0]-r[0])){
                if(end===0?span[0]>0:span[0]>=end)return false;
                end=Math.max(end,span[1]);
                if(end>=1)return true;
            }
            return false;
        };
        return covered;
    }

    // These restrictions and maneuvers need a richer routing profile.
    // Do not silently convert them into ordinary roads or generic turns.
    function prepare(g) {
        if (cache.has(g)) return cache.get(g);
        const covered=coverage(g.pack);
        if (!covered) return null;
        const withheld=new Set(), blocked=new Set(), paid=new Set(),paidWays=new Set(),ways=new Map();
        for (const item of g.pack.elements) {
            const t=item.tags;
            if (!t) continue;
            const keys=Object.keys(t), toll=keys.some(k=>/^toll(:|$)/.test(k)&&t[k]!=='no');
            const denied=keys.some(k=>/^(maxheight|maxwidth|maxlength|maxweight|maxaxleload|access:|motor_vehicle:|motorcar:|vehicle:)|:conditional$/.test(k));
            if (item.type==='way'&&t.highway) {
                ways.set(item.id,item);
                if (toll) paidWays.add(item.id);
                const urbanSpeed=/^\d+(?:\.\d+)?(?: mph)?$/.test(t.maxspeed)&&
                    parseFloat(t.maxspeed)*(String(t.maxspeed).endsWith(' mph')?1.609344:1)<=50;
                if (denied||t.junction==='roundabout'||t.junction==='circular'||t.service||
                    t.construction||t.busway==='lane'&&t.bus==='designated'||t.hov==='designated'||
                    t.motorroad==='yes'||t.highway==='trunk'&&!urbanSpeed||/^(motorway|service)|_link$/.test(t.highway) ||
                    !item.nodes?.every(n=>g.nodes.has(n))) withheld.add(item.id);
            } else if (item.type==='node') {
                if (denied||t.highway==='mini_roundabout'||t.highway==='motorway_junction'||
                    ['vehicle','motorcar','motor_vehicle'].some(k=>t[k]&&!['yes','permissive','designated'].includes(t[k]))) blocked.add(item.id);
                if (t.barrier==='toll_booth'||toll) paid.add(item.id);
            }
        }
        // RoadGraph already excludes via-way, conditional and multi-member
        // restrictions. A partially downloaded node restriction, or an
        // ambiguous 'only' exit with two directions on one OSM way, also
        // cannot be certified by matching way IDs alone.
        for (const r of g.pack.elements) {
            if (r.type!=='relation'||!String(r.tags?.type).startsWith('restriction')||g.handlesVia?.(r)) continue;
            const parts=r.members||[];
            const from=parts.find(m=>m.role==='from'&&m.type==='way')?.ref;
            const to=parts.find(m=>m.role==='to'&&m.type==='way')?.ref;
            const via=parts.find(m=>m.role==='via'&&m.type==='node')?.ref;
            const kind=r.tags['restriction:motorcar']||r.tags['restriction:motor_vehicle']||r.tags.restriction;
            if (!g.nodes.has(via)||!ways.get(from)?.nodes?.includes(via)||!ways.get(to)?.nodes?.includes(via)
                    ||String(kind).startsWith('only_')&&(kind==='only_u_turn'||g.outgoing(via).filter(e=>e.way===to).length!==1)){
                for (const member of parts) if (member.type==='way') withheld.add(member.ref);
                if (via!=null) blocked.add(via);
            }
        }
        const flags=new Uint8Array(g.edges.length);
        let latitude=0,maxSpeed=0;
        for (const e of g.edges) {
            if (withheld.has(e.way)||blocked.has(e.from)||blocked.has(e.to)) flags[e.id]|=1;
            if (e.toll||paidWays.has(e.way)||paid.has(e.from)||paid.has(e.to)) flags[e.id]|=2;
            latitude=Math.max(latitude,Math.abs(e.a[1]),Math.abs(e.b[1]));
            maxSpeed=Math.max(maxSpeed,e.length/e.seconds);
        }
        const prepared={covered,flags,scale:Math.cos(latitude*Math.PI/180),maxSpeed};
        cache.set(g,prepared);
        return prepared;
    }

    function attach(g,point,heading,origin,reject) {
        const hits=g.nearby(point), best=hits[0];
        if (!best||best.distance>(origin?12:18)) return reject('distant-road');
        // Do not let a heading or toll filter snap across to another street.
        // Never trim even a short adjoining segment to buy travel time.
        const same=h=>h.edge.way===best.edge.way&&G.distance(h.point,best.point)<.001;
        function continuation(h) {
            const a=best.edge,b=h.edge;
            if (!a.name||a.name!==b.name||a.highway!==b.highway||a.toll!==b.toll) return false;
            const node=[a.from,a.to].find(n=>n===b.from||n===b.to);
            if (node===undefined||g.outgoing(node).some(e=>e.way!==a.way&&e.way!==b.way)) return false;
            const left=a.from===node?a.b:a.a, right=b.from===node?b.b:b.a;
            const middle=g.nodes.get(node);
            return Math.abs((G.bearing(left,middle)-G.bearing(middle,right)+540)%360-180)<15;
        }
        if (hits.some(h=>!same(h)&&h.distance<best.distance+4&&
                (h.edge.way!==best.edge.way||G.distance(h.point,best.point)>5)&&!continuation(h))) return reject('ambiguous-road');
        const matches=hits.filter(h=>same(h)&&(origin?1-h.t:h.t)*h.edge.length>.1&&
            (heading==null||Math.abs((heading-h.edge.heading+540)%360-180)<=50));
        return matches.length?matches:reject('no-forward-snap');
    }

    // Directed A*. State includes the incoming edge so reaching the same
    // junction from a different street cannot bypass a turn restriction.
    // Scale longitude at the graph's most extreme latitude, then use the
    // graph's maximum speed. End projections may differ by up to one metre.
    function quickest(g,starts,ends,tollFree,{flags,scale,maxSpeed},retry=null) {
        const queue=new G.Heap(), cost=new Map(), goals=new Map(ends.map(h=>[h.edge.id,h]));
        const target=ends[0].point;
        let winner=null, remaining=60000;
        function visit(previous,edge,t=0,origin=edge.a) {
            if (tollFree&&(flags[edge.id]&2)) return;
            if (retry&&(flags[edge.id]&1)) return;
            const at=previous?previous.time+delay(previous.edge,edge):0;
            const goal=goals.get(edge.id);
            if (goal&&goal.t>=t) {
                const time=at+edge.seconds*(goal.t-t);
                if ((!winner||time<winner.time)&&(!retry||time<=retry.ceiling&&retry.inside(edge,origin,goal.point)))
                    winner={time,previous,edge};
            }
            const time=at+edge.seconds*(1-t);
            if (time>=(cost.get(edge.id)??Infinity)) return;
            const bound=Math.max(0,111195*Math.hypot((edge.b[0]-target[0])*scale,edge.b[1]-target[1])-1)/maxSpeed;
            if (winner&&time+bound>=winner.time) return;
            if (retry&&(time+bound>retry.ceiling||!retry.inside(edge,origin,edge.b)))return;
            queue.push({time,cost:time+bound,previous,edge});
            cost.set(edge.id,time);
        }
        for (const h of starts) visit(null,h.edge,h.t,h.point);
        while (queue.items.length) {
            const state=queue.pop();
            if (winner&&state.cost>=winner.time) break;
            if (cost.get(state.edge.id)!==state.time) continue;
            if (--remaining===0) return null;
            for (const e of g.outgoing(state.edge.to)) if (g.permitted(state.edge,e)) visit(state,e);
        }
        if (!winner) return null;
        const ids=[];
        for (let p=winner;p;p=p.previous) ids.push(p.edge.id);
        return {ids:ids.reverse(),time:winner.time};
    }

    function maneuver(g,previous,e) {
        if (!previous) return {type:'depart'};
        const angle=turn(previous,e), abs=Math.abs(angle);
        if (abs>145) return false;
        const branches=g.outgoing(e.from).filter(other=>other!==e&&!other.service&&g.permitted(previous,other));
        if (branches.some(x=>Math.abs(turn(e,x))<12)) return false;
        if (abs<38) {
            const forks=branches.filter(x=>Math.abs(turn(previous,x))<38);
            if (forks.length>1) return false;
            if (forks.length) return {type:'fork',modifier:turn(e,forks[0])>0?'slight left':'slight right'};
        }
        if (!branches.length&&(previous.way===e.way||previous.name===e.name)) return null;
        if (previous.way===e.way&&abs<25) return null;
        if (abs<20) return previous.name===e.name?null:{type:'new name',modifier:'straight'};
        const side=angle>0?'right':'left';
        return {type:'turn',modifier:abs<40?'slight '+side:abs>120?'sharp '+side:side};
    }

    function certify(g,prepared,ids,starts,ends,tollFree,reject,retry) {
        if (!ids?.length||ids.length>1800) return reject('route-size');
        const first=starts.find(h=>h.edge.id===ids[0]), last=ends.find(h=>h.edge.id===ids.at(-1));
        if (!first||!last) return reject('snap-mismatch');
        const coordinates=[first.point], steps=[], seen=new Set();
        let distance=0,duration=0,previous=null;
        for (let i=0;i<ids.length;i++) {
            const e=g.edges[ids[i]];
            if (!e||(prepared.flags[e.id]&(tollFree?3:1))) return reject('unsupported-road');
            if (seen.has(e.from)) return reject('route-loop');
            seen.add(e.from);
            if (previous&&(previous.to!==e.from||!g.permitted(previous,e))) return reject('turn-restriction');
            const a=coordinates.at(-1),b=i===ids.length-1?last.point:e.b;
            const fraction=(i===ids.length-1?last.t:1)-(i===0?first.t:0);
            const meters=fraction*e.length,seconds=fraction*e.seconds+(previous?delay(previous,e):0);
            if (!(meters>.1&&seconds>0&&prepared.covered(b))) return reject('route-coverage');
            if (retry&&!retry.inside(e,a,b))return reject('route-coverage');
            // Inside a rectangle endpoints suffice. Sparse overlapping boxes
            // need intermediate coverage checks on every segment.
            if (g.pack.boxes) for (let m=20;m<meters;m+=20)
                if (!prepared.covered([a[0]+(b[0]-a[0])*m/meters,a[1]+(b[1]-a[1])*m/meters])) return reject('route-coverage');
            const action=maneuver(g,previous,e);
            if (action===false) return reject('turn-ambiguity');
            if (action) {
                steps.push({name:e.name,ref:e.ref,highway:e.highway,distance:0,duration:0,
                    maneuver:{...action,location:a,bearing_before:previous?.heading??0,bearing_after:e.heading},
                    geometry:{type:'LineString',coordinates:[a]}});
            }
            const step=steps.at(-1);
            step.geometry.coordinates.push(b);
            step.distance+=meters;step.duration+=seconds;
            coordinates.push(b);distance+=meters;duration+=seconds;previous=e;
        }
        if (distance<50||distance>2.4*G.distance(first.point,last.point)) return reject('distance-limit');
        if (!prepared.covered(first.point)) return reject('route-coverage');
        steps.push({name:'',ref:'',distance:0,duration:0,
            geometry:{type:'LineString',coordinates:[last.point,last.point]},
            maneuver:{type:'arrive',location:last.point,bearing_before:previous.heading,bearing_after:0}});
        return {geometry:{type:'LineString',coordinates},duration,distance,legs:[{duration,distance,steps}],
            device:true,offline:false,packSavedAt:g.pack.savedAt};
    }

    function allowance(options,time){
        return Math.min(policy.limit(options.detour??'auto',time),
            Number.isFinite(options.maxExtraSec)?options.maxExtraSec:Infinity);
    }

    function alternatives(g,starts,ends,start,end,options,base,retry) {
        const {mode,weight,heading,tollFree,dateMs}=options;
        if (!['glareFree','shade'].includes(mode)||mode==='glareFree'&&weight===0||
            !Number.isFinite(dateMs)||!physics||!S) return [];
        const extra=retry?retry.ceiling-base.duration:allowance(options,base.duration);
        if (!(extra>0)) return [];
        const bins=new Map(), date=new Date(dateMs);
        function sky(t) {
            const k=Math.floor(t/15);
            if (!bins.has(k)) {
                const at=new Date(dateMs+(k*15+7.5)*1000);
                const sun=physics.spaPosition(at,(start[1]+end[1])/2,(start[0]+end[0])/2);
                bins.set(k,{sun,light:physics.birdClearSky(sun,at,{})});
            }
            return bins.get(k);
        }
        if ([0,base.duration/2,base.duration].every(t=>sky(t).sun.altitude<=0||sky(t).light.dni<80)) return [];
        const shadow=S.obstacles(g,date);
        const score=(e,t,p)=>{
            const {sun,light}=sky(t);
            if (sun.altitude<=0||light.dni<80) return {};
            const shaded=shadow(p,sun);
            return {glare:physics.drivingGlare(e.heading,sun,light,shaded).glareRisk,
                direct:Math.min(1,light.dni/600)*(1-shaded)};
        };
        const scoped={...g,snap:p=>p===start?starts:ends};
        return S.search(scoped,start,end,score,{mode,heading,tollFree,weight,maxSeconds:base.duration+extra,
            robust:true,shiftSec:300,scoreBucketSec:15,includeEdgeIds:true});
    }

    function plan(g,start,end,options={}) {
        function reject(reason) {options.onDecision?.(reason);return null;}
        if (!valid(start)||!valid(end)||!g?.pack||options.heading!=null&&
            (!Number.isFinite(options.heading)||options.heading<0||options.heading>=360)) return reject('invalid-location');
        const prepared=prepare(g);
        if (!prepared?.covered(start)||!prepared.covered(end)) return reject('no-coverage');
        const starts=attach(g,start,options.heading,true,reject),ends=starts&&attach(g,end,null,false,reject);
        if (!starts||!ends) return null;
        let fastest=quickest(g,starts,ends,!!options.tollFree,prepared);
        if (!fastest) return reject('no-connected-path');
        let reason,retry;
        const check=(ids,miss=()=>null)=>certify(g,prepared,ids,starts,ends,!!options.tollFree,miss,retry);
        let base=check(fastest.ids,r=>{reason=r;return null;});
        if (!base) {
            if (!g.pack.boxes||!['route-coverage','unsupported-road'].includes(reason))return reject(reason);
            const referenceSec=fastest.time,limitSec=Math.min(60,.1*referenceSec,allowance(options,referenceSec));
            if (!(limitSec>0))return reject(reason);
            // Keep all snap choices and the original junction topology for
            // certification. Only this second A* search prunes unsafe edges.
            const memo=new Uint8Array(g.edges.length);
            retry={referenceSec,limitSec,ceiling:referenceSec+limitSec,inside:(edge,a,b)=>{
                if (a!==edge.a||b!==edge.b)return prepared.covered.segment(a,b);
                if (!memo[edge.id])memo[edge.id]=prepared.covered.segment(a,b)?1:2;
                return memo[edge.id]===1;
            }};
            fastest=quickest(g,starts,ends,!!options.tollFree,prepared,retry);
            if (!fastest)return reject(reason);
            base=check(fastest.ids,reject);
            if (!base)return null;
            if (base.duration>retry.ceiling||base.duration<referenceSec-.001)return reject('time-mismatch');
        }
        if (Math.abs(base.duration-fastest.time)>.001) return reject('time-mismatch');
        const routes=[base],keys=new Set([fastest.ids.join(',')]);
        const labels=alternatives(g,starts,ends,start,end,options,base,retry);
        for (const l of labels) {
            if (!l.edgeIds||keys.has(l.edgeIds.join(','))) continue;
            const route=check(l.edgeIds);
            if (!route||Math.abs(route.duration-l.time)>.001||route.duration<base.duration-.001||
                retry&&route.duration>retry.ceiling) continue;
            routes.push(route);keys.add(l.edgeIds.join(','));
            if (routes.length===3) break;
        }
        const coords=base.geometry.coordinates;
        options.onDecision?.('ready');
        return {routes,waypoints:[{location:coords[0],distance:G.distance(start,coords[0])},
            {location:coords.at(-1),distance:G.distance(end,coords.at(-1))}],
            source:'device',packSavedAt:g.pack.savedAt,
            ...(retry?{corridorRetry:{reason,referenceSec:retry.referenceSec,limitSec:retry.limitSec,
                extraSec:base.duration-retry.referenceSec}}:{})};
    }
    return {plan};
});
