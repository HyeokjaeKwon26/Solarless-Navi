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
    function providerArms(j, d) {
        if (!j || !coordinate(j.location) || roads.distance(j.location, d.center) > 5) return [];
        const {bearings, entry} = j;
        if (!Array.isArray(bearings) || bearings.length < 2 || bearings.length > 16 ||
            !bearings.every(b => Number.isInteger(b) && b >= 0 && b < 360) ||
            !Array.isArray(entry) || entry.length !== bearings.length || !entry.every(e => typeof e === 'boolean') ||
            ![j.in, j.out].every(i => Number.isInteger(i) && i >= 0 && i < bearings.length) || j.in === j.out ||
            !entry[j.out] || Math.abs(delta(bearings[j.in], (d.incoming + 180) % 360)) > 20 ||
            Math.abs(delta(bearings[j.out], d.outgoing)) > 20) return [];
        return bearings.filter((_, i) => entry[i] && i !== j.in && i !== j.out);
    }
    function graphArms(graph, d) {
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
        return allowed.filter(e => e !== chosen[0]).map(e => e.heading);
    }
    function layout(model, turn, graph) {
        if (!model || model.coordinates.length < 2 || !Number.isFinite(model.total) || !Number.isFinite(turn?.progressMeters)) return null;
        const at = turn.progressMeters;
        if (at <= 0 || at >= model.total) return null;
        const following = turn.following, gap = following?.progressMeters - at;
        const close = gap >= 16 && gap <= 180;
        const span = close ? Math.min(gap / 3, 18) : 18;
        const first = directions(model, turn, span);
        const chain = close && signedTurn(turn, first) && signedTurn(following, directions(model, following, span));
        const selectable = first && (signedTurn(turn, first) || /fork|ramp|merge/.test(turn.type) || !turn.type);
        const arms = !selectable ? [] :
            turn.junction ? providerArms(turn.junction, first) : graphArms(graph, first);
        const distinct = arms.filter((angle, i) => Math.abs(delta(angle, first.outgoing)) >= 15 &&
            Math.abs(delta(angle, (first.incoming + 180) % 360)) >= 15 &&
            arms.slice(0, i).every(other => Math.abs(delta(angle, other)) >= 12));
        const start = Math.max(0, at - 40), split = chain ? at + gap / 2 : Math.min(model.total, at + 48);
        const primary = routeSlice(model, start, split);
        const successor = chain ? routeSlice(model, split, Math.min(model.total, following.progressMeters + 40)) : [];
        const origin = pointAt(model, at);
        const heading = (first?.incoming ?? roads.bearing(primary[0], origin)) * radians;
        const project = p => {
            const x = (p[0] - origin[0]) * Math.cos(origin[1] * radians) * 111195, y = (p[1] - origin[1]) * 111195;
            return [x * Math.cos(heading) - y * Math.sin(heading), -x * Math.sin(heading) - y * Math.cos(heading)];
        };
        const branches = distinct.map(angle => {
            const relative = angle * radians - heading;
            return [[0, 0], [38 * Math.sin(relative), -38 * Math.cos(relative)]];
        });
        const path = primary.map(project), next = successor.map(project), all = [...path, ...next, ...branches.flat()];
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        for (const [x, y] of all) {
            left = Math.min(x, left); right = Math.max(x, right);
            top = Math.min(y, top); bottom = Math.max(y, bottom);
        }
        const scale = Math.min(74 / Math.max(1, right - left), 58 / Math.max(1, bottom - top));
        const fit = ([x, y]) => [+(48 + (x - (left + right) / 2) * scale).toFixed(2), +(40 + (y - (top + bottom) / 2) * scale).toFixed(2)];
        return {kind: chain ? 'chain' : branches.length ? 'branch' : null, points: path.map(fit), successor: next.map(fit), branches: branches.map(b => b.map(fit))};
    }
    return { layout, shape: (model, turn) => layout(model, turn)?.points || null };
});
