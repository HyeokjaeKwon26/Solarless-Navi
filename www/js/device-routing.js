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
        // Cover the complete segment with overlapping intervals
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

    const ring=t=>t?.junction==='roundabout'||t?.junction==='circular';
    const express=e=>e.highway==='motorway'||e.highway==='trunk';
    const directed=t=>['yes','true','1','-1'].includes(t['oneway:motorcar']||t['oneway:motor_vehicle']||t.oneway);
    // Only admit a single directed cycle with all its links in the pack.
    // The winding of the actual ring determines the icon, even for short arcs.
    function circles(g,ways,covered) {
        const next=new Map(),inCount=new Map(),side=new Map(),seen=new Set();
        for(const e of g.edges)if(ring(ways.get(e.way).tags)){
            next.set(e.from,next.has(e.from)?null:e);
            inCount.set(e.to,(inCount.get(e.to)||0)+1);
        }
        for(const start of next.values()){
            if(!start||seen.has(start))continue;
            const path=[];
            let e=start,area=0;
            while(e&&!seen.has(e)&&inCount.get(e.from)===1&&path.length<256&&covered.segment(e.a,e.b)){
                seen.add(e);path.push(e);
                area+=(e.a[0]-start.a[0])*(e.b[1]-start.a[1])-(e.b[0]-start.a[0])*(e.a[1]-start.a[1]);
                e=next.get(e.to);
            }
            if(e===start&&path.length>=3&&area!==0)for(const link of path)side.set(link.id,area>0?'right':'left');
        }
        return side;
    }

    function prepare(g) {
        if (cache.has(g)) return cache.get(g);
        const covered=coverage(g.pack);
        if (!covered) return null;
        const withheld=new Set(), blocked=new Set(), paid=new Set(),paidWays=new Set(),ways=new Map();
        for (const item of g.pack.elements) {
            const t=item.tags;
            if (!t) continue;
            const keys=Object.keys(t), toll=keys.some(k=>/^toll(:|$)/.test(k)&&t[k]!=='no');
            // Standard passenger car. Keep any explicit numeric, unknown,
            // below-default or conditional clearance/weight restriction.
            const denied=keys.some(k=>k!=='maxweight:hgv'&&!(k==='maxheight'&&t[k]==='default')&&/^(maxheight|maxwidth|maxlength|maxweight|maxaxleload|access:|motor_vehicle:|motorcar:|vehicle:)|:conditional$/.test(k));
            if (item.type==='way'&&t.highway) {
                ways.set(item.id,item);
                if (toll) paidWays.add(item.id);
                const urbanSpeed=/^\d+(?:\.\d+)?(?: mph)?$/.test(t.maxspeed)&&
                    parseFloat(t.maxspeed)*(String(t.maxspeed).endsWith(' mph')?1.609344:1)<=50;
                const local=t.highway==='service';
                const ramp=/_link$/.test(t.highway);
                const fast=t.highway==='motorway'||t.highway==='trunk'&&!urbanSpeed;
                if (denied||t.service&&!local||local&&(t.area==='yes'||t.service&&!/^(driveway|parking_aisle|alley)$/.test(t.service))||
                    t.construction||t.busway==='lane'&&t.bus==='designated'||t.hov==='designated'||
                    (fast||ramp||t.motorroad==='yes')&&(!directed(t)||!(t.ref||t.destination||t['destination:ref']||!ramp&&t.name))||
                    !item.nodes?.every(n=>g.nodes.has(n))) withheld.add(item.id);
            } else if (item.type==='node') {
                if (denied||t.highway==='mini_roundabout'||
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
        const flags=new Uint8Array(g.edges.length),circle=circles(g,ways,covered);
        let latitude=0,maxSpeed=0;
        for (const e of g.edges) {
            if (withheld.has(e.way)||blocked.has(e.from)||blocked.has(e.to)||ring(ways.get(e.way).tags)&&!circle.has(e.id)) flags[e.id]|=1;
            if (e.toll||paidWays.has(e.way)||paid.has(e.from)||paid.has(e.to)) flags[e.id]|=2;
            latitude=Math.max(latitude,Math.abs(e.a[1]),Math.abs(e.b[1]));
            maxSpeed=Math.max(maxSpeed,e.length/e.seconds);
        }
        const prepared={covered,flags,circle,ways,scale:Math.cos(latitude*Math.PI/180),maxSpeed,
            chains:new Int32Array(g.edges.length),coverageMemo:new Uint8Array(g.edges.length)};
        cache.set(g,prepared);
        return prepared;
    }

    function attach(g,point,heading,origin,reject) {
        const hits=g.nearby(point), best=hits[0];
        if (!best||best.distance>(origin?12:18)) return reject('distant-road');
        // Do not let a heading or toll filter snap across to another street.
        // Never trim even a short adjoining segment to buy travel time.
        const same=h=>h.edge.way===best.edge.way&&G.distance(h.point,best.point)<.001;
        const shared=h=>[best.edge.from,best.edge.to].find(n=>n===h.edge.from||n===h.edge.to);
        const aligned=h=>heading==null||Math.abs((heading-h.edge.heading+540)%360-180)<=50;
        const usable=h=>(origin?1-h.t:h.t)*h.edge.length>.1&&aligned(h);
        const atNode=h=>{
            const n=shared(h);
            return n!==undefined&&G.distance(g.nodes.get(n),best.point)<=.1&&G.distance(g.nodes.get(n),h.point)<=.1;
        };
        // Near a junction, other arms often project onto the same node.
        // Retain the closest segment including its fractional traversal.
        // Disconnected crossings and parallel streets never qualify.
        function adjacent(h,neighbor=true){
            const n=shared(h);
            if(best.distance>.4||h.distance<best.distance+.15)return false;
            // A tightly sampled arm can yield several projections around
            // the same joint. Only discard the farther one if it actually
            // touches the nearer segment of that arm, never by name or ID alone.
            if(n===undefined)return neighbor&&hits.some(q=>q.edge.way===h.edge.way&&q.distance<h.distance&&
                (q.edge.to===h.edge.from||q.edge.from===h.edge.to)&&adjacent(q,false));
            const node=g.nodes.get(n);
            if(G.distance(node,best.point)>4)return false;
            if(G.distance(node,h.point)<.1)return true;
            const angle=Math.abs(turn(best.edge,h.edge));
            return origin&&heading!=null&&angle>40&&angle<140&&
                Math.abs((heading-best.edge.heading+540)%360-180)<12&&G.distance(node,h.point)<2;
        }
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
                (h.edge.way!==best.edge.way||G.distance(h.point,best.point)>5)&&!continuation(h)&&!atNode(h)&&!adjacent(h)&&
                !(shared(h)!==undefined&&best.distance<.8&&h.distance>best.distance+1.5))) return reject('ambiguous-road');
        const matches=hits.filter(h=>(same(h)||atNode(h))&&usable(h));
        if(origin&&matches.some(h=>h.edge.way!==best.edge.way)&&new Set(matches.map(h=>h.edge.to)).size>1)return reject('ambiguous-road');
        return matches.length?matches:reject('no-forward-snap');
    }

    // Directed A*. State includes the incoming edge so reaching the same
    // junction from a different street cannot bypass a turn restriction.
    // Scale longitude at the graph's most extreme latitude, then use the
    // graph's maximum speed. End projections may differ by up to one metre.
    function quickest(g,starts,ends,tollFree,{flags,scale,maxSpeed,chains},retry=null) {
        const queue=new G.Heap(), cost=new Map(), goals=new Map(ends.map(h=>[h.edge.id,h]));
        const target=ends[0].point;
        let winner=null, remaining=60000,skipped=0,expanded=0;
        // Lower tier: cache mandatory continuations only. No distance, turn,
        // intermediate goal, or policy check is elided by the upper tier.
        function continuation(e){
            const known=chains[e.id];
            if(known)return known;
            let single=-1;
            for(const next of g.outgoing(e.to))if(g.permitted(e,next)){
                if(single>0){single=-1;break;}
                single=next.id+1;
            }
            return chains[e.id]=single;
        }
        function visit(previous,edge,t=0,origin=edge.a) {
          for(;;){
            if (tollFree&&(flags[edge.id]&2)) return;
            if (retry&&(flags[edge.id]&1)) return;
            const restriction=g.advance?.(previous?.restriction,previous?.edge,edge);
            if(restriction===false)return;
            const key=restriction?edge.id+'|'+restriction.key:edge.id;
            const at=previous?previous.time+delay(previous.edge,edge):0;
            const goal=goals.get(edge.id);
            if (goal&&goal.t>=t) {
                const time=at+edge.seconds*(goal.t-t);
                if ((!winner||time<winner.time)&&(!retry||time<=retry.ceiling&&retry.inside(edge,origin,goal.point)))
                    winner={time,previous,edge};
            }
            const time=at+edge.seconds*(1-t);
            if (time>=(cost.get(key)??Infinity)) return;
            const bound=Math.max(0,111195*Math.hypot((edge.b[0]-target[0])*scale,edge.b[1]-target[1])-1)/maxSpeed;
            if (winner&&time+bound>=winner.time) return;
            if (retry&&(time+bound>retry.ceiling||!retry.inside(edge,origin,edge.b)))return;
            const item={time,cost:time+bound,previous,edge,restriction,key};
            cost.set(key,time);
            const id=continuation(edge);
            if(id<0){queue.push(item);return;}
            if(--remaining<=0)return;
            skipped++;previous=item;edge=g.edges[id-1];t=0;origin=edge.a;
          }
        }
        for (const h of starts) visit(null,h.edge,h.t,h.point);
        while (queue.items.length) {
            const state=queue.pop();
            if (winner&&state.cost>=winner.time) break;
            if (cost.get(state.key)!==state.time) continue;
            if (--remaining<=0) return null;
            expanded++;
            for (const e of g.outgoing(state.edge.to)) if (g.permitted(state.edge,e)) visit(state,e);
        }
        if (!winner||remaining<=0) return null;
        const ids=[];
        for (let p=winner;p;p=p.previous) ids.push(p.edge.id);
        return {ids:ids.reverse(),time:winner.time,expanded,skipped};
    }

    function maneuver(g,previous,e) {
        if (!previous) return {type:'depart'};
        const angle=turn(previous,e), abs=Math.abs(angle);
        if (abs>145) return false;
        const branches=g.outgoing(e.from).filter(other=>other!==e&&!other.service&&g.permitted(previous,other));
        // On a divided highway, an exit can split at a very shallow angle.
        // Require one identifiable mainline and one distinct signed ramp.
        if(express(previous)&&branches.length===1&&e.ramp!==branches[0].ramp){
            const main=e.ramp?branches[0]:e,ramp=e.ramp?e:branches[0];
            const split=turn(main,ramp);
            const tags=cache.get(g)?.ways.get(ramp.way)?.tags;
            if(express(main)&&previous.name&&main.name===previous.name&&Math.abs(turn(previous,main))<20&&
                (tags?.destination||tags?.ref||tags?.['destination:ref'])&&Math.abs(split)>=5&&Math.abs(split)<45)
                return {type:e.ramp?'off ramp':'fork',modifier:(split>0)===e.ramp?'slight right':'slight left'};
        }
        if (branches.some(x=>Math.abs(turn(e,x))<12)) return false;
        if(e.ramp&&!previous.ramp){
            const diff=branches.length===1?turn(branches[0],e):angle;
            if(!diff||branches.length>1&&branches.some(x=>Math.abs(turn(previous,x))<38))return false;
            return {type:express(previous)?'off ramp':'on ramp',modifier:diff>0?'slight right':'slight left'};
        }
        if(previous.ramp&&express(e)&&!branches.length&&abs>5&&abs<60)
            return {type:'merge',modifier:angle>0?'slight right':'slight left'};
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

    function roundabout(g,prepared,ids,index){
        let count=0;
        for(let j=index;j<ids.length-1;j++){
            const e=g.edges[ids[j]],next=g.edges[ids[j+1]];
            const exits=g.outgoing(e.to).filter(x=>!prepared.circle.has(x.id)&&g.permitted(e,x)&&!x.service);
            if(exits.length>1||exits.some(x=>prepared.flags[x.id]&1))return null;
            count+=exits.length;
            if(!prepared.circle.has(next.id)){
                if(exits[0]!==next)return null;
                return {name:next.name,ref:next.ref,exit:count,side:prepared.circle.get(e.id)};
            }
        }
        return null;
    }

    function certify(g,prepared,ids,starts,ends,tollFree,reject,retry,heading) {
        if (!ids?.length||ids.length>1800) return reject('route-size');
        const first=starts.find(h=>h.edge.id===ids[0]), last=ends.find(h=>h.edge.id===ids.at(-1));
        if (!first||!last) return reject('snap-mismatch');
        const onCircle=prepared.circle.has(ids[0]);
        // For a fix already on a known one-way ring, announce the upcoming
        // exit at its actual position. Never invent a missing entry or ordinal.
        if (prepared.circle.has(ids.at(-1))||onCircle&&(!Number.isFinite(heading)||
            Math.abs((heading-first.edge.heading+540)%360-180)>25||!roundabout(g,prepared,ids,0)))
            return reject('partial-circle');
        const coordinates=[first.point], steps=[], seen=new Set();
        let restriction=null;
        let distance=0,duration=0,previous=null,street=false,finalAccess=false,access=0;
        for (let i=0;i<ids.length;i++) {
            const e=g.edges[ids[i]];
            if (!e||(prepared.flags[e.id]&(tollFree?3:1))) return reject('unsupported-road');
            restriction=g.advance?.(restriction,previous,e);
            if(restriction===false)return reject('turn-restriction');
            if (seen.has(e.from)) return reject('route-loop');
            seen.add(e.from);
            if (previous&&(previous.to!==e.from||!g.permitted(previous,e))) return reject('turn-restriction');
            const a=coordinates.at(-1),b=i===ids.length-1?last.point:e.b;
            const fraction=(i===ids.length-1?last.t:1)-(i===0?first.t:0);
            const meters=fraction*e.length,seconds=fraction*e.seconds+(previous?delay(previous,e):0);
            // A public driveway may reach a pin, never bridge two streets.
            if(e.service){
                if(street)finalAccess=true;
                access+=meters;
                if(access>250)return reject('unsupported-road');
            }else{
                if(finalAccess)return reject('unsupported-road');
                street=true;access=0;
            }
            if (!(meters>.1&&seconds>0&&prepared.covered(b))) return reject('route-coverage');
            if (g.pack.boxes&&!prepared.covered.segment(a,b))return reject('route-coverage');
            const onRing=prepared.circle.has(e.id),wasRing=prepared.circle.has(previous?.id);
            const entry=i&&onRing&&!wasRing?roundabout(g,prepared,ids,i):null;
            if(i&&onRing&&!wasRing&&!entry)return reject('turn-ambiguity');
            const action=!i?{type:'depart'}:entry?{type:'roundabout',exit:entry.exit}:onRing?null:
                wasRing?{type:'exit roundabout'}:maneuver(g,previous,e);
            if (action===false) return reject('turn-ambiguity');
            if (action) {
                const t=prepared.ways.get(e.way).tags;
                const destinations=[t['destination:ref'],t.destination].filter(Boolean).join(' · ');
                steps.push({name:entry?.name??e.name,ref:entry?.ref??e.ref,highway:e.highway,distance:0,duration:0,
                    ...(entry?{driving_side:entry.side}:{}),...(destinations?{destinations}:{}),
                    ...(t['junction:ref']?{exits:t['junction:ref']}:{}),
                    maneuver:{...action,location:a,bearing_before:previous?.heading??0,bearing_after:e.heading},
                    geometry:{type:'LineString',coordinates:[a]}});
            }
            const step=steps.at(-1);
            step.geometry.coordinates.push(b);
            step.distance+=meters;step.duration+=seconds;
            coordinates.push(b);distance+=meters;duration+=seconds;previous=e;
        }
        if(!street)return reject('unsupported-road');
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

    function alternatives(g,starts,ends,start,end,options,base,retry,prepared,fastest) {
        const {mode,weight,heading,tollFree,dateMs}=options;
        if (Date.now()+35>=options.solarDeadline)return [];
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
        const access=starts.some(h=>h.edge.service)||ends.some(h=>h.edge.service);
        const mask=tollFree?3:1;
        const scoped={...g,snap:p=>p===start?starts:ends,solarAllowed:e=>{
            if(prepared.flags[e.id]&mask||e.service&&!access)return false;
            const memo=prepared.coverageMemo;
            if(!memo[e.id])memo[e.id]=prepared.covered.segment(e.a,e.b)?1:2;
            return memo[e.id]===1;
        }};
        return S.search(scoped,start,end,score,{mode,heading,tollFree,weight,maxSeconds:base.duration+extra,
            robust:true,shiftSec:300,scoreBucketSec:15,includeEdgeIds:true,
            solarDeadline:options.solarDeadline,focus:mode==='shade'?2.8:1.65,
            baseline:new Set(fastest.ids)});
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
        const check=(ids,miss=()=>null)=>certify(g,prepared,ids,starts,ends,!!options.tollFree,miss,retry,options.heading);
        let base=check(fastest.ids,r=>{reason=r;return null;});
        if (!base) {
            if (!g.pack.boxes||!['route-coverage','unsupported-road'].includes(reason))return reject(reason);
            const referenceSec=fastest.time,limitSec=Math.min(60,.1*referenceSec,allowance(options,referenceSec));
            if (!(limitSec>0))return reject(reason);
            // Keep all snap choices and the original junction topology for
            // certification. Only this second A* search prunes unsafe edges.
            const memo=prepared.coverageMemo;
            retry={referenceSec,limitSec,ceiling:referenceSec+limitSec,inside:(edge,a,b)=>{
                if(edge.service&&!starts.some(s=>s.edge.service)&&!ends.some(s=>s.edge.service))return false;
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
        const labels=alternatives(g,starts,ends,start,end,options,base,retry,prepared,fastest);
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
            search:{expanded:fastest.expanded,chainHops:fastest.skipped},
            ...(retry?{corridorRetry:{reason,referenceSec:retry.referenceSec,limitSec:retry.limitSec,
                extraSec:base.duration-retry.referenceSec}}:{})};
    }
    return {plan,prime:g=>{prepare(g);}};
});
