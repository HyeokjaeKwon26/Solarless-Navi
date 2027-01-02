/* Foreground, motorcar-only routes on a complete local OSM area. All paths
 * pass the same directed edge/coverage gate, including solar alternatives.
 * The ordinary route analyser still handles weather, ETA, and final ranking. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(
        require('./road-network'), require('./sun-paths'), require('./detour-policy'), require('./solar-physics'), require('./device-endpoints'), require('./moving-recovery'));
    else root.DeviceRouting = factory(root.RoadGraph, root.SunPaths, root.DetourPolicy, root.SolarPhysics, root.DeviceEndpoints, root.MovingRecovery);
})(typeof self !== 'undefined' ? self : globalThis, function (G, S, policy, physics, endpoints, moving) {
    'use strict';
    const turn = (a,b) => ((b.heading-a.heading+540)%360)-180;
    const delay = (a,b) => Math.abs(turn(a,b))>40 ? 3 : 0;
    const valid = p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[1])<=75&&Math.abs(p[0])<180;
    const cache = new WeakMap();
    const speculativeMinimum=new WeakMap();
    function reciprocal(g,e){
        if(!g.outgoing(e.to).some(r=>r.to===e.from&&r.way===e.way))return false;
        if(!e.ref)return true;
        const mid=[(e.a[0]+e.b[0])/2,(e.a[1]+e.b[1])/2];
        // Collinear segments further along the same road project to an
        // endpoint. A parallel carriageway has longitudinal overlap.
        const along=p=>(p[0]-mid[0])*Math.cos(mid[1]*Math.PI/180)*Math.sin(e.heading*Math.PI/180)+
            (p[1]-mid[1])*Math.cos(e.heading*Math.PI/180);
        return !g.nearby(mid).some(({edge:x,distance})=>x.way!==e.way&&x.ref===e.ref&&
            x.highway==='trunk'&&distance<22&&x.from!==e.from&&x.to!==e.to&&x.from!==e.to&&x.to!==e.from&&
            Math.abs(Math.sin(turn(e,x)*Math.PI/180))<.35&&along(x.a)*along(x.b)<=0);
    }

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
    const directed=t=>['yes','-1'].includes(G.motorcarDirection(t));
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

    // A through road must have affirmative two-way evidence. A missing
    // oneway tag alone is never sufficient for the major-road exception.
    function twoWay(t) {
        const f=t['lanes:forward'],b=t['lanes:backward'];
        const counted=/^[1-9]$/.test(f)&&/^[1-9]$/.test(b)&&Number(f)+Number(b)===Number(t.lanes);
        // A posted urban two-way street may have a total lane count only.
        // This grants a direction, never a specific lane recommendation.
        const explicit=t.oneway==='no'&&t.ref&&t.name&&f==null&&b==null&&/^[246]$/.test(t.lanes)&&
            !t.tunnel&&!t.bridge&&!t.layer&&!t.expressway&&!t.divided&&!t.placement&&!t.separation&&!t.proposed&&
            (!t.surface||/^(asphalt|paved|concrete)$/.test(t.surface))&&
            /^\d+(?:\.\d+)?(?: mph)?$/.test(t.maxspeed)&&parseFloat(t.maxspeed)>0&&
            parseFloat(t.maxspeed)*(String(t.maxspeed).endsWith(' mph')?1.609344:1)<=60&&
            !Object.keys(t).some(k=>/^(lanes:|oneway:|maxspeed:(forward|backward)|turn:lanes)/.test(k));
        return t.highway==='trunk'&&!!(t.name||t.ref)&&
            [undefined,'no'].includes(G.motorcarDirection(t))&&
            (counted||explicit)&&
            !t.junction&&!t.motorroad&&!t.median&&!t.divider&&!t.dual_carriageway&&
            !Object.keys(t).some(k=>/reversible|conditional|toll|both_ways|^(oneway:lanes|busway|hov|access:)/.test(k));
    }
    // An unsigned local link can be identified by a continuous street name
    // only when there is a unique, same-level exit. Do not invent a sign.
    function localLink(g,item,continuations){
        // The shape and direction must agree with the street after the link.
        const t=item.tags;
        if(!/^(primary|secondary|tertiary)_link$/.test(t.highway)||t.name!=null&&!t.name.trim()||
            !directed(t)||t.lanes!=='1'||t.junction||t.motorroad||t.bridge||t.tunnel||
            t.toll||t.hov||t.busway||item.nodes.length<2||item.nodes.length>25)return false;
        const ids=item.nodes;
        const reverse=G.motorcarDirection(t)==='-1';
        let last,meters=0;
        for(let i=1;i<ids.length;i++){
            const j=reverse?ids.length-i:i-1, next=ids[j+(reverse?-1:1)];
            const choices=g.outgoing(ids[j]).filter(e=>e.way===item.id&&e.to===next);
            if(choices.length!==1||i>1&&g.outgoing(ids[j]).length!==1)return false;
            last=choices[0];meters+=last.length;
            if(meters>125||last.transitLane)return false;
        }
        const exits=g.outgoing(last.to).filter(e=>g.permitted(last,e));
        const x=exits[0];
        if(exits.length!==1||x.ramp||x.service||express(x)||x.bridge||x.tunnel||
            x.layer!==last.layer||Math.abs(turn(last,x))>=35)return false;
        if(t.name)return x.name===t.name;
        // An entirely unnamed connector is usable only as the short
        // middle of a through movement. Validate the inbound arm below.
        if(!x.name||x.transitLane||meters>75||Math.abs(turn(last,x))>=12)return false;
        continuations.set(item.id,x);
        return true;
    }

    // Identify a short unsigned turn by the street it actually reaches.
    // Keep the required successor of each way. In particular, the other
    // carriageway crossing a median is NOT another certified destination.
    function downstreamLinks(g,p,candidates){
        const links=new Map(),result=new Map();
        const ground=x=>!x.transitLane&&!x.bridge&&!x.tunnel&&!x.service&&
            groundLevel(p.ways.get(x.way).tags)&&p.covered.segment(x.a,x.b);
        for(const w of candidates){
            const t=w.tags;
            if(!/^(trunk|primary|secondary|tertiary)_link$/.test(t.highway)||!directed(t)||t.name!=null||
                t.motorroad||t.junction||t.hov||t.expressway||t.busway||t.area||t.toll||
                t.lanes!=null&&t.lanes!=='1'||w.nodes.length<2||w.nodes.length>25||
                p.reasons.get(w.id)!=='unsigned-link'||
                Object.keys(t).some(k=>/^(destination:|turn:|junction:|lanes:|access:|toll:)/.test(k)))continue;
            // Where the lane count is missing, or on a trunk connector,
            // require an explicit low speed. Never extrapolate motorway signs.
            if(t.maxspeed||t.lanes!=='1'||t.highway==='trunk_link'){
                if(!/^\d+(?:\.\d+)?(?: mph)?$/.test(t.maxspeed)||parseFloat(t.maxspeed)<=0||
                    parseFloat(t.maxspeed)*(String(t.maxspeed).endsWith(' mph')?1.609344:1)>50)continue;
            }
            const ids=G.motorcarDirection(t)==='-1'?[...w.nodes].reverse():w.nodes;
            let first,last,meters=0;
            for(let i=1;i<ids.length;i++){
                const out=g.outgoing(ids[i-1]),x=out.find(q=>q.way===w.id&&q.to===ids[i]);
                if(!x||!ground(x)||p.blocked.has(x.from)||p.blocked.has(x.to)||p.flags[x.id]&2||
                    last&&(out.length!==1||Math.abs(turn(last,x))>25||!g.permitted(last,x)))break;
                first??=x;last=x;meters+=x.length;
            }
            if(!last||last.to!==ids.at(-1)||new Set(ids).size!==ids.length||meters>75)continue;
            const exits=g.outgoing(last.to),forward=exits.filter(x=>Math.abs(turn(last,x))<=25);
            if(forward.length!==1||exits.length>2)continue;
            const next=forward[0],across=exits.find(x=>x!==next);
            if(!g.permitted(last,next)||!ground(next)||next.layer!==last.layer)continue;
            if(across&&(!next.ramp||across.highway!=='trunk'||p.flags[across.id]||!ground(across)||
                !directed(p.ways.get(across.way).tags)||Math.abs(turn(last,across))<60))continue;
            links.set(w.id,{first,next,meters,across});
        }
        for(const [id,link] of links){
            let current=link,total=link.meters;
            for(let n=1;n<=3;n++){
                const x=current.next;
                if(!x.ramp){
                    const t=p.ways.get(x.way).tags;
                    if(!p.flags[x.id]&&!express(x)&&!t.motorroad&&!t.junction&&normalized(t.name)&&
                        Math.abs(turn(link.first,x))<45)result.set(id,{...link,target:x});
                    break;
                }
                current=links.get(x.way);
                if(!current||x!==current.first||current.across||(total+=current.meters)>75)break;
            }
        }
        if(result.size)for(const e of g.edges)if(result.has(e.way))p.extended[e.id]&=~1;
        return result;
    }

    // Test a distance exception with an independent lower bound. For
    // confirmed moving approaches keep the incoming edge so prohibited
    // turns cannot be counted as shortcuts. Continue to ignore costs,
    // via-way constraints and penalties for this optimistic proof.
    // Only reject on exhaustion. No path from this probe is used for guidance.
    function directedDistanceRequired(g,starts,ends,ids,straight,length,deadline,confirmed){
        if(straight<150||straight>1500||length>3*straight||length>4500||
            length-2.4*straight>600||Date.now()>=deadline)return false;
        let directional=false;
        for(const id of ids){
            const e=g.edges[id];
            if(e.service||e.ramp||express(e))return false;
            if(!g.outgoing(e.to).some(x=>x.to===e.from))directional=true;
        }
        if(!directional)return false;
        const goals=new Map(ends.map(h=>[h.edge.id,h.t]));
        const bound=Math.max(straight*2.4,length/1.10),queue=new G.Heap(),best=new Map();
        let winner=Infinity,visits=0;
        function visit(edge,offset,t=0){
            const goal=goals.get(edge.id);
            if(goal>=t)winner=Math.min(winner,offset+(goal-t)*edge.length);
            const cost=offset+(1-t)*edge.length;
            const node=confirmed?edge:edge.to;
            if(cost>=winner||cost>=length+.05||cost>=(best.get(node)??Infinity))return;
            best.set(node,cost);queue.push({cost,node});
        }
        for(const h of starts)visit(h.edge,0,h.t);
        while(queue.items.length){
            const {cost,node}=queue.pop();
            if(cost>=winner)break;
            if(cost!==best.get(node))continue;
            if(++visits>8000||visits%128===0&&Date.now()>=deadline)return false;
            for(const e of g.outgoing(confirmed?node.to:node))
                if(!confirmed||g.permitted(node,e))visit(e,cost);
            if(winner<bound)return false;
        }
        return winner>=bound&&winner<=length+.05;
    }

    const groundLevel=t=>(!t.layer||t.layer==='0')&&(!t.level||t.level==='0');
    // Most excluded ways are far from both fixes, so check a conservative
    // envelope before projecting any segments.
    function accessBounds(g,way,radius=12.01){
        let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
        for(const id of way.nodes){
            const p=g.nodes.get(id);
            if(!p)continue;
            west=Math.min(west,p[0]);east=Math.max(east,p[0]);
            south=Math.min(south,p[1]);north=Math.max(north,p[1]);
        }
        const dy=radius/111195,dx=dy/Math.cos(76*Math.PI/180);
        return {way,west:west-dx,east:east+dx,south:south-dy,north:north+dy};
    }
    // Keep excluded geometry solely to veto a snap. A closer driveway or
    // parallel street might otherwise disappear from nearby().
    function excludedMatch(g,point,best,mode='parking') {
        const p=prepare(g),direction=mode==='direction';
        for(const {way,west,east,south,north} of direction?p.uncertainWays:p.restrictedAccess){
            if(way.id===best?.edge.way&&best.distance<=12)return true;
            if(point[0]<west||point[0]>east||point[1]<south||point[1]>north)continue;
            for(let i=1;i<way.nodes.length;i++){
                const a=g.nodes.get(way.nodes[i-1]),b=g.nodes.get(way.nodes[i]);
                if(!a||!b)continue;
                const hit=G.projection(point,a,b);
                // Dropping a conflicting way must not let the snap jump
                // onto a parallel street at either end of the route.
                if(direction){
                    if(best&&hit.distance<best.distance+4&&G.distance(hit.point,best.point)>1)return true;
                    continue;
                }
                // Only strong negative evidence can carry over to another
                // sample. A public-road fix at a shared gate is not enough.
                if(mode==='prior'){
                    if(hit.distance<=4&&(!best||hit.distance+4<best.distance))return true;
                    continue;
                }
                if(hit.distance>12)continue;
                if(!best||best.distance>12||hit.distance+.1<best.distance)return true;
                // At the shared exit the public projection can coincide
                // with the driveway endpoint. Let ordinary origin checks
                // validate that real fix, including its travel direction.
                if(hit.distance<best.distance+4&&best.distance>1&&
                    G.distance(hit.point,best.point)>1)return true;
            }
        }
        return false;
    }

    // The current fix must already have passed attach(). A preceding fix can
    // veto a jump but never select a different start, infer an exit or draw
    // travel through a private way. No state survives the movement history.
    function courseConflict(g,start,hit,fix,options){
        const track=options.track;
        if(!fix||options.retainEdges||hit.edge.service)return;
        let prev=options.minLead.previous;
        if(Array.isArray(track)&&track.length>=2){
            const end=track.at(-1);
            if(end?.at!==fix.at||end.lng!==fix.lng||end.lat!==fix.lat)return;
            prev=track.at(-2);
        }
        if(!prev||!(fix.at>prev.at&&fix.at-prev.at<=2500)||!(prev.accuracy>0&&prev.accuracy<=10)||
            !(prev.speed>=7&&prev.speed<160)||!Number.isFinite(prev.heading)||!valid([prev.lng,prev.lat]))return;
        const pt=[prev.lng,prev.lat],p=prepare(g);
        if(!p.covered(pt))return;
        const nearest=g.nearby(pt)[0];
        if(excludedMatch(g,pt,nearest,'prior'))return 'await-public-exit';
        // A lateral jump between two overlapping, disconnected carriageways
        // is not evidence of a turn. Check actual segment interiors to keep
        // adjacent pieces of a bend and real junctions out of this guard.
        if(!nearest||nearest.distance>4||hit.distance>4)return;
        const a=nearest.edge,b=hit.edge;
        if(a.from===b.from||a.from===b.to||a.to===b.from||a.to===b.to||
            Math.abs(Math.sin(turn(a,b)*Math.PI/180))>.25)return;
        const across=G.projection(pt,b.a,b.b),back=G.projection(start,a.a,a.b);
        if([nearest,hit,across,back].every(h=>h.t>0&&h.t<1)&&
            across.distance>nearest.distance+4&&back.distance>hit.distance+4)return 'await-road-course';
    }

    function prepare(g) {
        if (cache.has(g)) return cache.get(g);
        const covered=coverage(g.pack);
        if (!covered) return null;
        const restrictedAccess=[],uncertainWays=[],unsignedLinks=[];
        const exceptions=new Set(), continuations=new Map(), reasons=new Map(), withheld=new Set(), blocked=new Set(), paid=new Set(),paidWays=new Set(),ways=new Map();
        for (const item of g.pack.elements) {
            const t=item.tags;
            if (!t) continue;
            const keys=Object.keys(t), toll=keys.some(k=>/^toll(:|$)/.test(k)&&t[k]!=='no');
            // Standard passenger car. Keep any explicit numeric, unknown,
            // below-default or conditional clearance/weight restriction.
            // maxweight:signed=no records a survey finding (no posted
            // sign). It cannot cancel a separate limit on the same way.
            const denied=keys.some(k=>!(k==='maxweight:signed'&&t[k]==='no')&&k!=='maxweight:hgv'&&!(k==='maxheight'&&t[k]==='default')&&/^(maxheight|maxwidth|maxlength|maxweight|maxaxleload|access:|motor_vehicle:|motorcar:|vehicle:)|:conditional$/.test(k));
            const conflictingAccess=['access','vehicle','motor_vehicle','motorcar'].some(k=>
                t[k]!==undefined&&!['yes','permissive','designated'].includes(t[k]));
            if (item.type==='way'&&t.highway) {
                ways.set(item.id,item);
                if (toll) paidWays.add(item.id);
                const urbanSpeed=/^\d+(?:\.\d+)?(?: mph)?$/.test(t.maxspeed)&&
                    parseFloat(t.maxspeed)*(String(t.maxspeed).endsWith(' mph')?1.609344:1)<=50;
                const local=t.highway==='service';
                const ramp=/_link$/.test(t.highway);
                const fast=t.highway==='motorway'||t.highway==='trunk'&&!urbanSpeed;
                const conflictingDirection=G.motorcarDirection(t)===null||
                    keys.some(k=>/^oneway:(vehicle|motor_vehicle|motorcar):/.test(k));
                // 18 m arrival tolerance plus the normal 4 m ambiguity test.
                if(conflictingDirection&&Array.isArray(item.nodes))uncertainWays.push(accessBounds(g,item,22.01));
                // Conditional driveways disappear from the directed graph.
                // Keep their geometry as negative evidence at the origin.
                if(local&&(!t.service||/^(driveway|parking_aisle)$/.test(t.service))&&
                    (conflictingAccess||keys.some(k=>/^(access|vehicle|motor_vehicle|motorcar):/.test(k)))&&
                    Array.isArray(item.nodes)&&groundLevel(t)&&
                    (!t.bridge||t.bridge==='no')&&(!t.tunnel||t.tunnel==='no'))restrictedAccess.push(accessBounds(g,item));
                const hard=denied||conflictingAccess||conflictingDirection||t.service&&!local||local&&(t.area==='yes'||t.service&&!/^(driveway|parking_aisle|alley)$/.test(t.service))||
                    t.construction||t.busway==='lane'&&t.bus==='designated'||t.hov==='designated'||
                    !item.nodes?.every(n=>g.nodes.has(n));
                const unsigned=(fast||ramp||t.motorroad==='yes')&&
                    (!directed(t)||!(t.ref||t.destination||t['destination:ref']||!ramp&&t.name));
                if(hard||unsigned){
                    withheld.add(item.id);
                    reasons.set(item.id,hard?(denied||conflictingAccess||conflictingDirection?'vehicle-restriction':'incomplete-or-restricted'):ramp?'unsigned-link':'missing-direction');
                    if(!hard&&(twoWay(t)||localLink(g,item,continuations)))exceptions.add(item.id);
                    if(!hard&&ramp&&!t.name)unsignedLinks.push(item);
                }
            } else if (item.type==='node') {
                if (denied||conflictingAccess||t.highway==='mini_roundabout')blocked.add(item.id);
                if (t.barrier==='toll_booth'||toll) paid.add(item.id);
            }
        }
        // RoadGraph has already handled supported via-way and timed bans
        // and excluded unsupported relations. A partial node restriction or an
        // ambiguous 'only' exit with two directions on one OSM way, also
        // cannot be certified by matching way IDs alone.
        for (const r of g.pack.elements) {
            if (r.type!=='relation'||!String(r.tags?.type).startsWith('restriction')||g.handlesVia?.(r)) continue;
            const parts=r.members||[];
            const from=parts.find(m=>m.role==='from'&&m.type==='way')?.ref;
            const to=parts.find(m=>m.role==='to'&&m.type==='way')?.ref;
            const via=parts.find(m=>m.role==='via'&&m.type==='node')?.ref;
            const kind=G.motorcarTurn(r.tags);
            if (!g.nodes.has(via)||!ways.get(from)?.nodes?.includes(via)||!ways.get(to)?.nodes?.includes(via)
                    ||String(kind).startsWith('only_')&&(kind==='only_u_turn'||g.outgoing(via).filter(e=>e.way===to).length!==1)){
                for (const member of parts) if (member.type==='way') {
                    withheld.add(member.ref);exceptions.delete(member.ref);reasons.set(member.ref,'turn-relation');
                }
                if (via!=null) blocked.add(via);
            }
        }
        const flags=new Uint8Array(g.edges.length),extended=new Uint8Array(g.edges.length),circle=circles(g,ways,covered);
        let latitude=0,maxSpeed=0;
        for (const e of g.edges) {
            if (withheld.has(e.way)||blocked.has(e.from)||blocked.has(e.to)||ring(ways.get(e.way).tags)&&!circle.has(e.id)) flags[e.id]|=1;
            if (e.toll||paidWays.has(e.way)||paid.has(e.from)||paid.has(e.to)) flags[e.id]|=2;
            extended[e.id]=exceptions.has(e.way)&&!blocked.has(e.from)&&!blocked.has(e.to)&&
                (e.highway!=='trunk'||reciprocal(g,e))&&
                !ring(ways.get(e.way).tags)&&!e.transitLane?flags[e.id]&~1:flags[e.id];
            latitude=Math.max(latitude,Math.abs(e.a[1]),Math.abs(e.b[1]));
            maxSpeed=Math.max(maxSpeed,e.length/e.seconds);
        }
        const prepared={covered,flags,circle,ways,reasons,extended,continuations,restrictedAccess,uncertainWays,scale:Math.cos(latitude*Math.PI/180),maxSpeed,
            chains:new Int32Array(g.edges.length),coverageMemo:new Uint8Array(g.edges.length)};
        prepared.downstream=downstreamLinks(g,{...prepared,blocked},unsignedLinks);
        cache.set(g,prepared);
        return prepared;
    }

    function attach(g,point,heading,origin,reject) {
        const hits=g.nearby(point), best=hits[0];
        if(origin&&excludedMatch(g,point,best))return reject('await-public-exit');
        if (!best||best.distance>(origin?12:18)) return reject('distant-road');
        if(excludedMatch(g,point,best,'direction'))return reject('unsupported-road','vehicle-restriction');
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
        function sameBend(h) {
            // An unbranched one-way may curve past the origin. A competing
            // projection clamped to the next link's start is the very same
            // road ahead. Keep the nearest projection and the entire bend.
            const a=best.edge,b=h.edge,node=a.to;
            if(!origin||heading!=null||a.way!==b.way||b.from!==node||h.t!==0||
                best.distance>5||best.t<=0||best.t>=1||h.distance<best.distance+1.5||
                G.distance(best.point,h.point)>10||Math.abs(turn(a,b))>45)return false;
            const p=prepare(g);
            if(!directed(p.ways.get(a.way).tags)||p.flags[a.id]&1||p.flags[b.id]&1||
                p.circle.has(a.id)||!g.permitted(a,b))return false;
            // Also reject incomplete/filtered arms and restrictions which
            // cannot be inferred from outgoing routable edges alone.
            if(g.pack.elements.some(x=>x.type==='way'&&x.id!==a.way&&x.tags?.highway&&x.nodes?.includes(node)||
                x.type==='relation'&&x.members?.some(m=>m.type==='way'&&m.ref===a.way||
                    m.type==='node'&&m.ref===node)))return false;
            const incident=g.nearby(h.point).filter(q=>q.edge.from===node||q.edge.to===node);
            return incident.length===2&&incident.every(q=>q.edge===a||q.edge===b);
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
                (h.edge.way!==best.edge.way||G.distance(h.point,best.point)>5)&&!continuation(h)&&!sameBend(h)&&!atNode(h)&&!adjacent(h)&&
                !(shared(h)!==undefined&&best.distance<.8&&h.distance>best.distance+1.5))) return reject('ambiguous-road');
        const matches=hits.filter(h=>(same(h)||atNode(h))&&usable(h));
        if(origin&&matches.some(h=>h.edge.way!==best.edge.way)&&new Set(matches.map(h=>h.edge.to)).size>1)return reject('ambiguous-road');
        return matches.length?matches:reject('no-forward-snap');
    }

    // Only resolve an ambiguous approach at a connected, at-grade junction.
    // A heading alone never authorizes changing streets. A recent straight
    // trace must agree with one legal segment or a verified continuation.
    function trackedApproach(g,point,heading,track,prepared,recovery=false){
        if(!Array.isArray(track)||track.length<3||track.length>20||!Number.isFinite(heading))return null;
        const end=track.at(-1);
        if(end?.lng!==point[0]||end?.lat!==point[1])return null;
        const angle=(a,b)=>Math.abs((a-b+540)%360-180);
        const active=x=>x&&valid([x.lng,x.lat])&&Number.isFinite(x.at)&&Number.isFinite(x.speed)&&
            x.speed>=7&&x.speed<160&&Number.isFinite(x.accuracy)&&x.accuracy>0&&x.accuracy<=10&&
            Number.isFinite(x.heading)&&x.heading>=0&&x.heading<360&&angle(x.heading,heading)<=22;
        if(!active(end))return null;
        let prior,seconds=0,expected=0;
        for(let i=track.length-2;i>=0;i--){
            const x=track[i],y=track[i+1];
            if(!active(x)||x.at>=y.at||y.at-x.at>2500||end.at-x.at>8000)break;
            const a=[x.lng,x.lat],b=[y.lng,y.lat],delta=(y.at-x.at)/1000;
            const meters=delta*(x.speed+y.speed)/7.2;
            if(G.distance(a,b)>1.5*meters+6)return null;
            seconds+=delta;expected+=meters;
            const d=G.distance(a,point);
            if(i>track.length-3||seconds<.6||d<Math.max(8,end.accuracy+x.accuracy))continue;
            if(d>1.4*expected+4||d<.55*expected-2||angle(G.bearing(a,point),heading)>18)return null;
            prior=a;
            break;
        }
        if(!prior||!prepared.covered(prior))return null;
        const hits=g.nearby(point),first=hits[0];
        if(!first||first.distance>5)return null;
        const best=hits.find(h=>h.distance<=Math.min(5,first.distance+1.5)&&
            angle(h.edge.heading,heading)<=20&&(1-h.t)*h.edge.length>.1);
        if(!best)return null;
        const e=best.edge;
        const unsuitable=x=>x.service||x.ramp||express(x)||prepared.circle.has(x.id)||prepared.flags[x.id]&1;
        if(unsuitable(e))return null;
        const same=x=>x.way===e.way&&(x.from===e.from&&x.to===e.to||x.from===e.to&&x.to===e.from);
        const linked=x=>x.from===e.from||x.to===e.from||x.from===e.to||x.to===e.to;
        // Parallel streets, shallow forks, and unconnected overpasses remain
        // unresolved, even if the latest reported bearing appears definitive.
        // A perpendicular street may be split within a few metres of
        // the junction. Its second segment can also project onto the fix.
        // Exclude it as a rival only if its nearer, directly attached arm
        // is present and the trace stays on the main approach. Never use
        // that side street to connect the route or bypass its restrictions.
        const splitArm=h=>{
            const x=h.edge,sep=angle(x.heading,e.heading);
            if(!recovery||first!==best||best.distance>2||h.distance<best.distance+2||
               sep<55||sep>125||x.layer!==e.layer||x.service||x.ramp||express(x)||prepared.circle.has(x.id))return false;
            return hits.some(q=>{
                const a=q.edge,diff=angle(a.heading,x.heading);
                return a.from===e.from&&(a.to===x.from||a.to===x.to)&&a.way===x.way&&a.layer===e.layer&&
                    a.length<=6&&Math.min(diff,180-diff)<12&&q.distance<h.distance&&!unsuitable(a);
            });
        };
        let upstream,downstream;
        for(const h of hits){
            const x=h.edge;
            if(h.distance>=best.distance+4||same(x)||splitArm(h))continue;
            if(!linked(x)||x.layer!==e.layer||x.ramp||express(x)||prepared.circle.has(x.id))return null;
            const sep=Math.abs(turn(e,x));
            if(sep<42||sep>138){
                const left=x.from===e.from?x.b:x.to===e.from?x.a:null;
                const right=x.from===e.to?x.b:x.to===e.to?x.a:null;
                if(left&&angle(G.bearing(left,e.a),e.heading)<=20){
                    if(upstream&&upstream!==left)return null;
                    upstream=left;
                }else if(right&&angle(G.bearing(e.b,right),e.heading)<=20){
                    if(downstream&&downstream!==right)return null;
                    downstream=right;
                }else return null;
            }
        }
        const behind=g.nearby(prior);
        const approach=behind.find(h=>angle(h.edge.heading,e.heading)<=20);
        if(!approach||approach.distance>5||unsuitable(approach.edge))return null;
        const prev=approach.edge;
        if(behind.some(h=>h.distance<approach.distance+3&&h.edge.from!==prev.from&&
            h.edge.to!==prev.from&&h.edge.from!==prev.to&&h.edge.to!==prev.to))return null;
        if(prev===e){
            if(approach.t>=best.t)return null;
        }else if(recovery&&prev.to!==e.from){
            // Two samples can straddle a short connector between consecutive
            // intersections. Require the unique legal straight-through chain,
            // consistent path length and no active restriction at either end.
            const sameRoad=x=>!unsuitable(x)&&x.layer===e.layer&&x.highway===e.highway&&
                x.name&&x.name===e.name&&x.toll===e.toll&&angle(x.heading,e.heading)<12;
            if(!sameRoad(prev)||first!==best||best.distance>2||approach.distance>3||
                g.advance?.(null,null,prev)!=null)return null;
            const chain=g.outgoing(prev.to).filter(x=>sameRoad(x)&&g.permitted(prev,x));
            const mid=chain[0];
            if(chain.length!==1||mid.to!==e.from||mid.length>30||!g.permitted(mid,e)||
                g.outgoing(mid.to).some(x=>x!==e&&sameRoad(x)&&g.permitted(mid,x))||
                g.advance?.(null,prev,mid)!=null||g.advance?.(null,mid,e)!=null||
                !prepared.covered.segment(mid.a,mid.b))return null;
            const along=prev.length*(1-approach.t)+mid.length+best.t*e.length;
            if(Math.abs(along-expected)>Math.max(5,.25*expected))return null;
        }else{
            if(prev.to!==e.from||!g.permitted(prev,e)||g.advance?.(null,null,prev)!=null||
                g.advance?.(null,prev,e)!=null)return null;
        }
        return [best];
    }

    // One exact goal per immutable RoadGraph. Rebuilding the graph (including
    // its edge times) invalidates the table. Keep no coordinates, routes or
    // incoming index after the build. Multiple snaps are all terminal arcs.
    const goalTimes=new WeakMap();
    function lowerTimes(g,ends,budget,stats){
        stats.boundCache='deferred';
        if(g.edges.length>160000||ends.length>64)return null;
        const key=ends.map(h=>h.edge.id+'@'+h.t).join('/');
        const cached=goalTimes.get(g);
        if(cached?.key===key){
            stats.boundCache='hit';
            return cached.seconds;
        }
        goalTimes.delete(g);
        const start=Date.now(),room=budget.deadline-start;
        // Speculative work has a much smaller allowance than a foreground
        // request. Leave time for the actual route even on a cold miss.
        if(room<30)return null;
        const stop=start+Math.min(budget.background?24:75,room*.45);
        const seconds=new Float64Array(g.edges.length).fill(Infinity);
        const first=new Map(),next=new Int32Array(g.edges.length),queue=new G.Heap();
        // The last incoming edge doubles as a node index. Only the final
        // Float64Array (at most 1.28 MB) is retained by the worker.
        for(const e of g.edges){
            if((e.id&127)===0&&Date.now()>=stop)return null;
            next[e.id]=first.get(e.to)??-1;
            first.set(e.to,e.id);
        }
        function relax(node,cost){
            const id=first.get(node);
            if(id===undefined||seconds[id]<=cost)return;
            seconds[id]=cost;
            queue.push({id,cost});
        }
        // Ignore nonnegative turn delays and all additional restrictions.
        // Direction and the fractional time along each goal edge stay exact.
        for(const h of ends)relax(h.edge.from,h.t*h.edge.seconds);
        let work=0;
        while(queue.items.length){
            if((work++&127)===0&&Date.now()>=stop)return null;
            const item=queue.pop();
            if(seconds[item.id]!==item.cost)continue;
            stats.boundNodes++;
            for(let id=item.id;id>=0;id=next[id]){
                if((work++&127)===0&&Date.now()>=stop)return null;
                seconds[id]=item.cost;
                const edge=g.edges[id];
                relax(edge.from,item.cost+edge.seconds);
            }
        }
        // A partial Dijkstra table can overestimate a remaining time.
        if(Date.now()>=stop)return null;
        goalTimes.set(g,{key,seconds});
        stats.boundCache='built';
        return seconds;
    }

    // A certified fastest path rejected solely for insufficient first-turn
    // distance is still a shortest suffix at every identical directed state.
    // Never splice a suffix at a different pending via-way restriction.
    function certifiedTail(g,fastest){
        let i=fastest.ids.length-1;
        const last=g.edges[fastest.ids[i]];
        if(last.service)return null;
        const byNode=new Map([[last.from,{index:i}]]);
        for(let p=fastest.previous;p;p=p.previous){
            if(p.edge.service)break;
            byNode.set(p.edge.from,{index:--i,key:p.key,seconds:fastest.time-p.time});
        }
        return {byNode,ids:fastest.ids};
    }
    function joinTail(tail,item){
        const match=tail.byNode.get(item.edge.from);
        if(match?.key!==item.key)return null;
        // A return to any part of the new approach would create a loop.
        for(let p=item.previous;p;p=p.previous)
            if(tail.byNode.get(p.edge.from)?.index>=match.index)return null;
        return match;
    }

    // Reconstruct the remaining active leg backwards from its exact terminal
    // snap. The display line is evidence of intent, never a routable edge.
    // Only actual shared OSM nodes can become joins. Stop at a geometry change,
    // ambiguous continuation, repeated node or incomplete pack.
    function activeTail(g,p,ends,options,budget){
        const line=options.rejoinLine;
        if(!budget.confirmed||options.observation||!Array.isArray(line)||line.length<3||
            line.length>512||!line.every(valid)||typeof g.around!=='function'||
            budget.deadline-Date.now()<40)return;
        const near=(a,b)=>G.distance(a,b)<=1;
        const terminals=ends.filter(h=>h.t*h.edge.length>.1&&near(h.point,line.at(-1))&&near(h.edge.a,line.at(-2)));
        if(terminals.length!==1)return;
        const stop=Date.now()+4,reverse=[],anchors=new Map(),mask=options.tollFree?3:1;
        const goal=terminals[0];
        let e=goal.edge,seconds=0,meters=0;
        for(let i=line.length-2;i>=0&&e&&Date.now()<stop;i--){
            if(e.service||p.extended[e.id]&mask||anchors.has(e.from))break;
            const next=reverse.at(-1),fraction=next?1:goal.t;
            if(!p.covered.segment(e.a,next?e.b:goal.point)||next&&!g.permitted(e,next))break;
            seconds+=fraction*e.seconds+(next?delay(e,next):0);
            meters+=fraction*e.length;
            reverse.push(e);
            anchors.set(e.from,{e,seconds,meters,count:reverse.length});
            if(!i)break;
            // The bounded grid lookup must see every contender in this cell.
            const nearby=g.around(e.a,0,128);
            if(nearby.length>=128)break;
            const incoming=nearby.filter(x=>x.to===e.from&&near(x.a,line[i-1]));
            e=incoming.length===1?incoming[0]:null;
        }
        if(reverse.length<2||meters<50)return;
        // Collect joins during the ordinary A* walk, including arrivals from
        // side streets. Never prune A* or infer that the old leg is optimal.
        const choices=[];
        function offer(item){
            const a=anchors.get(item.edge.to);
            if(!a||a.meters<50||a.count<2||item.lead<0||!g.permitted(item.edge,a.e)||
                g.advance?.(item.restriction,item.edge,a.e)===false)return;
            const time=item.time+delay(item.edge,a.e)+a.seconds;
            if(choices.length===3&&time>=choices[2].time)return;
            const same=choices.findIndex(v=>v.count===a.count);
            if(same!==-1){
                if(choices[same].time<=time)return;
                choices.splice(same,1);
            }
            choices.push({time,item,count:a.count});
            choices.sort((x,y)=>x.time-y.time||y.count-x.count);
            if(choices.length>3)choices.pop();
        }
        function path(choice){
            const ids=[];
            for(let item=choice.item;item;item=item.previous){
                if(ids.length+choice.count>=1800)return;
                ids.push(item.edge.id);
            }
            ids.reverse();
            for(let i=choice.count-1;i>=0;i--)ids.push(reverse[i].id);
            return ids;
        }
        return {offer,path,choices};
    }

    // Directed A*. State includes the incoming edge so reaching the same
    // junction from a different street cannot bypass a turn restriction.
    // Scale longitude at the graph's most extreme latitude, then use the
    // graph's maximum speed. End projections may differ by up to one metre.
    function quickest(g,starts,ends,tollFree,{flags,scale,maxSpeed,chains,circle},retry,budget,lower,fix,stats) {
        const queue=new G.Heap(), cost=new Map(), goals=new Map(ends.map(h=>[h.edge.id,h]));
        const pollMask=budget?.background?15:127;
        const target=ends[0].point;
        // A faster divided road may go too far around. A distance-priority
        // retry still tracks actual seconds and the original time ceiling.
        const short=retry?.short===true;
        let winner=null, remaining=60000,skipped=0,expanded=0;
        const margin=retry?.margin??fix?.reserveM??0;
        const visited=retry?.recovering?new Set():null;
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
            if (retry&&(flags[edge.id]&1||retry.avoidCircle&&circle.has(edge.id))) return;
            // A second pass may only remove choices, never manufacture
            // connectivity. Keep all branches in g for maneuver validation.
            let lead=previous?.lead??0;
            // Detect a short first turn as soon as the arc is inspected.
            // Keep that label in the unconstrained minimum for the detour
            // cap. Only the constrained pass may prune the turn itself.
            const beforeTurn=fix&&lead>=0&&lead<130+margin;
            if(previous&&(retry?.recovering||beforeTurn)){
                if(retry&&previous.street&&previous.edge.service&&!edge.service)return;
                const onRing=circle.has(edge.id),wasRing=circle.has(previous.edge.id);
                const action=onRing?(wasRing?null:{type:'roundabout'}):wasRing?
                    {type:'exit roundabout'}:maneuver(g,previous.edge,edge);
                if(retry&&action===false)return;
                if(beforeTurn&&action&&action.type!=='new name'){
                    const need=moving.requiredLead(fix,{type:action.type,hard:/sharp|uturn/.test(action.modifier)});
                    if(lead<need+margin&&retry){stats.leadPruned++;return;}
                    lead=lead<need+margin?-Infinity:Infinity;
                }
                // Only scan the prefix for a previously reached junction.
                // A different branch may have visited it legitimately.
                // Full certification still checks the complete path.
                if(visited?.has(edge.from))
                    for(let h=previous,n=96;h&&n-->0;h=h.previous)if(h.edge.from===edge.from)return;
            }
            const restriction=g.advance?.(previous?.restriction,previous?.edge,edge);
            if(restriction===false)return;
            const key=restriction?edge.id+'|'+restriction.key:edge.id;
            const at=previous?previous.time+delay(previous.edge,edge):0;
            const goal=goals.get(edge.id);
            const before=short?(previous?.rank||0):0;
            if (goal&&goal.t>=t) {
                const time=at+edge.seconds*(goal.t-t);
                const rank=short?before+edge.length*(goal.t-t):time;
                if ((!winner||rank<winner.rank)&&(!retry||time<=retry.ceiling&&retry.inside(edge,origin,goal.point)))
                    winner={time,rank,previous,edge,lead};
            }
            const time=at+edge.seconds*(1-t);
            const rank=short?before+edge.length*(1-t):time;
            if (rank>=(cost.get(key)??Infinity)) return;
            // Keep metres separate from seconds for a distance retry.
            const direct=!lower||short?Math.max(0,111195*Math.hypot((edge.b[0]-target[0])*scale,edge.b[1]-target[1])-1):0;
            const bound=lower?Math.max(0,lower[edge.id]-1e-6):direct/maxSpeed;
            if(bound===Infinity)return;
            const priority=short?rank+direct:time+bound;
            if (winner&&priority>=winner.rank) return;
            if (retry&&(time+bound>retry.ceiling||!retry.inside(edge,origin,edge.b)))return;
            const item={time,rank,cost:priority,previous,edge,restriction,key};
            if(fix)item.lead=lead+edge.length*(1-t);
            if(!retry&&budget?.active)budget.active.offer(item);
            if(retry?.recovering){
                item.street=previous?.street||!edge.service;
                item.access=edge.service?(previous?.access||0)+edge.length*(1-t):0;
                if(item.access>250)return;
                if(retry.tail&&item.lead>=130+margin){
                    const match=joinTail(retry.tail,item);
                    if(match){
                        const total=time+match.seconds;
                        if(total<=retry.ceiling&&(!winner||total<winner.time))
                            winner={time:total,rank:total,previous,edge,join:match.index};
                        return;
                    }
                }
            }
            cost.set(key,rank);
            visited?.add(edge.from);
            const id=continuation(edge);
            if(id<0){queue.push(item);return;}
            if(--remaining<=0||budget&&(--budget.left<=0||(skipped&pollMask)===0&&Date.now()>=budget.deadline))return;
            skipped++;stats.chainHops++;previous=item;edge=g.edges[id-1];t=0;origin=edge.a;
          }
        }
        for (const h of starts) visit(null,h.edge,h.t,h.point);
        while (queue.items.length) {
            const state=queue.pop();
            if (winner&&state.cost>=winner.rank) break;
            if (cost.get(state.key)!==state.rank) continue;
            if (--remaining<=0||budget&&(--budget.left<=0||(expanded&pollMask)===0&&Date.now()>=budget.deadline))return null;
            expanded++;stats.expanded++;
            for (const e of g.outgoing(state.edge.to)) if (g.permitted(state.edge,e)) visit(state,e);
        }
        if (!winner||remaining<=0||budget&&(budget.left<=0||Date.now()>=budget.deadline)) return null;
        const ids=[];
        for (let p=winner;p;p=p.previous) ids.push(p.edge.id);
        ids.reverse();
        if(winner.join!=null){
            const rest=retry.tail.ids.slice(winner.join+1);
            stats.tailEdges=rest.length;
            ids.push(...rest);
        }
        if(!retry)stats.leadEarly=winner.lead===-Infinity;
        return {ids,time:winner.time,expanded,skipped,previous:!retry&&stats.leadEarly?winner.previous:null};
    }

    const normalized=s=>String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
    function differentStreets(a,b){
        const from=normalized(a.name),to=normalized(b.name);
        const refs=normalized(a.ref).split(';').map(s=>s.trim()).filter(Boolean);
        return from&&to&&from!==to&&!normalized(b.ref).split(';').some(s=>refs.includes(s.trim()));
    }
    function markedTurn(t,side){
        const lanes=String(t['turn:lanes']||'').split('|');
        return lanes.length===Number(t.lanes)&&lanes.some(l=>l.split(';').some(x=>x===side||x==='sharp_'+side));
    }
    function downstreamTurn(g,previous,e,link,angle){
        const p=cache.get(g),t=p.ways.get(previous.way).tags,side=angle>0?'right':'left';
        const exit=link.target,sweep=turn(previous,exit);
        if(e!==link.first||previous.ramp||previous.service||previous.highway==='motorway'||p.flags[previous.id]||
            previous.tunnel||previous.bridge||previous.transitLane||previous.layer!==e.layer||!groundLevel(t)||t.motorroad||t.junction||
            !differentStreets(t,p.ways.get(exit.way).tags)||Math.abs(angle)<35||Math.abs(angle)>110||
            Math.sign(sweep)!==Math.sign(angle)||Math.abs(sweep)>125||Math.abs(sweep)<20||
            g.outgoing(e.from).some(x=>x!==e&&g.permitted(previous,x)&&turn(previous,x)*Math.sign(angle)>20))return false;
        if((express(previous)||e.highway==='trunk_link'||t['turn:lanes'])&&
            (!directed(t)||!markedTurn(t,side)))return false;
        const cross=link.across;
        if(cross&&(previous.highway!=='trunk'||!previous.ref||previous.ref!==cross.ref||
            !t.name||cross.name!==t.name||Math.abs(turn(previous,cross))<160))return false;
        return {type:'turn',modifier:side};
    }

    // A short tangent at the end of a curved approach can look like a
    // reversal. Require a marked turn to a distinct, diverging one-way
    // street. A second arm on the same side would make the marking ambiguous.
    function separatedTurn(g,previous,e,angle){
        const p=cache.get(g),a=p.ways.get(previous.way),b=p.ways.get(e.way);
        const side=angle>0?'right':'left';
        const ordinary=(x,t)=>!x.ramp&&!x.service&&!express(x)&&!x.transitLane&&!x.bridge&&!x.tunnel&&
            groundLevel(t)&&!t.motorroad&&!t.junction&&!t.expressway&&directed(t)&&!p.flags[x.id];
        if(Math.abs(angle)>=165||!ordinary(previous,a.tags)||!ordinary(e,b.tags)||
            !differentStreets(a.tags,b.tags)||!g.permitted(previous,e)||
            a.nodes.at(-1)!==e.from||b.nodes[0]!==e.from)return false;
        if(!markedTurn(a.tags,side)||
            g.outgoing(e.from).some(x=>x!==e&&g.permitted(previous,x)&&turn(previous,x)*Math.sign(angle)>20))return false;
        function along(road,backward){
            let left=25,ns=road.nodes,way=road.id;
            for(let i=1,hops=0;hops<16;hops++,i++){
                const j=backward?ns.length-i:i;
                const link=g.outgoing(ns[j-1]).find(x=>x.to===ns[j]&&x.way===way);
                if(!link||p.flags[link.id]||!p.covered.segment(link.a,link.b))return null;
                if(left<=link.length){
                    const t=backward?1-left/link.length:left/link.length;
                    return link.a.map((v,k)=>v+(link.b[k]-v)*t);
                }
                left-=link.length;
                if(i<ns.length-1)continue;
                // The lane-marked approach or its exit can end at a map
                // split just short of the 25 m proof. Cross one seam only,
                // never a junction, grade change or restricted movement.
                if(way!==road.id)return null;
                const node=backward?link.from:link.to;
                const other=g.nearby(g.nodes.get(node)).map(h=>h.edge)
                    .filter(x=>x!==link&&(x.from===node||x.to===node));
                if(other.length!==1)return null;
                const next=other[0],part=p.ways.get(next.way),[from,to]=backward?[next,link]:[link,next];
                if(next.way===way||from.to!==to.from||!ordinary(next,part.tags)||
                    next.name!==link.name||next.ref!==link.ref||next.highway!==link.highway||
                    next.layer!==link.layer||Math.abs(turn(link,next))>=12||
                    !g.permitted(from,to)||g.advance?.(null,null,from)!=null||g.advance?.(null,from,to)!=null||
                    (backward?part.nodes.at(-1):part.nodes[0])!==node)return null;
                ns=part.nodes;way=part.id;i=0;
            }
            return null;
        }
        const before=along(a,true),after=along(b,false);
        if(!before||!after||G.distance(before,after)<9)return false;
        const sweep=turn({heading:G.bearing(before,e.a)},{heading:G.bearing(e.a,after)});
        return Math.sign(sweep)===Math.sign(angle)&&Math.abs(sweep)<158;
    }

    function maneuver(g,previous,e,expanded=true) {
        if (!previous) return {type:'depart'};
        const angle=turn(previous,e), abs=Math.abs(angle);
        const {downstream,ways}=cache.get(g),link=downstream.get(previous.way);
        if(link)return previous.way===e.way||link.next===e?null:false;
        if(downstream.has(e.way)&&abs>=35)return downstreamTurn(g,previous,e,downstream.get(e.way),angle);
        // Opposing sides of an island may meet at less than 145 degrees.
        // Two one-way arms alone do not establish a traffic circle.
        if(abs>120&&previous.way!==e.way&&previous.name&&normalized(previous.name)===normalized(e.name)){
            const a=ways.get(previous.way),b=ways.get(e.way);
            const otherEnd=w=>w.nodes[0]===e.from?w.nodes.at(-1):w.nodes.at(-1)===e.from?w.nodes[0]:null;
            if(directed(a.tags)&&directed(b.tags)&&otherEnd(a)!=null&&otherEnd(a)===otherEnd(b))return false;
        }
        if (abs>145) return expanded&&separatedTurn(g,previous,e,angle)?
            {type:'turn',modifier:angle>0?'sharp right':'sharp left'}:false;
        const exits=g.outgoing(e.from);
        const continuation=cache.get(g)?.continuations.get(e.way);
        if(continuation&&previous.way!==e.way){
            if(!previous.name||previous.name!==continuation.name||previous.ramp||previous.service||express(previous)||
                previous.bridge||previous.tunnel||previous.transitLane||previous.layer!==e.layer||abs>=12||
                !cache.get(g).ways.get(previous.way)?.tags?.name||!cache.get(g).ways.get(continuation.way)?.tags?.name||
                exits.some(other=>other!==e&&g.permitted(previous,other)))return false;
            return null;
        }
        if(downstream.has(e.way))return false;
        if(cache.get(g)?.continuations.get(previous.way)===e)return null;
        const branches=exits.filter(other=>other!==e&&!other.service&&g.permitted(previous,other));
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
            const proof=cache.get(g);
            if(!branches.length&&previous.name===e.name&&previous.layer===e.layer&&abs<12&&
                (proof?.flags[e.id]&1)&&!(proof.extended[e.id]&1))return null;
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

    function certify(g,prepared,ids,starts,ends,tollFree,reject,retry,heading,proof) {
        if (!ids?.length||ids.length>1800) return reject('route-size');
        const first=starts.find(h=>h.edge.id===ids[0]), last=ends.find(h=>h.edge.id===ids.at(-1));
        if (!first||!last) return reject('snap-mismatch');
        if(prepared.continuations.has(first.edge.way)||prepared.continuations.has(last.edge.way)||
            prepared.downstream.has(first.edge.way)||prepared.downstream.has(last.edge.way))
            return reject('unsupported-road','unsigned-endpoint');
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
            if (!e||(prepared.flags[e.id]&(tollFree?3:1))) return reject('unsupported-road',prepared.reasons.get(e?.way)||'blocked-node');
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
                if(access>250)return reject('unsupported-road','access-length');
            }else{
                if(finalAccess)return reject('unsupported-road','through-service');
                street=true;access=0;
            }
            if (!(meters>.1&&seconds>0&&prepared.covered(b))) return reject('route-coverage');
            if (g.pack.boxes&&!prepared.covered.segment(a,b))return reject('route-coverage');
            const onRing=prepared.circle.has(e.id),wasRing=prepared.circle.has(previous?.id);
            if(wasRing&&prepared.downstream.has(e.way)||onRing&&prepared.downstream.has(previous?.way))
                return reject('unsupported-road','unsigned-circle');
            const entry=i&&onRing&&!wasRing?roundabout(g,prepared,ids,i):null;
            if(i&&onRing&&!wasRing&&!entry)return reject('turn-ambiguity','unclear-circle');
            const action=!i?{type:'depart'}:entry?{type:'roundabout',exit:entry.exit}:onRing?null:
                wasRing?{type:'exit roundabout'}:maneuver(g,previous,e,prepared.flags===prepared.extended);
            if (action===false) return reject('turn-ambiguity',prepared.downstream.has(previous.way)?'unsigned-exit':
                Math.abs(turn(previous,e))>120?'sharp-reversal':'unclear-fork');
            if (action) {
                const t=prepared.ways.get(e.way).tags;
                const destinations=[t['destination:ref'],t.destination].filter(Boolean).join(' · ');
                const target=entry||prepared.downstream.get(e.way)?.target||e;
                steps.push({name:target.name,ref:target.ref,highway:e.highway,distance:0,duration:0,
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
        const straight=G.distance(first.point,last.point),long=distance>2.4*straight;
        if(distance<50||long&&(!proof||!directedDistanceRequired(g,starts,ends,ids,straight,distance,proof.deadline,proof.confirmed)))
            return reject('distance-limit',distance<50?'too-short':'unproven-detour');
        if (!prepared.covered(first.point)) return reject('route-coverage');
        steps.push({name:'',ref:'',distance:0,duration:0,
            geometry:{type:'LineString',coordinates:[last.point,last.point]},
            maneuver:{type:'arrive',location:last.point,bearing_before:previous.heading,bearing_after:0}});
        return {geometry:{type:'LineString',coordinates},duration,distance,legs:[{duration,distance,steps}],
            device:true,offline:false,...(long?{directedDetour:true}:{}),packSavedAt:g.pack.savedAt};
    }

    function allowance(options,time){
        return Math.min(policy.limit(options.detour??'auto',time),
            Number.isFinite(options.maxExtraSec)?options.maxExtraSec:Infinity);
    }

    function searchArea(g,prepared,starts,ends,start,tollFree){
        const access=starts.some(h=>h.edge.service)||ends.some(h=>h.edge.service);
        const mask=tollFree?3:1;
        return {...g,snap:p=>p===start?starts:ends,solarAllowed:e=>{
            if(prepared.flags[e.id]&mask||e.service&&!access)return false;
            const memo=prepared.coverageMemo;
            if(!memo[e.id])memo[e.id]=prepared.covered.segment(e.a,e.b)?1:2;
            return memo[e.id]===1;
        }};
    }

    // Different way IDs alone can mean another lane or a split at a junction.
    // Require at least three of sixteen equal-distance samples to be clear
    // of *every* previous route, independent of OSM vertex density.
    function independent(route,clearances,deadline){
        const line=route.geometry.coordinates,step=route.distance/16;
        let mark=step/2,offset=0,clear=0;
        for(let i=1;i<line.length;i++){
            const a=line[i-1],b=line[i],length=G.distance(a,b);
            for(;mark<offset+length;mark+=step){
                if(Date.now()>=deadline)return false;
                const t=(mark-offset)/length;
                const p=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
                if(clearances.every(distance=>distance(p)>25)&&++clear>=3)return true;
            }
            offset+=length;
        }
        return false;
    }

    // Equal lighting can eliminate a whole street from the solar frontier.
    // Spend only spare foreground time after all existing candidates have
    // been certified. Prefer ordinary local roads for this one extra pass, without
    // making a narrow road, driveway or parking aisle a preferred shortcut.
    function addStreets(g,prepared,starts,ends,start,end,options,lower,ceiling,routes,used,check){
        const deadline=Math.min(Date.now()+18,options.solarDeadline-30);
        const scoped=searchArea(g,prepared,starts,ends,start,options.tollFree);
        const clearance=r=>S.clearanceTest(r.geometry.coordinates,25);
        const clearances=routes.map(clearance);
        const streetPenalty=e=>used.has(e.id)?1.5:
            !e.constrained&&(e.highway==='residential'||e.highway==='unclassified')?0:.5;
        // Reserve a few milliseconds for the whole-route proof and geometry.
        const labels=S.search(scoped,start,end,()=>({}),{streetPenalty,roadBounds:lower,
            heading:options.heading,tollFree:options.tollFree,maxSeconds:ceiling,
            includeEdgeIds:true,focus:1.25,solarDeadline:deadline-4});
        const limit=Math.min(5,routes.length+2);
        for(const l of labels){
            if(routes.length>=limit||Date.now()>=deadline)return;
            if(!l.edgeIds.some(id=>!used.has(id)))continue;
            const route=check(l.edgeIds);
            if(!route||Math.abs(route.duration-l.time)>.001||route.duration<routes[0].duration-.001||
                route.duration>ceiling||!independent(route,clearances,deadline)||Date.now()>=deadline)continue;
            routes.push(route);
            for(const id of l.edgeIds)used.add(id);
            clearances.push(clearance(route));
        }
    }

    function alternatives(g,starts,ends,start,end,options,base,retry,prepared,fastest,report,lower) {
        const {mode,weight,heading,tollFree,dateMs}=options;
        if (Date.now()+35>=options.solarDeadline)return [];
        const streets=options.streetSearch===true&&!options.recovery&&!!S&&
            Number.isFinite(options.solarDeadline)&&Date.now()+70<options.solarDeadline;
        const useSun=['glareFree','shade'].includes(mode)&&!(mode==='glareFree'&&weight===0)&&
            Number.isFinite(dateMs)&&!!physics&&!!S;
        if(!useSun&&!streets)return [];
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
        const probes=useSun?[0,base.duration/2,base.duration].map(sky):[];
        const dark=probes.every(v=>v.sun.altitude<=0||v.light.dni<80);
        if(dark&&!streets)return [];
        const shadow=dark?null:S.obstacles(g,date);
        const score=(e,t,p)=>{
            const {sun,light}=sky(t);
            if (sun.altitude<=0||light.dni<80) return {};
            const shaded=shadow(p,sun);
            return {glare:physics.drivingGlare(e.heading,sun,light,shaded).glareRisk,
                direct:Math.min(1,light.dni/600)*(1-shaded)};
        };
        const scoped=searchArea(g,prepared,starts,ends,start,tollFree);
        const parameters={mode,heading,tollFree,weight,maxSeconds:base.duration+extra,
            robust:true,shiftSec:300,scoreBucketSec:15,includeEdgeIds:true,
            solarDeadline:options.solarDeadline,focus:mode==='shade'?2.8:1.65,
            paired:{},baseline:new Set(fastest.ids)};
        if(dark){
            // One bounded in-worker search for an independent through road.
            // Do not label the diversity cost as ETA, shade, or glare.
            report.prior='street-search';
            try{return S.search(scoped,start,end,()=>({}),{...parameters,streetDiversity:true,
                robust:false,focus:1.25,solarDeadline:Math.min(Date.now()+80,options.solarDeadline)});}
            catch{return [];}
        }
        // The completed fastest-route bound uses these same endpoint snaps.
        // Reuse it rather than building a second reverse tree for daylight.
        if(lower)parameters.roadBounds=lower;
        const weather=options.solarWeather;
        const forecast=weather?.dateMs===dateMs&&weather.coverSec>=base.duration+extra&&
            Number.isFinite(weather.dni)&&weather.dni>=0&&weather.dni<=1500&&!weather.volatile;
        const temporal=streets&&extra>=parameters.scoreBucketSec&&
            !options.retainEdges&&!options.observation&&!Number.isFinite(options.searchDeadline)&&
            !(forecast&&weather.maxDni<80)&&Date.now()+110<options.solarDeadline;
        parameters.timeAlternatives=temporal&&probes.some(v=>v.sun.altitude>0&&v.sun.altitude<25);
        const room=()=>options.solarDeadline-Date.now();
        const foreground=streets&&!options.observation&&!options.retainEdges&&!Number.isFinite(options.searchDeadline);
        // The accumulated time in SunPaths is the forward half of the bound.
        // Do not spend recovery time on this optional, turn-aware reverse pass.
        if(foreground&&(options.solarScene||options.rasterShade||!lower)&&room()>160){
            const reverse=S.turnBounds?.(g,ends,parameters.maxSeconds,Date.now()+Math.min(16,room()*.06));
            if(reverse){parameters.roadBounds=reverse;report.turnBound=true;}
        }
        let open;
        const ordinary=()=>open??=(room()<=35?[]:S.search(scoped,start,end,score,parameters));
        if(!options.solarScene&&!options.rasterShade)return ordinary();
        report.prior='skipped';
        if(room()<=45||probes.every(v=>v.sun.altitude>=70))return ordinary();
        report.forecast=forecast?'cached':'clear-sky';
        if(forecast&&weather.maxDni<80){report.prior='overcast';return ordinary();}
        try{
            const probe=options.solarScene&&S.sceneProbe(options.solarScene,g.pack.bounds,date.getUTCMonth(),options.solarDeadline);
            if(!probe&&!options.rasterShade){report.prior='no-overlap';return ordinary();}
            if(room()<=35)return ordinary();
            const eye=options.eye>=1&&options.eye<=2.3?options.eye:1.5;
            let rays=192;
            const estimate=(e,t,p)=>{
                const {sun,light}=sky(t);
                if(sun.altitude<=0||light.dni<80)return {};
                const dni=forecast?Math.min(light.dni,weather.dni):light.dni;
                const blocked=q=>Math.max(shadow(q,sun),probe?.shade(q,sun,eye)||0,
                    options.rasterShade?.(q,e.heading,sun,eye)||0);
                let shaded=blocked(p);
                // Long unsplit roads can straddle a roof edge. Only sample
                // extra points on full edges and within a fixed CPU allowance.
                if(foreground&&e.length>=45&&rays>1&&room()>100&&
                    p[0]===e.a[0]+(e.b[0]-e.a[0])*.5&&p[1]===e.a[1]+(e.b[1]-e.a[1])*.5){
                    rays-=2;
                    const dx=(e.b[0]-e.a[0])/3,dy=(e.b[1]-e.a[1])/3;
                    shaded=(shaded+blocked([p[0]-dx,p[1]-dy])+blocked([p[0]+dx,p[1]+dy]))/3;
                }
                return {glare:physics.drivingGlare(e.heading,sun,forecast?{...light,dni}:light,shaded).glareRisk,
                    direct:Math.min(1,dni/600)*(1-shaded)};
            };
            // Run the resident scene before the open-sky fallback in the
            // foreground. Keep the ordinary pass and its independent labels.
            if(!foreground)ordinary();
            const expanded=S.search(scoped,start,end,estimate,{...parameters,
                timeAlternatives:temporal&&room()>110,
                solarDeadline:foreground?options.solarDeadline-55:options.solarDeadline});
            report.early=foreground&&expanded.length>0;
            report.extraRays=192-rays;
            Object.assign(report,{prior:'evaluated',buildings:probe?.roofs||0,trees:probe?.trees||0,
                terrain:probe?.terrain||0,raster:!!options.rasterShade});
            // A short peak does not imply low cumulative exposure. Reserve
            // a separate candidate for each objective, behind the stable
            // choice. Existing direction, overlap and detour checks apply.
            if(expanded.length>2){
                const exposure=x=>mode==='shade'?x.direct:x.glare+x.longest;
                const extreme=expanded.reduce((p,q)=>exposure(p)<=exposure(q)?p:q);
                const dose=mode==='shade'?extreme:expanded.reduce((p,q)=>p.glare<=q.glare?p:q);
                const easy=expanded.reduce((p,q)=>p.time+p.difficulty<=q.time+q.difficulty?p:q);
                const ordered=[expanded[0],dose,extreme,easy];
                if(foreground){
                    const streak=expanded.reduce((a,b)=>a.longest<=b.longest?a:b);
                    ordered.splice(2,0,streak);
                }
                expanded.unshift(...new Set(ordered));
            }
            return [...ordinary(),...Array.from(new Set(expanded),l=>({...l,refined:true}))];
        }catch{
            report.prior='unavailable';
            return ordinary();
        }
    }

    // Just after a stop, a full moving trace may not exist yet. Resolve
    // only a crossing of a split in the same named road. A joining street
    // may end here, but neither approach may have a competing forward exit.
    function splitCrossing(g,p,start,fix,prior){
        if(!fix||fix.speed<12||fix.accuracy>5||!prior||!valid([prior.lng,prior.lat])||
            !(prior.accuracy>0&&prior.accuracy<=5&&prior.speed>=10&&prior.speed<160)||
            !Number.isFinite(prior.heading)||prior.heading<0||prior.heading>=360)return null;
        const a=[prior.lng,prior.lat],dt=(fix.at-prior.at)/1000;
        const travel=G.distance(a,start),expected=dt*(prior.speed+fix.speed)/7.2;
        const angle=(x,y)=>Math.abs((x-y+540)%360-180);
        if(!(dt>=.6&&dt<=2&&travel>=Math.max(5,prior.accuracy,fix.accuracy)&&travel<=25)||
            travel<.7*expected||travel>1.3*expected+1||angle(G.bearing(a,start),fix.heading)>15||
            angle(prior.heading,fix.heading)>15||!p.covered.segment(a,start))return null;
        const closest=(pt,h)=>{
            const hits=g.nearby(pt);
            const best=hits.find(x=>x.distance<=3&&x.distance<=hits[0].distance+.01&&
                x.t*x.edge.length>1&&(1-x.t)*x.edge.length>1&&angle(x.edge.heading,h)<=15);
            return best&&{best,hits};
        };
        const from=closest(a,prior.heading),to=closest(start,fix.heading);
        if(!from||!to)return null;
        const x=from.best.edge,y=to.best.edge;
        if(!x.name||x.name!==y.name||x.highway!==y.highway||x.to!==y.from||angle(x.heading,y.heading)>12||
            !p.covered(x.b)||!g.permitted(x,y)||g.advance?.(null,null,x)!=null||g.advance?.(null,x,y)!=null)return null;
        const flat=e=>!e.ramp&&!e.service&&!express(e)&&!e.layer&&!e.tunnel&&!e.bridge&&!e.transitLane&&
            !p.circle.has(e.id)&&!(p.flags[e.id]&1);
        if(!flat(x)||!flat(y)||g.outgoing(x.to).some(e=>e!==y&&e.to!==x.from))return null;
        // A clamped projection onto this exact joint is not a parallel
        // road. Any other nearby rival is enough to abandon this proof.
        for(const {hits,best} of [from,to])for(const h of hits){
            if(h.distance>=best.distance+4)break;
            const e=h.edge;
            if(!flat(e))return null;
            if(e===best.edge||e.from===best.edge.to&&e.to===best.edge.from&&e.way===best.edge.way)continue;
            const outer=best.edge===x?x.from:y.to;
            if(e.way===best.edge.way&&(e.from===outer||e.to===outer)&&
                G.distance(h.point,g.nodes.get(outer))<=.1&&h.distance>best.distance+1.5)continue;
            if((e.from!==x.to&&e.to!==x.to)||G.distance(h.point,x.b)>.1)return null;
        }
        return [to.best];
    }

    // The live movement guard also runs after traffic review. Reuse its
    // reaction distance so a rejected first turn can be avoided in A*.
    function leadContext(start,options){
        const fix=options.minLead;
        if(!moving||!options.recovery||!Number.isFinite(options.heading)||!fix||
            !Number.isFinite(fix.speed)||fix.speed<7||fix.speed>=160||!Number.isFinite(fix.accuracy)||
            fix.accuracy<=0||fix.accuracy>25)return null;
        const now=Date.now(),at=options.retainEdges?now:fix.at;
        if(!Number.isFinite(at)||at>now+300||now-at>3500)return null;
        return {lat:start[1],lng:start[0],heading:options.heading,speed:fix.speed,accuracy:fix.accuracy,at,
            reserveM:options.retainEdges&&Number.isFinite(fix.reserveM)?Math.max(0,Math.min(130,fix.reserveM)):0};
    }

    // A good compass reading on its own cannot prove which branch was taken.
    function advancing(track,fix){
        if(!Array.isArray(track)||track.length<3||track.length>20)return false;
        const last=track.at(-1);
        if(last?.lat!==fix.lat||last?.lng!==fix.lng||last?.at!==fix.at)return false;
        let travel=0;
        for(let i=track.length-2;i>=0;i--){
            const a=track[i],b=track[i+1],dt=b.at-a?.at;
            if(!a||!valid([a.lng,a.lat])||!(a.accuracy>0&&a.accuracy<=10)||!(dt>0&&dt<=2500)||
                !(a.speed>=7&&a.speed<160)||last.at-a.at>8000)return false;
            const step=dt*(a.speed+b.speed)/7200;
            if(G.distance([a.lng,a.lat],[b.lng,b.lat])>step*1.5+6)return false;
            travel+=step;
            const p=[a.lng,a.lat],q=[fix.lng,fix.lat],d=G.distance(p,q);
            if(i===track.length-2||last.at-a.at<600||d<Math.max(7,a.accuracy+fix.accuracy))continue;
            return d<=travel*1.4+4&&d>=travel*.55-2&&Math.abs((G.bearing(p,q)-fix.heading+540)%360-180)<=32;
        }
        return false;
    }

    // Re-snap the real position and rebuild geometry, times and cues. No
    // coordinates from a speculative route can become the actual origin.
    // Reject an intervening decision. For a detour, the old fastest time
    // minus the exact common prefix is a lower bound at the new position:
    // a faster suffix could have been appended to that legal prefix.
    function reuseBranch(g,prepared,starts,ends,options,fix,budget,stats){
        if(!options.cachedBranches?.length)return null;
        stats.hintResult='motion';
        if(!fix||fix.accuracy>10||starts.length!==1||!budget.confirmed)return null;
        const hit=starts[0],first=hit.edge;
        stats.hintResult='heading-or-gap';
        if(hit.distance>8||Math.abs((first.heading-fix.heading+540)%360-180)>28)return null;
        for(const hint of options.cachedBranches){
            stats.hintResult='graph-or-target';
            const ids=hint?.route?.edgeIds;
            if(!Array.isArray(ids)||ids[0]!==hint.edgeId||hint.packSavedAt!==g.pack.savedAt||
                !valid(hint.anchor))continue;
            const cut=ids.indexOf(first.id);
            stats.hintResult='different-segment';
            if(cut<0||cut>32||!ends.some(h=>h.edge.id===ids.at(-1)))continue;
            const seed=g.edges[ids[0]];
            if(!seed||seed.way!==hint.way)continue;
            stats.hintResult='anchor';
            const before=G.projection(hint.anchor,seed.a,seed.b);
            if(before.distance>.2||!cut&&hit.t<before.t||G.distance(hint.anchor,hit.point)>220)continue;
            stats.hintResult='intervening-junction';
            let prev=hint.approachId==null?null:g.edges[hint.approachId],validPath=true;
            if(hint.kind==='branch'&&!prev)continue;
            for(let i=0;i<=cut;i++){
                const e=g.edges[ids[i]];
                // A road may be split at a map edit. Only cross such a split
                // when the road continues unambiguously and at the same level.
                const split=i>0&&prev.way!==e?.way;
                if(!e||e.service||e.ramp||e.tunnel||e.bridge||e.layer||prepared.circle.has(e.id)||
                    split&&(!e.name||e.name!==prev.name||e.ref!==prev.ref||prev.highway!==e.highway||
                        e.toll!==prev.toll||Math.abs(turn(prev,e))>12||
                        g.outgoing(e.from).some(x=>x!==e&&g.permitted(prev,x)))||
                    (prepared.extended[e.id]&(options.tollFree?3:1))||
                    prev&&(prev.to!==e.from||!g.permitted(prev,e)||i>0&&maneuver(g,prev,e)!==null)||
                    g.advance?.(null,prev,e)!=null){validPath=false;break;}
                prev=e;
            }
            if(!validPath)continue;
            stats.hintResult='certification';
            const proof=options.expandedSearch?{...prepared,flags:prepared.extended}:prepared;
            const route=certify(g,proof,ids.slice(cut),starts,ends,!!options.tollFree,()=>null,null,
                options.heading,options.expandedSearch?budget:null);
            if(!route)continue;
            stats.hintResult='lead';
            if(!moving.assess(route,fix,fix,Date.now()).allowed)continue;
            let retry;
            if(hint.corridorRetry){
                stats.hintResult='detour';
                const used=hint.route.duration-route.duration;
                const referenceSec=hint.corridorRetry.referenceSec-used;
                const limitSec=Math.min(120,.25*referenceSec,allowance(options,referenceSec),
                    hint.corridorRetry.avoidCircle?60:Infinity);
                if(!(used>=-.001&&referenceSec>0&&limitSec>0&&route.duration<=referenceSec+limitSec))continue;
                retry={referenceSec,limitSec,ceiling:referenceSec+limitSec};
            }
            stats.hintResult='accepted';
            return {route,retry,proof,ids:ids.slice(cut),reason:hint.corridorRetry?.reason,hint};
        }
        return null;
    }

    function plan(g,start,end,options={}) {
        let attempts=0,stage='eligibility';
        const stats={expanded:0,chainHops:0,boundCache:'none',boundNodes:0,boundMs:0,
            leadEarly:false,leadPruned:0,tailEdges:0};
        const expanded=options.expandedSearch===true;
        const timed=Number.isFinite(options.searchDeadline);
        const hardDeadline=timed||options.recovery===true&&Number.isFinite(options.solarDeadline);
        const budget={left:60000,background:timed,deadline:Math.min(Number.isFinite(options.solarDeadline)?options.solarDeadline:Infinity,
            timed?options.searchDeadline:Infinity)};
        const stopped=()=>budget.left<=0||Date.now()>=budget.deadline;
        function decide(reason,detail) {
            options.onDecision?.(reason,{stage,detail:detail||reason,attempts,...stats});
        }
        function reject(reason,detail) {decide(reason,detail);return null;}
        if (!valid(start)||!valid(end)||!g?.pack||options.heading!=null&&
            (!Number.isFinite(options.heading)||options.heading<0||options.heading>=360)) return reject('invalid-location');
        if(hardDeadline&&stopped())return reject('time-limit');
        let prepared=prepare(g);
        if (!prepared?.covered(start)||!prepared.covered(end))
            return reject('no-coverage',!prepared?.covered(start)?'outside-start':'outside-end');
        const fix=leadContext(start,options);
        budget.confirmed=!!(expanded&&fix&&!options.retainEdges&&advancing(options.track,fix));
        stage='origin';
        let startReason;
        let starts=attach(g,start,options.heading,true,r=>{startReason=r;return null;});
        if(!starts&&startReason==='ambiguous-road'){
            starts=trackedApproach(g,start,options.heading,options.track,prepared,options.recovery===true);
            if(!starts&&expanded&&fix&&!options.retainEdges&&!options.track)
                starts=splitCrossing(g,prepared,start,fix,options.minLead.previous);
            if(!starts&&expanded)starts=endpoints?.origin(g,start,{
                ...options,heading:options.heading??options.track?.at(-1)?.heading
            },prepared);
        }
        if(!starts)return reject(startReason);
        if(expanded&&starts.length===1){
            const conflict=courseConflict(g,start,starts[0],fix,options);
            if(conflict)return reject(conflict);
        }
        stage='arrival';
        const entry=options.endpointAccess===true&&endpoints?.arrival(g,end,options,prepared);
        if(entry&&!entry.hits.length)return reject('unsupported-road',entry.kind);
        const ends=entry?.hits||attach(g,end,null,false,reject);
        if(!ends?.length)return null;
        const reused=reuseBranch(g,prepared,starts,ends,options,fix,budget,stats);
        if(!reused&&hardDeadline&&fix?.accuracy<=10&&starts.length===1&&starts[0].distance<=8)
            budget.active=activeTail(g,prepared,ends,options,budget);
        stage=reused?'branch-hit':'search';
        let retry=reused?.retry,reason=reused?.reason,detail;
        if(reused){
            prepared=reused.proof;
            stats.branchIndex=options.cachedBranches.indexOf(reused.hint);
            stats.branchKind=reused.hint.kind;
        }
        let lower;
        const search=()=>{
            if(lower===undefined){
                const before=Date.now();
                lower=lowerTimes(g,ends,budget,stats);
                stats.boundMs=Math.max(0,Date.now()-before);
            }
            if((hardDeadline||expanded&&retry)&&stopped())return null;
            attempts++;
            return quickest(g,starts,ends,!!options.tollFree,prepared,retry,
                (hardDeadline||expanded&&retry)?budget:null,lower,fix,stats);
        };
        // Reuse the immutable, unconstrained minimum only inside a single
        // preparation call. The reserve still runs the full lead-aware
        // search and certifies the result against that same minimum.
        const batch=options.retainEdges&&timed&&options.batch;
        const prior=batch&&speculativeMinimum.get(batch);
        const shared=prior&&prior.g===g&&prior.start===start&&prior.end===end&&
            prior.heading===options.heading&&prior.tollFree===options.tollFree&&
            prior.endpointExact===options.endpointExact;
        let fastest=reused?{time:reused.route.duration,ids:reused.ids,expanded:0,skipped:0}:shared?prior.fastest:search();
        if(batch&&fastest&&!shared)speculativeMinimum.set(batch,{g,start,end,heading:options.heading,fastest,
            tollFree:options.tollFree,endpointExact:options.endpointExact});
        if(!fastest)return reject((hardDeadline||expanded)&&stopped()?'time-limit':'no-connected-path');
        const check=(ids,miss=()=>null,proof=null)=>{
            const route=certify(g,prepared,ids,starts,ends,!!options.tollFree,miss,retry,options.heading,proof);
            if(route&&fix){
                const report=moving.assess(route,fix,fix,Date.now());
                if(report.reason==='short-lead'||fix.reserveM&&report.leadM!=null&&
                    report.leadM<report.needM+fix.reserveM)return miss('short-lead');
            }
            return route;
        };
        const fail=(why,what)=>{reason=why;detail=what;return null;};
        // The join must pass the same directed route, via-way, coverage,
        // movement and detour checks as a fresh recovery. Reprice from the
        // live partial origin and never use the old route's stale ETA.
        function rejoin(current){
            if(!budget.active?.choices.length||budget.deadline-Date.now()<25)return;
            const reference=retry?.referenceSec??fastest.time;
            const cap=Math.min(120,.25*reference,allowance(options,reference));
            const limit=Math.min(reference+cap,retry?.ceiling??Infinity);
            const stop=Math.min(budget.deadline-15,Date.now()+5);
            for(const choice of budget.active.choices){
                if(choice.time>limit||Date.now()>=stop)break;
                const ids=budget.active.path(choice);
                if(!ids)continue;
                if(current&&ids.length===fastest.ids.length&&ids.every((id,i)=>id===fastest.ids[i])){
                    stats.rejoinEdges=Math.max(stats.rejoinEdges||0,choice.count);
                    stats.rejoinResult='same';
                    continue;
                }
                const route=check(ids,()=>null,{...budget,deadline:stop});
                if(!route||Math.abs(route.duration-choice.time)>.001||route.duration>limit||
                    route.duration<(current?.duration??reference)-.001||
                    !moving.assess(route,fix,fix,Date.now()).allowed)continue;
                stats.rejoinResult=current?'candidate':'fallback';
                stats.rejoinEdges=choice.count;
                return {route,ids};
            }
        }
        if(!reused)stage='certify';
        let base=reused?.route||check(fastest.ids,fail);
        if(!base&&expanded){
            // Recheck the original minimum before considering any longer route.
            prepared={...prepared,flags:prepared.extended};
            // A short-lead rejection already passed full road certification.
            // Wider road evidence cannot increase the available lead.
            if(reason!=='short-lead')base=check(fastest.ids,fail,budget);
            if(base)stage='evidence';
        }
        if(!base){
            const recovering=options.recovery===true||expanded;
            if (!['route-coverage','unsupported-road'].includes(reason)&&
                !(expanded&&detail==='unproven-detour')&&
                    !(recovering&&['route-loop','turn-ambiguity','short-lead'].includes(reason)))return reject(reason,detail);
            const referenceSec=fastest.time,originReason=reason;
            const max=allowance(options,referenceSec);
            const memo=prepared.coverageMemo;
            const inside=(edge,a,b)=>{
                if(edge.service&&!starts.some(s=>s.edge.service)&&!ends.some(s=>s.edge.service))return false;
                if(a!==edge.a||b!==edge.b)return prepared.covered.segment(a,b);
                if(!memo[edge.id])memo[edge.id]=prepared.covered.segment(a,b)?1:2;
                return memo[edge.id]===1;
            };
            const attempt=(avoidCircle,short=false)=>{
                const cap=avoidCircle?60:recovering?Math.min(120,.25*referenceSec):Math.min(60,.1*referenceSec);
                const limitSec=Math.min(cap,max);
                if(!(limitSec>0)||(expanded||hardDeadline)&&stopped())return null;
                stage=avoidCircle?'circle-bypass':short?'distance-retry':'retry';
                retry={recovering,avoidCircle,short,referenceSec,limitSec,ceiling:referenceSec+limitSec,inside,fix,
                    margin:fix?fix.reserveM+fix.speed/3.6*Math.min(1.2,Math.max(0,(Date.now()-fix.at)/1000)+.1):0};
                if(!short&&!avoidCircle&&originReason==='short-lead'&&fastest.previous)
                    retry.tail=certifiedTail(g,fastest);
                const path=search();
                if(!path)return null;
                const route=check(path.ids,fail,expanded?budget:null);
                if(!route)return null;
                if(route.duration>retry.ceiling||route.duration<referenceSec-.001)return fail('time-mismatch');
                fastest=path;
                return route;
            };
            base=attempt(false,expanded&&detail==='unproven-detour');
            // Keep the complete graph when checking exit ambiguity. Only the
            // search excludes circles, and both attempts use the same reference.
            if(!base&&expanded&&attempts===2&&!shared){
                if(detail==='unclear-circle')base=attempt(true);
                else if(detail==='unproven-detour'&&!retry.short)base=attempt(false,true);
            }
            if(!base&&retry&&!retry.avoidCircle&&!stopped()){
                const joined=rejoin(null);
                if(joined){
                    base=joined.route;
                    fastest={ids:joined.ids,time:base.duration};
                    stage='rejoin';
                }
            }
            if(!base)return (expanded||hardDeadline)&&stopped()?reject('time-limit','retry-budget'):reject(reason,detail);
            reason=originReason;
        }
        if (Math.abs(base.duration-fastest.time)>.001) return reject('time-mismatch');
        if(hardDeadline&&stopped())return reject('time-limit');
        if(options.retainEdges===true)base.edgeIds=fastest.ids.slice();
        const routes=[base],keys=new Set([fastest.ids.join(',')]);
        const joined=stats.rejoinResult==='fallback'?null:rejoin(base);
        if(joined){
            routes.push(joined.route);
            keys.add(joined.ids.join(','));
        }
        const solarSearch={};
        const labels=alternatives(g,starts,ends,start,entry?.point||end,options,base,retry,prepared,fastest,solarSearch,lower);
        const priorIds=[];
        const ceiling=retry?.ceiling??base.duration+allowance(options,base.duration);
        const streets=options.streetSearch===true&&options.streetExpansion!==false&&!options.recovery&&!options.retainEdges&&!timed&&
            !options.observation&&!fix&&lower&&S&&ceiling>base.duration&&
            Number.isFinite(options.solarDeadline)&&Date.now()+70<options.solarDeadline;
        const used=streets?new Set(fastest.ids):null;
        for (const l of labels) {
            if(!l.refined&&routes.length>=3)continue;
            if(l.refined&&(Date.now()>=options.solarDeadline||routes.length>=5||
                priorIds.length>=2&&!solarSearch.early))break;
            if (!l.edgeIds||keys.has(l.edgeIds.join(','))) continue;
            // Two new slots should not go to near-identical corridors. Count
            // overlap by seconds, not node count, so dense junctions don't win.
            if(l.refined&&priorIds.some(({ids,prior})=>{
                if(l.edgeIds.reduce((n,id)=>n+(ids.has(id)?g.edges[id].seconds:0),0)<=.94*l.time)return false;
                // A parallel block with a different roof line can still
                // improve the exposure frontier. Final comparison is separate.
                return !(l.direct+10<prior.direct||l.glare+5<prior.glare||l.longest+10<prior.longest);
            }))continue;
            const route=check(l.edgeIds);
            if (!route||Math.abs(route.duration-l.time)>.001||route.duration<base.duration-.001||
                route.duration>ceiling) continue;
            routes.push(route);keys.add(l.edgeIds.join(','));
            if(used)for(const id of l.edgeIds)used.add(id);
            if(l.refined)priorIds.push({ids:new Set(l.edgeIds),prior:l});
        }
        if(solarSearch.prior)solarSearch.additional=priorIds.length;
        if(used&&routes.length<5&&Date.now()+70<options.solarDeadline){
            const count=routes.length;
            try{
                addStreets(g,prepared,starts,ends,start,entry?.point||end,options,lower,ceiling,routes,used,check);
            }catch{/* Optional exploration must not invalidate a certified plan. */}
            stats.streetAdded=routes.length-count;
        }
        if(hardDeadline&&stopped())return reject('time-limit');
        const coords=base.geometry.coordinates;
        if(entry)for(const r of routes)r.mappedVehicleEntry=true;
        decide('ready',entry?'mapped-vehicle-entry':base.directedDetour?'directed-detour':retry?reason:stage);
        return {routes,waypoints:[{location:coords[0],distance:G.distance(start,coords[0])},
            {location:coords.at(-1),distance:G.distance(end,coords.at(-1))}],
            source:'device',packSavedAt:g.pack.savedAt,
            ...(solarSearch.prior?{solarSearch}:{}),
            search:{...stats,...(reused?{branchHit:true}:{})},
            ...(retry?{corridorRetry:{reason,...(retry.short?{short:true}:{}),...(retry.avoidCircle?{avoidCircle:true}:{}),referenceSec:retry.referenceSec,limitSec:retry.limitSec,
                extraSec:base.duration-retry.referenceSec}}:{})};
    }
    return {plan,branchContext:prepare,prime:g=>{prepare(g);}};
});
