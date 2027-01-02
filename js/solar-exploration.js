/* Find detours using the saved road graph or intersections in the direct route. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'));else root.SolarExploration=factory(root.RoadGraph);})(typeof window!=='undefined'?window:globalThis,function(roads){
    'use strict';
    const routeIndexes = new WeakMap();

    function indexRoute(raw) {
        const coordinates = raw?.geometry?.coordinates;
        if (!Array.isArray(coordinates) || coordinates.length < 3 || coordinates.length > 6000) return null;
        if (routeIndexes.has(coordinates)) return routeIndexes.get(coordinates);
        const positions = new Map(), meters = [0];
        for (let i = 0; i < coordinates.length; i++) {
            const point = coordinates[i];
            if (!Array.isArray(point) || point.length < 2 || !point.every(Number.isFinite)) return null;
            if (i) meters.push(meters[i - 1] + roads.distance(coordinates[i - 1], point));
            const key = point.join(',');
            // A junction visited twice has ambiguous progress.
            positions.set(key, positions.has(key) ? -1 : i);
        }
        const index = {coordinates, meters, positions, total:meters[meters.length - 1]};
        routeIndexes.set(coordinates, index);
        return index;
    }

    function pointAlong(index, meters) {
        const axis = index.meters;
        let lo = 0, hi = axis.length - 1;
        while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (axis[mid] < meters) lo = mid;
            else hi = mid;
        }
        const a = index.coordinates[lo], b = index.coordinates[hi];
        const t = Math.max(0, Math.min(1, (meters - axis[lo]) / (axis[hi] - axis[lo] || 1)));
        return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }

    function branchWindow(index, interval) {
        if (!index || index.total < 220 || !Number.isFinite(interval?.start) ||
            !Number.isFinite(interval.end) || interval.start < 0 || interval.end > 1) return null;
        const start = index.total * interval.start;
        const end = Math.min(index.total * interval.end, start + 650);
        if (end - start < 80) return null;
        return {start, end, latest:start + Math.min(180, (end - start) / 2)};
    }

    const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

    // OSRM already supplies legal outgoing bearings with its driving steps.
    // Use them as search hints only. The returned route must confirm the turn.
    function junctions(raw, interval) {
        const index = indexRoute(raw), window = branchWindow(index, interval);
        if (!window) return [];
        const options = [], returnRoads = [];
        for (const leg of raw.legs || []) for (const step of leg.steps || []) {
            if (['motorway','tunnel','ferry'].some(c => step.classes?.includes(c))) continue;
            for (const turn of step.intersections || []) {
                const i = index.positions.get(turn.location?.join(','));
                if (!(i >= 0) || !Array.isArray(turn.bearings) || !Number.isInteger(turn.out) ||
                    !Number.isInteger(turn.in) || !Number.isFinite(turn.bearings[turn.out]) ||
                    turn.classes?.some(c => ['motorway','tunnel','ferry'].includes(c))) continue;
                const progress = index.meters[i];
                if (progress < window.start - 350 || progress > window.end + 600 || index.total - progress < 65) continue;
                for (const [exit, direction] of turn.bearings.entries()) {
                    if (exit === turn.out || exit === turn.in || !Number.isFinite(direction)) continue;
                    const delta = angle(direction, turn.bearings[turn.out]);
                    if (delta < 40 || delta > 140) continue;
                    const rad = Math.PI / 180;
                    const [lon, lat] = turn.location;
                    const point = [lon + 85 * Math.sin(direction * rad) / (111195 * Math.cos(lat * rad)),
                        lat + 85 * Math.cos(direction * rad) / 111195];
                    const side = Math.sign((direction - turn.bearings[turn.out] + 540) % 360 - 180);
                    if (progress >= window.end - 120) {
                        // The side road may be one-way. Only the route response can
                        // confirm whether a vehicle can enter the main road from it.
                        returnRoads.push({point, junction:turn.location, side, progress});
                    }
                    if (progress > window.latest || index.total - progress < 200 || turn.entry?.[exit] !== true) continue;
                    const anchors = [];
                    for (let m = window.end; m <= Math.min(index.total - 25, window.end + 1200); m += 100) {
                        if (m > progress + 80) anchors.push(pointAlong(index, m));
                    }
                    const begin = Math.max(progress, window.start);
                    const interior = [.25,.5,.75].map(f => pointAlong(index, begin + f * (window.end - begin)));
                    if (anchors.length) options.push({lng:point[0],lat:point[1], junction:turn.location,
                        anchors, interior, direction, side, progress,
                        priority:Math.abs(progress - window.start) + Math.abs(90 - delta)});
                }
            }
        }
        for (const option of options) {
            option.rejoin = returnRoads.filter(join => join.side === option.side && join.progress - option.progress >= 170)
                .sort((a,b) => Math.abs(a.progress-window.end) - Math.abs(b.progress-window.end))[0];
        }
        const rank = option => option.priority + (option.rejoin ? .5 * Math.abs(option.rejoin.progress-window.end) : 0);
        return options.sort((a,b) => Number(!!b.rejoin) - Number(!!a.rejoin) || rank(a) - rank(b));
    }

    // A paired side exit and re-entry let us try a different block instead
    // of two nearly identical via points. The offset is a search hint only.
    // Reject detours that cannot fit even at 65 km/h on an urban street.
    function wider(junction,extra){
        const a=junction?.junction,b=junction?.rejoin?.junction;
        if(!Array.isArray(a)||!Array.isArray(b)||a.length!==2||b.length!==2||!a.every(Number.isFinite)||!b.every(Number.isFinite)||!Number.isFinite(extra)||extra<45||!Number.isFinite(junction.direction)||
            Math.abs(a[1])>74||Math.abs(a[0])>179)return null;
        const d=roads.distance(a,b);
        if(!(d>=280&&d<=1800))return null;
        const r=junction.direction*Math.PI/180;
        const width=Math.min(680,extra*5,d*.86);
        if(width<320)return null;
        const lat=(a[1]+b[1])/2+width*Math.cos(r)/111195;
        const lng=(a[0]+b[0])/2+width*Math.sin(r)/(111195*Math.cos(lat*Math.PI/180));
        if(!Number.isFinite(lng)||Math.abs(lng)>179||Math.abs(lat)>74||
            roads.distance(a,[lng,lat])+roads.distance([lng,lat],b)>d+extra*18)return null;
        return {...junction,lat,lng,urban:true,wide:true,rejoin:null,joinJunction:b};
    }
    // Pick only a small set of points on an already analysed alternative.
    // The download layer independently checks the gap and the request cap.
    function frontier(selected,choices,mode,extraSec){
        if(!['shade','glareFree'].includes(mode)||selected?.isNight||!(extraSec>0)||
            !Array.isArray(choices)||!selected?.analyzed?.segments?.some(s=>
                s.sunAltitude>0&&s.irradiance?.dni>=120&&
                (mode==='shade'?s.directSolarExposure>.1&&!s.confirmedShade:s.glareRisk>.45)))return [];
        const base=selected;
        const seconds=r=>Number(r?.passage?.durationSec||r?.durationSec);
        const max=seconds(base)+Math.min(extraSec,seconds(base)*.35);
        const hints=[];
        for(const other of choices.slice(0,5)){
            if(!other||other.id===selected.id||other.traffic?.blocked||!(seconds(other)>0&&seconds(other)<=max))continue;
            const idx=indexRoute({geometry:{coordinates:other.analyzed?.coordinates}});
            if(!idx||idx.total>12000)continue;
            for(let i=1;i<16;i++)hints.push(pointAlong(idx,idx.total*i/16));
            if(hints.length>=30)break;
        }
        return hints;
    }

    // Independent of sunshine: look for doglegs or groups of signals.
    // The routing service must confirm the entire street-to-street connection.
    function urban(raw,controls=[],live=false,timedSteps=[]){
        const index=indexRoute(raw);
        if(!index||index.total<500||raw.offline||raw.traffic?.blocked)return [];
        const {total}=index;
        const stops=controls.filter(h=>['signal','stop','all'].includes(h.kind)&&h.at>50&&h.at<total-40);
        let cursor=0;
        const pressure=[];
        for(const step of timedSteps||[]){
            const start=cursor;cursor+=Number(step.distance)||0;
            const extra=(step.priorDelta||0)+(step.typicalDelta||0)-(step.cycleDelta||0);
            if(extra>0&&cursor>start)pressure.push({start,end:cursor,extra});
            for(const h of step.priorWaits||[])pressure.push({at:start+h.at,extra:h.seconds});
        }
        const windows=[];
        for(let from=live?280:60;from<total-220;from+=Math.max(220,total/360)){
            const end=Math.min(total-45,from+640),span=end-from;
            const saved=Math.max(0,span-roads.distance(pointAlong(index,from),pointAlong(index,end)));
            let weight=0;
            for(const h of stops){
                if(h.at>end)break;
                if(h.at>=from)weight+=h.kind==='signal'?1:.45;
            }
            let lost=0;
            for(const p of pressure){
                if(p.at!=null){if(p.at>=from&&p.at<end)lost+=p.extra;}
                else lost+=p.extra*Math.max(0,Math.min(end,p.end)-Math.max(from,p.start))/(p.end-p.start);
            }
            if(weight<1.5&&saved<80&&!(live&&weight>=1)&&lost<15)continue;
            windows.push({start:from/total,end:end/total,score:(weight*75+Math.round(saved)+Math.min(240,lost*5))/(live?1+from/1200:1)});
        }
        const options=[];
        for(const w of windows.sort((a,b)=>b.score-a.score).slice(0,4)){
            for(const probe of junctions(raw,w)){
                if(probe.progress<(live?265:50)||options.some(v=>roads.distance([v.lng,v.lat],[probe.lng,probe.lat])<75))continue;
                options.push({...probe,urban:true});
                if(options.length>=3)return options;
            }
        }
        return options;
    }
    // Spend an existing via slot on a longer, inward-cutting street.
    // Do not pin the rejoin: it may be kilometres downstream, through
    // several streets. Require the actual legal exit and a downstream anchor.
    function shortcuts(raw) {
        const index=indexRoute(raw);
        if(!index||index.total<1300||raw.offline||raw.traffic?.blocked)return [];
        const {total}=index,options=[];
        for(let start=100;start<total-1000;start+=Math.max(240,total/100)){
            const a=pointAlong(index,start);
            for(const span of [1400,2400,3600]){
                const end=Math.min(total-30,start+span);
                if(end-start<1000)continue;
                const b=pointAlong(index,end);
                const gain=end-start-roads.distance(a,b);
                if(gain<Math.max(140,.14*(end-start)))continue;
                options.push({start,end,gain});
            }
        }
        const result=[];
        for(const {start,end,gain} of options.sort((a,b)=>b.gain-a.gain).slice(0,10)){
            const target=pointAlong(index,end);
            for(const v of junctions(raw,{start:start/total,end:end/total})){
                const length=end-v.progress;
                if(v.progress<65||length<650)continue;
                const error=angle(v.direction,roads.bearing(v.junction,target));
                if(error>62)continue;
                const anchors=[];
                for(let d=end;d<Math.min(total-20,end+1800);d+=120)anchors.push(pointAlong(index,d));
                if(!anchors.length)continue;
                const point=[v.lng,v.lat];
                // A closer probe is less likely to jump from a curving side
                // street to a driveway. The response still has to pass all checks.
                const [lng,lat]=v.junction.map((x,i)=>x+(point[i]-x)*.62);
                result.push({...v,lng,lat,urban:true,shortcut:true,rejoin:null,anchors,
                    interior:[.18,.36,.54].map(t=>pointAlong(index,v.progress+t*length)),
                    merit:gain-5*error-.16*Math.abs(start-v.progress)});
            }
        }
        return result.sort((a,b)=>b.merit-a.merit).filter((v,i,list)=>i===list.findIndex(w=>w.progress===v.progress)).slice(0,2);
    }
    function nearPath(point, path, tolerance) {
        for (let i = 1; i < path.length; i++) {
            if (roads.projection(point, path[i - 1], path[i]).distance <= tolerance) return i;
        }
        return -1;
    }

    function followsJunction(route, probe, waypoints) {
        if(probe.urban&&route.legs?.some(leg=>leg.steps?.some(step=>
            ['private','no','customers','destination'].includes(step.access||step.tags?.access)||
            ['parking_aisle','driveway'].includes(step.service||step.tags?.service)||
            step.intersections?.some(i=>i.classes?.includes('restricted')))))return false;
        const snap = waypoints?.[1];
        if (!Number.isFinite(snap?.distance) || snap.distance > 25 || route.legs?.length !== (probe.rejoin ? 3 : 2) ||
            !Array.isArray(snap.location) || snap.location.length !== 2 || !snap.location.every(Number.isFinite) ||
            roads.distance(snap.location, [probe.lng,probe.lat]) > 25) return false;
        // Use the real routed legs on each side of the via, so a nearby
        // parallel street or an out-and-back driveway cannot supply a shortcut.
        const path = leg => (leg.steps || []).flatMap(step => step.geometry?.coordinates || []);
        const approach = path(route.legs[0]), link = path(route.legs[1]);
        const exit = probe.rejoin ? path(route.legs[2]) : [];
        if (approach.length < 2 || link.length < 2 || approach.length + link.length + exit.length > 16000) return false;
        if (probe.rejoin) {
            const second = waypoints?.[2];
            if (!Number.isFinite(second?.distance) || second.distance > 25 || !Array.isArray(second.location) ||
                second.location.length !== 2 || !second.location.every(Number.isFinite) ||
                roads.distance(second.location,probe.rejoin.point) > 25 || !link.length || !exit.length ||
                roads.distance(link.at(-1),second.location)>12 || roads.distance(exit[0],second.location)>12 ||
                nearPath(probe.rejoin.junction,exit,18)<0 || nearPath(probe.rejoin.junction,link,18)>=0) return false;
            const incoming = link.slice().reverse().find(p=>roads.distance(second.location,p)>=20);
            const outgoing = exit.find(p=>roads.distance(second.location,p)>=20);
            if (!incoming || !outgoing || angle(roads.bearing(incoming,second.location),roads.bearing(second.location,outgoing))>130) return false;
        }
        const onward = link.concat(exit);
        if (roads.distance(approach.at(-1),snap.location)>12 || roads.distance(onward[0],snap.location)>12) return false;
        if (probe.joinJunction && nearPath(probe.joinJunction, onward, 18) < 0) return false;
        const turn = nearPath(probe.junction, approach, 16);
        if (turn < 0 || nearPath(probe.junction, onward, 20) >= 0) return false;
        const departed = approach.slice(turn).find(p => roads.distance(probe.junction,p) >= 22);
        if (!departed || angle(roads.bearing(probe.junction,departed),probe.direction)>35) return false;
        if (route.legs.some(leg => leg.steps?.some(s => s.maneuver?.modifier === 'uturn'))) return false;
        const before = approach.slice().reverse().find(p=>roads.distance(snap.location,p)>=20);
        const after = onward.find(p=>roads.distance(snap.location,p)>=20);
        if (!before || !after || angle(roads.bearing(before,snap.location),roads.bearing(snap.location,after))>130) return false;
        const bypassed = probe.interior.filter(point =>
            nearPath(point, approach, 20) < 0 && nearPath(point, onward, 20) < 0);
        return bypassed.length >= 2 && probe.anchors.some(point => nearPath(point, onward, 18) >= 0);
    }

    function select(graph, raw, risk, options = {}) {
        const index = graph && indexRoute(raw);
        if (!index || !Number.isFinite(graph.pack?.savedAt) || graph.edges.length > 12000 ||
            Date.now() < graph.pack.savedAt || Date.now() - graph.pack.savedAt > 7 * 86400000) return [];
        const {coordinates, meters, total} = index;
        if (!total) return [];
        const adjacency = new Map(), downstream = new Map(), samples = [];
        for (const edge of graph.edges) {
            if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
            adjacency.get(edge.from).push(edge);
        }
        const stride = Math.max(1, Math.ceil((coordinates.length - 1) / 96));
        const window = branchWindow(index, options.interval);
        for (let i = 0; i < coordinates.length - 1; i += stride) {
            const a = coordinates[i], b = coordinates[Math.min(coordinates.length - 1, i + stride)];
            const nearby = graph.nearby(a, roads.bearing(a,b), !!options.tollFree);
            if (!nearby.length || nearby[0].distance > 15) continue;
            const match = nearby.find(hit => hit.t < .99 && hit.distance <= nearby[0].distance + 1) || nearby[0];
            const edge = match.edge;
            const start = meters[i] - match.t * edge.length;
            const score = Number(risk(a, b, meters[i] / total));
            if (!Number.isFinite(score)) continue;
            const end = start + edge.length;
            samples.push({edge, score, end});
            // Do not guess the outgoing direction at a junction traversed twice.
            const earlier = downstream.get(edge.from);
            if (earlier && earlier.edge.id !== edge.id) downstream.set(edge.from, {ambiguous:true, edge});
            else if (!earlier) downstream.set(edge.from, {start, edge});
        }
        const seeds = window ? samples.filter(s => s.end >= window.start - 350 && s.end <= window.latest)
            .sort((a,b) => Math.abs(a.end-window.start) - Math.abs(b.end-window.start)) :
            samples.filter(s => s.score > .2).sort((a,b) => b.score-a.score);
        const result = [];
        let work = 0;
        for (const seed of seeds.slice(0, 8)) {
            for (const branch of adjacency.get(seed.edge.to) || []) {
                if (branch.way === seed.edge.way || branch.service || options.tollFree && branch.toll ||
                    !graph.permitted(seed.edge, branch)) continue;
                const queue = [{edge:branch, length:branch.length, via:branch.b}], seen = new Set();
                for (let i = 0; i < queue.length; i++) {
                    if (++work > 500) return result;
                    const {edge, length, via} = queue[i];
                    if (seen.has(edge.id) || length > 1500) continue;
                    seen.add(edge.id);
                    const joined = downstream.get(edge.to);
                    if (joined) {
                        if (!joined.ambiguous && joined.start > seed.end + 50 &&
                            (!window || joined.start >= window.end - 10) && graph.permitted(edge, joined.edge) &&
                            result.every(p => roads.distance([p.lng,p.lat],via) >= 80)) {
                            const hint = {lng:via[0], lat:via[1], connectedRoad:true, score:seed.score};
                            if (window) {
                                hint.junction = branch.a;
                                hint.direction = roads.bearing(branch.a, branch.b);
                                hint.joinJunction = joined.edge.a;
                                hint.anchors = [pointAlong(index, Math.min(total, joined.start + 35))];
                                const begin = Math.max(seed.end, window.start);
                                hint.interior = [.25,.5,.75].map(f => pointAlong(index, begin + f * (window.end - begin)));
                            }
                            result.push(hint);
                            if (result.length >= 4) return result;
                        }
                        continue;
                    }
                    for (const next of adjacency.get(edge.to) || []) {
                        if (!next.service && !(options.tollFree && next.toll) && graph.permitted(edge,next) &&
                            !seen.has(next.id) && queue.length < 500) {
                            queue.push({edge:next, length:length+next.length, via:length<80 ? next.b : via});
                        }
                    }
                }
            }
        }
        return result;
    }
    return {select,junctions,followsJunction,urban,shortcuts,wider,frontier};
});
