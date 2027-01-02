/* Speculative motorcar recovery in the existing local road graph. The
 * candidates are hints only. Reattach and certify at a real fix before use. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(
        require('./road-network'),require('./device-routing'),require('./moving-recovery'));
    else root.BranchPreparation=factory(root.RoadGraph,root.DeviceRouting,root.MovingRecovery);
})(typeof self!=='undefined'?self:globalThis,function(G,D,M){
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
        // A short shape segment at the mouth of a road should not hide the
        // branch. Cross only an unbroken, legal continuation of that same
        // physical way, never another decision or the start of a via relation.
        function landing(approach,arm){
            let skipped=0,hops=0;
            while(arm.length<7){
                skipped+=arm.length;
                if(++hops>5||skipped>15||entry.has(arm.to)||!p.covered.segment(arm.a,arm.b))return;
                const exits=g.outgoing(arm.to).filter(e=>e.to!==arm.from);
                const next=exits[0];
                if(exits.length!==1||next.way!==arm.way||angle(next.heading,arm.heading)>12||
                    !legal(arm,next))return;
                approach=arm;arm=next;
            }
            return {approach,arm};
        }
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
            const then=point(prior),old=G.projection(then,edge.a,edge.b);
            if(entry.has(edge.from)||snap.distance>5||pos.distance<line.nearest(then).distance+5)return [];
            let approachId=null;
            if(old.distance>6||old.t>=snap.t){
                // The last two observations can straddle an OSM shape node.
                // Accept only a unique forward continuation of the same way.
                // A fork, reverse motion or adjacent carriageway is not proof.
                if(old.t!==0||old.distance>35||snap.t*edge.length<2)return [];
                const before=g.nearby(then);
                const hit=before.find(h=>h.edge.way===edge.way&&h.edge.to===edge.from&&h.distance<=4&&
                    h.distance<=before[0].distance+.1&&(1-h.t)*h.edge.length>2&&angle(h.edge.heading,edge.heading)<=12);
                if(!hit||!allowed(hit.edge)||!legal(hit.edge,edge)||
                    g.outgoing(edge.from).some(x=>x!==edge&&x.to!==hit.edge.from)||
                    before.some(h=>h.distance<hit.distance+4&&h.edge.way!==edge.way)||
                    !p.covered.segment(hit.point,edge.a)||!p.covered.segment(edge.a,snap.point))return [];
                const along=(1-hit.t)*hit.edge.length+snap.t*edge.length;
                if(Math.abs(along-G.distance(then,r.start))>4)return [];
                approachId=hit.edge.id;
            }
            return [{kind:'drift',anchor:r.start,heading:r.heading,edgeId:edge.id,way:edge.way,
                approachId,junction:edge.a,turn:0,distanceToJunction:0}];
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
            for(const outgoing of arms.slice(1)){
                const turn=diff(outgoing.heading,edge.heading);
                if(Math.abs(turn)>112||angle(outgoing.heading,main.heading)<25||
                    !legal(edge,outgoing)||seen.has(outgoing.to))continue;
                const target=landing(edge,outgoing);
                if(!target||seen.has(target.arm.to))continue;
                const {approach,arm}=target;
                const anchor=between(arm.a,arm.b,Math.min(.6,Math.max(8,r.speed/3.6)/arm.length));
                if(!p.covered.segment(arm.a,anchor))continue;
                // Prioritize continuing straight past a scheduled turn and
                // shallow forks, then the nearest remaining legal side turns.
                const rank=meters/horizon+Math.abs(turn)/100-angle(main.heading,edge.heading)/140;
                result.push({kind:'branch',junction:edge.b,anchor,heading:arm.heading,edgeId:arm.id,
                    approachId:approach.id,way:arm.way,turn,distanceToJunction:meters,rank});
            }
            edge=main;meters+=edge.length;start=edge.a;
        }
        result.sort((a,b)=>a.rank-b.rank);
        // With only two slots, avoid two nearly parallel predictions at the
        // same junction if the opposite arm is comparably close and legal.
        const firstChoice=result[0];
        if(result.length>2&&angle(firstChoice.heading,result[1].heading)<30){
            const other=result.findIndex(x=>x.approachId===firstChoice.approachId&&
                angle(firstChoice.heading,x.heading)>=45&&x.rank<=result[1].rank+.35);
            if(other>1)result.splice(1,0,result.splice(other,1)[0]);
        }
        return result;
    }

    // This only suppresses a repeated speculative search. The live planner
    // still reattaches, checks the approach and certifies the entire suffix.
    function sameDirection(g,r,seed,hint){
        if(!M||hint.kind!==seed.kind||hint.edgeId!==seed.edgeId||hint.approachId!==seed.approachId||
            hint.packSavedAt!==g.pack.savedAt||hint.way!==seed.way||!valid(hint.anchor)||
            hint.route?.edgeIds?.[0]!==seed.edgeId)return false;
        const e=g.edges[seed.edgeId];
        if(!e||angle(e.heading,seed.heading)>28)return false;
        const before=G.projection(hint.anchor,e.a,e.b),next=G.projection(seed.anchor,e.a,e.b);
        const advance=(next.t-before.t)*e.length;
        if(before.distance>.2||advance<0||advance>220)return false;
        const turn=M.turns(hint.route,350)[0];
        return !turn||turn.meters-advance>=M.requiredLead(r,turn);
    }

    // A shallow fork may be a short dead end. Only discard a branch when
    // its forced continuation has no legal exit and cannot contain the
    // destination, including a mapped vehicle entrance up to 90 m away.
    // Unknown or branching continuations still require the normal planner.
    function deadEnd(g,p,r,seed){
        const mask=r.tollFree?3:1;
        let e=g.edges[seed.edgeId],state=null,work=0;
        for(let i=0;i<6;i++){
            if(G.projection(r.end,e.a,e.b).distance<=90||Date.now()>=r.deadline)return false;
            let next,restriction;
            for(const x of g.outgoing(e.to)){
                if(++work>24)return false;
                if(p.extended[x.id]&mask||!g.permitted(e,x))continue;
                const pending=g.advance?.(state,e,x);
                if(pending===false)continue;
                if(next)return false;
                next=x;restriction=pending;
            }
            if(!next)return true;
            e=next;state=restriction;
        }
        return false;
    }

    function prepare(g,r={},held=[]){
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
        const choices=discover(g,p,r,prior).slice(0,8);
        // A second direction or longer lead may borrow the other slot
        // only while there is no live prediction of the other kind.
        const limit=held.some(h=>h.kind!==choices[0]?.kind)?1:2;
        // The spare can share the first search at exactly the same origin.
        const batch={};
        for(const seed of choices){
            if(candidates.length>=limit||attempts>=2)break;
            if(Date.now()>=r.deadline)return done('time-limit');
            if(!seed.reserveM){
                const matches=held.filter(h=>sameDirection(g,r,seed,h));
                if(matches.length){
                    candidates.push(...matches.slice(0,limit-candidates.length));
                    continue;
                }
            }
            // A reusable direction occupies a slot, not a search attempt.
            // When a higher-ranked arm fails, spend any remaining attempt
            // on another road instead of leaving the second slot empty.
            // A proven cul-de-sac cannot lead to the target even when it
            // is the only fork. Preserve the two attempts for viable arms.
            if(!seed.reserveM&&deadEnd(g,p,r,seed))continue;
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
            if(seed.kind==='drift'&&limit===2&&choices.length===1){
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

    // One worker owns the graph and at most two hints. Keep the real fix
    // and the original computation time on each hint, including on reuse.
    const ttl=20000;
    function policy(g,r){
        if(!g?.pack||!valid(r?.end)||typeof r.branchKey!=='string'||!r.branchKey||r.branchKey.length>256)return;
        return {g,pack:g.pack,savedAt:g.pack.savedAt,branchKey:r.branchKey,lng:r.end[0],lat:r.end[1],
            tollFree:!!r.tollFree,endpointExact:!!r.endpointExact,mode:r.mode,detour:r.detour??'auto',
            maxExtraSec:Number.isFinite(r.maxExtraSec)?r.maxExtraSec:Infinity};
    }
    function recent(r,now){
        if(!Array.isArray(r.track)||r.track.length<3||r.track.length>20)return false;
        const at=r.track?.at(-1)?.at;
        return Number.isFinite(at)&&now-at<=3500&&now-at>=-300;
    }
    function createSlots(compute=prepare){
        let key,held=[];
        function clear(){key=undefined;held=[];}
        function matches(g,r){
            const next=policy(g,r);
            return !!key&&!!next&&Object.keys(key).every(k=>key[k]===next[k]);
        }
        function live(h,now){return now>=h.preparedAt&&now-h.preparedAt<ttl;}
        function expire(now=Date.now()){
            held=held.filter(h=>live(h,now));
            if(!held.length){clear();return null;}
            return Math.min(...held.map(h=>h.preparedAt+ttl));
        }
        function probe(g,r,now=Date.now()){
            expire(now);
            if(!matches(g,r))clear();
            const target=policy(g,r);
            let result;
            if(!target)result={reason:'invalid-request',attempts:0,candidates:[]};
            else if(!recent(r,now))result={reason:'stale-fix',attempts:0,candidates:[]};
            else result=compute(g,r,held);
            const candidates=[];
            let reused=0;
            if(result.candidates.length){
                const other=held.find(h=>h.kind!==result.candidates[0].kind);
                const next=result.candidates.slice(0,other?1:2).map(h=>{
                    if(held.includes(h)){reused++;return h;}
                    const hint={...h,preparedAt:now,fixAt:r.track.at(-1).at};
                    candidates.push(hint);
                    return hint;
                });
                if(other)next.push(other);
                key=target;
                held=next;
            }
            return {candidates,count:candidates.length,attempts:result.attempts,
                reason:reused&&!result.attempts?'direction-reuse':result.reason,
                ...(held.length>candidates.length?{retained:true}:{}),...(reused?{reused}:{})};
        }
        function peek(g,r,now=Date.now()){
            if(!r?.recovery||r.observation||!matches(g,r)||!recent(r,now))return;
            const hints=held.filter(h=>live(h,now)&&r.track.at(-1).at>h.fixAt);
            return hints.length?hints:undefined;
        }
        function take(g,r,now=Date.now()){
            const hints=peek(g,r,now);
            clear();
            return hints;
        }
        return {probe,take,peek,expire,matches,clear};
    }
    return {prepare,createSlots};
});
