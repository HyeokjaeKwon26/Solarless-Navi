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
            const value=light(p.edge,p.a,p.b,(p.prev?.time||0)+delta,dt);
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
        const reverse=lowerBounds(graph,ends,ok,maxSeconds);
        // Only re-order exploration of optional alternatives. The exact
        // time bound above and the certified fastest route are unchanged.
        const focus=opt.focus||1;
        const weight=Number.isFinite(opt.weight)?Math.min(100,Math.max(0,opt.weight)):75;
        const order=(a,b)=>strength(a,mode,weight)-strength(b,mode,weight);
        const lightAt=lighting(score,opt.scoreBucketSec,opt.offsetSec||0);
        function visit(prev,e,a,b,goal){
            if(!ok(e)||b<a)return;
            const restriction=graph.advance?.(prev?.restriction,prev?.edge,e);
            if(restriction===false)return;
            const angle=prev?Math.abs((e.heading-prev.edge.heading+540)%360-180):0;
            const turn=angle>40,travel=(b-a)*e.seconds,elapsed=prev?.time||0;
            const time=elapsed+travel+(turn?3:0);
            const remaining=goal?0:reverse?reverse.get(e.to):distance(e.b,end)/31;
            if(remaining===undefined||time>maxSeconds||reverse&&time+remaining>maxSeconds+1e-6)return;
            const light=lightAt(e,a,b,elapsed,travel);
            const risk=bounds(light.glare),run=risk>.45?(prev?.run||0)+travel:0;
            // Keep a candidate that leaves the exposed part of the fastest
            // route. Never bill diversification as travel time or shade.
            const sharedLight=(prev?.sharedLight||0)+(opt.baseline?.has(e.id)?
                travel*(mode==='shade'?bounds(light.direct):risk*weight/75):0);
            const l={prev,edge:e,a,b,time,run,restriction,longest:Math.max(prev?.longest||0,run),
                sharedLight,
                strong:(prev?.strong||0)+(risk>.45?travel:0),
                glare:(prev?.glare||0)+risk*travel,direct:(prev?.direct||0)+bounds(light.direct)*travel,
                difficulty:(prev?.difficulty||0)+(turn?3:0)+(e.constrained?travel*.25:0)};
            const key=restriction?e.id+'|'+restriction.key:e.id;
            l.key=key;
            const bucket=goal?results:labels.get(key)||[];
            if(recovering){
                if(bucket.length&&bucket[0].time<=time)return;
                bucket.length=0;
            }
            if(bucket.some(other=>covers(other,l)))return;
            for(let i=bucket.length-1;i>=0;i--)if(dominates(l,bucket[i]))bucket.splice(i,1);
            bucket.push(l);
            if(bucket.length>6){
                // Keep the quickest arrival even when the solar objective is expensive.
                const quickest=bucket.reduce((a,b)=>a.time<b.time?a:b);
                // Keep a low-exposure extreme as well as the fastest label.
                const exposure=x=>mode==='shade'?x.direct:x.glare+x.longest;
                const least=bucket.reduce((a,b)=>exposure(a)<=exposure(b)?a:b);
                bucket.sort(order);
                let drop=bucket.length-1;
                while(bucket[drop]===quickest||bucket[drop]===least)drop--;
                bucket.splice(drop,1);
            }
            if(goal||!bucket.includes(l))return;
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
        for(let n=0;n<3500;n++){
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
                if(!graph.permitted(p.edge,e))continue;
                if(!recovering){
                    let ancestor=p;
                    while(ancestor&&ancestor.edge.from!==e.to)ancestor=ancestor.prev;
                    if(ancestor){junctionReturn=true;continue;}
                }
                step(p,e,0);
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
    // Paired scenarios, not statistical intervals. Equal time slices give
    // queues and long approaches their fair share of the sampled exposure.
    function sensitivity(analysis,estimate,passage){
        const segments=analysis?.segments;
        if(!segments?.length)return null;
        const total=segments.reduce((t,s)=>t+Math.max(0,s.segmentDurationSec||0),0);
        if(!(total>0))return null;
        const n=Math.min(48,segments.length),size=total/n;
        const early=[0,0],late=[0,0];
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
            for(const sign of [-1,1]){
                const shift=sign*offset(sign<0?passage?.spreadSec:passage?.lateSec,t),light=estimate(s,shift);
                if(!light)return null;
                const pair=sign===1?late:early;
                pair[0]+=bounds(light.glare)*size;pair[1]+=bounds(light.direct)*size;
            }
        }
        const shiftSec=Math.round(Math.max(offset(passage?.spreadSec,total),offset(passage?.lateSec,total)));
        return {early,late,shiftSec,overcast:cloud===seen,
            weather:forecast===seen,uncertain:uncertain/seen};
    }
    function compare(a,b,key){
        if(!a||!b)return null;
        const i=key==='shade'?1:0;
        const diff=['early','late'].map(s=>a[s][i]-b[s][i]);
        const worstDelta=Math.min(...diff),bestDelta=Math.max(...diff);
        return {reversed:bestDelta<-10,stable:worstDelta>0,worstDelta,bestDelta,overcast:a.overcast&&b.overcast};
    }
    return {search,windows,probes,verify,dominates,section,obstacles,sensitivity,compare};
});
