// Re-evaluate identical public road positions and solar times with each tile set.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Shade = require('../../js/shade-exposure.js');
const Sun = require('../../js/suncalc.js');
globalThis.fflate = require('fflate');
for (const name of ['nrel-spa', 'solar-physics']) {
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../../js', name + '.js'), 'utf8'));
}

function readAssets(folder) {
    const index = JSON.parse(fs.readFileSync(path.join(folder, 'shade.json'), 'utf8'));
    const tiles = {};
    for (const [key, [length, sha256]] of Object.entries(index.entries)) {
        const bytes = fs.readFileSync(path.join(folder, `shade-${key}.bin`));
        assert.equal(bytes.length, length);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), sha256);
        tiles[key] = bytes;
    }
    return {index, read: Shade.reader(tiles, index)};
}

function summarize(before, after, points, date, month) {
    const counts = {
        positions: points.length, bothValid: 0, treeBefore: 0, treeAfter: 0,
        roofBefore: 0, roofAfter: 0, gainedTreeRay: 0, lostTreeRay: 0,
        changedAny: 0, used2024: after.index.canopyUpdate?.tileProvenancePlane ? 0 : null,
    };
    for (const [lng, lat, heading] of points) {
        const sun = Sun.getPosition(date, lat, lng);
        const old = Shade.ray(before.read, before.index, lng, lat, heading, sun, 1.20, null, month);
        const next = Shade.ray(after.read, after.index, lng, lat, heading, sun, 1.20, null, month);
        assert.equal(Boolean(next), Boolean(old), 'Measured ray coverage changed');
        if (!old) continue;
        counts.bothValid++;
        counts.treeBefore += +(old.kind === 'tree');
        counts.treeAfter += +(next.kind === 'tree');
        counts.roofBefore += +(old.kind === 'roof');
        counts.roofAfter += +(next.kind === 'roof');
        counts.changedAny += +(old.kind !== next.kind);
        counts.gainedTreeRay += +(old.kind !== 'tree' && next.kind === 'tree');
        counts.lostTreeRay += +(old.kind === 'tree' && next.kind !== 'tree');
        if (counts.used2024 !== null) counts.used2024 += +next.updated;
    }
    assert.equal(counts.roofBefore, counts.roofAfter, 'Roof ray coverage changed');
    return counts;
}

function main() {
    const [baseline, updated, samples, output] = process.argv.slice(2);
    const before = readAssets(baseline);
    const after = readAssets(updated);
    const {points, sourceSha256} = JSON.parse(fs.readFileSync(samples, 'utf8'));
    const times = ['2026-06-21T08:00:00-04:00', '2026-06-21T12:00:00-04:00', '2026-06-21T18:00:00-04:00',
        '2026-12-21T08:00:00-05:00', '2026-12-21T12:00:00-05:00', '2026-12-21T15:00:00-05:00'];
    const results = times.map(when => ({
        when, ...summarize(before, after, points, new Date(when), Number(when.slice(5, 7))),
    }));
    const record = JSON.stringify({sourceSha256, results}, null, 2) + '\n';
    fs.writeFileSync(output, record);
    console.log(record);
}

if(require.main===module)main();
module.exports={readAssets,Shade,Sun};
