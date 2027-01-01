/* Heading-up junction diagrams. Distances are measured along the selected route. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./road-network'), require('./navigation-guidance'));
    else root.JunctionPreview = factory(root.RoadGraph, root.NavigationGuidance);
})(typeof window !== 'undefined' ? window : globalThis, function (roads, guidance) {
    'use strict';
    const radians = Math.PI / 180;
    const delta = (a, b) => (a - b + 540) % 360 - 180;
    const coordinate = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
    function pointAt(model, metres) {
        const distance = Math.max(0, Math.min(model.total, metres));
        const i = Math.min(model.coordinates.length - 2, guidance.firstSegment(model.cumulative, distance));
        const a = model.coordinates[i], b = model.coordinates[i + 1];
        const t = (distance - model.cumulative[i]) / (model.cumulative[i + 1] - model.cumulative[i] || 1);
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    function routeSlice(model, start, end) {
        const points = [pointAt(model, start)];
        for (let i = guidance.firstSegment(model.cumulative, start) + 1; i < model.coordinates.length && model.cumulative[i] < end; i++) {
            if (model.cumulative[i] > start && model.cumulative[i] !== model.cumulative[i - 1]) points.push(model.coordinates[i]);
        }
        points.push(pointAt(model, end));
        return points;
    }
    function directions(model, turn, span) {
        const at = turn.progressMeters, center = pointAt(model, at);
        if (!coordinate(turn.location) || roads.distance(center, turn.location) > 5) return null;
        const before = pointAt(model, at - span), after = pointAt(model, at + span);
        if (roads.distance(before, center) < 4 || roads.distance(center, after) < 4) return null;
        const incoming = roads.bearing(before, center), outgoing = roads.bearing(center, after);
        return { center, incoming, outgoing, angle: delta(outgoing, incoming) };
    }
    function signedTurn(turn, direction) {
        if (!direction || Math.abs(direction.angle) < 25 || Math.abs(direction.angle) > 155) return false;
        if (/roundabout|rotary/.test(turn.type)) return false;
        return direction.angle < 0 ? /left/.test(turn.modifier) : /right/.test(turn.modifier);
    }
    // Only the maneuver's own OSRM intersection can describe this choice.
    function verifiedIntersection(j, d) {
        if (!d || !j || !coordinate(j.location) || roads.distance(j.location, d.center) > 5) return false;
        const {bearings, entry} = j;
        if (!Array.isArray(bearings) || bearings.length < 2 || bearings.length > 16 ||
            !bearings.every(b => Number.isInteger(b) && b >= 0 && b < 360) ||
            !Array.isArray(entry) || entry.length !== bearings.length || !entry.every(e => typeof e === 'boolean') ||
            ![j.in, j.out].every(i => Number.isInteger(i) && i >= 0 && i < bearings.length) || j.in === j.out ||
            !entry[j.out] || Math.abs(delta(bearings[j.in], (d.incoming + 180) % 360)) > 20 ||
            Math.abs(delta(bearings[j.out], d.outgoing)) > 20) return false;
        return true;
    }
    function providerArms(j, d) {
        if (!verifiedIntersection(j,d)) return [];
        return j.bearings.filter((_, i) => j.entry[i] && i !== j.in && i !== j.out);
    }
    function graphArms(graph, d, publicNamed=false) {
        if (!graph) return [];
        const near = graph.nearby(d.center).map(c => c.edge);
        const ids = new Set(near.flatMap(e => [[e.from, e.a], [e.to, e.b]])
            .filter(([, p]) => roads.distance(p, d.center) <= 3).map(([id]) => id));
        if (ids.size !== 1) return [];
        const [id] = ids;
        const arrivals = near.filter(e => e.to === id && Math.abs(delta(e.heading, d.incoming)) < 20);
        if (arrivals.length !== 1) return [];
        const allowed = graph.outgoing(id).filter(e => graph.permitted(arrivals[0], e));
        const chosen = allowed.filter(e => Math.abs(delta(e.heading, d.outgoing)) < 20);
        if (chosen.length !== 1) return [];
        const others=allowed.filter(e=>e!==chosen[0] && Math.abs(delta(e.heading,(d.incoming+180)%360))>=18);
        return publicNamed && others.some(e=>e.service||!e.name) ? [] : others.map(e=>e.heading);
    }
    const cues=new WeakMap();
    function cuesFor(model,turn,graph){
        if(!model||!turn)return {};
        let cache=cues.get(model);
        if(!cache||cache.graph!==graph){cache={graph,values:new Map()}; cues.set(model,cache);}
        if(cache.values.has(turn.sequence))return cache.values.get(turn.sequence);
        const cue={}, j=turn.approachJunction;
        const side=/left/.test(turn.modifier)?-1:/right/.test(turn.modifier)?1:0;
        if(graph && side && turn.type==='turn' && turn.name && coordinate(j?.location)){
            const start=guidance.firstSegment(model.cumulative,turn.progressMeters-100);
            for(let i=start;i<model.coordinates.length&&model.cumulative[i]<turn.progressMeters-15;i++){
                if(roads.distance(model.coordinates[i],j.location)>3)continue;
                const progress=model.cumulative[i],gap=turn.progressMeters-progress;
                const d=directions(model,{location:j.location,progressMeters:progress},Math.min(12,gap/3));
                const target=directions(model,turn,Math.min(12,gap/3));
                if(!d||!signedTurn(turn,target)||!verifiedIntersection(turn.junction,target)||Math.abs(d.angle)>15)break;
                const sameSide=a=>side*delta(a,d.incoming)>25 && side*delta(a,d.incoming)<135;
                const arms=providerArms(j,d).filter(sameSide), mapped=graphArms(graph,d,true).filter(sameSide);
                if(arms.length===1&&mapped.length===1&&Math.abs(delta(arms[0],mapped[0]))<=12)
                    Object.assign(cue,{passGap:gap,passSide:side,passBearing:arms[0]});
                break;
            }
        }
        if(graph && turn.type==='fork'){
            const d=directions(model,turn,15);
            if(d&&Math.abs(d.angle)<=15){
                const exits=providerArms(turn.junction,d);
                const nearby=graph.nearby(d.center).map(row=>row.edge);
                const connected=nearby.filter(e=>roads.distance(e.a,d.center)<=3);
                const selected=connected.filter(e=>Math.abs(delta(e.heading,d.outgoing))<12);
                if(selected.length===1&&!selected[0].ramp && exits.length===1 && graphArms(graph,d).length===1 &&
                    connected.some(e=>e.from===selected[0].from&&e.ramp&&Math.abs(delta(e.heading,exits[0]))<10)){
                    cue.rampSide=delta(exits[0],d.incoming)>0?1:-1;
                }
            }
        }
        cache.values.set(turn.sequence,cue);return cue;
    }
    // Bearings describe legal exits at this node only. Reject reversals and unresolved duplicates.
    function choice(model,turn) {
        if(!model?.coordinates?.length || !turn?.junction || !Number.isFinite(turn.progressMeters))return null;
        const d=directions(model,turn,16);
        if(!d)return null;
        const j=turn.junction, arms=providerArms(j,d);
        const out=j.bearings?.[j.out], incoming=(j.bearings?.[j.in]+180)%360;
        const exits=arms.filter(a=>Math.abs(delta(a,out))>=6 && Math.abs(delta(a,(incoming+180)%360))>=18);
        if(!exits.length)return null;
        const next=model.maneuvers?.[turn.sequence+1];
        const reach=Math.min(145, (next?.progressMeters??model.total)-turn.progressMeters-8);
        return {location:j.location,incoming,out,arms:exits,reach};
    }
    // A schematic may spread a tight fork, but the straight road must remain
    // straight whichever arm is selected. Do not distort geographic geometry.
    function simpleFork(turn, first, chosen, other) {
        if (!turn.junction || !/^(fork|off ramp|on ramp)$/.test(turn.type)) return null;
        const incoming = (turn.junction.bearings[turn.junction.in] + 180) % 360;
        const a = delta(chosen, incoming), b = delta(other, incoming);
        if (Math.max(Math.abs(a),Math.abs(b)) > 45 || Math.abs(delta(first.incoming,incoming)) > 12) return null;
        const selectedSide = Math.sign(a-b);
        if ((/right/.test(turn.modifier) && selectedSide < 0) || (/left/.test(turn.modifier) && selectedSide > 0)) return null;
        const symmetric = a*b < 0 && Math.min(Math.abs(a),Math.abs(b)) >= 8 && Math.abs(a+b) <= 12;
        const mainline = Math.min(Math.abs(a),Math.abs(b)) <= 12 && Math.abs(Math.abs(a)-Math.abs(b)) >= 6;
        if (!symmetric && !mainline) return null;
        const takingRamp = Math.abs(a)>Math.abs(b);
        const active = symmetric ? selectedSide*28 : takingRamp ? selectedSide*34 : 0;
        const muted = symmetric ? -selectedSide*28 : takingRamp ? 0 : -selectedSide*34;
        if (active && Math.sign(first.angle)!==Math.sign(active)) return null;
        const split = [48,46];
        const tip = (angle, y) => [48+Math.round((46-y)*Math.tan(angle*radians)),y];
        return {kind:'branch',fork:true,points:[[48,69],split,tip(active,11)],
            branches:[[split,tip(muted,15)]],successor:[]};
    }
    function layout(model, turn, graph) {
        if (!model || model.coordinates.length < 2 || !Number.isFinite(model.total) || !Number.isFinite(turn?.progressMeters)) return null;
        const at = turn.progressMeters;
        if (at <= 0 || at >= model.total) return null;
        const following = turn.following, gap = following?.progressMeters - at;
        // Match the map's 8 m floor. Keep both bearing samples on the
        // connector, and require the same geometry and sign checks as before.
        const close = gap >= 8 && gap <= 180;
        const span = close ? Math.min(Math.max(gap / 3, 4.5), 18) : 18;
        const first = directions(model, turn, span);
        const chain = close && signedTurn(turn, first) && signedTurn(following, directions(model, following, span));
        const selectable = first && (signedTurn(turn, first) || /fork|ramp|merge/.test(turn.type) ||
            (turn.junction && /turn|continue/.test(turn.type)) || !turn.type);
        const arms = !selectable ? [] :
            turn.junction ? providerArms(turn.junction, first) : graphArms(graph, first);
        const chosen=turn.junction?.bearings?.[turn.junction.out]??first?.outgoing;
        const distinct = arms.filter((angle, i) => Math.abs(delta(angle, chosen)) >= 6 &&
            Math.abs(delta(angle, (first.incoming + 180) % 360)) >= 15 &&
            arms.slice(0, i).every(other => Math.abs(delta(angle, other)) >= 6));
        const pass=turn.ordinalReliable&&turn.distanceFromCar>turn.cue?.passGap+6&&turn.distanceFromCar<turn.cue?.passGap+45;
        if (!chain && !pass && distinct.length===1 && arms.length===1) {
            const fork=simpleFork(turn,first,chosen,distinct[0]);
            if (fork) return {...fork,locate:m=>{
                const t=Math.min(1, m/Math.min(72,at));
                return [48,46+23*t];
            },reach:Math.min(72,at)};
        }
        const short=chain&&gap<=25;
        // Keep the two stems visually separate even on a very short dogleg.
        const start = Math.max(0, at - (pass?Math.max(72,turn.cue.passGap+24):short?gap*2:72)), split = chain ? at + gap / 2 : Math.min(model.total, at + 48);
        const primary = routeSlice(model, start, split);
        const successor = chain ? routeSlice(model, split, Math.min(model.total, following.progressMeters + (short?gap*1.45:40))) : [];
        const origin = pointAt(model, at);
        const heading = (first?.incoming ?? roads.bearing(primary[0], origin)) * radians;
        const project = p => {
            const x = (p[0] - origin[0]) * Math.cos(origin[1] * radians) * 111195, y = (p[1] - origin[1]) * 111195;
            return [x * Math.cos(heading) - y * Math.sin(heading), -x * Math.sin(heading) - y * Math.cos(heading)];
        };
        // Keep adjacent exits on the same side in their original order.
        const spread={left:0,right:0};
        const branches = distinct.map(angle=>delta(angle,chosen)).sort((a,b)=>Math.abs(a)-Math.abs(b)).map(separation => {
            const side=separation<0?'left':'right';
            const magnitude=Math.max(26,Math.abs(separation),spread[side]+12);
            spread[side]=magnitude;
            const schematicAngle=first.outgoing+Math.sign(separation)*magnitude;
            const relative = schematicAngle * radians - heading;
            const length=short?gap:38;
            return [[0, 0], [length * Math.sin(relative), -length * Math.cos(relative)]];
        });
        if(pass){
            const [x,y]=project(pointAt(model,at-turn.cue.passGap)), relative=turn.cue.passBearing*radians-heading;
            branches.push([[x,y],[x+30*Math.sin(relative),y-30*Math.cos(relative)]]);
        }
        const path = primary.map(project), next = successor.map(project), all = [...path, ...next, ...branches.flat()];
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        for (const [x, y] of all) {
            left = Math.min(x, left); right = Math.max(x, right);
            top = Math.min(y, top); bottom = Math.max(y, bottom);
        }
        const scale = Math.min(74 / Math.max(1, right - left), 58 / Math.max(1, bottom - top));
        const fit = ([x, y]) => [+(48 + (x - (left + right) / 2) * scale).toFixed(2), +(40 + (y - (top + bottom) / 2) * scale).toFixed(2)];
        return {reach:at-start,locate:m=>fit(project(pointAt(model,Math.max(start,at-m)))),kind: chain ? 'chain' : branches.length ? 'branch' : null, points: path.map(fit), successor: next.map(fit), branches: branches.map(b => b.map(fit))};
    }
    function vehicle(layout,metres){
        if(!layout?.kind||!layout.locate||!Number.isFinite(metres)||metres<0)return null;
        const [x,y]=layout.locate(metres);
        return Number.isFinite(x+y)?{x,y,approaching:metres>layout.reach}:null;
    }
    return { vehicle, layout, choice, cuesFor, shape: (model, turn) => layout(model, turn)?.points || null };
});
