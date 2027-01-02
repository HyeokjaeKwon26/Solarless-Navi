// Bounded, foreground-only route preparation. Only the accepted route enters
// this cache. The worker uses road rectangles, never a GPX trace or place text.
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'),require('./journey-preparation'));
    else root.AutoRoads=factory(root.RoadGraph,root.JourneyPreparation);
})(typeof self!=='undefined'?self:globalThis,function(G,P){
    'use strict';
    const MiB=1048576,life=7*86400000;
    const validBox=b=>Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&
        b[0]>=-76&&b[2]<=76&&b[1]>=-180&&b[3]<180&&b[2]>b[0]&&b[3]>b[1];
    const known=p=>p?.boxes||[p?.bounds];
    const fresh=(p,now)=>!!p?.sha256&&Number.isFinite(p.savedAt)&&p.savedAt<=now&&now-p.savedAt<=life&&
        Array.isArray(known(p))&&known(p).length>0&&known(p).length<=32&&known(p).every(validBox);
    const contains=([s,w,n,e],[a,b,c,d])=>s<=a&&w<=b&&n>=c&&e>=d;
    const overlaps=([s,w,n,e],[a,b,c,d])=>s<c&&w<d&&n>a&&e>b;
    const inside=([s,w,n,e],x,y)=>y>=s&&x>=w&&y<=n&&x<=e;
    const bounds=boxes=>[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
        Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
    // Subtract complete, verified rectangles. A bounding hull would incorrectly
    // claim that the unsaved inside of a curved trip had been downloaded.
    function subtract(r,old){
        if(!overlaps(r,old))return [r];
        const [s,w,n,e]=r,[a,b,c,d]=old,u=Math.max(s,a),v=Math.min(n,c);
        const out=[];
        if(s<u)out.push([s,w,u,e]);
        if(n>v)out.push([v,w,n,e]);
        if(w<b)out.push([u,w,v,b]);
        if(e>d)out.push([u,d,v,e]);
        return out;
    }
    function missing(boxes,have){
        let rest=boxes;
        for(const box of have)rest=rest.flatMap(r=>subtract(r,box));
        return rest.filter((b,i)=>!rest.some((c,j)=>j!==i&&contains(c,b)&&(j<i||!contains(b,c))));
    }
    const inset=([s,w,n,e],margin=45)=>{
        const h=margin/111195,d=h/Math.cos(Math.max(Math.abs(s),Math.abs(n))*Math.PI/180);
        return [s+h,w+d,n-h,e-d];
    };
    // For an immediate search the two areas must actually share certified
    // ground. Never connect areas by touching a bounding hull or a road name.
    function jointBoxes(a,b,now=Date.now()){
        if(!fresh(a,now)||!fresh(b,now)||a.sha256===b.sha256)return null;
        const first=known(a),second=known(b);
        if(!first.some(r=>second.some(s=>overlaps(inset(r),inset(s)))))return null;
        const all=first.concat(second);
        const result=all.filter((r,i)=>!all.some((s,j)=>i!==j&&contains(s,r)&&(j<i||!contains(r,s))));
        return result.length<=32?result:null;
    }
    // Grow only the vulnerable faces. A route that curves around a block
    // may need the next intersection before it can rejoin. An artificial
    // start/end in the middle of a long trip is not such an intersection.
    function padExits(part,area,departure,arrival){
        const {points}=P.samples(part,500),last=points.length-1;
        const candidates=[],bends=[];
        function request(i,heading){
            const r=heading*Math.PI/180,x=Math.sin(r),y=Math.cos(r);
            if(Math.abs(x)>.55)candidates.push([i,x>0?3:1]);
            if(Math.abs(y)>.55)candidates.push([i,y>0?2:0]);
        }
        if(arrival)request(last,G.bearing(part.at(-2),part.at(-1)));
        if(departure)request(0,G.bearing(part[1],part[0]));
        for(let i=1;i<last;i++){
            const before=G.bearing(points[i-1],points[i]),after=G.bearing(points[i],points[i+1]);
            const angle=Math.abs((before-after+540)%360-180),length=G.distance(points[i],points[i+1]);
            if(angle>=40&&length>80){
                request(i,before);
                if(angle<140&&length>=250&&G.distance(points[i-1],points[i])>=250)
                    bends.push({i,angle});
            }
        }
        // A side is nominally 700 m. Spend up to ~12% of the strip length
        // on extensions, preserving the original count and all byte caps.
        let budget=Math.max(120,Math.round((area.total+700)*.12));
        const pad=Math.max(60,Math.min(120,Math.floor(budget/Math.max(1,candidates.length))));
        for(const [i,side] of candidates){
            if(budget<60)break;
            const [x,y]=points[i],scale=111195*(side%2?Math.cos(y*Math.PI/180):1);
            const distance=Math.min(budget,pad),box=area.boxes[i];
            const edge=box[side]+(side<2?-1:1)*distance/scale;
            if(Math.abs(edge)>=(side%2?180:75))continue;
            // Do not extend a face already covered by a neighboring sample.
            if(area.boxes.some(b=>inside(b,side%2?edge:x,side%2?y:edge)))continue;
            box[side]=edge;budget-=distance;
        }
        // A missed turn can require a block on both sides of a corner.
        // Budget one bend per 3 km within the same coarse-grid request.
        const count=Math.min(4,Math.round(area.total/3000));
        for(const {i} of bends.sort((a,b)=>Math.abs(a.angle-90)-Math.abs(b.angle-90)).slice(0,count)){
            const extended=inset(area.boxes[i],-100);
            if(validBox(extended)&&extended[3]<179.9995)area.boxes[i]=extended;
        }
    }
    // Keep the window anchored to progress along the accepted line. Long
    // journeys advance at discrete milestones, without a new GPS subscription.
    function windowAt(line,progress=0,compact=false,priority=false){
        if(!Array.isArray(line)||line.length<2||line.length>50000||!Number.isFinite(progress)||progress<0)throw Error('INVALID_ROUTE');
        const start=Math.floor(progress/500)*500,stop=start+(priority?3800:11800),part=[];
        let walked=0;
        for(let i=1;i<line.length;i++){
            const a=line[i-1],b=line[i],len=G.distance(a,b);
            if(!Number.isFinite(len)||len>10000)throw Error('INVALID_ROUTE');
            if(len>0&&walked+len>start){
                const point=m=>a.map((v,k)=>v+(b[k]-v)*((m-walked)/len));
                if(!part.length)part.push(start>walked?point(start):a);
                part.push(walked+len>stop?point(stop):b);
            }
            walked+=len;
            if(walked>=stop)break;
        }
        if(part.length<2)return null;
        const area=P.corridor(part);
        if(area.total<80)return null;
        // Round outwards on a coarse geographic grid. No raw origin, pin,
        // bearing, address or device identifier is included in the request.
        if(start>0){
            // The original departure padding is useful once. Do not grow
            // new side strips at each artificial start of a moving window.
            const {points}=P.samples(part,500);
            for(let i=0;i<Math.min(3,points.length);i++){
                const [x,y]=points[i],h=350/111195,d=h/Math.cos(y*Math.PI/180);
                area.boxes[i]=[y-h,x-d,y+h,x+d];
            }
        }
        // A dense city response can exceed the decoded-byte ceiling. On a
        // budgeted retry sample more often with narrower, overlapping boxes.
        // Keep the same 45 m certification margin and full turn restrictions.
        if(compact){
            area.boxes=P.samples(part,400).points.map(([x,y],i)=>{
                const h=(i===0?300:265)/111195,d=h/Math.cos(y*Math.PI/180);
                return [y-h,x-d,y+h,x+d];
            });
            if(area.boxes.length>32)return null;
        }else padExits(part,area,start===0,walked<stop);
        const boxes=area.boxes.map(b=>b.map((v,i)=>(i<2?Math.floor:Math.ceil)(v*2000)/2000));
        if(!boxes.every(validBox))return null;
        return {boxes,part,next:walked>=stop?start+(priority?2200:7000):Infinity};
    }
    function plan(line,progress,areas,now=Date.now(),compact=false,priority=false){
        const w=windowAt(line,progress,compact,priority);
        if(!w)return null;
        let best=null;
        const valid=areas.filter(p=>fresh(p,now)&&known(p).some(b=>w.boxes.some(t=>overlaps(t,b)))).slice(0,8);
        const {points}=P.samples(w.part,100);
        // Avoid repeated slivers after a new snap, ETA refinement or
        // reroute which stays well inside the existing corridor.
        const covers=old=>points.every(([x,y])=>{
            const h=(compact?55:175)/111195,d=h/Math.cos(y*Math.PI/180);
            return old.some(b=>contains(b,[y-h,x-d,y+h,x+d]));
        });
        // Check all six archived districts before spending network budget.
        // Bound rectangle subtraction and merging to the first two sources.
        for(const src of valid){
            const old=known(src);
            if(covers(old))return {next:w.next,boxes:old,need:[],src};
        }
        valid.length=Math.min(valid.length,2);
        for(const src of valid){
            const old=known(src);
            const need=missing(w.boxes,old);
            const cost=need.reduce((sum,[s,l,n,r])=>sum+(n-s)*(r-l),0);
            if(!best||cost<best.cost)best={need,src,cost};
        }
        // Only reuse another verified snapshot if it contributes missing
        // ground. The new response fills the gaps, even for disjoint packs.
        if(valid.length===2&&best.need.length){
            const other=valid.find(p=>p!==best.src);
            if(other&&other.sha256!==best.src.sha256){
                const joined=jointBoxes(best.src,other,now);
                if(joined&&covers(joined))return {next:w.next,boxes:joined,need:[],src:best.src,other};
                const need=missing(best.need,known(other));
                // A narrow seam is not safe to route across, but refreshing
                // either entire snapshot would not make that seam wider.
                if(!need.length&&!joined)return null;
                if(need.length<=128&&need.reduce((sum,[s,l,n,r])=>sum+(n-s)*(r-l),0)<best.cost)
                    best={need,src:best.src,other};
            }
        }
        const need=best?.need??w.boxes;
        if(need.length>128)return null;
        const boxes=w.boxes.slice(),src=best?.src??null,other=best?.other;
        // Preserve the original corridor order first. When the 32 slots fill,
        // reordering overlapping boxes could evict the next reachable exit.
        if(src)for(const b of known(src)){
            if(boxes.length>=32)break;
            if(boxes.some(c=>overlaps(c,b))&&!boxes.some(c=>contains(c,b)))boxes.push(b);
        }
        // If a reroute crosses the end of the old strip, fill spare slots
        // walking back through verified overlap. Never carry a chain of old
        // windows behind a long drive or a compact retry.
        if(src&&!compact&&progress<500&&boxes.length<32){
            const pending=[src,other].filter(Boolean).flatMap(known).map(b=>({b,inner:inset(b)}))
                .filter(p=>validBox(p.inner));
            for(let i=0;i<boxes.length&&boxes.length<32;i++){
                const current=inset(boxes[i]);
                for(const p of pending){
                    if(p.used||!overlaps(current,p.inner))continue;
                    p.used=true;
                    if(!boxes.some(c=>contains(c,p.b)))boxes.push(p.b);
                    if(boxes.length>=32)break;
                }
            }
        }
        const fallback=boxes.length>w.boxes.length?w.boxes:undefined;
        return {next:w.next,boxes,need,src,other,fallback};
    }
    // A single quantized patch straddles the current corridor boundary.
    // Only the missing rectangles are fetched, never the fix or its track.
    function forwardArea(src,track,now){
        if(!fresh(src,now)||!src.boxes||src.boxes.length>=32||!Array.isArray(track)||track.length<3)return;
        const samples=track.slice(-3),p=samples[2];
        if(!p||now-p.at>1800||p.at>now+300||p.at-samples[0]?.at<600)return;
        for(const [i,q] of samples.entries()){
            if(!q||![q.lat,q.lng,q.speed,q.heading,q.accuracy,q.at].every(Number.isFinite)||
                Math.abs(q.lat)>75||Math.abs(q.lng)>179.9||q.heading<0||q.heading>=360||
                q.accuracy<=0||q.accuracy>10||q.speed<10||q.speed>=150||
                Math.abs((p.heading-q.heading+540)%360-180)>23||
                i&&(q.at<=samples[i-1].at||q.at-samples[i-1].at>2200))return;
            if(i){
                const prev=samples[i-1],dt=q.at-prev.at;
                const m=111195*Math.hypot(q.lat-prev.lat,(q.lng-prev.lng)*Math.cos(q.lat*Math.PI/180));
                if(m>(q.speed+prev.speed)*dt/7200*1.6+6)return;
            }
        }
        const a=p.heading*Math.PI/180,k=Math.cos(p.lat*Math.PI/180),first=samples[0];
        const dx=(p.lng-first.lng)*111195*k,dy=(p.lat-first.lat)*111195;
        const distance=Math.hypot(dx,dy),expected=(p.at-first.at)*(p.speed+first.speed)/7200;
        if(distance<7||distance>1.6*expected+6||dx*Math.sin(a)+dy*Math.cos(a)<.87*distance)return;
        const covered=m=>src.boxes.some(b=>inside(inset(b),p.lng+m*Math.sin(a)/(111195*k),p.lat+m*Math.cos(a)/111195));
        if(!covered(0)||covered(340)&&covered(190))return;
        const x=p.lng+260*Math.sin(a)/(111195*k),y=p.lat+260*Math.cos(a)/111195,h=400/111195;
        const box=[y-h,x-h/k,y+h,x+h/k].map((v,i)=>(i<2?Math.floor:Math.ceil)(v*2000)/2000);
        const need=missing([box],src.boxes);
        if(!need.length||need.length>16||!validBox(box))return;
        return {src,need,boxes:[...src.boxes,box]};
    }
    // A divided highway can offer a wrong-way-out branch which does not
    // have a single usable exit before the edge of the downloaded graph.
    // Identify it during worker preparation. It is never itself a route.
    function escapeHint(graph,boxes,part){
        if(!part||boxes.length>=32)return;
        const points=P.samples(part,30).points,seen=new Set(),candidates=[];
        const insideSaved=p=>boxes.some(b=>inside(inset(b,65),...p));
        let checks=0;
        for(let i=5;i<points.length-8;i++){
            const heading=G.bearing(points[i],points[i+6]);
            for(const hit of graph.nearby(points[i])){
                const e=hit.edge;
                if(!/^(trunk|motorway)(_link)?$/.test(e.highway)||hit.distance>24||seen.has(e.id)||
                   Math.abs((heading-e.heading+540)%360-180)<55)continue;
                let length=0,v=e;
                const path=[];
                while(v&&checks++<3500&&length<1600&&path.length<160&&!seen.has(v.id)){
                    path.push(v.id);length+=v.length;
                    const next=graph.outgoing(v.to).filter(w=>graph.permitted(v,w)&&!w.service);
                    if(!next.length){
                        const dist=G.distance(hit.point,v.b);
                        if(dist>=290&&dist<=1300&&dist>=length*.75&&!insideSaved(v.b)){
                            for(const id of path)seen.add(id);
                            candidates.push({at:i*30,p:hit.point,bearing:G.bearing(hit.point,v.b),dist});
                        }
                        break;
                    }
                    v=next.length===1?next[0]:null;
                }
                if(checks>=3500)break;
            }
            if(checks>=3500)break;
        }
        const best=candidates.sort((a,b)=>b.dist-a.dist)[0];
        if(!best)return;
        const {at,p,bearing}=best,a=bearing*Math.PI/180,dy=111195,dx=dy*Math.cos(p[1]*Math.PI/180);
        const x=p[0]+570*Math.sin(a)/dx,y=p[1]+570*Math.cos(a)/dy;
        // Only retain a coarse box and progress marker. No location trace.
        const box=[y-1300/dy,x-1100/dx,y+1300/dy,x+1100/dx].map((v,j)=>(j<2?Math.floor:Math.ceil)(v*2000)/2000);
        if(validBox(box)&&missing([box],boxes).length<=48)return {at,box};
    }
    function edgePatch(src,hint,now){
        if(!fresh(src,now)||!hint||!validBox(hint.box)||!src.boxes||src.boxes.length>=32||
           !src.boxes.some(b=>overlaps(inset(b),inset(hint.box)))||
           hint.box[2]-hint.box[0]>.026||hint.box[3]-hint.box[1]>.08)return;
        const need=missing([hint.box],src.boxes);
        if(!need.length||need.length>48)return;
        return {src,need,boxes:[...src.boxes,hint.box],escape:true};
    }
    function query(need,entries=false){
        if(!need.length||need.length>128||!need.every(validBox))throw Error('INVALID_BOXES');
        // Same motor classes as RoadGraph.build. Include *all* associated
        // turn restrictions, their members and nodes (including barriers).
        const ways=need.map(b=>'way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$"]('+b.join(',')+');');
        // Acquire only closed sites sharing a mapped vehicle entrance with
        // these roads. The same coarse boxes are sent on every route. Never
        // add a pinpoint lookup, POI name, or separate destination request.
        const sites=entries?'(node(w.roads)[amenity=parking_entrance];'+
            'node(w.roads)[entrance][motor_vehicle=yes];node(w.roads)[entrance][motorcar=yes];'+
            'node(w.roads)[barrier=entrance][motor_vehicle=yes];node(w.roads)[barrier=entrance][motorcar=yes];)->.entries;'+
            '(way(bn.entries)[building][!highway](if:is_closed()&&count_members()<=128);'+
            'way(bn.entries)[amenity~"^(parking|fuel)$"][!highway](if:is_closed()&&count_members()<=128);)->.sites;':'';
        return '[out:json][timeout:15];('+ways.join('')+')->.roads;'+sites+
            '(.roads;'+(entries?'.sites;':'')+'rel(bw.roads)[type~"^restriction"];);(._;>;);out body;';
    }
    // Process old and new OSM elements in the worker. A conflicting snapshot
    // must not invent connectivity or silently drop a restriction.
    function collect(previous,data,boxes,now,other){
        if(!Array.isArray(data?.elements)||!data.elements.length||data.remark||data.elements.length>80000||
           !boxes.length||boxes.length>32||!boxes.every(validBox))throw Error('INCOMPLETE_ROAD_PACK');
        for(const p of [previous,other])if(p&&(!fresh(p,now)||!Array.isArray(p.elements)||p.elements.length>80000))
            throw Error('STALE_ROAD_PACK');
        const nodes=new Map(),ways=new Map(),rels=new Map();
        const add=e=>{
            const dest=e.type==='node'?nodes:e.type==='way'?ways:e.type==='relation'?rels:null;
            if(!dest||!Number.isSafeInteger(e.id)||e.id<=0)throw Error('INVALID_ELEMENT');
            const old=dest.get(e.id);
            if(old){
                if(e.type==='node'&&(old.lat!==e.lat||old.lon!==e.lon)||
                    e.type==='way'&&JSON.stringify(old.nodes)!==JSON.stringify(e.nodes)||
                    e.type==='relation'&&JSON.stringify(old.members)!==JSON.stringify(e.members)||
                    Object.keys(old.tags||{}).length!==Object.keys(e.tags||{}).length||
                    Object.keys(old.tags||{}).some(k=>old.tags[k]!==e.tags?.[k]))throw Error('CONFLICTING_ROAD_PACK');
            }
            dest.set(e.id,e);
        };
        for(const e of previous?.elements||[])add(e);
        for(const e of other?.elements||[])add(e);
        for(const e of data.elements)add(e);
        let road=false;
        for(const e of data.elements)if(e.type==='way'){
            if(!Array.isArray(e.nodes)||e.nodes.length<2||e.nodes.some(id=>!nodes.has(id)))throw Error('INCOMPLETE_ROAD_PACK');
            if(e.tags?.highway)road=true;
        }
        if(!road)throw Error('EMPTY_ROAD_PACK');
        const used=new Set(),selected=new Set(),relations=[];
        for(const e of ways.values())if(e.nodes.some(id=>{
            const p=nodes.get(id);
            return p&&boxes.some(b=>inside(b,p.lon,p.lat));
        }))selected.add(e.id);
        for(const r of rels.values())if(r.members.some(m=>m.type==='way'&&selected.has(m.ref))){
            relations.push(r);
            for(const m of r.members){
                if(m.type==='way')selected.add(m.ref);
                if(m.type==='node')used.add(m.ref);
            }
        }
        const list=[];
        for(const id of selected){
            const w=ways.get(id);
            // A restriction can refer to a way outside a prior extract.
            // Preserve the relation even then; RoadGraph withholds the turn.
            if(!w)continue;
            if(!Array.isArray(w.nodes)||w.nodes.length<2)throw Error('INCOMPLETE_ROAD_PACK');
            for(const n of w.nodes)used.add(n);
            list.push(w);
        }
        const vertices=[];
        for(const id of used){
            const v=nodes.get(id);
            if(!v||!Number.isFinite(v.lat)||!Number.isFinite(v.lon))throw Error('INCOMPLETE_ROAD_PACK');
            vertices.push(v);
        }
        const elements=P.compactCorridor(vertices.concat(list,relations));
        if(elements.length>30000)throw Error('ROAD_PACK_TOO_LARGE');
        return {version:1,source:'© OpenStreetMap contributors · ODbL',savedAt:Math.min(previous?.savedAt??now,other?.savedAt??now),
            boxes,bounds:bounds(boxes),elements};
    }
    function merge(previous,data,boxes,now=Date.now(),other=null){
        const result=collect(previous,data,boxes,now,other);
        if(!G.build(result,now,{device:true}).edges.length)throw Error('EMPTY_ROAD_PACK');
        return result;
    }
    function join(a,b,now=Date.now()){
        const boxes=jointBoxes(a,b,now);
        if(!boxes)throw Error('INCOMPATIBLE_ROAD_PACKS');
        // Construct one transient graph in the worker, with the same age,
        // restriction and conflict checks as a downloaded corridor.
        return a.savedAt<=b.savedAt?collect(a,b,boxes,now,null):collect(b,a,boxes,now,null);
    }

    // Continental extracts are not global. Only use a regional mirror for
    // windows safely inside one region. Mixed/border areas use global data.
    function providers(need){
        const world='https://overpass.private.coffee/api/interpreter';
        const areas=[
            ['-na',[25,-129,68,-53]],['-na',[53,-165,69,-129]],
            ['-as',[8,73,47,147]],['',[38,-11,61,26]],
            ['-oc',[-47,112,-11,179]],['-sa',[-56,-81,5,-35]],
            ['-af',[-35,-18,29,43]]
        ];
        const region=areas.find(([,b])=>need.every(box=>contains(b,box)));
        return region?['https://ovp.dresel.systems/api'+region[0]+'/interpreter',world]:[world];
    }
    // Limit the decoded response stream as well as advertised length.
    // Charge the full reservation on a failed or interrupted request.
    async function receive(need,limit,transport=fetch,attempts=2,entries=false){
        const body=new URLSearchParams({data:query(need,entries)});
        const hosts=providers(need);
        let length=0;
        for(let i=0;i<Math.min(attempts,hosts.length);i++){
            const controller=new AbortController();
            const timer=setTimeout(()=>controller.abort(),i?14500:11000);
            try{
                const response=await transport(hosts[i],{
                    method:'POST',body,credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
                const reader=response.body?.getReader();
                if(!reader)throw Error('NO_STREAM_LIMIT');
                if(!response.ok||Number(response.headers.get('content-length'))>limit-length){
                    await reader.cancel();
                    if(response.status===429||response.headers.get('retry-after'))throw Error('ROAD_PROVIDER_BUSY');
                    if(response.status>=500)continue;
                    if(response.ok)throw Error('ROAD_PACK_TOO_LARGE');
                    throw Error('ROAD_DOWNLOAD_FAILED');
                }
                const chunks=[];
                for(;;){
                    const {value,done}=await reader.read();
                    if(done)break;
                    length+=value.byteLength;
                    if(length>limit){await reader.cancel();throw Error('ROAD_PACK_TOO_LARGE');}
                    chunks.push(value);
                }
                const text=await new Blob(chunks).text();
                if(text.trimStart().startsWith('<')){
                    if(/rate.limit|too many requests/i.test(text))throw Error('ROAD_PROVIDER_BUSY');
                    continue;
                }
                const data=JSON.parse(text);
                if(data.remark||!Array.isArray(data.elements))throw Error('INCOMPLETE_ROAD_PACK');
                return {data,length,attempts:i+1};
            }catch(error){
                if(error.name!=='AbortError'&&error.name!=='TypeError')throw error;
            }finally{clearTimeout(timer);}
        }
        throw Error('ROAD_DOWNLOAD_FAILED');
    }
    async function prepare(job,previous,other=null){
        // Site outlines are an optional hint for arrival. Give roads and
        // restrictions the whole budget for long windows, tight limits,
        // and compact retries after an oversized response.
        const sites=!job.compact&&job.need.length<=16&&job.limit>=3*MiB&&job.room>=MiB;
        const {data,length,attempts}=await receive(job.need,job.limit,fetch,job.attempts,sites);
        const encode=x=>new TextEncoder().encode(JSON.stringify(x));
        const now=Date.now();
        async function fit(boxes){
            const pack=collect(previous,data,boxes,now,other);
            const hash=await crypto.subtle.digest('SHA-256',encode([pack.bounds,pack.elements,pack.boxes]));
            pack.sha256=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
            const raw=encode(pack);
            if(raw.byteLength>job.room||raw.byteLength>3*MiB)throw Error('ROAD_PACK_TOO_LARGE');
            return {pack,raw};
        }
        // Retaining old branches must never force a second network request.
        // Re-clip the same response to the new route only on size pressure.
        const {pack,raw}=await fit(job.boxes).catch(error=>{
            if(error.message!=='ROAD_PACK_TOO_LARGE'||!job.fallback)throw error;
            return fit(job.fallback);
        });
        const checked=G.build(pack,now,{device:true});
        if(!checked.edges.length)throw Error('EMPTY_ROAD_PACK');
        let escape;
        if(job.lookAhead&&!job.compact&&raw.length<2*MiB)try{
            escape=escapeHint(checked,pack.boxes,job.lookAhead);
        }catch{/* Optional hints cannot invalidate an otherwise usable snapshot. */}
        const stored=await G.encodePack(pack,raw,true);
        const {elements,...meta}=pack;
        return {stored,length,attempts,escape,meta:{...meta,entryCount:elements.length,size:raw.byteLength,
            disk:stored.gzip?.byteLength||raw.byteLength}};
    }
    function allowance(ledger,now){
        const rows=ledger.filter(r=>Number.isFinite(r.at)&&Number.isFinite(r.bytes)&&r.bytes>=0&&now-r.at<86400000);
        const room=16*MiB-rows.reduce((v,row)=>v+row.bytes,0);
        const next=Math.max(0,...rows.map(r=>r.at+(r.failed?300000:45000)));
        const attempts=Math.min(2,12-rows.reduce((v,r)=>v+(r.attempts===2?2:1),0));
        return {rows,delay:Math.max(0,next-now),attempts,limit:attempts<=0||room<256*1024?0:Math.min(4*MiB,room)};
    }
    // A preparation contains roads only. On a reroute to the same destination
    // we can retain one job when it still covers the new window. Sample every
    // 50 m with extra clearance beyond the normal 45 m edge guard. This is a
    // reuse filter only; actual connectivity and each turn are checked later.
    function reuseWindow(area,end,line,progress,compact){
        try{
            if(end[0]!==line.at(-1)[0]||end[1]!==line.at(-1)[1])return;
            const w=windowAt(line,progress,compact);
            if(!w)return;
            const boxes=area.boxes.map(b=>inset(b,75));
            if(P.samples(w.part,50).points.every(([x,y])=>boxes.some(b=>inside(b,x,y))))return w;
        }catch{/* Malformed or incompatible geometry takes the ordinary cancel path. */}
    }
    function validPreparation({meta:m,stored:s},area,now){
        // The worker builds the directed graph and hashes its payload. Bind
        // the index to that payload and to the exact boxes requested. No
        // decoding on the UI thread. The reader re-hashes before routing.
        return m.version===1&&fresh(m,now)&&/^[a-f0-9]{64}$/.test(m.sha256)&&
            s.savedAt===m.savedAt&&s.sha256===m.sha256&&
            Number.isInteger(m.size)&&m.size>0&&m.size<=3*MiB&&
            Number.isInteger(m.entryCount)&&m.entryCount>0&&m.entryCount<=30000&&
            (JSON.stringify(m.boxes)===JSON.stringify(area.boxes)||
             area.fallback&&JSON.stringify(m.boxes)===JSON.stringify(area.fallback))&&
            (s.codec?['osm-gzip-1','osm-delta-2'].includes(s.codec)&&s.size===m.size&&s.gzip?.byteLength===m.disk&&m.disk>0&&m.disk<=m.size:
                s.version===1&&s.elements?.length===m.entryCount&&m.size===m.disk&&
                JSON.stringify(s.boxes)===JSON.stringify(m.boxes));
    }
    // No interval, polling, or additional location watch. Work runs after a
    // committed selection, a foreground resume or a long-route milestone.
    function create(env){
        let task,timer,active,tx,job,epoch=0,state='idle',enabled=true;
        const pref='solarless_auto_roads',meter='solarless_road_transfers';
        try{enabled=env.storage.getItem(pref)!=='false';}catch{enabled=false;}
        const update=x=>{state=x;env.notify?.(x);};
        function stop(drop=false){
            epoch++;
            job=null;
            clearTimeout(timer);timer=null;
            if(active){active.terminate();active=null;}
            if(tx){try{tx.abort();}catch{}tx=null;}
            if(drop){task=null;env.atlas?.stop();}
            else env.atlas?.select(task?.line);
        }
        function schedule(ms){
            clearTimeout(timer);
            if(!enabled||!task)return;
            if(!env.allowed()){update('paused');return;}
            const id=epoch;
            timer=setTimeout(()=>{timer=null;run(id).catch(()=>{if(id===epoch)update('failed');});},ms);
        }
        async function run(id,forward){
            await env.ready();
            // Never occupy a transfer slot during a foreground device route.
            let busy;
            while(id===epoch&&(busy=env.foreground?.())){
                if(forward)return;
                await busy;
            }
            if(id!==epoch||!task||!enabled)return;
            if(!env.allowed()){update('paused');return;}
            const sources=env.areas();
            if(forward&&(job||active||timer||tx||sources[0]!==forward.src||state!=='covered'))return;
            let planArea=forward||plan(task.line,task.progress,task.clean?[]:sources,env.now(),task.compact,task.priority);
            if(!forward&&planArea&&!task.compact&&env.supplement)
                planArea=env.supplement(planArea,task.line,task.hints)||planArea;
            if(!planArea){update('unavailable');return;}
            if(!forward)task.next=planArea.next;
            if(!planArea.need.length){
                update('covered');
                env.atlas?.warm(task.line);
                if(!forward&&!task.priority&&planArea.src===sources[0]&&env.localArea?.(planArea.src,task.line[0],env.now())){
                    const owner=task;
                    timer=setTimeout(()=>{
                        timer=null;
                        if(id!==epoch||task!==owner||task.progress>300||!env.allowed())return;
                        const extra=env.localArea(planArea.src,task.line[0],env.now());
                        if(extra)run(id,extra).catch(()=>{if(epoch===id)update('covered');});
                    },47000);
                }
                return;
            }
            const room=env.room();
            if(room<256*1024){update('limit');return;}
            const now=env.now();
            let {rows,limit,delay,attempts}=allowance(JSON.parse(env.storage.getItem(meter)||'[]'),now);
            if(forward){
                // Yield to ordinary route coverage. Two opportunities a day,
                // debited from the same byte and request allowance.
                if(forward.home&&rows.some(r=>r.home))return;
                if(delay||limit<768*1024||attempts<2||rows.filter(r=>r.ahead).length>=2||
                    rows.reduce((n,r)=>n+r.bytes,0)>11*MiB||rows.reduce((n,r)=>n+(r.attempts||1),0)>7)return;
                limit=(forward.escape||forward.home)?Math.min(limit,MiB):768*1024;attempts=1;
            }
            if(!limit||delay>300000){update('limit');return;}
            if(delay){update('waiting');schedule(delay+10);return;}
            if(forward?.escape)task.patch=null;
            const row={at:now,bytes:limit,attempts,...(forward?{ahead:true}:{}),...(forward?.home?{home:true}:{})};
            const write=()=>env.storage.setItem(meter,JSON.stringify(rows));
            rows.push(row);write();
            const worker=active=env.worker();
            const flight=job={area:planArea,end:task.line.at(-1),forward,owner:task,start:Math.floor(task.progress/500)*500};
            update('loading');
            const current=()=>epoch===id&&active===worker;
            const done=async msg=>{
                if(!current())return;
                clearTimeout(timer);timer=null;
                worker.terminate();active=null;
                if(!msg?.meta||!msg.stored||msg.length>limit||!(msg.length>0)){
                    if(forward){
                        // Keep the prior verified corridor intact. No speculative retries.
                        row.failed=true;write();update('covered');
                        env.diagnostic?.({result:'ahead-unavailable',boxes:planArea.need.length});return;
                    }
                    row.failed=true;write();update('failed');
                    // Retry once, with the same transfer ledger. A conflicting
                    // snapshot must never be merged into the previous pack.
                    if(msg?.error==='CONFLICTING_ROAD_PACK')task.clean=true;
                    if(msg?.error==='ROAD_PACK_TOO_LARGE')task.compact=true;
                    env.diagnostic?.({result:msg?.error==='ROAD_PACK_TOO_LARGE'?'too-large':'unavailable',
                        compact:!!task.compact,boxes:planArea.boxes.length});
                    if(!task.retried){
                        task.retried=true;
                        // Spend the one existing retry on the immediate road ahead.
                        task.priority=true;
                        task.compact=true;
                        schedule(300010);
                    }
                    return;
                }
                row.bytes=msg.length;row.attempts=msg.attempts;write();
                // The in-flight transfer may finish while a foreground planner
                // reads the previous snapshot. Do not replace it under the reader.
                while(id===epoch&&(busy=env.foreground?.()))await busy;
                if(id!==epoch)return;
                if(!Number.isFinite(msg.meta.size)||msg.meta.size>env.room()){
                    row.failed=true;write();update('limit');return;
                }
                if(!env.allowed()){update('paused');return;}
                const live=env.areas(),at=env.now();
                if(sources[0]!==live[0]||[planArea.src,planArea.other].some(p=>p&&(!live.includes(p)||!fresh(p,at)))||
                    !validPreparation(msg,planArea,at)){
                    update('failed');return;
                }
                // A reselected route can legitimately use the retained blocks.
                // Only recheck it if the worker actually had to drop them.
                // Later reselects during the transaction see the fitted extent.
                flight.area=msg.meta;
                if(task!==flight.owner&&msg.meta.boxes.length<planArea.boxes.length&&
                    !reuseWindow(flight.area,flight.end,task.line,task.progress,task.compact)){
                    update('waiting');schedule(10);return;
                }
                try{
                    if(forward?.home||planArea.src?.regular)msg.meta.regular=true;
                    const result=env.commit(msg);
                    tx=result.tx;
                    await result.done;
                    if(id!==epoch)return;
                    tx=null;task.clean=false;env.accept(msg.meta);update('covered');
                    if(!forward)env.atlas?.warm(task.line);
                    if(!forward&&task===flight.owner&&msg.escape&&Number.isFinite(msg.escape.at)){
                        task.patch={src:msg.meta,hint:msg.escape,at:flight.start+msg.escape.at};
                    }
                    env.diagnostic?.({result:forward?'ahead-saved':task===flight.owner?'saved':'reused',compact:!!task.compact,bytes:msg.length,boxes:msg.meta.boxes?.length});
                }catch{if(id===epoch){tx=null;update('failed');}}
            };
            const finish=msg=>{
                if(!current())return;
                done(msg).catch(()=>{if(id===epoch)update('failed');}).finally(()=>{if(job===flight)job=null;});
            };
            worker.onmessage=event=>finish(event.data);
            worker.onerror=worker.onmessageerror=()=>finish(null);
            timer=setTimeout(()=>finish(null),29000);
            try{
                worker.postMessage({prepare:{need:planArea.need,boxes:planArea.boxes,fallback:planArea.fallback,
                    limit,room,attempts,compact:!!task.compact,escape:!!forward?.escape,
                    ...(!forward&&!task.compact?{lookAhead:windowAt(task.line,task.progress)?.part}:{} )},
                    stored:planArea.src?env.key(planArea.src):null,
                    other:planArea.other?env.key(planArea.other):null});
            }catch{finish(null);}
        }
        function select(line,progress=0,hints=null){
            if(!line){stop(true);update('idle');return;}
            if(task?.line===line){if(hints?.length)task.hints=hints;return;}
            // Refinement can recreate the exact geometry while a fetch runs.
            const old=task?.line;
            if(old?.length===line.length&&old.every((p,i)=>p[0]===line[i][0]&&p[1]===line[i][1])){
                if(hints?.length)task.hints=hints;
                return;
            }
            // If a previous reservation overflowed in a dense area, an immediate
            // change of route must not lose the low-volume retry.
            const compact=!!task?.compact;
            if(job&&!job.forward&&enabled&&env.allowed()){
                const w=reuseWindow(job.area,job.end,line,progress,compact);
                if(w){
                    task={line,progress,next:w.next,compact,hints};env.atlas?.select(line);
                    return;
                }
            }
            stop(true);task={line,progress,next:Infinity,compact,hints};if(enabled)env.atlas?.select(line);
            update('idle');schedule(3200);
        }
        let lastConsidered=-Infinity;
        function ahead(track){
            if(!enabled||!task||state!=='covered'||active||timer||tx||!env.allowed())return;
            const now=env.now();
            if(now-lastConsidered<5000)return;
            lastConsidered=now;
            const area=forwardArea(env.areas()[0],track,now);
            if(!area||env.room()<768*1024)return;
            const id=epoch;
            run(id,area).catch(()=>{if(epoch===id)update('failed');});
        }
        function advance(progress){
            if(!task||!Number.isFinite(progress)||progress<0)return;
            task.progress=progress;
            const patch=task.patch;
            if(enabled&&patch&&progress<task.next&&progress+1400>=patch.at&&state==='covered'&&!active&&!timer&&!tx&&env.allowed()){
                if(progress>patch.at+80||patch.src!==env.areas()[0])task.patch=null;
                else if(!patch.next||progress>=patch.next){
                    patch.next=progress+150;
                    const extra=edgePatch(patch.src,patch.hint,env.now());
                    if(extra){
                        const id=epoch;
                        timer=setTimeout(()=>{
                            timer=null;
                            run(id,extra).catch(()=>{if(epoch===id)update('failed');});
                        },50);
                    }
                }
            }
            if(!enabled||progress<task.next)return;
            // A late worker must not overwrite a newer coverage window.
            stop();task.next=Infinity;task.retried=false;task.clean=false;
            if(task.priority){task.priority=false;task.compact=false;}
            schedule(1200);
        }
        function refresh(){
            if(!enabled||!task)return;
            if(!env.allowed()){
                stop();env.atlas?.stop();update('paused');
            }else if(state==='paused'&&!active&&!timer&&!tx){env.atlas?.select(task.line);schedule(1800);}
        }
        function toggle(on){
            env.storage.setItem(pref,String(!!on));
            enabled=!!on;stop();update('idle');if(enabled)schedule(800);else env.atlas?.stop();
        }
        // Reserve before the first asset, even on cancellation. Deduct each
        // HTTP request from the same daily quota; ordinary preparations win.
        function reserve(assets){
            if(!task||!enabled||active||tx||state!=='covered'||!env.allowed()||!assets.length)return false;
            const now=env.now(),{rows}=allowance(JSON.parse(env.storage.getItem(meter)||'[]'),now);
            if(rows.some(r=>r.atlas)||rows.reduce((n,r)=>n+(r.attempts||1),0)+assets.length>8||
               rows.reduce((n,r)=>n+r.bytes,0)+assets.reduce((n,a)=>n+a.bytes,0)>11*MiB)return false;
            env.storage.setItem(meter,JSON.stringify([...rows,...assets.map(a=>({at:now,bytes:a.bytes,attempts:1,atlas:true}))]));
            return true;
        }
        return {select,advance,ahead,refresh,toggle,reserve,reset(){stop(true);update('idle');},
            get enabled(){return enabled;},get state(){return state;}};
    }
    return {fresh,missing,windowAt,plan,escapeHint,edgePatch,forwardArea,query,merge,jointBoxes,join,receive,prepare,allowance,create};
});
