// Replay stored OSRM candidate routes without a map, GPS, or network connection.
const assert = require('node:assert/strict');
const guidance = require('../js/navigation-guidance');
const preview = require('../js/junction-preview');
const {routes} = require('../docs/data/us-route-candidates.json');

const totals = {pairs: Object.keys(routes).length, candidates: 0, maneuvers: 0, branch: 0, chain: 0, suppressed: 0};
for (const raw of Object.values(routes).flat()) {
    totals.candidates++;
    let cumulativeDistance = 0;
    const maneuvers = [];
    raw.legs.forEach((leg, legIndex) => {
        for (const step of leg.steps) {
            const turn = step.maneuver;
            if (turn.type !== 'depart' && !(turn.type === 'arrive' && legIndex < raw.legs.length - 1)) {
                maneuvers.push({...turn, cumulativeDistance, junction: step.intersections?.[0]});
            }
            cumulativeDistance += step.distance;
        }
    });
    const model = guidance.model({raw, maneuvers, distanceMeters: raw.distance, analyzed: {coordinates:raw.geometry.coordinates}});
    model.maneuvers.forEach((turn, index) => {
        if (turn.type === 'arrive') return;
        const next = model.maneuvers[index + 1];
        const following = next && next.type !== 'arrive' ? {...next, distanceAfter:next.progressMeters - turn.progressMeters} : null;
        const diagram = preview.layout(model, {...turn, following});
        totals.maneuvers++;
        if (!diagram?.kind) {
            totals.suppressed++;
            return;
        }
        totals[diagram.kind]++;
        if (diagram.kind === 'chain') assert.deepEqual(diagram.points.at(-1), diagram.successor[0]);
        if (diagram.kind === 'branch') assert.ok(diagram.branches.length);
        for (const [x,y] of [...diagram.points, ...diagram.successor, ...diagram.branches.flat()]) {
            assert.ok(x >= 10 && x <= 86 && y >= 10 && y <= 70, 'Route or branch lies outside the diagram inset');
        }
    });
}
console.table(totals);
