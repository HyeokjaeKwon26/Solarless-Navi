/* Offline regression for the 1.3.114 replay protocol. This measures serialization
 * fidelity and timing conservation, not the accuracy of a glare forecast. */
'use strict';
const assert = require('node:assert/strict');
const { replay } = require('./replay-glare-motion.cjs');
const { decode } = require('./analyze-validation.cjs');
const motion = require('../js/glare-motion');
const { archive } = require('../js/field-evidence');
const { queueClock } = require('../js/eta-progress');

function checkTurn(altitude, dni, road, delta, stats) {
    const tracker = motion.create();
    const rows = [], original = [];
    for (let i = 0; i < 22; i++) {
        const heading = (road + i * delta + 720) % 360;
        const sun = { azimuth: 0, altitude };
        const irradiance = { model: 'OPEN_METEO_FORECAST', dni, weather: { volatile: i === 5 } };
        const occlusion = i === 6 ? 1 : i === 12 ? null : 0;
        const s = {
            ...global.SolarPhysics.drivingGlare(road, sun, irradiance, occlusion),
            heading: road, occlusionRatio: occlusion, irradiance, sunAzimuth: 0, sunAltitude: altitude,
            shadeBoundary: false, shadeFresh: i !== 16
        };
        const fix = { at: (i + 1) * 1000, heading, speed: 25, accuracy: i === 3 ? 18 : 5,
            progress: i * 7, snap: 4, route: 0 };
        original.push(tracker.evaluate(s, fix));
        rows.push({
            ...fix, seq: i, sensor: {}, lat: 1, lng: 2, street: 'test', snapDistance: fix.snap,
            valid: true, motion: { input: motion.inputs(s, fix) },
            live: { heading: road, sunAzimuth: 0, sunAltitude: altitude, occlusion,
                risk: s.glareRisk, dni, weather: irradiance.model, volatile: irradiance.weather.volatile,
                shadeFresh: s.shadeFresh, boundary: false }
        });
    }
    // Use the real ZIP encoder and the same location-free decoder used for local validation.
    const trip = { started: 0, ended: 22001, routes: [{ coordinates: [[2, 1]] }] };
    const unpacked = decode(archive(trip, rows, false));
    const restored = replay(unpacked.rows);
    assert.equal(restored.length, original.length);
    original.forEach((v, i) => {
        assert.equal(restored[i]?.cue, v.cue);
        assert.equal(restored[i]?.warningRisk, v.warningRisk);
        stats.samples++;
        if (v.cue) stats.visual++;
        if (v.warningRisk > .45) stats.warning++;
    });
    stats.archives++;
}

function checkClock(i) {
    const steps = Array.from({length: 1 + i % 14}, (_, k) => ({
        duration: 25 + (i + k) % 46, distance: 50 + (k * 3 + i) % 422,
        waits: [{at: 37, seconds: 16}]
    }));
    const controls = Array.from({length: i % 29}, (_, k) =>
        ({at: k * 83 + 53, kind: 'signal', measured: (k + i) % 5 === 0}));
    const seconds = 50 + i % 1539;
    const out = queueClock(steps, controls, 0, seconds, i % 200);
    const diff = Math.abs(out.reduce((n, s) => n + s.duration, 0) - seconds);
    assert(diff < 1e-6);
    for (const s of out) {
        assert(s.duration >= 0);
        assert(s.waits.every(w => w.at >= 0 && w.at <= s.distance && w.seconds >= 0));
        assert(s.waits.reduce((n, w) => n + w.seconds, 0) <= s.duration + 1e-6);
    }
    return diff;
}

const stats = {archives: 0, samples: 0, visual: 0, warning: 0, clocks: 0, maxDriftSec: 0};
for (const alt of [3, 9, 15, 22]) {
    for (const dni of [0, 100, 250, 400, 800]) {
        for (const heading of [0, 18, 36, 48, 88, 120, 315, 332, 358]) {
            for (const yaw of [-10, -3, 0, 2, 8]) checkTurn(alt, dni, heading, yaw, stats);
        }
    }
}
assert(stats.visual > 0 && stats.warning > 0 && stats.visual + stats.warning < stats.samples);
for (let i = 1; i <= 10000; i++) {
    stats.maxDriftSec = Math.max(stats.maxDriftSec, checkClock(i));
    stats.clocks++;
}
console.log(JSON.stringify(stats));
