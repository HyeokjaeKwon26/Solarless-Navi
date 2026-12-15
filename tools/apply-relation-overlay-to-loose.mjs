#!/usr/bin/env node
// Apply a locally verified relation overlay to a scratch loose-tile build.
// Original changed tiles are copied to a new backup directory before writing.
import fs from 'node:fs';
import path from 'node:path';

const [looseArg, overlayArg, backupArg] = process.argv.slice(2);
if (!looseArg || !overlayArg || !backupArg) throw new Error('Expected loose tile directory, relation audit directory and new backup directory');
const loose = path.resolve(looseArg), overlay = path.resolve(overlayArg), backup = path.resolve(backupArg);
if (fs.existsSync(backup)) throw new Error('Backup target already exists');
const manifestPath = path.join(loose, 'manifest.json'), statsPath = path.join(overlay, 'overlay-audit.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath));
const stats = JSON.parse(fs.readFileSync(statsPath));
if (manifest.terrainDeferred !== false || !Array.isArray(manifest.tiles)) throw new Error('Expected complete loose scene');
if (!manifest.sourceMetadata?.relationFallback || !Number.isSafeInteger(stats.previousRelationPiecesRetained)) throw new Error('Missing relation fallback provenance');
const files = fs.readdirSync(path.join(overlay, 'changed-tiles')).filter(name => /^-?\d+_-?\d+\.json$/.test(name));
if (files.length !== stats.changedExistingTiles + stats.newTiles) throw new Error('Changed tile count mismatch');
const entries = new Map(manifest.tiles.map(entry => [entry.key, entry]));
if (entries.size !== manifest.tiles.length) throw new Error('Duplicate tile in manifest');
const updated = [];
for (const name of files) {
    const file = path.join(overlay, 'changed-tiles', name), bytes = fs.readFileSync(file), tile = JSON.parse(bytes);
    if (tile.key.replace(':', '_') + '.json' !== name || !Array.isArray(tile.terrain) || tile.terrain.length !== 2601 ||
        !tile.sceneCoverage?.buildingGround) throw new Error(`Invalid changed tile ${name}`);
    const old = entries.get(tile.key);
    if (old && old.path !== name) throw new Error(`Unexpected tile path ${name}`);
    // Keep only metadata in memory. Regional overlays can contain thousands
    // of large tiles; retaining each parsed tile and byte buffer exhausts RAM.
    updated.push({name, key: tile.key, bytes: bytes.length, buildings: tile.buildings.length,
        tunnels: tile.tunnels.length, terrain: tile.terrain.length, old});
}
if (updated.filter(row => !row.old).length !== stats.newTiles) throw new Error('New tile count mismatch');
fs.mkdirSync(backup, {recursive: true});
fs.copyFileSync(manifestPath, path.join(backup, 'manifest.json'), fs.constants.COPYFILE_EXCL);
for (const row of updated) if (row.old) fs.copyFileSync(path.join(loose, row.name), path.join(backup, row.name), fs.constants.COPYFILE_EXCL);
for (const row of updated) {
    fs.copyFileSync(path.join(overlay, 'changed-tiles', row.name), path.join(loose, row.name));
    entries.set(row.key, {...row.old, key: row.key, path: row.name, bytes: row.bytes,
        buildings: row.buildings, tunnels: row.tunnels, terrain: row.terrain});
}
manifest.tiles = [...entries.values()];
manifest.sourceMetadata.relationFallback = {...manifest.sourceMetadata.relationFallback,
    relations: stats.previousRelationsRetained, pieces: stats.previousRelationPiecesRetained,
    updatedRelations: stats.previousRelationsUpdated,
    note: 'Prior relation geometry retained only where latest relation assembly or overlay was not applied; original OSM timestamp is retained per feature.'};
manifest.sourceMetadata.multipolygon = {method: 'latest OSM relation assembly with explicitly dated prior geometry fallback', overlay: stats};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({changedTiles: updated.length, newTiles: stats.newTiles,
    priorRelationsUpdated: stats.previousRelationsUpdated, priorRelationsRetained: stats.previousRelationsRetained,
    priorPiecesRetained: stats.previousRelationPiecesRetained, backup}, null, 2));
