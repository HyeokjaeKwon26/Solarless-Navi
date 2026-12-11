// Replay correct driving over recorded route geometry. The GPS traces are synthetic.
const assert = require('node:assert/strict');
const guidance = require('../js/navigation-guidance');
const junction = require('../js/junction-preview');
const state = require('../js/route-state');
const roads = require('../js/road-network');
const {routes} = require('../docs/data/us-route-candidates.json');

function routeFor(raw) {
    const maneuvers = [];
    let cumulativeDistance = 0;
    raw.legs.forEach((leg, index) => {
        for (const step of leg.steps) {
            const m = step.maneuver;
            if (m.type !== 'depart' && !(m.type === 'arrive' && index < raw.legs.length - 1)) {
                maneuvers.push({...m, cumulativeDistance, junction:step.intersections?.[0], name:step.name});
            }
            cumulativeDistance += step.distance;
        }
    });
    return {raw, maneuvers, distanceMeters:raw.distance, analyzed:{coordinates:raw.geometry.coordinates}};
}

function pointAt(model, progress) {
    const distance = Math.max(0, Math.min(model.total, progress));
    const i = Math.min(model.coordinates.length - 2, guidance.firstSegment(model.cumulative, distance));
    const a = model.coordinates[i], b = model.coordinates[i + 1];
    const fraction = (distance - model.cumulative[i]) / (model.cumulative[i + 1] - model.cumulative[i] || 1);
    return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
}

function rawOffset(model, point) {
    let min = Infinity;
    for (let i = 1; i < model.coordinates.length; i++) {
        min = Math.min(min, roads.projection(point, model.coordinates[i - 1], model.coordinates[i]).distance);
    }
    return min;
}

function drive(route, model, turn, reach, scenario, totals) {
    let previous = {}, pass = null, evidence = {};
    for (let t = -6; t <= Math.min(14, Math.ceil(reach / 10)); t++) {
        if (scenario.gap && (t === 1 || t === 2)) continue;
        const progress = turn.progressMeters + t * 10, point = pointAt(model, progress);
        const heading = roads.bearing(pointAt(model, progress - 2), pointAt(model, progress + 2));
        const angle = heading * Math.PI / 180, error = Math.sin(t * .8) * scenario.noise;
        const raw = [point[0] + error * Math.cos(angle) / (111195 * Math.cos(point[1] * Math.PI / 180)),
            point[1] - error * Math.sin(angle) / 111195];
        const fix = {lng:raw[0], lat:raw[1], accuracy:scenario.accuracy, speedKmh:36, heading, timestamp:100000 + t * 1000};
        const candidate = guidance.match(route, fix, previous.snap);
        const {result, pending, recovering} = guidance.confirmMatch(candidate, fix, previous);
        previous = {result, pending, recovering, snap:result.isSnapped ? result : previous.snap};
        const next = guidance.next(route, result);
        const choice = next?.distanceFromCar <= 65 ? junction.choice(model, next) : null;
        const distanceMeters = result.isSnapped ? result.distMeters : rawOffset(model, raw);
        const uncertain = ['motion-conflict','ambiguous','nearby-road-conflict','reacquiring'].includes(result.reason);
        pass = state.observeFork(pass, choice, {...fix, distanceMeters, matched:!!result.isSnapped, uncertain});
        evidence = state.evaluateOffRoute(evidence, {...fix, distanceMeters, uncertain, forkConfirmed:pass?.confirmed,
            oppositeDirection:result.reason === 'opposite-direction'});
        totals.fixes++;
        if (pass?.confirmed) totals.forkConfirmations++;
        if (evidence.shouldReroute) totals.reroutes++;
    }
}

const totals = {candidates:0, qualifiedManeuvers:0, passes:0, fixes:0, forkConfirmations:0, reroutes:0};
const scenarios = [{noise:0, accuracy:10}, {noise:5, accuracy:10}, {noise:9, accuracy:12, gap:true}];
for (const raw of Object.values(routes).flat()) {
    const route = routeFor(raw), model = guidance.model(route);
    totals.candidates++;
    for (const turn of model.maneuvers) {
        const choice = junction.choice(model, turn);
        if (!choice || choice.reach < 25 || turn.progressMeters < 65) continue;
        totals.qualifiedManeuvers++;
        for (const scenario of scenarios) {
            drive(route, model, turn, choice.reach, scenario, totals);
            totals.passes++;
        }
    }
}
console.table(totals);
assert.ok(totals.qualifiedManeuvers > 0);
assert.equal(totals.forkConfirmations, 0);
assert.equal(totals.reroutes, 0);
