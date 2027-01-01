/* Conservative OSM motorcar routing. Connections require shared OSM node IDs. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RoadGraph=factory();})(typeof self!=='undefined'?self:globalThis,function(){
    'use strict';
    const valid=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85;
    const distance=(a,b)=>Math.hypot((a[0]-b[0])*Math.cos((a[1]+b[1])*Math.PI/360),a[1]-b[1])*111195;
    const bearing=(a,b)=>(Math.atan2((b[0]-a[0])*Math.cos((a[1]+b[1])*Math.PI/360),b[1]-a[1])*180/Math.PI+360)%360;
    // Missing directions may have a class default. Unknown or conflicting
    // directions never do. Compare equivalent OSM values before rejecting.
    const directionKeys=['oneway','oneway:vehicle','oneway:motor_vehicle','oneway:motorcar'];
    function motorcarDirection(tags){
        let value;
        for(const key of directionKeys){
            const raw=tags[key];
            if(raw===undefined)continue;
            const next=['yes','true','1'].includes(raw)?'yes':['no','false','0'].includes(raw)?'no':raw==='-1'?'-1':null;
            if(next===null||value!==undefined&&value!==next)return null;
            value=next;
        }
        return value;
    }
    const turnKeys=['restriction','restriction:vehicle','restriction:motor_vehicle','restriction:motorcar'];
    function motorcarTurn(tags){
        let kind;
        for(const key of turnKeys){
            if(tags[key]===undefined)continue;
            if(typeof tags[key]!=='string'||kind!==undefined&&kind!==tags[key])return null;
            kind=tags[key];
        }
        return kind;
    }
    function projection(p,a,b){const c=Math.cos(p[1]*Math.PI/180),x=(b[0]-a[0])*c,y=b[1]-a[1];const t=Math.max(0,Math.min(1,((p[0]-a[0])*c*x+(p[1]-a[1])*y)/(x*x+y*y||1)));const point=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];return {t,point,distance:distance(p,point)};}
    class Heap {
        constructor(){this.items=[];}
        push(value){const a=this.items;let i=a.length;a.push(value);while(i){const p=(i-1)>>1;if(a[p].cost<=value.cost)break;a[i]=a[p];i=p;}a[i]=value;}
        pop(){const a=this.items,first=a[0],v=a.pop();if(a.length){let i=0;while(i*2+1<a.length){let c=i*2+1;if(c+1<a.length&&a[c+1].cost<a[c].cost)c++;if(a[c].cost>=v.cost)break;a[i]=a[c];i=c;}a[i]=v;}return first;}
    }
    function build(pack,now=Date.now(),options={}){
        if(!pack||pack.version!==1||!Array.isArray(pack.elements)||pack.elements.length>80000||!Number.isFinite(pack.savedAt)||now-pack.savedAt>7*86400000||pack.savedAt>now+60000)throw Error('ROAD_PACK_EXPIRED_OR_INVALID');
        const nodes=new Map(),blocked=new Set(),ways=[],rules=[];
        const allowed=/^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(?:_link)?$/;
        for(const e of pack.elements){
            if(e.type==='node'&&valid([e.lon,e.lat])){nodes.set(e.id,[e.lon,e.lat]);if(e.tags?.barrier&&!['no','entrance','cattle_grid','toll_booth'].includes(e.tags.barrier)||e.tags?.access&&e.tags.access!=='yes'||e.tags?.motorcar==='no'||e.tags?.motor_vehicle==='no')blocked.add(e.id);}
            if(e.type==='way')ways.push(e);
        }
        const excludedWays=new Set(), barredEntries=new Set(), viaHandled=new Set(), unknownVia=new Map();
        const byWay=options.device?new Map(ways.map(w=>[w.id,w.nodes])):null;
        const straightIn=new Map(),straightOut=new Map(),viaTurns=new Map();
        for(const e of pack.elements.filter(e=>e.type==='relation'&&String(e.tags?.type).startsWith('restriction'))){
            const keys=Object.keys(e.tags).filter(k=>e.tags[k]!==undefined&&(k==='restriction'||k.startsWith('restriction:')));
            if(options.device&&e.tags.type==='restriction'&&keys.length&&
                keys.every(k=>k==='restriction:hgv'||k==='restriction:hgv:conditional')){
                viaHandled.add(e);
                continue;
            }
            const from=(e.members||[]).filter(m=>m.role==='from'&&m.type==='way'),to=(e.members||[]).filter(m=>m.role==='to'&&m.type==='way'),via=(e.members||[]).filter(m=>m.role==='via');
            // A vehicle-only mandatory turn also needs the device planner's
            // exit-direction check. Legacy manual packs with no such check
            // continue to withhold the member ways.
            let kind=!options.device&&e.tags['restriction:vehicle']!==undefined?null:motorcarTurn(e.tags);
            const conditions=Object.keys(e.tags).filter(k=>k.includes('conditional'));
            let conditional=conditions.length>0;
            if(keys.some(k=>/^restriction:(vehicle|motor_vehicle|motorcar):/.test(k)&&!k.endsWith(':conditional')))kind=null;
            // Only a single, explicitly applicable prohibition is safe to
            // enforce permanently. Never let a timed key hide another rule.
            const timed=options.device&&kind===undefined&&keys.length===1&&conditions.length===1&&typeof e.tags[keys[0]]==='string'&&
                turnKeys.some(k=>keys[0]===k+':conditional')&&
                /^(no_(?:left_turn|right_turn|u_turn|straight_on))\s*@\s*\([^@()]+\)$/.exec(e.tags[keys[0]]);
            // Some extracts have just the approach OR the exit of a side-turn
            // ban. Treat a timed ban as permanent. Never infer a missing arm:
            // require continuity in road name, class, level and bearing.
            if(options.device&&from.length+to.length===1&&via.length<=1&&e.members.length===1+via.length){
                const way=(from[0]||to[0]).ref,ns=byWay.get(way),at=via[0]?.ref;
                if(/^no_(left|right)_turn$/.test(conditional?timed?.[1]:kind)&&
                    ns?.length>=2&&ns.every(n=>nodes.has(n))&&(!via.length||via[0].type==='node'&&ns.includes(at))){
                    const table=from.length?straightOut:straightIn;
                    if(!table.has(way))table.set(way,new Set());
                    table.get(way).add(at??null);
                    viaHandled.add(e);
                    continue;
                }
            }
            // A divided road may carry a no_u_turn relation without a via.
            // Deny the destination carriageway for the rest of this journey,
            // including movements across connectors of unknown length.
            // A stale via node can be detached from both fully specified
            // roads after a junction rebuild. Do not guess a replacement
            // node. Forbid the pair globally, even through other roads.
            const stale=options.device&&from.length===1&&to.length===1&&via.length===1&&via[0].type==='node'&&
                e.members.length===3&&nodes.has(via[0].ref)&&/^no_(left_turn|right_turn|u_turn|straight_on)$/.test(kind)&&
                [from[0],to[0]].every(m=>!byWay.get(m.ref)?.includes(via[0].ref));
            if(options.device&&!conditional&&(kind==='no_u_turn'&&e.members.length===2||stale)&&
                from.length===1&&to.length===1&&from[0].ref!==to[0].ref&&[from[0],to[0]].every(m=>{
                    const ns=byWay.get(m.ref);
                    return ns?.length>=2&&ns.every(n=>nodes.has(n));
                })){
                const a=from[0].ref,b=to[0].ref;
                if(!unknownVia.has(a))unknownVia.set(a,new Set());
                unknownVia.get(a).add(b);
                barredEntries.add(a+'|'+b);
                viaHandled.add(e);
                continue;
            }
            if(options.device&&from.length===1&&to.length===1&&via.length&&e.members.length===via.length+2){
                // A single timed prohibition can be enforced at *all* times.
                // Preserve access to each street without relying on a timezone,
                // a public-holiday calendar, or a guessed arrival time.
                if(timed){kind=timed[1];conditional=false;}
                const incoming=from[0].ref,exit=to[0].ref;
                const chain=[incoming,...via.map(m=>m.ref),exit];
                if(!conditional&&/^no_(left_turn|right_turn|u_turn|straight_on)$/.test(kind)&&
                    via.every(m=>m.type==='way')&&chain.every((id,i)=>{
                        const ns=byWay.get(id);
                        return ns?.length>=2&&ns.every(n=>nodes.has(n))&&
                            (!i||ns.some(n=>byWay.get(chain[i-1]).includes(n)));
                    })){
                    // A left turn across a median can share its first link
                    // with a prohibited U-turn. Remember the approach for
                    // the entire connector instead of deleting the left turn.
                    if(via.length===1&&kind==='no_u_turn'&&via[0].ref!==incoming&&via[0].ref!==exit){
                        const key=incoming+'|'+via[0].ref;
                        if(!viaTurns.has(key))viaTurns.set(key,new Set());
                        viaTurns.get(key).add(exit);
                        viaHandled.add(e);
                        continue;
                    }
                    // Block entry into *any* via member from the restricted
                    // approach. This can reject a legitimate early exit but
                    // cannot complete the prohibited multi-edge movement.
                    const starts=via.filter(m=>byWay.get(m.ref).some(n=>byWay.get(incoming).includes(n)));
                    if(starts.length){
                        for(const v of starts)barredEntries.add(incoming+'|'+v.ref);
                        viaHandled.add(e);
                        continue;
                    }
                }
                if(!conditional&&kind==='no_u_turn'&&incoming===exit&&via.length===1&&via[0].type==='node'){
                    const way=byWay.get(incoming),v=via[0].ref,i=way?.indexOf(v);
                    // A simple two-sided way has just one through movement.
                    // Direct reversal is already forbidden in permitted().
                    if(i>0&&i+1<way.length&&i===way.lastIndexOf(v)&&way[i-1]!==way[i+1])continue;
                }
            }
            const known=options.device?/^(no|only)_(left_turn|right_turn|straight_on|u_turn)$/:/^(no|only)_/;
            if(conditional||from.length!==1||to.length!==1||via.length!==1||via[0].type!=='node'||
                options.device&&e.members.length!==3||!known.test(kind)){
                for(const m of e.members||[])if(m.type==='way')excludedWays.add(m.ref);
            }else rules.push({from:from[0].ref,to:to[0].ref,via:via[0].ref,kind});
        }
        const edges=[],adj=new Map(),grid=new Map();
        function add(from,to,way,tags){
            if(blocked.has(from)||blocked.has(to)||!nodes.has(from)||!nodes.has(to))return;
            const a=nodes.get(from),b=nodes.get(to),length=distance(a,b);if(length<=0||length>3000)return;
            const parsed=Number.parseFloat(tags.maxspeed),speed=Number.isFinite(parsed)?Math.min(110,Math.max(5,parsed*(String(tags.maxspeed).includes('mph')?1.609344:1))):/motorway|trunk/.test(tags.highway)?70:/primary|secondary/.test(tags.highway)?45:25;
            const edge={id:edges.length,from,to,way,a,b,length,highway:tags.highway,
                constrained:!!tags.service||tags.highway==='living_street'||Number.parseFloat(tags.width)<3.5,
                seconds:length/(speed/3.6),name:tags.name||tags.ref||'',ref:tags.ref||'',toll:tags.toll==='yes',service:tags.highway==='service',heading:bearing(a,b)};
            edge.ramp=/_link$/.test(tags.highway);
            if(tags.highway==='busway'||Object.keys(tags).some(k=>/^(busway|bus:lanes|psv:lanes|lanes:bus|lanes:psv)(:|$)/.test(k)&&
                !/^(no|0|none)$/.test(tags[k])))edge.transitLane=true;
            edge.layer=Number.isFinite(Number(tags.layer))?Number(tags.layer):null;edge.bridge=!!tags.bridge&&tags.bridge!=='no';edge.tunnel=!!tags.tunnel&&tags.tunnel!=='no';
            edges.push(edge);if(!adj.has(from))adj.set(from,[]);adj.get(from).push(edge);
            const minX=Math.floor(Math.min(a[0],b[0])*1000),maxX=Math.floor(Math.max(a[0],b[0])*1000),minY=Math.floor(Math.min(a[1],b[1])*1000),maxY=Math.floor(Math.max(a[1],b[1])*1000);
            for(let x=minX;x<=maxX;x++)for(let y=minY;y<=maxY;y++){const key=x+','+y;if(!grid.has(key))grid.set(key,[]);grid.get(key).push(edge);}
        }
        for(const way of ways){
            const t=way.tags||{},access=t.motorcar||t.motor_vehicle||t.vehicle||t.access;
            if(excludedWays.has(way.id)||!allowed.test(t.highway||'')||access&&!['yes','permissive','designated'].includes(access)||Object.keys(t).some(k=>k.includes('conditional'))||!Array.isArray(way.nodes))continue;
            const oneway=motorcarDirection(t);
            if(oneway===null)continue;
            const forward=oneway!=='-1',backward=oneway==='no'||!oneway&&t.junction!=='roundabout'&&t.highway!=='motorway'||oneway==='-1';
            for(let i=1;i<way.nodes.length;i++){if(forward)add(way.nodes[i-1],way.nodes[i],way.id,t);if(backward)add(way.nodes[i],way.nodes[i-1],way.id,t);}
        }
        if(!edges.length)throw Error('ROAD_PACK_EMPTY');
        function nearby(point,heading,tollFree=false){
            if(!valid(point))return [];
            const candidates=[],seen=new Set(),x=Math.floor(point[0]*1000),y=Math.floor(point[1]*1000);
            for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(const edge of grid.get((x+dx)+','+(y+dy))||[]){
                if(seen.has(edge.id)||tollFree&&edge.toll)continue;seen.add(edge.id);
                if(Number.isFinite(heading)&&Math.abs((heading-edge.heading+540)%360-180)>65)continue;
                const p=projection(point,edge.a,edge.b);if(p.distance<=25)candidates.push({...p,edge});
            }
            return candidates.sort((a,b)=>a.distance-b.distance);
        }
        function snap(point,heading,tollFree){
            const list=nearby(point,heading,tollFree),best=list[0];if(!best)throw Error('OUTSIDE_ROAD_PACK');
            if(list.some(c=>c.distance-best.distance<5&&c.edge.way!==best.edge.way&&distance(c.point,best.point)>5))throw Error('AMBIGUOUS_ROAD');
            return list.filter(c=>c.edge.way===best.edge.way&&distance(c.point,best.point)<1);
        }
        const rulesAt=new Map();for(const r of rules){const key=r.via+'|'+r.from;if(!rulesAt.has(key))rulesAt.set(key,[]);rulesAt.get(key).push(r);}
        function permitted(prev,next){
            // Avoid implicit U-turns; a new route must find a forward connection.
            if(prev.from===next.to||options.device&&prev.to!==next.from)return false;
            if(barredEntries.size&&barredEntries.has(prev.way+'|'+next.way))return false;
            if(straightIn.size||straightOut.size){
                const inbound=straightIn.get(next.way),outbound=straightOut.get(prev.way);
                if(inbound?.has(null)||inbound?.has(prev.to)||outbound?.has(null)||outbound?.has(prev.to)){
                    if(!prev.name||prev.name!==next.name||prev.highway!==next.highway||
                        prev.layer!==next.layer||Math.abs((prev.heading-next.heading+540)%360-180)>25)return false;
                }
            }
            return (rulesAt.get(prev.to+'|'+prev.way)||[]).every(r=>r.kind.startsWith('only_')?next.way===r.to:next.way!==r.to);
        }
        // No state is shared by separate searches. Pending exits expire only
        // on leaving the via way. A missing-via ban lasts for the whole path.
        function advance(state,prev,next){
            if(prev&&prev.way===next.way)return state;
            if(state?.pending?.has(next.way)||state?.banned?.has(next.way))return false;
            let banned=state?.banned;
            if(unknownVia.has(next.way)){
                banned=new Set(banned);
                for(const id of unknownVia.get(next.way))banned.add(id);
            }
            const pending=prev&&viaTurns.size?viaTurns.get(prev.way+'|'+next.way):null;
            if(!banned&&!pending)return null;
            if(banned===state?.banned&&!pending&&!state.pending)return state;
            return {banned,pending,key:(banned?[...banned].sort().join(','):'')+'|'+(pending?[...pending].sort().join(','):'')};
        }
        function route(start,end,options={}){
            const inside=p=>!pack.bounds||p[1]>=pack.bounds[0]&&p[1]<=pack.bounds[2]&&p[0]>=pack.bounds[1]&&p[0]<=pack.bounds[3];
            if(!inside(start)||!inside(end))throw Error('OUTSIDE_ROAD_PACK');
            const starts=snap(start,options.heading,options.tollFree),ends=snap(end,undefined,options.tollFree);
            const heap=new Heap(),best=new Map();let winner=null,iterations=0;
            const penalty=(part,previous)=>{const turn=previous?Math.abs((part.heading-previous.heading+540)%360-180):0;return options.simpler?(turn>35?8:0)+(turn>110?12:0)+(part.service?part.length*.03:0):0;};
            for(const s of starts){const first={...s.edge,a:s.point,length:s.edge.length*(1-s.t),seconds:s.edge.seconds*(1-s.t)};heap.push({edge:s.edge,cost:first.seconds+penalty(first),previous:null,part:first});
                for(const e of ends)if(s.edge.id===e.edge.id&&e.t>=s.t){const part={...s.edge,a:s.point,b:e.point,length:s.edge.length*(e.t-s.t),seconds:s.edge.seconds*(e.t-s.t)},cost=part.seconds+penalty(part);if(!winner||cost<winner.cost)winner={cost,part,previous:null};}}
            while(heap.items.length&&iterations++<150000){
                const current=heap.pop();if(winner&&current.cost>=winner.cost)break;
                const edge=current.edge;if(best.has(edge.id)&&best.get(edge.id)<=current.cost)continue;best.set(edge.id,current.cost);
                for(const next of adj.get(edge.to)||[]){
                    if(options.tollFree&&next.toll||!permitted(edge,next)||!inside(next.a)||!inside(next.b))continue;
                    for(const endSnap of ends)if(next.id===endSnap.edge.id){const part={...next,b:endSnap.point,length:next.length*endSnap.t,seconds:next.seconds*endSnap.t};const cost=current.cost+part.seconds+penalty(part,edge);if(!winner||cost<winner.cost)winner={cost,part,previous:current};}
                    const cost=current.cost+next.seconds+penalty(next,edge);if(!best.has(next.id)||cost<best.get(next.id))heap.push({edge:next,cost,part:next,previous:current});
                }
            }
            if(!winner)throw Error('NO_CONNECTED_OFFLINE_ROUTE');
            const parts=[];for(let c=winner;c;c=c.previous)if(c.part.length>0.1)parts.push(c.part);parts.reverse();
            if(!parts.length)throw Error('OFFLINE_ROUTE_TOO_SHORT');
            if(viaTurns.size||unknownVia.size){
                let before=null,state=null;
                for(const p of parts){
                    state=advance(state,before,p);
                    if(state===false)throw Error('NO_CONNECTED_OFFLINE_ROUTE');
                    before=p;
                }
            }
            const coordinates=[parts[0].a,...parts.map(p=>p.b)],steps=[];let previous=null;
            for(const p of parts){const diff=previous?((p.heading-previous.heading+540)%360-180):0;
                const turn=!previous||previous.way!==p.way||Math.abs(diff)>35;
                if(turn)steps.push({name:p.name,ref:p.ref,distance:p.length,duration:p.seconds,geometry:{type:'LineString',coordinates:[p.a,p.b]},maneuver:{type:previous?'turn':'depart',modifier:Math.abs(diff)<25?'straight':Math.abs(diff)>150?'uturn':diff>0?'right':'left',location:p.a,bearing_before:previous?.heading||p.heading,bearing_after:p.heading}});
                else {const s=steps[steps.length-1];s.distance+=p.length;s.duration+=p.seconds;s.geometry.coordinates.push(p.b);}previous=p;
            }
            steps.push({name:'',distance:0,duration:0,maneuver:{type:'arrive',location:coordinates[coordinates.length-1]}});
            return {geometry:{type:'LineString',coordinates},distance:parts.reduce((s,p)=>s+p.length,0),duration:parts.reduce((s,p)=>s+p.seconds,0),selectionCost:winner.cost,simpler:!!options.simpler,legs:[{steps}],offline:true,packSavedAt:pack.savedAt};
        }
        function conflictingRoad(point,heading,routeDistance){
            const c=nearby(point,heading),best=c[0];return !!(best&&best.distance<=8&&routeDistance>best.distance+15&&c.every(other=>other.edge.way===best.edge.way||other.distance>best.distance+8));
        }
        function around(point,radius,limit=500){
            const x=Math.floor(point[0]*1000),y=Math.floor(point[1]*1000),found=new Set();
            const dx=Math.ceil(radius/Math.max(15,111*Math.cos(point[1]*Math.PI/180))),dy=Math.ceil(radius/111);
            for(let d=0;d<=Math.max(dx,dy);d++)for(let i=-Math.min(d,dx);i<=Math.min(d,dx);i++)
                for(let j=-Math.min(d,dy);j<=Math.min(d,dy);j++){
                    if(Math.max(Math.abs(i),Math.abs(j))!==d)continue;
                    for(const e of grid.get((x+i)+','+(y+j))||[]){
                        found.add(e);if(found.size>=limit)return [...found];
                    }
                }
            return [...found];
        }
        // Keep the original tagged way. Routing costs can include estimates
        // and must never be interpreted as posted speed limits.
        let ruleWays;
        function nearbyRules(lng,lat,heading){
            const close=nearby([lng,lat],heading);
            if(!close.length)return [];
            ruleWays??=new Map(ways.map(way=>[way.id,way]));
            const result=new Map();
            for(const {edge,distance} of close){
                if(result.has(edge.way))continue;
                const way=ruleWays.get(edge.way);
                if(!way)continue;
                const i=way.nodes.indexOf(edge.from),j=way.nodes.indexOf(edge.to);
                const sign=i>=0&&j>=0&&Math.abs(i-j)===1&&i===way.nodes.lastIndexOf(edge.from)&&
                    j===way.nodes.lastIndexOf(edge.to)?(i<j?'forward':'backward'):null;
                result.set(edge.way,{distance,tags:way.tags,sign,heading:edge.heading});
            }
            return [...result.values()];
        }
        return {route,nearby,nearbyRules,around,snap,conflictingRoad,permitted,outgoing:id=>adj.get(id)||[],edges,nodes,pack,
            handlesVia:r=>viaHandled.has(r),advance:unknownVia.size||viaTurns.size?advance:null};
    }
    // Enforce the original memory cap on decoded bytes, independent of gzip.
    const maxBytes=12*1024*1024;
    // On automatic snapshots only. Delta-code ordinary OSM nodes at native
    // 1e-7 degree precision. Keep uncommon shapes, ways, relations and tags
    // verbatim, including key order (the payload digest covers JSON bytes).
    function transform(pack,restore){
        let id=0,y=0,x=0;
        if(!Array.isArray(pack.elements)||pack.elements.length>30000)throw Error('CORRUPT_PACK');
        const elements=pack.elements.map(p=>{
            if(restore){
                if(!Array.isArray(p))return p;
                if((p.length!==3&&p.length!==4)||!p.slice(0,3).every(Number.isSafeInteger))throw Error('CORRUPT_PACK');
                id+=p[0];y+=p[1];x+=p[2];
                if(!Number.isSafeInteger(id)||id<1||Math.abs(y)>900000000||Math.abs(x)>1800000000)throw Error('CORRUPT_PACK');
                return {type:'node',id,lat:y/1e7,lon:x/1e7,...(p.length===4?{tags:p[3]}:{})};
            }
            if(p.type!=='node'||!Number.isSafeInteger(p.id)||p.id<1)return p;
            const keys=Object.keys(p).join(',');
            if(keys!=='type,id,lat,lon'&&keys!=='type,id,lat,lon,tags')return p;
            const lat=Math.round(p.lat*1e7),lon=Math.round(p.lon*1e7);
            if(lat/1e7!==p.lat||lon/1e7!==p.lon)return p;
            const row=[p.id-id,lat-y,lon-x];
            if(p.tags!==undefined)row.push(p.tags);
            id=p.id;y=lat;x=lon;
            return row;
        });
        return {...pack,elements};
    }
    async function encodePack(pack,bytes,automatic=false){
        if(!bytes||bytes.byteLength>maxBytes)throw Error('ROAD_PACK_TOO_LARGE');
        if(bytes.byteLength<32768||typeof CompressionStream!=='function'||typeof DecompressionStream!=='function')return pack;
        try{
            const tuples=automatic&&pack.boxes?new TextEncoder().encode(JSON.stringify(transform(pack,false))):null;
            const delta=tuples&&tuples.byteLength<bytes.byteLength*.9;
            const stream=new Blob([delta?tuples:bytes]).stream().pipeThrough(new CompressionStream('gzip'));
            const gzip=await new Response(stream).arrayBuffer();
            if(gzip.byteLength+256<bytes.byteLength)
                return {codec:delta?'osm-delta-2':'osm-gzip-1',...(delta?{encoded:tuples.length}:{}),gzip,size:bytes.byteLength,savedAt:pack.savedAt,sha256:pack.sha256};
        }catch{} // Old WebViews can keep using the plain representation.
        return pack;
    }
    async function decodePack(value){
        if(!value?.codec)return value;
        const delta=value.codec==='osm-delta-2';
        if(delta?(!Number.isInteger(value.encoded)||value.encoded<1||value.encoded>=value.size||value.size>3145728):value.codec!=='osm-gzip-1')throw Error('CORRUPT_PACK');
        if(!Number.isInteger(value.size)||value.size<=0||value.size>maxBytes||
            !(value.gzip instanceof ArrayBuffer)||value.gzip.byteLength>maxBytes||!value.sha256)throw Error('CORRUPT_PACK');
        const stream=new Blob([value.gzip]).stream().pipeThrough(new DecompressionStream('gzip'));
        const reader=stream.getReader(),data=new Uint8Array(delta?value.encoded:value.size);
        let pos=0;
        for(;;){
            const {done,value:chunk}=await reader.read();
            if(done)break;
            if(pos+chunk.length>data.length){await reader.cancel();throw Error('CORRUPT_PACK');}
            data.set(chunk,pos);pos+=chunk.length;
        }
        if(pos!==data.length)throw Error('CORRUPT_PACK');
        let result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
        if(delta){
            result=transform(result,true);
            if(new TextEncoder().encode(JSON.stringify(result)).length!==value.size)throw Error('CORRUPT_PACK');
        }
        if(result.savedAt!==value.savedAt||result.sha256!==value.sha256||result.codec)throw Error('CORRUPT_PACK');
        return result;
    }
    return {build,distance,bearing,projection,Heap,encodePack,decodePack,motorcarDirection,motorcarTurn};
});
