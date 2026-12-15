#!/usr/bin/env node
// Verify the actual loose scene against both the latest assembled geometry and
// every prior relation piece explicitly retained as a dated fallback.
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {footprintHash} = require('./merge-scene-refresh.cjs');
const [looseArg, auditArg, dbArg, outputArg] = process.argv.slice(2);
if (!looseArg || !auditArg || !dbArg || !outputArg) throw new Error('Expected loose scene, audit directory, prior index and new output');
const loose = path.resolve(looseArg), audit = path.resolve(auditArg), output = path.resolve(outputArg);
if (fs.existsSync(output)) throw new Error('Output already exists');
const manifest = JSON.parse(fs.readFileSync(path.join(loose, 'manifest.json')));
const source = JSON.parse(fs.readFileSync(path.join(audit, 'source-manifest.json')));
const overlay = JSON.parse(fs.readFileSync(path.join(audit, 'overlay-audit.json')));
const suppressed = JSON.parse(fs.readFileSync(path.join(audit, 'fallback-suppressed-outers.json')));
if (!manifest.sourceMetadata?.relationFallback || source.osmPbfSha256 !== manifest.osmPbfSha256 || !Array.isArray(manifest.tiles)) throw new Error('Scene provenance mismatch');
const readLines = file => fs.readFileSync(path.join(audit, file), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const blocked = new Set(readLines('overlay-blocked.jsonl').map(row => row.id));
const rows = readLines('scene-relations.jsonl').filter(row => !blocked.has(row.id));
if (rows.length !== overlay.appliedRelations) throw new Error('Applied relation count mismatch');
const applied = new Set(rows.map(row => row.id)), latest = new Map(), retained = new Map();
for (const row of rows) for (const piece of row.pieces) {
    if (latest.has(piece.id)) throw new Error(`Duplicate latest relation piece ${piece.id}`);
    latest.set(piece.id, {key:piece.key, hash:footprintHash(piece.polygon)});
}
const db = new DatabaseSync(path.resolve(dbArg), {readOnly:true});
if (!process.env.SCENE_RELATION_FALLBACK_BASE_HASH || db.prepare('SELECT value FROM meta WHERE key=?').get('releaseHash')?.value !== process.env.SCENE_RELATION_FALLBACK_BASE_HASH) throw new Error('Prior relation index mismatch');
for (const part of db.prepare('SELECT id,relation_id,tile_key,payload FROM relation_pieces').iterate()) if (!applied.has(part.relation_id)) {
    retained.set(part.id, {key:part.tile_key, hash:footprintHash(JSON.parse(part.payload).polygon)});
}
db.close();
if (retained.size !== overlay.previousRelationPiecesRetained || latest.size !== overlay.pieces) throw new Error('Expected piece count mismatch');
const suppressedIds = new Set(suppressed.suppressed.map(row => `way/${row.way}`));
if (suppressedIds.size !== suppressed.removed || manifest.sourceMetadata.relationFallback.suppressedDuplicateOuterWays !== suppressed.removed) throw new Error('Duplicate suppression metadata mismatch');
const tileKeys = new Set();
let latestSeen=0, retainedSeen=0, tiles=0;
for (const entry of manifest.tiles) {
    if (tileKeys.has(entry.key)) throw new Error(`Duplicate tile ${entry.key}`);
    tileKeys.add(entry.key);
    const tile = JSON.parse(fs.readFileSync(path.join(loose, entry.path)));
    if (tile.key !== entry.key || !Array.isArray(tile.terrain) || tile.terrain.length !== 2601 || !tile.sceneCoverage?.buildingGround) throw new Error(`Invalid scene tile ${entry.key}`);
    for (const building of tile.buildings) {
        if (building.ground == null || !Number.isFinite(Number(building.ground))) throw new Error(`Missing ground for ${building.id}`);
        if (suppressedIds.has(building.id)) throw new Error(`Suppressed duplicate is still present: ${building.id}`);
        if (!String(building.id).startsWith('relation/')) continue;
        const fallback = building.relationFallbackExtractTimestamp != null;
        const expected = (fallback ? retained : latest).get(building.id);
        if (!expected || expected.key !== tile.key || expected.hash !== footprintHash(building.polygon)) throw new Error(`Unexpected or changed relation piece ${building.id}`);
        if (fallback && building.relationFallbackExtractTimestamp !== manifest.sourceMetadata.relationFallback.osmExtractTimestamp) throw new Error(`Incorrect fallback date ${building.id}`);
        (fallback ? retained : latest).delete(building.id);
        if (fallback) retainedSeen++; else latestSeen++;
    }
    if (++tiles % 1000 === 0) console.log(`validated ${tiles}/${manifest.tiles.length} tiles`);
}
if (latest.size || retained.size) throw new Error(`Missing relation pieces: latest ${latest.size}, retained ${retained.size}`);
const result = {tiles, latestPieces:latestSeen, retainedPieces:retainedSeen, retainedRelations:overlay.previousRelationsRetained,
    suppressedDuplicateOuters:suppressedIds.size, osmPbfSha256:manifest.osmPbfSha256, checkedAt:new Date().toISOString()};
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', {flag:'wx'});
console.log(JSON.stringify(result, null, 2));
