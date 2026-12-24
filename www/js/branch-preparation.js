/* Speculative motorcar recovery in the existing local road graph. The
 * candidates are hints only. Reattach and certify at a real fix before use. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'),require('./device-routing'));
    else root.BranchPreparation=factory(root.RoadGraph,root.DeviceRouting);
})(typeof self!=='undefined'?self:globalThis,function(G,D){
    'use strict';
    const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<180&&Math.abs(p[1])<=75;
    const course=h=>Number.isFinite(h)&&h>=0&&h<360;
    const diff=(a,b)=>(a-b+540)%360-180;
    const angle=(a,b)=>Math.abs(diff(a,b));
    const point=x=>[x.lng,x.lat];
    const between=(a,b,t)=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];

    // Require displacement supported by multiple recent fixes. The worker
    // also checks the age of the final fix relative to its monotonic session.
    function motion(r){
        const track=r.track;
        const active=f=>f&&valid(point(f))&&Number.isFinite(f.at)&&Number.isFinite(f.accuracy)&&
            f.accuracy>0&&f.accuracy<=10&&Number.isFinite(f.speed)&&f.speed>=7&&f.speed<160&&course(f.heading);
        if(!Array.isArray(track)||track.length<3||track.length>20||!active(r.track.at(-1)))return null;
        const end=track.at(-1);
        if(G.distance(point(end),r.start)>.1||angle(end.heading,r.heading)>12)return null;
        let expected=0;
        for(let i=track.length-2;i>=0;i--){
            const x=track[i],y=track[i+1];
            if(!active(x)||x.at>=y.at||y.at-x.at>2500||end.at-x.at>8000||angle(x.heading,r.heading)>30)return null;
            const d=(y.at-x.at)*(y.speed+x.speed)/7200;
            if(G.distance(point(x),point(y))>1.5*d+6)return null;
            expected+=d;
            const actual=G.distance(point(x),r.start);
            if(i===track.length-2||end.at-x.at<600||actual<Math.max(7,x.accuracy+end.accuracy))continue;
            if(actual<.55*expected-2||actual>1.4*expected+4||angle(G.bearing(point(x),r.start),r.heading)>22)return null;
            return x;
        }
        return null;
    }

    function reference(line){
        const along=[0];
        for(let i=1;i<line.length;i++)along.push(along[i-1]+G.distance(line[i-1],line[i]));
        function nearest(p,lo=0,hi=Infinity){
            let best={distance:Infinity};
            for(let i=1;i<line.length&&along[i-1]<hi;i++){
                if(along[i]<lo)continue;
                const h=G.projection(p,line[i-1],line[i]);
                const m=along[i-1]+(along[i]-along[i-1])*h.t;
                if(m>=lo&&m<=hi&&h.distance<best.distance)best={distance:h.distance,m};
            }
            return best;
        }
        function at(m){
            for(let i=1;i<line.length;i++)if(along[i]>=m&&along[i]>along[i-1])
                return between(line[i-1],line[i],(m-along[i-1])/(along[i]-along[i-1]));
            return line.at(-1);
        }
        return {nearest,at,length:along.at(-1)};
    }

    // Keep the shared graph immutable. A candidate may start mid-edge,
    // so relation history lost at that boundary must be guarded separately.
    const restricted=new WeakMap();
    function history(g){
        if(restricted.has(g))return restricted.get(g);
        const via=new Set(),entry=new Set();
        for(const rel of g.pack.elements){
            if(rel.type!=='relation'||!String(rel.tags?.type).startsWith('restriction'))continue;
            for(const m of rel.members||[]){
                if(m.type==='way'&&m.role==='via')via.add(m.ref);
                if(m.type==='node'&&m.role==='via')entry.add(m.ref);
            }
        }
        const guards={via,entry};
        restricted.set(g,guards);
        return guards;
    }

    function discover(g,p,r,prior){
        const line=reference(r.line);
        const mask=r.tollFree?3:1,{via,entry}=history(g);
        // An unknown-via restriction may span an arbitrary number of edges.
        // Never seed a new search halfway through an unresolved restriction.
        const directed=e=>{
            const t=p.ways.get(e.way).tags;
            return t.motorroad!=='yes'&&['yes','true','1','-1'].includes(t['oneway:motorcar']||t['oneway:motor_vehicle']||t.oneway);
        };
        const allowed=e=>!(p.extended[e.id]&mask)&&!p.circle.has(e.id)&&!e.service&&!e.ramp&&!e.transitLane&&
            !e.bridge&&!e.tunnel&&!e.layer&&e.highway!=='motorway'&&(e.highway!=='trunk'||directed(e))&&
            !via.has(e.way)&&g.advance?.(null,null,e)==null;
        const legal=(a,b)=>a.to===b.from&&g.permitted(a,b)&&g.advance?.(null,a,b)==null&&allowed(b);
        const hits=g.nearby(r.start),first=hits[0];
        if(!first||first.distance>8)return [];
        const snap=hits.find(h=>h.distance<=first.distance+.1&&angle(h.edge.heading,r.heading)<=30&&
            (1-h.t)*h.edge.length>.1);
        if(!snap||!allowed(snap.edge))return [];
        let edge=snap.edge;
        // Never use a bearing to prefer an adjacent carriageway or an
        // overpass. Connected projections onto the very same arm are fine.
        if(hits.some(({edge:x,distance})=>distance<first.distance+4&&
            ![x.from,x.to].some(n=>n===edge.from||n===edge.to)))return [];
        const pos=line.nearest(r.start);
        if(pos.distance>Math.max(8,r.accuracy*1.5)){
            // Early drift is a hint only once motion follows the *new*
            // physical road, away from the route. A single lateral outlier
            // or a nearby parallel alignment cannot trigger a plan.
            const old=G.projection(point(prior),edge.a,edge.b);
            if(entry.has(edge.from)||snap.distance>5||old.distance>6||old.t>=snap.t||
                pos.distance<line.nearest(point(prior)).distance+5)return [];
            return [{kind:'drift',anchor:r.start,heading:r.heading,edgeId:edge.id,way:edge.way,
                approachId:null,junction:edge.a,turn:0,distanceToJunction:0}];
        }
        const horizon=Math.min(210,Math.max(45,r.speed/3.6*15));
        const result=[],seen=new Set();
        let meters=(1-snap.t)*edge.length,start=snap.point;
        for(let i=0;i<40&&meters<=horizon&&Date.now()<r.deadline;i++){
            if(seen.has(edge.to)||!p.covered.segment(start,edge.b))break;
            seen.add(edge.to);
            const expected=pos.m+meters,near=line.nearest(edge.b,Math.max(pos.m,expected-12),expected+12);
            if(near.distance>6||line.length-near.m<7)break;
            const ahead=G.bearing(line.at(near.m),line.at(near.m+13));
            const arms=g.outgoing(edge.to).filter(x=>x.to!==edge.from)
                .sort((x,y)=>angle(x.heading,ahead)-angle(y.heading,ahead));
            const main=arms[0];
            if(!main||angle(main.heading,ahead)>30||!legal(edge,main))break;
            if(arms.length>1&&angle(arms[1].heading,ahead)<angle(main.heading,ahead)+12)break;
            for(const arm of arms.slice(1)){
                const turn=diff(arm.heading,edge.heading);
                if(Math.abs(turn)>112||angle(arm.heading,main.heading)<25||
                    arm.length<7||!legal(edge,arm)||seen.has(arm.to))continue;
                const anchor=between(arm.a,arm.b,Math.min(.6,Math.max(8,r.speed/3.6)/arm.length));
                if(!p.covered.segment(arm.a,anchor))continue;
                // Prioritize continuing straight past a scheduled turn and
                // shallow forks, then the nearest remaining legal side turns.
                const rank=meters/horizon+Math.abs(turn)/100-angle(main.heading,edge.heading)/140;
                result.push({kind:'branch',junction:edge.b,anchor,heading:arm.heading,edgeId:arm.id,
                    approachId:edge.id,way:arm.way,turn,distanceToJunction:meters,rank});
            }
            edge=main;meters+=edge.length;start=edge.a;
        }
        return result.sort((a,b)=>a.rank-b.rank);
    }

    function prepare(g,r={}){
        let attempts=0,reason='no-branch';
        const candidates=[];
        const done=why=>({candidates,attempts,reason:candidates.length?'ready':why});
        if(!g?.pack||!r||!valid(r.start)||!valid(r.end)||!course(r.heading)||
            !Number.isFinite(r.speed)||r.speed<7||r.speed>=160||!Number.isFinite(r.accuracy)||r.accuracy<=0||r.accuracy>10||
            !Number.isFinite(r.deadline)||!Array.isArray(r.line)||r.line.length<2||r.line.length>128||
            !r.line.every(valid))return done('invalid-request');
        if(Date.now()>=r.deadline)return done('time-limit');
        const prior=motion(r);
        if(!prior)return done('unstable-motion');
        const p=D.branchContext(g);
        if(!p?.covered(r.start)||!p.covered(r.end)||!p.covered(point(prior)))return done('no-coverage');
        const choices=discover(g,p,r,prior).slice(0,2);
        // The spare can share the first search at exactly the same origin.
        const batch={};
        for(const seed of choices){
            if(Date.now()>=r.deadline)return done('time-limit');
            attempts++;
            const plan=D.plan(g,seed.anchor,r.end,{
                heading:seed.heading,track:seed.kind==='drift'?r.track:undefined,
                endpointAccess:true,endpointExact:r.endpointExact,tollFree:r.tollFree,
                recovery:true,expandedSearch:true,retainEdges:true,batch,mode:'fastest',streetSearch:false,
                searchDeadline:r.deadline,solarDeadline:r.deadline,dateMs:r.dateMs,detour:r.detour,
                maxExtraSec:r.maxExtraSec,minLead:{speed:r.speed,accuracy:r.accuracy,reserveM:seed.reserveM||0},
                onDecision(why){reason=why;}
            });
            if(Date.now()>=r.deadline)return done('time-limit');
            const route=plan?.routes?.[0];
            if(!route)continue;
            if(route.edgeIds?.[0]!==seed.edgeId){reason='origin-mismatch';continue;}
            if(seed.reserveM&&candidates[0].route.edgeIds.join(',')===route.edgeIds.join(','))continue;
            // A drift can advance several blocks before the next real fix
            // authorizes recovery. Use the spare slot for one distinct plan
            // with a longer reaction window, never a displaced origin.
            if(seed.kind==='drift'&&choices.length===1){
                let lead=0;
                const reserveM=Math.min(130,Math.max(40,r.speed/3.6*12));
                for(const step of route.legs[0].steps){
                    const {type,modifier}=step.maneuver;
                    if(type==='arrive'||lead>reserveM)break;
                    if(!['depart','notification'].includes(type)&&
                        (!['new name','continue'].includes(type)||/right|left|uturn/.test(modifier))){
                        choices.push({...seed,reserveM});
                        break;
                    }
                    lead+=step.distance;
                }
            }
            candidates.push({...seed,route,anchor:route.geometry.coordinates[0],packSavedAt:g.pack.savedAt,
                ...(plan.corridorRetry?{corridorRetry:plan.corridorRetry}:{})});
        }
        return done(Date.now()>=r.deadline?'time-limit':reason);
    }
    return {prepare};
});
