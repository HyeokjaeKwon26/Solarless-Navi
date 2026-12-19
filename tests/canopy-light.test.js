'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {seasonal, weight, speciesAt} = require('../js/canopy-light.js');
const cellCenter = id => [-71.19 + (id % 2056 + .5) / 13702.858672424436,
    42.22 + (Math.floor(id / 2056) + .5) / 18532.5];

test('seasonal canopy attenuation mirrors hemispheres and abstains from a universal tropical leaf calendar', () => {
    for (let m = 1; m <= 12; m++) {
        assert.equal(seasonal(42, m), seasonal(-42, (m + 5) % 12 + 1));
        assert.equal(seasonal(0, m), .24);
        assert.equal(seasonal(42, m, 2), seasonal(42, 1, 2));
    }
    assert.ok(seasonal(60, 5) < seasonal(42, 5));
    assert.ok(seasonal(42, 1, 1) < seasonal(42, 1));
    assert.ok(seasonal(42, 1) < seasonal(42, 1, 2));
    assert.equal(seasonal(42, NaN), .08);
});

test('gaps discount attenuation and overlapping layers have a bounded effect', () => {
    const w = (...v) => weight(42, 6, ...v);
    assert.ok(w(2, 2, 1) > w(2, 7, 2));
    assert.ok(w(5, 5, 1) > w(2, 2, 1));
    assert.ok(w(5, 8, 3) > w(5, 8, 2));
    assert.ok(w(40, 50, 10) <= .65);
    for (const input of [[1, 1, 1], [2, 2, 2], [4, 3, 1], [3, 4, 5], [Infinity, 4, 2], [2, NaN, 2]])
        assert.equal(w(...input), 0);
});

test('Cambridge merged inventory cells have distinct winter classes and unknowns remain unknown', () => {
    for (const [id, species] of [[5085626, 0], [5085627, 1], [5254206, 2]]) {
        const [lon, lat] = cellCenter(id);
        assert.equal(speciesAt(lon, lat), species);
        assert.equal(weight(lat, 12, 2, 2, 1, lon), seasonal(lat, 12, species));
        assert.equal(weight(lat, 12, 2, 2, 1, lon, 0), seasonal(lat, 12));
    }
    assert.equal(speciesAt(-71.1, 42.30), 0);
    assert.equal(speciesAt(null, NaN), 0);
});

test('worker uses the bundled lookup without base64 helpers or network access', () => {
    const ctx = {};
    vm.runInNewContext(fs.readFileSync('www/js/canopy-light.js', 'utf8'), ctx);
    assert.equal(ctx.CanopyLight.speciesAt(...cellCenter(5254206)), 2);
    assert.equal(ctx.CanopyLight.speciesAt(...cellCenter(5085627)), 1);
});
