/* Bounded, local-only endpoint evidence. These helpers return graph snaps,
 * never a synthetic road, a permission to enter, or a confirmed entrance. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./road-network'));
    else root.DeviceEndpoints = factory(root.RoadGraph);
})(typeof self !== 'undefined' ? self : globalThis, function (G) {
    'use strict';

    const angle=(a,b)=>Math.abs((a-b+540)%360-180);
    const direction=h=>Number.isFinite(h)&&h>=0&&h<360;
    const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<180&&Math.abs(p[1])<=75;
    const ordinary=(e,p,mask)=>!(p.flags[e.id]&mask)&&!p.circle.has(e.id)&&!e.bridge&&!e.tunnel&&
        !e.transitLane&&!e.ramp&&!/^(motorway|trunk)$/.test(e.highway)&&accessible(p.ways.get(e.way)?.tags);

    // Reconstruct a short approach on the *same* street. Only follow a unique
    // direct continuation between fixes; no routing/search for a plausible
    // backstory. Never drop a pending via-way restriction at the new origin.
    function advance(g,a,b,p,mask,chain) {
        if (a.edge===b.edge) return (b.t-a.t)*a.edge.length;
        let e=a.edge, meters=(1-a.t)*e.length;
        for(let i=0;i<6;i++) {
            const forward=g.outgoing(e.to).filter(x=>angle(x.heading,e.heading)<42);
            if(forward.length!==1)return null;
            const next=forward[0];
            if(next.service||!ordinary(next,p,mask)||next.highway!==e.highway||next.toll!==e.toll||
                next.way!==e.way&&(!e.name||e.name!==next.name)||angle(next.heading,e.heading)>18||
                !p.covered.segment(next.a,next.b)||!g.permitted(e,next)||g.advance?.(null,e,next)!=null||
                chain.includes(next))return null;
            chain.push(next);
            if(next===b.edge)return meters+b.t*next.length;
            meters+=next.length;
            e=next;
        }
        return null;
    }

    // A perpendicular arm may explain a competing projection. Parallel ways,
    // separated grades, and forks cannot be eliminated from GPS alone.
    function compatible(h,best,chain,p,mask) {
        const x=h.edge;
        if(!ordinary(x,p,mask)||x.service)return false;
        if(chain.some(e=>e===x||e.way===x.way&&e.from===x.to&&e.to===x.from))return true;
        const sep=angle(x.heading,best.edge.heading);
        return sep>=50&&sep<=130&&chain.some(e=>e.from===x.from||e.from===x.to||e.to===x.from||e.to===x.to);
    }

    function origin(g,point,{track,heading,tollFree}={},p) {
        if(!Array.isArray(track)||track.length<4||track.length>20||!direction(heading)||!valid(point))return null;
        const end=track.at(-1),now=Date.now(),mask=tollFree?3:1;
        if(end?.lng!==point[0]||end?.lat!==point[1]||end.at<now-3500||end.at>now+300)return null;
        const chain=[], observations=[];
        let last,expected=0,progress=0;
        for(const fix of track) {
            const pos=[fix?.lng,fix?.lat];
            if(!valid(pos)||!p.covered(pos)||!direction(fix.heading)||angle(fix.heading,heading)>24||
                !Number.isFinite(fix.at)||end.at-fix.at>8000||!Number.isFinite(fix.speed)||fix.speed<7||fix.speed>130||
                !Number.isFinite(fix.accuracy)||fix.accuracy<=0||fix.accuracy>7)return null;
            const hits=g.nearby(pos);
            const best=hits.find(h=>angle(h.edge.heading,fix.heading)<=18&&(1-h.t)*h.edge.length>.1);
            if(!best||best.distance>Math.min(4,hits[0].distance+.8)||best.edge.service||
                !ordinary(best.edge,p,mask)||!p.covered.segment(best.edge.a,best.edge.b))return null;
            if(last) {
                const dt=fix.at-last.fix.at;
                if(dt<=0||dt>2500)return null;
                const meters=dt*(fix.speed+last.fix.speed)/7200;
                const along=advance(g,last.best,best,p,mask,chain);
                if(along==null||along<0||Math.abs(along-meters)>Math.max(3,.45*meters)||
                    G.distance(last.pos,pos)>1.5*meters+3)return null;
                expected+=meters;
                progress+=along;
            } else {
                if(g.advance?.(null,null,best.edge)!=null)return null;
                chain.push(best.edge);
            }
            last={pos,best,fix};
            observations.push({best,hits});
        }
        const start=observations[0].best,finish=last.best;
        if(progress<15||Math.abs(expected-progress)>Math.max(4,.22*expected)||
            angle(G.bearing(start.point,point),heading)>18||angle(finish.edge.heading,heading)>18||
            finish.t*finish.edge.length<end.accuracy)return null;
        for(const {best,hits} of observations) {
            if(hits.some(h=>h.distance<best.distance+4&&!compatible(h,best,chain,p,mask)))return null;
        }
        return [finish];
    }

    const indexes=new WeakMap();
    const site=t=>t.amenity==='parking'||t.amenity==='fuel'||t.building&&t.building!=='no';
    const entry=t=>t.amenity==='parking_entrance'||(t.barrier==='entrance'||t.entrance)&&
        (t.motor_vehicle==='yes'||t.motorcar==='yes');
    function index(g) {
        if(indexes.has(g))return indexes.get(g);
        const nodes=new Map(),sites=[],members=new Set();
        for(const item of g.pack.elements) {
            const tags=item.tags;
            if(!tags)continue;
            if(item.type==='node'&&entry(tags)&&g.nodes.has(item.id))nodes.set(item.id,tags);
            if(item.type==='way'&&site(tags)&&!tags.highway&&Array.isArray(item.nodes)&&item.nodes.length>=4&&
                item.nodes.length<=512&&item.nodes[0]===item.nodes.at(-1))sites.push(item);
            if(item.type==='relation'&&tags.type==='multipolygon')
                for(const m of item.members||[])if(m.type==='way')members.add(m.ref);
        }
        const result={nodes,sites,members};
        indexes.set(g,result);
        return result;
    }
    function contains(g,ids,point) {
        const [x,y]=point;
        let inside=false,a=g.nodes.get(ids[0]);
        if(!a)return false;
        for(let i=1;i<ids.length;i++) {
            const b=g.nodes.get(ids[i]);
            if(!b)return false;
            if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
            a=b;
        }
        return inside;
    }
    function accessible(t) {
        return t&&(!t.barrier||t.barrier==='no'||t.barrier==='entrance')&&
            (!t.layer||t.layer==='0')&&(!t.level||t.level==='0')&&t.parking!=='private'&&
            (!t.opening_hours||t.opening_hours==='24/7')&&
            ['access','vehicle','motor_vehicle','motorcar'].every(k=>!t[k]||['yes','permissive','designated'].includes(t[k]))&&
            !Object.keys(t).some(k=>/^(access|vehicle|motor_vehicle|motorcar):|:conditional$/.test(k));
    }
    function publicEntry(t) {
        return accessible(t)&&!['exit','emergency','no','private','service'].includes(t.entrance)&&
            !['exit','exit_only','emergency'].includes(t.parking_entrance)&&t.exit!=='yes'&&
            (t.amenity==='parking_entrance'||t.motor_vehicle==='yes'||t.motorcar==='yes');
    }

    // No nearest-POI heuristic. A selected entrance must be on the directed
    // road itself. An area pin may use only a unique vehicle node belonging
    // to that same closed area. Keep the original pin for the arrival gap.
    function arrival(g,end,options={},p) {
        if(options.endpointAccess!==true||!valid(end)||!p.covered(end))return null;
        const {nodes,sites,members}=index(g);
        if(!nodes.size)return null;
        // Once a pin identifies a vehicle gate, never fall through to an
        // unrelated road just because the gate is private or unreachable.
        const blocked={hits:[],kind:'blocked-vehicle-entry'};
        let id;
        for(const n of nodes.keys())if(G.distance(g.nodes.get(n),end)<=1) {
            if(id!=null)return blocked;
            id=n;
        }
        if(id==null&&options.endpointExact===true)return null;
        const matches=sites.filter(s=>id==null?contains(g,s.nodes,end):s.nodes.includes(id));
        const area=matches[0];
        if(matches.length>1||area&&(members.has(area.id)||!accessible(area.tags)))return id==null?null:blocked;
        if(area&&!area.nodes.every(n=>g.nodes.has(n)&&p.covered(g.nodes.get(n))))return id==null?null:blocked;
        if(id==null) {
            if(!area)return null;
            const ids=area.nodes.slice(0,-1);
            const entrances=ids.filter(n=>publicEntry(nodes.get(n)));
            if(entrances.length!==1)return null;
            id=entrances[0];
            if(sites.some(s=>s!==area&&s.nodes.includes(id)))return null;
        }
        if(!publicEntry(nodes.get(id)))return blocked;
        const point=g.nodes.get(id),gapMeters=G.distance(point,end);
        if(gapMeters>90||!p.covered(point))return null;
        const hits=g.nearby(point).filter(({edge:e,t})=>{
            if(e.to!==id||t!==1||!ordinary(e,p,options.tollFree?3:1)||!p.covered.segment(e.a,e.b))return false;
            const road=p.ways.get(e.way).tags;
            if(road.service==='driveway'&&!['access','motor_vehicle','motorcar'].some(k=>road[k]==='yes'))return false;
            // A way leading OUT of the site must not be used as its approach.
            if(area&&contains(g,area.nodes,[e.b[0]*.95+e.a[0]*.05,e.b[1]*.95+e.a[1]*.05]))return false;
            return true;
        });
        return hits.length?{hits,point,kind:'mapped-vehicle-entry',gapMeters}:blocked;
    }

    return {origin,arrival};
});
