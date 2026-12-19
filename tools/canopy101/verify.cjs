// Independent decoding check, then replay public Cambridge centerlines with the
// same geometry in each arm. Never reads private drives or uploads samples.
'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const {readAssets, Shade, Sun} = require('../canopy99/replay.cjs');
const Canopy = require('../../js/canopy-light.js');
const out = 'dist-release/canopy101/';
const {grid} = require('../../dist-release/canopy101/report.json');
const cells = require('../../dist-release/canopy101/classes.json');
const {points, sourceSha256} = require('../../dist-release/shade99/ma/raw/cambridge-road-samples.json');
const {read, index} = readAssets('dist-release/shade99/verified-tiles');
const source = fs.readFileSync('js/canopy-light.js');
assert.deepEqual(source, fs.readFileSync('www/js/canopy-light.js'));
const counts = [0, 0, 0];
for (let y = grid.y0 - 1; y <= grid.y1 + 1; y++) {
    for (let x = grid.x0 - 1; x <= grid.x1 + 1; x++) {
        const expected = cells[y * grid.w + x] || 0;
        const actual = Canopy.speciesAt(grid.west + (x+.5)/grid.dx, grid.south + (y+.5)/grid.dy);
        assert.equal(actual, expected);
        if (actual) {
            const cell = read(0, x, y);
            assert.ok(cell?.tree && cell.newCanopy);
        }
        counts[actual]++;
    }
}
assert.equal(counts[1] + counts[2], grid.count);
const dates = ['2026-06-21T08:00:00-04:00', '2026-06-21T12:00:00-04:00', '2026-06-21T18:00:00-04:00',
    '2026-12-21T08:00:00-05:00', '2026-12-21T12:00:00-05:00', '2026-12-21T15:00:00-05:00'];
const replays = dates.map(when => {
    const date = new Date(when), month = date.getUTCMonth()+1;
    const r = {when, supported: 0, shade: 0, changed: 0, fromInventory: 0, more: 0, less: 0};
    const unknown = {weight:(...args)=>Canopy.weight(...args, 0)};
    for (const [lon, lat, heading] of points) {
        const sun = Sun.getPosition(date, lat, lon);
        const cast = canopy => {
            globalThis.CanopyLight = canopy;
            return Shade.ray(read, index, lon, lat, heading, sun, 1.2, null, month, 0, null, sun.altitude < 12);
        };
        const baseline = cast(null), current = cast(Canopy);
        assert.equal(baseline?.kind, current?.kind);
        if (!baseline) continue;
        r.supported++;
        if (baseline.kind !== 'tree') {
            assert.equal(baseline.blocked, current.blocked);
            continue;
        }
        r.shade++;
        assert.ok(current.blocked > 0 && current.blocked <= .65);
        if (current.blocked !== cast(unknown).blocked) r.fromInventory++;
        if (current.blocked === baseline.blocked) continue;
        r.changed++;
        if (current.blocked > baseline.blocked) r.more++;
        else r.less++;
    }
    return r;
});
assert.ok(replays.some(r => r.fromInventory > 0));
const report = {counts, rawBytes: source.length, deflateBytes: zlib.deflateRawSync(source).length,
    dataBytes: grid.count * 4, sourceSha256, roadPoints: points.length, replays};
fs.writeFileSync(out + 'verified.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
