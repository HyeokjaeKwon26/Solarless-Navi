/* Search only. Every local label needs a separate road and maneuver check. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network.js'));
    else root.SunPaths=factory(root.RoadGraph);
})(typeof window==='undefined'?globalThis:window,function(roads){
    'use strict';
    const {distance,projection,Heap}=roads;
    const inside=(p,b)=>!b||p[1]>=b[0]&&p[0]>=b[1]&&p[1]<=b[2]&&p[0]<=b[3];
    const mix=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
    const bounds=v=>Math.min(1,Math.max(0,Number(v)||0));
    const keys=['time','glare','direct','longest','difficulty','run','sharedLight'];
    const covers=(a,b)=>keys.every(k=>(a[k]??0)<=(b[k]??0)+1e-6);
    const dominates=(a,b)=>covers(a,b)&&!covers(b,a);
    // RoadGraph builds a fresh edge array for each pack. Cache only topology.
    // Travel times, pack bounds and toll policies are read again on every query.
    const reverseIndex=new WeakMap();
    function incomingEdges(edges){
        const old=reverseIndex.get(edges);
        if(old&&old.size===edges.length&&old.first===edges[0]&&old.last===edges.at(-1))return old.index;
        const index=new Map();
        for(const e of edges){
            if(!index.has(e.to))index.set(e.to,[]);
            index.get(e.to).push(e);
        }
        reverseIndex.set(edges,{size:edges.length,first:edges[0],last:edges.at(-1),index});
        return index;
    }
    // Reverse travel-time bounds omit turn costs and restrictions. They can
    // eliminate unreachable cul-de-sacs, never authorize a maneuver.
    function lowerBounds(graph,ends,ok,limit){
        if(!graph.edges?.length||graph.edges.length>(graph.solarAllowed?20000:16000))return null;
        const incoming=incomingEdges(graph.edges),times=new Map(),heap=new Heap();
        function add(node,cost){
            if(!(cost<=limit)||cost>=(times.get(node)??Infinity))return;
            times.set(node,cost);heap.push({node,cost});
        }
        for(const p of ends)if(ok(p.edge))add(p.edge.from,p.edge.seconds*p.t);
        while(heap.items.length){
            const {node,cost}=heap.pop();
            if(cost!==times.get(node))continue;
            for(const e of incoming.get(node)||[])if(ok(e))add(e.from,cost+e.seconds);
        }
        return times;
    }
    // Incoming directed turns, packed once per immutable road snapshot. No
    // position, forecast, user settings or trip weights survive a query.
    const incomingCSR=new WeakMap();
    function turnBounds(graph,ends,limit,deadline){
        const edges=graph.edges,n=edges?.length;
        if(!n||n>32000||!ends?.length||!(limit>0)||!Number.isFinite(deadline)||Date.now()>=deadline)return null;
        let csr=incomingCSR.get(edges);
        if(!csr){
            const index=new Map(),offset=new Uint32Array(n+1),ids=new Uint32Array(n);
            for(let i=0;i<n;i++){
                if((i&255)===0&&Date.now()>=deadline||edges[i].id!==i)return null;
                const v=edges[i].to;
                if(!index.has(v))index.set(v,index.size);
                offset[index.get(v)+1]++;
            }
            for(let i=1;i<=index.size;i++)offset[i]+=offset[i-1];
            const cursor=offset.slice(0,index.size);
            for(const e of edges)ids[cursor[index.get(e.to)]++]=e.id;
            csr={index,offset,ids};
            incomingCSR.set(edges,csr);
        }
        const {index,offset,ids}=csr,q=new Heap(),remain=new Float64Array(n).fill(Infinity);
        let work=0;
        // Costs start AFTER a directed edge. Seed with the partial final
        // edge, not the full destination street. Omit via-way state, tolls
        // and coverage to stay optimistic. Never use a bound as permission.
        function relax(e,dt){
            const k=index.get(e.from);
            if(k===undefined)return;
            for(let j=offset[k];j<offset[k+1];j++){
                const p=edges[ids[j]];
                if(dt>=remain[p.id]||!graph.permitted(p,e))continue;
                const t=dt+(Math.abs((p.heading-e.heading+540)%360-180)>40?3:0);
                if(t<=limit+1e-6&&t<remain[p.id]){
                    remain[p.id]=t;q.push({id:p.id,cost:t});
                }
            }
        }
        for(const h of ends)relax(h.edge,h.edge.seconds*h.t);
        while(q.items.length){
            if((work++&63)===0&&Date.now()>=deadline)return null;
            const {id,cost}=q.pop();
            if(cost===remain[id]&&cost+edges[id].seconds<=limit+1e-6)relax(edges[id],cost+edges[id].seconds);
        }
        return Date.now()<deadline?remain:null;
    }
    const strength=(l,mode,w)=>l.time+.8*l.difficulty+.4*l.sharedLight+(mode==='shade'?l.direct*1.7+l.glare*.32+l.longest*.18:(l.glare*2+l.longest*.7)*w/75);
    // A bucket is safe only if the caller quantizes its solar/forecast clock
    // the same way. Never share scores across queries, partial edges or lanes.
    function lighting(score,bucket,offset){
        const memo=Number.isFinite(bucket)&&bucket>0?new Map():null;
        return (e,a,b,elapsed,travel)=>{
            if(travel<=0||e.tunnel)return {};
            const t=offset+elapsed+travel/2;
            if(!memo||a!==0||b!==1)return score(e,t,mix(e.a,e.b,(a+b)/2));
            const bin=Math.floor(t/bucket),item=memo.get(e);
            if(item?.bin===bin)return item.light;
            const light=score(e,t,mix(e.a,e.b,.5));
            memo.set(e,{bin,light});
            return light;
        };
    }
    // Recheck only the surviving local labels, never expand the network again.
    // Walk backwards: the longest uninterrupted run is direction-invariant.
    function shifted(label,delta,light){
        let glare=0,direct=0,strong=0,run=0,longest=0;
        for(let p=label;p;p=p.prev){
            const dt=(p.b-p.a)*p.edge.seconds;
            const value=light(p.edge,p.a,p.b,p.time-dt+delta,dt);
            const risk=bounds(value.glare);
            glare+=risk*dt;
            direct+=bounds(value.direct)*dt;
            if(risk>.45){strong+=dt;run+=dt;}else run=0;
            longest=Math.max(longest,run);
        }
        return {glare,direct,strong,longest};
    }
    // Screen the first probe against the fastest surviving legal local path.
    // Paid time and hard turns count, even on the lowest exposure candidate.
    // This is exploration priority only. The whole-route comparison remains
    // responsible for measured shade, detour limits and the driving decision.
    function promote(labels,light,mode,weight,opt){
        if(labels.length<2||!opt.robust||mode!=='shade'&&(mode!=='glareFree'||!weight))return;
        const base=labels.reduce((p,q)=>q.time<p.time?q:p),shade=mode==='shade';
        const budget=Number.isFinite(opt.extra)?Math.max(0,opt.extra):Infinity;
        const margin=Number.isFinite(opt.shiftSec)?Math.max(60,Math.min(600,opt.shiftSec)):300;
        const value=(a,b)=>{
            const continuous=a.glare-b.glare,streak=a.longest-b.longest,strong=a.strong-b.strong;
            if(streak<-.5||strong<-.5||continuous<-.01)return 0;
            if(shade)return a.direct-b.direct;
            // Crossing .45 by a fraction of a point must not turn a tiny
            // physical difference into a large apparent benefit.
            if(continuous<1)return 0;
            return continuous+Math.min(continuous*2,strong*.5+streak*.25);
        };
        if(shade?base.direct<1:base.glare<1)return;
        const candidates=labels.filter(p=>p!==base&&p.time<=base.time+budget&&value(base,p)>0);
        if(!candidates.length)return;
        let work=0;
        for(const l of [base,...candidates])for(let p=l;p;p=p.prev)if(++work>600)return;
        const early=shifted(base,-margin,light),late=shifted(base,margin,light);
        let best=0,winner;
        for(const candidate of candidates){
            const left=value(early,shifted(candidate,-margin,light));
            if(left<=0)continue;
            const right=value(late,shifted(candidate,margin,light));
            const saving=Math.min(left,right,value(base,candidate));
            const extra=candidate.time-base.time+.8*Math.max(0,candidate.difficulty-base.difficulty);
            const merit=saving*(shade?1:weight/75)-extra*.15;
            if(merit>best){best=merit;winner=candidate;}
        }
        if(winner&&labels[0]!==winner)labels.unshift(...labels.splice(labels.indexOf(winner),1));
    }
    function search(graph,start,end,score,opt={}){
        const {heading,tollFree,mode='glareFree',maxSeconds=Infinity}=opt;
        let starts,ends;
        try{starts=graph.snap(start,heading,tollFree);ends=graph.snap(end,undefined,tollFree);}catch{return [];}
        const finish=new Map(ends.map(p=>[p.edge.id,p.t])),deck=new Heap(),labels=new Map(),results=[];
        const ok=e=>(graph.solarAllowed?graph.solarAllowed(e):!e.service)&&!(tollFree&&e.toll)&&inside(e.a,graph.pack.bounds)&&inside(e.b,graph.pack.bounds);
        // Paired searches may share an identical road mask, end positions
        // and deadline. The memo belongs to this plan and never outlives it.
        // The foreground device planner can lend its completed reverse table
        // for these exact snaps. It ignores turn delays, so it only prunes.
        const roadBounds=opt.roadBounds;
        const reverse=roadBounds?null:opt.paired?.reverse??lowerBounds(graph,ends,ok,maxSeconds);
        if(opt.paired)opt.paired.reverse=reverse;
        // Only re-order exploration of optional alternatives. The exact
        // time bound above and the certified fastest route are unchanged.
        const focus=opt.focus||1;
        const weight=Number.isFinite(opt.weight)?Math.min(100,Math.max(0,opt.weight)):75;
        const order=(a,b)=>strength(a,mode,weight)-strength(b,mode,weight);
        const lightAt=lighting(score,opt.scoreBucketSec,opt.offsetSec||0);
        // At a merge, reaching the same edge later may put a downstream
        // street in shade. Keep one spare prefix per directed turn state in
        // the foreground only. It never enters the primary search queue.
        const later=opt.timeAlternatives&&Number.isFinite(maxSeconds)&&opt.scoreBucketSec>0?new Map():null;
        function retain(bucket,l){
            if(bucket.some(other=>covers(other,l)))return;
            for(let i=bucket.length-1;i>=0;i--)if(dominates(l,bucket[i]))bucket.splice(i,1);
            bucket.push(l);
            if(bucket.length>6){
                // Keep the quickest arrival and the least exposed label.
                const quickest=bucket.reduce((a,b)=>a.time<b.time?a:b);
                const exposure=x=>mode==='shade'?x.direct:x.glare+x.longest;
                const least=bucket.reduce((a,b)=>exposure(a)<=exposure(b)?a:b);
                bucket.sort(order);
                let drop=bucket.length-1;
                while(bucket[drop]===quickest||bucket[drop]===least)drop--;
                bucket.splice(drop,1);
            }
            return bucket.includes(l);
        }
        function visit(prev,e,a,b,goal,replay=false){
            // A partial goal may be reachable even if driving beyond it isn't.
            if(!goal&&roadBounds&&roadBounds[e.id]===Infinity||!ok(e)||b<a)return;
            const restriction=graph.advance?.(prev?.restriction,prev?.edge,e);
            if(restriction===false)return;
            const angle=prev?Math.abs((e.heading-prev.edge.heading+540)%360-180):0;
            const turn=angle>40,travel=(b-a)*e.seconds,elapsed=prev?.time||0;
            const time=elapsed+travel+(turn?3:0);
            const remaining=goal?0:roadBounds?roadBounds[e.id]:reverse?reverse.get(e.to):distance(e.b,end)/31;
            if(remaining===undefined||time>maxSeconds||(roadBounds||reverse)&&time+remaining>maxSeconds+1e-6)return;
            // The turn belongs before entry into this edge. Keep the clock
            // independent of the accumulated sunlight and diversity scores.
            const light=lightAt(e,a,b,time-travel,travel);
            const risk=bounds(light.glare),run=risk>.45?(prev?.run||0)+travel:0;
            // Keep a candidate that leaves the exposed part of the fastest
            // route. Never bill diversification as travel time or shade.
            const sharedLight=(prev?.sharedLight||0)+(opt.streetPenalty?travel*opt.streetPenalty(e):opt.baseline?.has(e.id)?
                travel*(opt.streetDiversity?1:mode==='shade'?bounds(light.direct):risk*weight/75):0);
            const l={prev,edge:e,a,b,time,run,restriction,longest:Math.max(prev?.longest||0,run),
                sharedLight,
                strong:(prev?.strong||0)+(risk>.45?travel:0),
                glare:(prev?.glare||0)+risk*travel,direct:(prev?.direct||0)+bounds(light.direct)*travel,
                difficulty:(prev?.difficulty||0)+(turn?3:0)+(e.constrained?travel*.25:0)};
            const key=restriction?e.id+'|'+restriction.key:e.id;
            l.key=key;
            if(replay)return l;
            const bucket=goal?results:labels.get(key)||[];
            if(recovering){
                if(bucket.length&&bucket[0].time<=time)return;
                bucket.length=0;
            }
            if(later&&!goal&&!recovering){
                for(const other of bucket){
                    const [early,late]=time<other.time?[l,other]:[other,l];
                    if(late.time-early.time<opt.scoreBucketSec||!covers(early,late))continue;
                    const saved=later.get(key);
                    if(saved?order(late,saved)<0:later.size<192)later.set(key,late);
                }
            }
            if(!retain(bucket,l)||goal)return;
            labels.set(key,bucket);
            l.cost=recovering?time+remaining:strength(l,mode,weight)+focus*remaining;
            deck.push(l);
        }
        function step(prev,e,t){
            if(finish.has(e.id))visit(prev,e,t,finish.get(e.id),true);
            visit(prev,e,t,1,false);
        }
        let recovering=false;
        for(const s of starts)step(null,s.edge,s.t);
        // On a one-way grid a legal approach can require coming back to a
        // junction from a different street. Defer these until every simple
        // approach fails. Never add a loop to a viable route to buy shade.
        let junctionReturn=false;
        const limit=opt.streetPenalty?1050:3500;
        let examined=0;
        searchLoop:for(let n=0;n<limit;n++){
            if((n&63)===0&&Date.now()>=opt.solarDeadline)break;
            if(!deck.items.length||n===2000&&!results.length&&junctionReturn&&!recovering){
                if(results.length||!junctionReturn||recovering)break;
                // Restart with time-only edge dominance. This also permits
                // a legal return via several nodes of a divided road. Keep
                // the original expansion budget and all turn restrictions.
                recovering=true;labels.clear();deck.items.length=0;
                for(const s of starts)step(null,s.edge,s.t);
                if(!deck.items.length)break;
            }
            const p=deck.pop();
            if(!labels.get(p.key)?.includes(p))continue;
            if(recovering&&results.length&&reverse&&p.cost>=results[0].time)break;
            for(const e of graph.outgoing(p.edge.to)){
                if(opt.streetPenalty&&(++examined>3750||(examined&63)===0&&Date.now()>=opt.solarDeadline))break searchLoop;
                if(!graph.permitted(p.edge,e))continue;
                if(!recovering){
                    let ancestor=p;
                    while(ancestor&&ancestor.edge.from!==e.to)ancestor=ancestor.prev;
                    if(ancestor){junctionReturn=true;continue;}
                }
                step(p,e,0);
            }
        }
        // Replay the existing suffix on its new clock, bounded separately
        // from expansion. Never simulate a wait or a loop to miss sunlight.
        if(!recovering&&later?.size){
            let work=0;
            const cutoff=opt.solarDeadline-25;
            replay:for(const goal of results.slice().sort(order)){
                const tail=[];
                for(let q=goal;q.prev;q=q.prev){
                    if(++work>480||Date.now()>=cutoff)break replay;
                    tail.push(q);
                    let at=later.get(q.prev.key);
                    if(!at||at.time-q.prev.time<opt.scoreBucketSec||
                        goal.time+at.time-q.prev.time>maxSeconds+1e-6)continue;
                    const seen=new Set();
                    for(let v=at;v;v=v.prev){
                        if(++work>480)break replay;
                        seen.add(v.edge.from);
                    }
                    for(let i=tail.length-1;i>=0;i--){
                        if(++work>480||Date.now()>=cutoff)break replay;
                        const s=tail[i],e=s.edge;
                        seen.add(at.edge.to);
                        if(seen.has(e.to)||at.edge.to!==e.from||!graph.permitted(at.edge,e)){at=null;break;}
                        at=visit(at,e,s.a,s.b,i===0,true);
                        if(!at||at.key!==s.key){at=null;break;}
                    }
                    if(at)retain(results,at);
                }
            }
        }
        const selected=recovering?results.sort((a,b)=>a.time-b.time).slice(0,1):results.sort(order);
        if(!(Date.now()>=opt.solarDeadline))promote(selected,lightAt,mode,weight,opt);
        return selected.map(label=>{
            const points=[],edgeIds=opt.includeEdgeIds?[]:null;
            for(let it=label;it;it=it.prev){
                points.push(mix(it.edge.a,it.edge.b,it.b));
                if(edgeIds)edgeIds.push(it.edge.id);
                if(!it.prev)points.push(mix(it.edge.a,it.edge.b,it.a));
            }
            const {time,glare,direct,longest,difficulty}=label;
            const path={time,glare,direct,longest,difficulty,points:points.reverse()};
            if(edgeIds)path.edgeIds=edgeIds.reverse();
            return path;
        });
    }
    function windows(segments,mode){
        let meters=0,run=null;const list=[];
        for(const s of segments||[]){
            const m=s.distanceMeters??s.distance??(s.p1&&s.p2?distance([s.p1[1],s.p1[0]],[s.p2[1],s.p2[0]]):0);
            if(!(m>0))continue;
            const shielding=Math.max(bounds(s.shadeTrial?.obstacle),bounds(s.shadeTrial?.cabin));
            const weight=mode==='shade'?(s.confirmedShade?0:bounds(s.directSolarExposure)*(1-shielding)):bounds(s.glareRisk);
            if(weight>(mode==='shade'?.1:.45)&&s.segmentDurationSec>0&&!(s.irradiance?.dni<80)){
                if(!run||meters-run.start>=750||meters-run.end>50){run={start:meters,score:0,seconds:0};list.push(run);}
                run.end=meters+m;run.seconds+=s.segmentDurationSec;run.score+=s.segmentDurationSec*weight;
            }
            meters+=m;
        }
        return list.filter(r=>r.seconds>=12).sort((a,b)=>b.score-a.score).slice(0,3)
            .map(r=>({start:r.start/meters,end:r.end/meters,score:r.score}));
    }
    function section(coords,interval){
        if(!coords?.length)return null;
        let d=0;
        const dist=coords.map((p,i)=>i?d+=distance(coords[i-1],p):0);
        const hot=d*(interval?(interval.start+interval.end)/2:.5);
        const i=dist.findIndex(x=>x>=hot);
        const center=i<=0?coords[0]:mix(coords[i-1],coords[i],(hot-dist[i-1])/(dist[i]-dist[i-1]||1));
        return {dist,d,hot,center};
    }
    function clearanceTest(line,threshold){
        const maxLat=line.reduce((v,p)=>Math.max(v,Math.abs(p[1])),0);
        // Distance to an enclosing box is a lower bound on the projected
        // distance. The longitude scale uses the most poleward possible
        // latitude. Near the route only the threshold matters.
        return p=>{
            const lonScale=Math.cos(Math.max(maxLat,Math.abs(p[1]))*Math.PI/180);
            let best=Infinity;
            for(let i=1;i<line.length;i++){
                const a=line[i-1],b=line[i],radius=best/111195;
                if(p[1]-Math.max(a[1],b[1])>radius||Math.min(a[1],b[1])-p[1]>radius||
                    (p[0]-Math.max(a[0],b[0]))*lonScale>radius||(Math.min(a[0],b[0])-p[0])*lonScale>radius)continue;
                best=Math.min(best,projection(p,a,b).distance);
                if(best<=threshold)break;
            }
            return best;
        };
    }
    function probes(graph,raw,score,opt={}){
        const coords=raw?.geometry?.coordinates;
        if(!graph?.snap||!coords?.length||raw.offline)return [];
        const {dist,d,hot}=section(coords,opt.interval);
        const b=graph.pack.bounds;
        // Keep a local alternative local even on a cross-country itinerary.
        const radius=opt.compact&&opt.interval?Math.min(1250,Math.max(430,Math.abs(opt.interval.end-opt.interval.start)*d*.5+260)):1500;
        let i=dist.findIndex(v=>v>=hot);
        if(i<0||!inside(coords[i],b)||opt.mode==='glareFree'&&opt.weight===0)return [];
        let j=i;
        while(i>0&&hot-dist[i-1]<radius&&inside(coords[i-1],b))i--;
        while(j+1<coords.length&&dist[j+1]-hot<radius&&inside(coords[j+1],b))j++;
        if(dist[j]-dist[i]<180||j-i>650)return [];
        const span=coords.slice(i,j+1),seconds=(raw.duration||d/10)/d;
        // If a boundary point is ambiguous or not mapped, try a shorter
        // span on both sides of the same exposure. Keep the same via budget.
        let labels=[];
        for(let attempt=0;attempt<2;attempt++){
            const a=i+attempt,b=j-attempt;
            if(a>=b||dist[b]-dist[a]<180||dist[a]>=hot||dist[b]<=hot)break;
            const clock=opt.passageSec;
            const timed=clock?.length===coords.length&&Number.isFinite(clock[a])&&Number.isFinite(clock[b])&&
                clock[a]>=0&&clock[b]>clock[a];
            const offsetSec=timed?clock[a]:seconds*dist[a];
            const spanSec=timed?clock[b]-clock[a]:seconds*(dist[b]-dist[a]);
            const limit=Math.max((dist[b]-dist[a])/6,spanSec)+Math.min(300,opt.extra??300);
            labels=search(graph,coords[a],coords[b],score,
                {...opt,robust:opt.robust!==false,offsetSec,heading:a>0?roads.bearing(coords[a],coords[a+1]):opt.heading,
                    maxSeconds:Math.min(limit,opt.maxSeconds??Infinity)});
            if(labels.length){
                // The loose /6 search bound helps find a connected path even
                // when the route and local graph have different speed priors.
                // Don't spend a via slot on a path exceeding the detour cap
                // relative to *both* that route and the fastest local label.
                if(Number.isFinite(opt.extra)){
                    const base=Math.max(spanSec,Math.min(...labels.map(p=>p.time)));
                    labels=labels.filter(p=>p.time<=base+Math.max(0,opt.extra)+1e-6);
                }
                break;
            }
        }
        // Preserve a low-exposure extreme instead of consuming both via
        // slots on variations of the same arterial. OSRM must verify the whole path.
        if(labels.length>2){
            const key=opt.mode==='shade'?'direct':'glare';
            const low=labels.reduce((best,p)=>p[key]<best[key]?p:best);
            labels=[...new Set([labels[0],low,...labels])];
        }
        const out=[],clearance=clearanceTest(span,32);
        for(const l of labels){
            const path=l.points;
            if(path.length>300)continue;
            const samples=path.slice(1).map((p,k)=>mix(path[k],p,.5));
            const rank=samples.map((p,k)=>({p,k,d:clearance(p)})).filter(a=>a.d>32).sort((a,b)=>b.d-a.d);
            const a=rank[0];
            if(!a||out.some(v=>distance([v.lng,v.lat],a.p)<60))continue;
            const other=rank.find(z=>distance(z.p,a.p)>130);
            const [first,last]=other&&other.k<a.k?[other,a]:[a,other];
            const audit=samples.filter((_,k)=>k%Math.max(1,Math.ceil(samples.length/16))===0||k===first.k||k===last?.k);
            out.push({lng:first.p[0],lat:first.p[1],rejoin:last?{point:last.p}:null,sunPath:audit,connectedRoad:true});
            if(out.length===2)break;
        }
        return out;
    }
    function verify(route,probe,waypoints){
        const line=route?.geometry?.coordinates;
        const n=probe.rejoin?2:1;
        if(!line?.length||!probe.sunPath?.length||waypoints?.length!==n+2||route.legs?.length!==n+1)return false;
        for(let i=1;i<=n;i++){
            const match=waypoints[i],target=i===1?[probe.lng,probe.lat]:probe.rejoin.point;
            if(!Number.isFinite(match?.distance)||match.distance<0||match.distance>25||
                !Array.isArray(match.location)||match.location.length!==2||!match.location.every(Number.isFinite)||
                distance(match.location,target)>25)return false;
        }
        if(route.legs.some(l=>!l.steps?.length||l.steps.some(s=>s.maneuver?.modifier==='uturn'||
            ['private','no','customers','destination','delivery'].includes(s.access||s.tags?.access)||
            ['parking_aisle','driveway','alley'].includes(s.service||s.tags?.service)||
            s.intersections?.some(i=>i.classes?.includes('restricted')))))return false;
        let at=1,t=0;
        for(const p of probe.sunPath){
            for(;at<line.length;at++,t=0){
                const r=projection(p,line[at-1],line[at]);
                if(r.distance<=26&&r.t>=t-.001){t=r.t;break;}
            }
            if(at>=line.length)return false;
        }
        return true;
    }
    // Search priors only. Unmeasured building heights, tree canopy and missing
    // features cannot substantiate a saving on the final comparison card.
    function obstacles(graph,date){
        const cells=new Map(),rad=Math.PI/180;
        for(const feature of graph?.pack?.elements||[]){
            const t=feature.tags,tree=t?.natural==='tree'&&feature.type==='node';
            const wall=feature.type==='way'&&['wall','retaining_wall','hedge'].includes(t?.barrier)&&Number(t.height)>0;
            if(!tree&&!wall&&(!t?.building||t.building==='no'||feature.type!=='way'||feature.nodes?.length<4))continue;
            const pts=tree?[[feature.lon,feature.lat]]:(feature.nodes||[]).map(i=>graph.nodes.get(i));
            if(!pts.length||pts.some(p=>!p)||pts.length>180)continue;
            const height=Number(t.height)||Number(t['building:levels'])*3;
            const h=Math.min(80,height>0?height:tree?7:6);
            const radius=Math.min(12,Math.max(1,Number(t['diameter_crown']||t['crown_diameter'])/2||3));
            const target={pts,h,tree,radius,evergreen:t.leaf_cycle==='evergreen',
                weight:tree ? .35 : wall ? .45 : height>0 ? .85 : .5};
            for(const key of new Set(pts.map(p=>Math.floor(p[0]*1000)+','+Math.floor(p[1]*1000)))){
                if(!cells.has(key))cells.set(key,[]);
                cells.get(key).push(target);
            }
        }
        return (p,sun)=>{
            if(!cells.size||!(sun.altitude>0&&sun.altitude<85))return 0;
            const angle=sun.azimuth*rad,s=Math.sin(angle),c=Math.cos(angle),slope=Math.tan(sun.altitude*rad);
            const x=Math.floor(p[0]*1000),y=Math.floor(p[1]*1000),scale=111195*Math.cos(p[1]*rad);
            let best=0;
            const leaf=((date.getUTCMonth()>=4&&date.getUTCMonth()<=9)===(p[1]>=0))||Math.abs(p[1])<24;
            for(let i=x-1;i<=x+1;i++)for(let j=y-1;j<=y+1;j++){
                for(const item of cells.get(i+','+j)||[]){
                    if(item.weight<=best)continue;
                    let prev;
                    for(const point of item.pts){
                        const dx=(point[0]-p[0])*scale,dy=(point[1]-p[1])*111195;
                        const f=dx*s+dy*c,l=dx*c-dy*s;
                        let d=Infinity;
                        if(item.tree&&(leaf||item.evergreen)&&Math.abs(l)<item.radius){
                            // Ellipsoidal crowns taper toward their edge. Reject
                            // low rays through the trunk space and tangent hits.
                            const z=(f*slope+1.5-.65*item.h)/(.35*item.h);
                            if(f*slope+1.5>=2&&z*z+(l/item.radius)**2<1)d=f;
                        }
                        if(prev&&prev.l*l<=0&&l!==prev.l)d=prev.f+(f-prev.f)*prev.l/(prev.l-l);
                        if(d>0&&d<95&&d*slope+2.1<item.h){best=item.weight;break;}
                        prev={f,l};
                    }
                }
            }
            return best;
        };
    }
    // One short-lived search prior from scene tiles already open for precision
    // analysis. Only physical features, no route geometry, origin or destination.
    // Fixed point microdegrees and decimetres, 192 KiB maximum. OSM defaults and
    // guessed building heights cannot guide this optional second search.
    const atlasWords=48*1024;
    function createAtlas(){
        const seen=new Set(),words=new Int32Array(atlasWords);
        let used=0,roofs=0,terrain=0,trees=0;
        const valid=(lat,lng)=>Number.isFinite(lat)&&Math.abs(lat)<=76&&Number.isFinite(lng)&&Math.abs(lng)<=180;
        function point(lat,lng){words[used++]=Math.round(lat*1e6);words[used++]=Math.round(lng*1e6);}
        function building(d){
            const p=d?.polygon,n=p?.length,h=d?.height,m=d?.minHeight??0;
            if(roofs>=1800||!Array.isArray(p)||n<4||n>180||used+n*2+3>atlasWords||
                !['osm-height','osm-building-levels'].includes(d.heightSource)||
                !(Number.isFinite(h)&&h>2&&h<=600&&Number.isFinite(m)&&m>=0&&m<h)||
                (d.id&&seen.has(d.id))||!p.every(a=>valid(a?.[0],a?.[1])))return;
            if(d.id)seen.add(d.id);
            words[used++]=n;words[used++]=Math.round(h*10);words[used++]=Math.round(m*10);
            for(const v of p)point(v[0],v[1]);
            roofs++;
        }
        function ground(p){
            if(terrain>=1024||used+4>atlasWords||!valid(p?.[0],p?.[1])||
                !Number.isFinite(p[2])||p[2]<-500||p[2]>9000)return;
            words[used++]=0;point(p[0],p[1]);words[used++]=Math.round(p[2]*10);terrain++;
        }
        function tree(t){
            if(trees>=1000||used+6>atlasWords||!valid(t?.lat,t?.lng)||
                !(Number.isFinite(t.height)&&t.height>=4&&t.height<=65&&
                Number.isFinite(t.radius)&&t.radius>=1&&t.radius<=20))return;
            words[used++]=-1;point(t.lat,t.lng);words[used++]=Math.round(t.height*10);
            words[used++]=Math.round(t.radius*10);words[used++]=+!!t.evergreen;trees++;
        }
        return {building,ground,tree,finish:()=>used?words.slice(0,used):null};
    }
    function packScene(scene){
        if(scene instanceof Int32Array)return scene;
        const pack=createAtlas();
        for(const b of scene?.buildings?.slice(0,5000)||[])pack.building(b);
        for(const v of scene?.terrain?.slice(0,1024)||[])pack.ground(v);
        for(const t of scene?.trees?.slice(0,1000)||[])pack.tree(t);
        return pack.finish();
    }
    // Search-only ray casting. The final route analysis still runs independently
    // with full source geometry and uncertainty tests. Reject corrupt records and
    // excessively large footprints instead of inventing a shade advantage.
    function sceneProbe(scene,b,month,deadline){
        const raw=packScene(scene);
        if(!raw?.length||raw.length>atlasWords)return null;
        const rad=Math.PI/180,sy=111195,sx=sy*Math.cos((b[0]+b[2])*.5*rad);
        const cells=new Map(),ground=new Map(),key=(x,y)=>x*1048576+y;
        const width=(b[3]-b[1])*sx,height=(b[2]-b[0])*sy;
        const local=(x,y,r)=>x>=-r&&x<=width+r&&y>=-r&&y<=height+r;
        const season=Math.abs(b[0])<24||((month>=4&&month<=9)===(b[0]>=0));
        let roofs=0,trees=0,pos=0,work=0;
        while(pos<raw.length){
            if((++work&63)===0&&Date.now()>=deadline)return null;
            const n=raw[pos++];
            if(n===0){
                if(pos+3>raw.length)return null;
                const y=(raw[pos++]*1e-6-b[0])*sy,x=(raw[pos++]*1e-6-b[1])*sx,z=raw[pos++]/10;
                if(local(x,y,400)&&z>=-500&&z<=9000)ground.set(key(Math.round(x/75),Math.round(y/75)),{x,y,z});
                continue;
            }
            let loX=Infinity,hiX=-Infinity,loY=Infinity,hiY=-Infinity,item;
            if(n===-1){
                if(pos+5>raw.length)return null;
                const y=(raw[pos++]*1e-6-b[0])*sy,x=(raw[pos++]*1e-6-b[1])*sx,h=raw[pos++]/10,r=raw[pos++]/10,ever=raw[pos++];
                if(!local(x,y,140)||!(h>=4&&h<=65&&r>=1&&r<=20))continue;
                item={x,y,h,r,weight:season||ever ? .38 : .08};
                loX=x-r;hiX=x+r;loY=y-r;hiY=y+r;trees++;
            }else{
                if(n<4||n>180||pos+2+2*n>raw.length)return null;
                const h=raw[pos++]/10,m=raw[pos++]/10;
                if(!(h>2&&h<=600&&m>=0&&m<h))return null;
                const points=new Float32Array(n*2);
                for(let i=0;i<n*2;i+=2){
                    const y=(raw[pos++]*1e-6-b[0])*sy,x=(raw[pos++]*1e-6-b[1])*sx;
                    loX=Math.min(x,loX);hiX=Math.max(x,hiX);loY=Math.min(y,loY);hiY=Math.max(y,hiY);
                    points[i]=x;points[i+1]=y;
                }
                if(hiX< -120||loX>width+120||hiY< -120||loY>height+120||hiX-loX>500||hiY-loY>500)continue;
                item={points,h,m,weight:.85};roofs++;
            }
            Object.assign(item,{loX,loY,hiX,hiY});
            for(let i=Math.floor(loX/100);i<=Math.floor(hiX/100);i++)for(let j=Math.floor(loY/100);j<=Math.floor(hiY/100);j++){
                const k=key(i,j);if(!cells.has(k))cells.set(k,[]);
                cells.get(k).push(item);
            }
        }
        if(!roofs&&!trees&&ground.size<3)return null;
        function nearest(x,y){
            const a=Math.round(x/75),b=Math.round(y/75);
            let d=75**2,z;
            for(let i=a-1;i<=a+1;i++)for(let j=b-1;j<=b+1;j++){
                const p=ground.get(key(i,j));if(!p)continue;
                const r=(x-p.x)**2+(y-p.y)**2;
                if(r<d){z=p.z;d=r;}
            }
            return z;
        }
        function shade(p,sun,eye=1.5){
            if(!(sun.altitude>0&&sun.altitude<85))return 0;
            const x=(p[0]-b[1])*sx,y=(p[1]-b[0])*sy,a=sun.azimuth*rad;
            const dx=Math.sin(a),dy=Math.cos(a),slope=Math.tan(sun.altitude*rad);
            let best=0;
            if(sun.altitude<15&&ground.size>=3){
                const z=nearest(x,y);
                // Require two distant samples above the ray with clearance.
                if(z!==undefined&&[160,320].every(d=>nearest(x+dx*d,y+dy*d)>z+eye+d*slope+12))best=.45;
            }
            if(!cells.size)return best;
            const u=x+120*dx,v=y+120*dy,x0=Math.min(x,u),x1=Math.max(x,u),y0=Math.min(y,v),y1=Math.max(y,v);
            for(let i=Math.floor(x0/100);i<=Math.floor(x1/100);i++)for(let j=Math.floor(y0/100);j<=Math.floor(y1/100);j++){
                for(const t of cells.get(key(i,j))||[]){
                    if(t.weight<=best||t.h<=eye||t.hiX<x0||t.loX>x1||t.hiY<y0||t.loY>y1)continue;
                    if(t.r){
                        const f=(t.x-x)*dx+(t.y-y)*dy,l=(t.x-x)*dy-(t.y-y)*dx;
                        const z=(eye+f*slope-.65*t.h)/(.35*t.h);
                        if(f>0&&f<=120&&z*z+(l/t.r)**2<1)best=t.weight;
                        continue;
                    }
                    const pts=t.points;
                    let f=0,l=0;
                    for(let k=0;k<pts.length;k+=2){
                        const nx=pts[k]-x,ny=pts[k+1]-y,F=nx*dx+ny*dy,L=nx*dy-ny*dx;
                        if(k&&l*L<=0&&l!==L){
                            const d=f+(F-f)*l/(l-L),z=eye+d*slope;
                            if(d>0&&d<=120&&z>t.m+.6&&z<t.h-.6)return t.weight;
                        }
                        f=F;l=L;
                    }
                }
            }
            return best;
        }
        return {shade,roofs,trees,terrain:ground.size};
    }
    // Paired scenarios, not statistical intervals. Equal time slices give
    // queues and long approaches their fair share of the sampled exposure.
    // A red phase at the first affected intersection. Stress test only,
    // the signal allowance already charged to the ETA is never modified.
    function signalShock(route) {
        if(route?.traffic?.coverage>0||route?.offline)return null;
        const signal=route?.controls?.find(c=>c.kind==='signal'&&c.seconds>0&&c.at>=0&&!c.typical);
        if(!signal)return null;
        let elapsed=0,dist=0;
        for(const step of route.passage?.steps||[]){
            const d=step.distance,dt=step.duration;
            if(!Number.isFinite(d)||!Number.isFinite(dt)||d<0||dt<0)return null;
            if(d>0&&dist+d>=signal.at){
                const at=signal.at-dist, waits=step.waits||[];
                let dwell=0,prior=0;
                for(const w of waits)if(w.seconds>0){dwell+=w.seconds;if(w.at<=at)prior+=w.seconds;}
                const sec=elapsed+Math.max(0,dt-dwell)*at/d+prior;
                return {at:sec,delay:Math.max(20,Math.min(60,2*signal.seconds))};
            }
            dist+=d;elapsed+=dt;
        }
        return null;
    }
    function sensitivity(analysis,estimate,passage,shock=null){
        const segments=analysis?.segments;
        if(!segments?.length)return null;
        const total=segments.reduce((t,s)=>t+Math.max(0,s.segmentDurationSec||0),0);
        if(!(total>0))return null;
        const n=Math.min(48,segments.length),size=total/n;
        const early=[0,0],late=[0,0],queue=[0,0],cloudLow=[0,0];
        let variable=false;
        // Passage bounds describe the arrival at the end of this route.
        // Leave departure fixed and accumulate uncertainty along the drive.
        const offset=(seconds,t)=>Math.min(600,Number.isFinite(seconds)&&seconds>0?seconds*t/total:.15*t);
        let seen=0,cloud=0,uncertain=0,forecast=0,i=0,until=segments[0].segmentDurationSec||0;
        for(let k=0;k<n;k++){
            const t=(k+.5)*size;
            while(i+1<segments.length&&t>until)until+=segments[++i].segmentDurationSec||0;
            const s=segments[i];
            if(!s.p1||!Number.isFinite(+new Date(s.passTime))||!Number.isFinite(s.heading))return null;
            seen++;
            if(s.weather&&Number.isFinite(s.irradiance?.dni)){
                forecast++;if(s.irradiance.dni<80)cloud++;
            }
            if(s.occlusionRatio==null||s.shadeState==='uncertain')uncertain++;
            // Shift downstream passage only. Keep the dose comparison on the
            // same sampling clock and use the lower observed beam in unstable sky.
            const baseGlare=bounds(s.glareRisk||0);
            const baseLight=s.sunAltitude>0&&s.irradiance?.dni>=80?
                bounds(s.irradiance.dni/600)*(1-bounds(s.occlusionRatio))*(1-bounds(s.shadeTrial?.cabin)):0;
            const delayed=shock&&t>=shock.at?estimate(s,shock.delay):null;
            queue[0]+=(delayed?bounds(delayed.glare):baseGlare)*size;
            queue[1]+=(delayed?bounds(delayed.direct):baseLight)*size;
            const w=s.irradiance?.weather;
            const values=[w?.instant,w?.centered,w?.meanDni].filter(n=>Number.isFinite(n)&&n>=0);
            const factor=w?.volatile&&values.length&&s.irradiance.dni>0?
                bounds(Math.min(...values)/s.irradiance.dni):1;
            variable||=factor<1;
            cloudLow[0]+=baseGlare*factor*size;cloudLow[1]+=baseLight*factor*size;
            for(const sign of [-1,1]){
                const shift=sign*offset(sign<0?passage?.spreadSec:passage?.lateSec,t),light=estimate(s,shift);
                if(!light)return null;
                const pair=sign===1?late:early;
                pair[0]+=bounds(light.glare)*size;pair[1]+=bounds(light.direct)*size;
            }
        }
        const shiftSec=Math.round(Math.max(offset(passage?.spreadSec,total),offset(passage?.lateSec,total)));
        return {early,late,queue,signal:!!shock,variable,cloudLow,shiftSec,overcast:cloud===seen,
            weather:forecast===seen,uncertain:uncertain/seen};
    }
    function compare(a,b,key){
        if(!a||!b)return null;
        const i=key==='shade'?1:0;
        const diff=['early','late'].map(s=>a[s][i]-b[s][i]);
        const queueDelta=(a.signal||b.signal)&&a.queue&&b.queue?a.queue[i]-b.queue[i]:null;
        const cloudDelta=(a.variable||b.variable)&&a.cloudLow&&b.cloudLow?a.cloudLow[i]-b.cloudLow[i]:null;
        if(Number.isFinite(queueDelta))diff.push(queueDelta);
        if(Number.isFinite(cloudDelta))diff.push(cloudDelta);
        const worstDelta=Math.min(...diff),bestDelta=Math.max(...diff);
        return {reversed:bestDelta<-10,stable:worstDelta>0,worstDelta,bestDelta,overcast:a.overcast&&b.overcast,
            ...(queueDelta!=null?{queueDelta}:{}),...(cloudDelta!=null?{cloudDelta}:{})};
    }
    return {search,turnBounds,windows,probes,verify,dominates,section,clearanceTest,obstacles,sensitivity,compare,signalShock,createAtlas,sceneProbe};
});
