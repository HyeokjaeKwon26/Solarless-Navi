const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

test('relation overlay preserves backup and records the actual stale fallback', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-overlay-apply-'));
    const loose = path.join(root, 'loose'), overlay = path.join(root, 'audit'), backup = path.join(root, 'backup');
    fs.mkdirSync(loose); fs.mkdirSync(path.join(overlay, 'changed-tiles'), {recursive:true});
    const tile = {key:'1:2', terrain:Array.from({length:2601}, () => [1,2,3]), sceneCoverage:{buildingGround:true}, buildings:[{id:'relation/7/piece/0'}], tunnels:[]};
    fs.writeFileSync(path.join(loose, '1_2.json'), JSON.stringify(tile));
    fs.writeFileSync(path.join(loose, 'manifest.json'), JSON.stringify({terrainDeferred:false, tiles:[{key:'1:2',path:'1_2.json'}],
        sourceMetadata:{relationFallback:{osmExtractTimestamp:'2026-10-27T21:23:59Z'}}}));
    const changed = {...tile, buildings:[{id:'relation/8/piece/0'}]};
    fs.writeFileSync(path.join(overlay, 'changed-tiles', '1_2.json'), JSON.stringify(changed));
    fs.writeFileSync(path.join(overlay, 'overlay-audit.json'), JSON.stringify({changedExistingTiles:1,newTiles:0,
        previousRelationPiecesRetained:2,previousRelationsRetained:1,previousRelationsUpdated:1}));
    try {
        const prepare = path.resolve(__dirname, '../tools/prepare-loose-overlay-manifest.cjs');
        const preparedPath = path.join(root, 'mapping.json');
        const prepared = spawnSync(process.execPath, [prepare, path.join(loose,'manifest.json'), preparedPath], {encoding:'utf8'});
        assert.equal(prepared.status, 0, prepared.stderr);
        assert.equal(JSON.parse(fs.readFileSync(preparedPath)).tiles['1:2'].file, '1_2.json');
        const script = path.resolve(__dirname, '../tools/apply-relation-overlay-to-loose.mjs');
        const result = spawnSync(process.execPath, [script, loose, overlay, backup], {encoding:'utf8'});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(fs.readFileSync(path.join(backup,'1_2.json'))).buildings[0].id, 'relation/7/piece/0');
        assert.equal(JSON.parse(fs.readFileSync(path.join(loose,'1_2.json'))).buildings[0].id, 'relation/8/piece/0');
        const manifest = JSON.parse(fs.readFileSync(path.join(loose,'manifest.json')));
        assert.equal(manifest.sourceMetadata.relationFallback.pieces, 2);
        assert.equal(manifest.sourceMetadata.relationFallback.osmExtractTimestamp, '2026-10-27T21:23:59Z');
        const repeat = spawnSync(process.execPath, [script, loose, overlay, backup], {encoding:'utf8'});
        assert.notEqual(repeat.status, 0); assert.match(repeat.stderr, /Backup target already exists/);
    } finally {
        assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(root, {recursive:true, force:true});
    }
});
