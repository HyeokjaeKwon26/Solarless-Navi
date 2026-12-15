#!/usr/bin/env node
// On a scratch merged scene, remove only closed simple ways proven to match
// the exterior of a retained, older multipolygon and to be exclusive members
// of that relation. Preserve original tiles in a separate new directory.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { footprintHash } = require('./merge-scene-refresh.cjs');

async function main() {
    const [looseArg, auditArg, dbArg, backupArg] = process.argv.slice(2);
    if (!looseArg || !auditArg || !dbArg || !backupArg) throw new Error('Expected loose directory, audit directory, original index and new backup directory');
    const loose = path.resolve(looseArg), audit = path.resolve(auditArg), backup = path.resolve(backupArg);
    if (fs.existsSync(backup)) throw new Error('Backup directory already exists');
    const reportPath = path.join(audit, 'fallback-suppressed-outers.json');
    if (fs.existsSync(reportPath)) throw new Error('Suppression report already exists');
    const manifestPath = path.join(loose, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    const source = JSON.parse(fs.readFileSync(path.join(audit, 'source-manifest.json')));
    if (!manifest.sourceMetadata?.relationFallback || manifest.osmPbfSha256 !== source.osmPbfSha256 || !Array.isArray(manifest.tiles)) throw new Error('Mismatched merged scene provenance');
    const comparison = JSON.parse(fs.readFileSync(path.join(audit, 'baseline-relation-comparison.json')));
    const statuses = new Map(comparison.rows.map(r => [r.id, r.status]));
    const blocked = new Set(fs.readFileSync(path.join(audit, 'overlay-blocked.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).id));
    const evidence = JSON.parse(fs.readFileSync(path.join(audit, 'fallback-overlap-audit.json')));
    const matched = evidence.details.filter(r => r.closed === true && r.relativeExteriorDifference <= 1e-9 &&
        r.wayTags?.building && !r.wayTags?.['building:part'] && (statuses.get(r.relation)?.startsWith('assembly_rejected:') || blocked.has(r.relation)));
    const deduplicated = new Map();
    for (const row of matched) {
        const key = `${row.relation}:${row.way}`, previous = deduplicated.get(key);
        if (previous && (previous.wayTileKey !== row.wayTileKey || footprintHash(previous.wayPolygon) !== footprintHash(row.wayPolygon))) throw new Error(`Inconsistent repeated member ${key}`);
        deduplicated.set(key, row);
    }
    const candidates = [...deduplicated.values()];
    const uses = JSON.parse(fs.readFileSync(path.join(audit, 'way-relation-memberships.json')));
    if (uses.pbfSha256 !== source.osmPbfSha256) throw new Error('Way membership audit belongs to a different extract');
    // A type=building outline relation groups the same outline with its 3-D
    // parts; it does not add a second outline to this scene. Preserve all
    // shared ways with any other membership or additional multipolygon use.
    const unique = candidates.filter(r => {
        const memberships = uses.ways[r.way] || [];
        const own = memberships.filter(m => m.relation === r.relation && ['outer', ''].includes(m.role));
        return own.length >= 1 && memberships.every(m => (m.relation === r.relation && ['outer', ''].includes(m.role)) || (m.type === 'building' && m.role === 'outline'));
    });
    if (new Set(unique.map(r => r.way)).size !== unique.length) throw new Error('Duplicate suppressed way ID');
    const entries = new Map(manifest.tiles.map(e => [e.key, e]));
    const db = new DatabaseSync(path.resolve(dbArg), {readOnly: true});
    if (db.prepare('SELECT value FROM meta WHERE key=?').get('releaseHash')?.value !== manifest.sourceMetadata.relationFallback.sourceManifestHash &&
        db.prepare('SELECT value FROM meta WHERE key=?').get('releaseHash')?.value !== process.env.SCENE_RELATION_FALLBACK_BASE_HASH) throw new Error('Fallback database does not match original release');
    const pieces = db.prepare('SELECT id,tile_key,payload FROM relation_pieces WHERE relation_id=?');
    const changes = new Map();
    for (const row of unique) {
        const saved = pieces.all(row.relation);
        if (!saved.length) throw new Error(`Missing original relation ${row.relation}`);
        for (const part of saved) {
            const entry = entries.get(part.tile_key);
            if (!entry) throw new Error(`Missing fallback tile ${part.tile_key}`);
            const tile = JSON.parse(fs.readFileSync(path.join(loose, entry.path)));
            const feature = tile.buildings.find(b => b.id === part.id);
            if (!feature || feature.relationFallbackExtractTimestamp !== manifest.sourceMetadata.relationFallback.osmExtractTimestamp ||
                footprintHash(feature.polygon) !== footprintHash(JSON.parse(part.payload).polygon)) throw new Error(`Original relation geometry not retained: ${part.id}`);
        }
        const entry = entries.get(row.wayTileKey);
        if (!entry) throw new Error(`Missing way tile ${row.wayTileKey}`);
        if (!changes.has(row.wayTileKey)) changes.set(row.wayTileKey, []);
        changes.get(row.wayTileKey).push(row);
    }
    db.close();
    // Validate the entire plan before writing any file.
    const updated = [];
    for (const [key, rows] of changes) {
        const entry = entries.get(key), file = path.join(loose, entry.path);
        const tile = JSON.parse(fs.readFileSync(file));
        const remove = new Set();
        for (const row of rows) {
            const id = `way/${row.way}`, matches = tile.buildings.filter(b => b.id === id);
            if (matches.length !== 1 || footprintHash(matches[0].polygon) !== footprintHash(row.wayPolygon)) throw new Error(`Current outer way differs from audited geometry: ${id}`);
            remove.add(id);
        }
        tile.buildings = tile.buildings.filter(b => !remove.has(b.id));
        tile.sceneCoverage.buildingGround = tile.buildings.every(b => b.ground != null && Number.isFinite(Number(b.ground)));
        updated.push({entry, remove: [...remove]});
    }
    fs.mkdirSync(backup, {recursive: true});
    fs.copyFileSync(manifestPath, path.join(backup, 'manifest.json'), fs.constants.COPYFILE_EXCL);
    for (const {entry} of updated) fs.copyFileSync(path.join(loose, entry.path), path.join(backup, entry.path), fs.constants.COPYFILE_EXCL);
    for (const {entry, remove} of updated) {
        const tile = JSON.parse(fs.readFileSync(path.join(loose, entry.path)));
        const ids = new Set(remove);
        tile.buildings = tile.buildings.filter(b => !ids.has(b.id));
        tile.sceneCoverage.buildingGround = tile.buildings.every(b => b.ground != null && Number.isFinite(Number(b.ground)));
        const bytes = Buffer.from(JSON.stringify(tile));
        fs.writeFileSync(path.join(loose, entry.path), bytes);
        entry.bytes = bytes.length; entry.buildings = tile.buildings.length;
    }
    manifest.sourceMetadata.relationFallback.suppressedDuplicateOuterWays = unique.length;
    manifest.sourceMetadata.relationFallback.suppressionNote = 'Matching current simple outer ways were omitted to preserve old relation courtyards; their tags and heights are not applied.';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    const result = {candidates: candidates.length, removed: unique.length,
        sharedBuildingOutlines: unique.filter(r => uses.ways[r.way].length > 1).length,
        skippedSharedWays: candidates.length - unique.length,
        changedTiles: updated.length, suppressed: unique.map(({relation, way, wayTileKey}) => ({relation, way, wayTileKey}))};
    fs.writeFileSync(reportPath, JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
    console.log(JSON.stringify({...result, suppressed: undefined}, null, 2));
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
