// Run with node tools/compare-gps-recovery.cjs in a clone with the two release tags.
// Synthetic matcher/arrival policy comparison. This is not a field accuracy estimate.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');

function releaseModule(tag, name) {
    const file = tag + ':www/js/' + name + '.js';
    const source = execFileSync('git', ['show', file], { cwd: __dirname, encoding: 'utf8' });
    const module = { exports: {} };
    vm.runInNewContext(source, { module }, { filename: file, timeout: 2000 });
    return module.exports;
}

const gapMs = [4001, 4200, 5000, 7500, 9999, 10000, 11000, 15000, 15001, 30000];
const route = { analyzed: { coordinates: [[0, 0], [0.01, 0]] } };
const metersPerDegree = Math.PI * 6371000 / 180;
const startTime = 100000;

function run(tag) {
    const guidance = releaseModule(tag, 'navigation-guidance');
    const { canConfirmArrival } = releaseModule(tag, 'route-state');
    const result = [];
    for (const [index, gap] of gapMs.entries()) {
        const row = { tag, gap, cases: 0, single: 0, burstOnly: 0, confirmed: 0, continuous: 0 };
        // Start outside the 35 m arrival radius. Each candidate is inside the
        // radius, with progress inside the matcher's existing motion envelope.
        for (let from = 36; from <= 45; from++) {
            for (let remaining = 2; remaining <= 29; remaining += 3) {
                for (const accuracy of [3, 5, 10, 15, 25]) {
                    for (const speedKmh of [0, 10]) {
                        let previous = {};
                        const sample = (dt, meters) => {
                            const fix = { lng: 0.01 - meters / metersPerDegree, lat: 0,
                                timestamp: startTime + dt, speedKmh, heading: 90, accuracy };
                            const match = guidance.match(route, fix, previous.snap);
                            const next = guidance.confirmMatch(match, fix, previous);
                            Object.assign(previous, next);
                            if (!next.result.isSnapped) return false;
                            previous.snap = next.result;
                            return canConfirmArrival(meters, next.result.remainingMeters, accuracy, speedKmh);
                        };
                        assert.equal(sample(0, from), false);
                        assert.ok(previous.snap);
                        const before = { ...previous };
                        row.cases++;
                        // Separate one isolated reading from a real arrival
                        // confirmed one second later, and from a provider echo.
                        const first = sample(gap, remaining);
                        if (first) row.single++;
                        const afterFirst = { ...previous };
                        if (!first && sample(gap + 40, remaining)) row.burstOnly++;
                        previous = afterFirst;
                        if (sample(gap + 1000, remaining)) row.confirmed++;
                        // Control for an uninterrupted stream, sampled every 0.4–4 s.
                        previous = before;
                        if (sample(400 * (index + 1), remaining)) row.continuous++;
                    }
                }
            }
        }
        assert.equal(row.cases, 1000);
        result.push(row);
    }
    return result;
}

const baseline = run('app-v1.3.68');
const current = run('app-v1.3.69');
console.table([...baseline, ...current]);
for (const row of current) {
    assert.equal(row.single, 0);
    assert.equal(row.burstOnly, 0);
    assert.equal(row.confirmed, row.cases);
    assert.equal(row.continuous, row.cases);
}
