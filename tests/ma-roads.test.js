const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

globalThis.fflate = require('fflate');
const road = require('../js/road-terrain.js');
require('../js/ma-roads-index.js');
const { keyFor, entries, tag } = globalThis.MaRoadsIndex;

test('Massachusetts fine-road index resolves coastal, island and western cells', () => {
    assert.equal(tag, 'terrain-ma-roads-v2');
    const keys = Object.keys(entries);
    assert.ok(keys.length < 218 && keys.length > 100);
    for (const [key, [size, sha]] of Object.entries(entries)) {
        assert.match(key, /^m\d{3}$/);
        assert.ok(size > 0 && size <= 1800000);
        assert.match(sha, /^[a-f0-9]{64}$/);
    }
    for (const [lon, lat] of [
        [-73.2454, 42.4501], [-72.5898, 42.1015], [-71.8023, 42.2626],
        [-70.9342, 41.6362], [-70.6673, 41.9584], [-70.0995, 41.2835],
        [-70.6020, 41.4545], [-70.1864, 42.0584]
    ]) assert.ok(entries[keyFor(lon, lat)], 'Missing public cell '+lon+','+lat);
    for (const [lon, lat] of [[NaN, 42], [-72, Infinity], [-123, 42], [-73, 44],
        [-73, 30], [0, 0], [-71.30, 42.29]]) assert.equal(keyFor(lon, lat), null);
});

const directory = process.env.SOLARLESS_MA_ROADS;
test('every requested Massachusetts road file loads in the existing production reader',
     { skip: !directory && process.env.GITHUB_ACTIONS !== 'true' }, () => {
    assert.ok(directory, 'SOLARLESS_MA_ROADS must be set by GitHub Actions');
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
    assert.equal(manifest.tag, tag);
    assert.deepEqual(manifest.entries, entries);
    assert.equal(manifest.grid.coverage.length, Object.keys(entries).length);
    let count = 0;
    for (const [i, cells] of manifest.grid.coverage.entries()) {
        const key = 'm'+String(i).padStart(3, '0');
        for (const cell of cells) {
            const x = cell % 165, y = Math.floor(cell / 165);
            assert.equal(keyFor(-74+x/40, 43-y/40), key);
            assert.equal(keyFor(-74+(x+.5)/40, 43-(y+.5)/40), key);
        }
        const bytes = fs.readFileSync(path.join(directory, 'road-'+key+'.bin'));
        assert.equal(bytes.length, entries[key][0]);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entries[key][1]);
        const read = road.reader({ [key]: bytes });
        assert.equal(typeof read, 'function');
        const { points } = JSON.parse(zlib.inflateSync(bytes));
        count += points.length;
        assert.ok(points.some(([x, y, z, heading, flag, id]) => {
            if (flag) return false;
            const match = read([x/1e6, y/1e6], heading);
            return match?.source === 'road1' && match.id === id && Math.abs(match.z-z/10) < .01;
        }), 'No usable public road at '+key);
    }
    assert.equal(count, manifest.stats.points);
    console.log('%s reader verified %d files, %d points', tag, manifest.grid.coverage.length, count);
});
