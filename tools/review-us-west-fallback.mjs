#!/usr/bin/env node
// Rebuild individually reviewed fallback relations against a pinned release.
// Never remove independent way features; fail closed on unexpected inputs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { parseHeightModel, normalizeMinHeightEnvelope } from './build-scene-tiles.mjs';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { unzipSync } = require('fflate');
const { SceneElevationStore } = require('./scene-elevation.cjs');
const { footprintHash } = require('./merge-scene-refresh.cjs');
const root = path.resolve(process.argv[2] || 'dist-release/scene-west-individual-review-20261215-v2');
const workspace = path.resolve('dist-release/scene-refresh-20261214-west');
const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'release-latest/manifest.json')));
if (manifest.manifestHash !== '8f16a4367459af558f35e922d484e35ebea323aeb1a3aaf4e64a145313047ac8') throw Error('Unexpected baseline manifest');
const assessment = JSON.parse(fs.readFileSync(path.join(root, 'geometry-assessment.json'))).rows;
const src = JSON.parse(fs.readFileSync(path.join(root, 'source-relations.json')));
if (src.sourcePbfSha256 !== manifest.sourceMetadata.osm.pbfSha256) throw Error('Wrong source extract');
const records = JSON.parse(fs.readFileSync('docs/data/us-west-scene-work-2026-12-15.json'));
const prior = new Set(records.unpreparedPriorRelations.map(x => x.id));
const lines = fs.readFileSync(path.join(root, 'scene-relations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
if (assessment.length !== 168 || prior.size !== 168 || lines.length !== 128) throw Error('Unexpected review coverage');
const db = new DatabaseSync(path.join(workspace, 'baseline-relations-aware.sqlite'), {readOnly: true});
if (db.prepare('SELECT value FROM meta WHERE key=?').get('relationFallbackMode')?.value !== 'true' || !db.prepare('SELECT value FROM meta WHERE key=?').get('indexComplete')) throw Error('Invalid fallback index');
const lookup = db.prepare('SELECT id,tile_key,payload FROM relation_pieces WHERE relation_id=? ORDER BY id');
const hashes = b => crypto.createHash('sha256').update(b).digest('hex');
const packCache = new Map(), tiles = new Map();
function tileFor(key) {
    if (tiles.has(key)) return tiles.get(key);
    const entry = manifest.tiles[key];
    if (!entry) throw Error(`New tile requires separate terrain validation: ${key}`);
    const meta = manifest.packs[entry.pack];
    if (!packCache.has(entry.pack)) {
        const bytes = fs.readFileSync(path.join(workspace, 'release-latest', meta.path));
        if (bytes.length !== meta.bytes || hashes(bytes) !== meta.sha256) throw Error(`Baseline pack checksum mismatch ${meta.path}`);
        packCache.set(entry.pack, unzipSync(bytes));
    }
    const original = packCache.get(entry.pack)[entry.file];
    const loose = fs.readFileSync(path.join(workspace, 'build-latest/generated', entry.file));
    if (!original || !Buffer.from(original).equals(loose)) throw Error(`Loose tile differs from release ${key}`);
    const tile = JSON.parse(loose);
    if (tile.key !== key || tile.terrain.length !== 2601 || !tile.sceneCoverage?.buildingGround) throw Error(`Incomplete baseline tile ${key}`);
    tiles.set(key, tile);
    return tile;
}
const evidence = new Map(assessment.map(x => [x.id, x]));
const normalization = new Map(JSON.parse(fs.readFileSync(path.join(root, 'member-normalization.json'))).map(x => [x.id, x]));
// Libosmium can return a valid area while leaving unclosed member segments out.
// Keep the old relation whenever the independent boundary audit detects this.
const incompleteBoundaries = new Map(JSON.parse(fs.readFileSync(path.join(root, 'unrepresented-boundaries.json'))).map(x => [x.id, x.missing]));
if (incompleteBoundaries.size !== 10) throw Error('Unexpected boundary audit');
const removed = new Map(), added = new Map(), result = new Map();
const elevation = new SceneElevationStore(path.join(workspace, 'hgt'));
function removeOld(id) {
    const rows = lookup.all(id);
    if (!rows.length) throw Error(`Missing original relation ${id}`);
    for (const row of rows) {
        const t = tileFor(row.tile_key), current = t.buildings.filter(b => b.id === row.id);
        if (current.length !== 1 || current[0].relationFallbackExtractTimestamp !== manifest.sourceMetadata.relationFallback.osmExtractTimestamp || footprintHash(current[0].polygon) !== footprintHash(JSON.parse(row.payload).polygon)) throw Error(`Fallback mismatch ${row.id}`);
        if (!removed.has(row.tile_key)) removed.set(row.tile_key, new Set());
        removed.get(row.tile_key).add(row.id);
    }
    return rows.map(x => JSON.parse(x.payload));
}
const heightKeys = ['height', 'building:levels', 'min_height', 'building:min_level'];
let inheritedCount = 0;
for (const row of lines) {
    if (!prior.has(row.id)) throw Error(`Unexpected relation ${row.id}`);
    const check = evidence.get(row.id);
    if (!check?.assembled || !Number.isFinite(check.relativeAreaDifference) || row.removeWays.length) throw Error(`Unverified relation ${row.id}`);
    if (incompleteBoundaries.has(row.id)) {
        if (!check.geometrySame) continue;
        // Keep the known geometry and its fallback timestamp, but the same OSM
        // relation can still supply newer tags and height without guessing rings.
        const existing = lookup.all(row.id).map(part => ({key:part.tile_key, building:tileFor(part.tile_key).buildings.find(b => b.id === part.id)}));
        const old = removeOld(row.id), model = parseHeightModel(row.tags), low = normalizeMinHeightEnvelope(model.minHeight, model);
        for (const {key,building} of existing) {
            if (!building) throw Error(`Missing retained part ${row.id}`);
            const fresh = {...building, height:model.nominal, heightLower:model.lower, heightUpper:model.upper,
                heightSource:model.source, heightEstimated:model.estimated, heightUncertainty:model.uncertainty,
                minHeight:low.nominal,minHeightLower:low.lower,minHeightUpper:low.upper,minHeightSource:low.source,
                osmRelationTags:row.tags, ...(check.suppressedOuter ? {osmSuppressedOuterWay:{id:check.suppressedOuter.way,tags:check.outerTags},osmHeightDecision:'relation-tags'} : {})};
            if (low.adjusted) fresh.minHeightAdjusted = true; else delete fresh.minHeightAdjusted;
            if (!added.has(key)) added.set(key, []);
            added.get(key).push(fresh);
        }
        result.set(row.id,{id:row.id,action:'updated-tags-prior-geometry-retained',oldPieces:old.length,relationTags:row.tags,
            suppressedOuter:check.suppressedOuter,outerTags:check.outerTags,relativeAreaDifference:check.relativeAreaDifference,
            unrepresentedBoundaries:incompleteBoundaries.get(row.id),normalization:normalization.get(row.id) || null});
        continue;
    }
    const old = removeOld(row.id), source = src.relations[String(row.id)];
    if (!source) throw Error(`Missing OSM relation ${row.id}`);
    let tags = {...row.tags}, heightDecision = 'relation-tags';
    if (check.suppressedOuter) {
        const outer = check.outerTags, rel = row.tags;
        const outerWays = source.members.filter(m => m.type === 'w' && (m.role === 'outer' || m.role === ''));
        const sameClass = rel.building && outer.building && (rel.building === outer.building || rel.building === 'yes' || outer.building === 'yes');
        if (!rel['building:part'] && outerWays.length === 1 && sameClass && !heightKeys.some(k => rel[k]) && (outer.height || outer['building:levels'])) {
            if (outer.height) tags.height = outer.height;
            if (outer['building:levels']) tags['building:levels'] = outer['building:levels'];
            heightDecision = `matching-outer-way/${check.suppressedOuter.way}`;
            inheritedCount++;
        }
    }
    const model = parseHeightModel(tags), low = normalizeMinHeightEnvelope(model.minHeight, model);
    const grounds = new Set(old.map(b => b.ground));
    for (const piece of row.pieces) {
        tileFor(piece.key);
        const ground = check.geometrySame && grounds.size === 1 && Number.isFinite([...grounds][0]) ? [...grounds][0] : elevation.sample(...piece.groundPoint);
        if (!Number.isFinite(ground)) throw Error(`Missing ground ${row.id}`);
        const building = { id:piece.id, polygon:piece.polygon, height:model.nominal, heightLower:model.lower, heightUpper:model.upper,
            heightSource:model.source, heightEstimated:model.estimated, heightUncertainty:model.uncertainty,
            minHeight:low.nominal, minHeightLower:low.lower, minHeightUpper:low.upper, minHeightSource:low.source,
            ...(low.adjusted ? {minHeightAdjusted:true} : {}), ground, groundVerticalErrorM:10,
            osmRelationTags:row.tags, ...(check.suppressedOuter ? {osmSuppressedOuterWay:{id:check.suppressedOuter.way,tags:check.outerTags},osmHeightDecision:heightDecision} : {}) };
        if (!added.has(piece.key)) added.set(piece.key, []);
        added.get(piece.key).push(building);
    }
    result.set(row.id, {id:row.id, action:'updated-from-latest-relation', oldPieces:old.length, latestPieces:row.pieces.length,
        geometrySame:check.geometrySame, relativeAreaDifference:check.relativeAreaDifference, relationTags:row.tags,
        suppressedOuter:check.suppressedOuter, outerTags:check.outerTags, heightDecision, normalization:normalization.get(row.id) || null});
}
if (inheritedCount !== 13) throw Error(`Unexpected matching outer height count ${inheritedCount}`);
// Explicit demolition tags are stronger than mere removal from the OSM database.
for (const id of [237203,6263421,6263437,7359120]) {
    const source = src.relations[String(id)];
    if (!source || !source.tags['demolished:building']) throw Error(`Missing demolition tag ${id}`);
    const old = removeOld(id);
    result.set(id,{id,action:'removed-explicitly-demolished-in-osm',oldPieces:old.length,relationTags:source.tags});
}
const replacements = JSON.parse(fs.readFileSync(path.join(root, 'replacement-check.json')));
for (const id of [21282724,21364065]) {
    const item = replacements.find(x => x.id === id);
    const matches = item?.matches.filter(x => x.symmetricDifference < 1e-8 && item.oldHeights.length === 1 && x.height === item.oldHeights[0][0] && x.minHeight === item.oldHeights[0][1] && x.ground === item.oldHeights[0][2]);
    if (!src.notInExtract.includes(id) || matches?.length !== 1) throw Error(`Unverified replacement ${id}`);
    if (!tileFor(matches[0].key).buildings.some(x => x.id === matches[0].id)) throw Error('Replacement missing');
    const old = removeOld(id);
    result.set(id,{id,action:'removed-deleted-relation-with-exact-current-way',oldPieces:old.length,replacement:matches[0]});
}
const legacy = JSON.parse(fs.readFileSync(path.join(root, 'legacy-replacement-assessment.json')));
if (legacy.length !== 11) throw Error('Unexpected legacy assessment');
for (const check of legacy) {
    const relation = src.relations[String(check.id)];
    if (!prior.has(check.id) || !relation || relation.members.some(m => m.type !== 'w' || !['outer',''].includes(m.role)) ||
        check.waysFound !== check.waysExpected || check.waysExpected !== relation.members.length || check.priorUncoveredAreaFraction > 1e-10 ||
        check.sourceDeltas.length !== check.waysExpected || check.sourceDeltas.some(x => x > 1e-10)) throw Error(`Unverified legacy replacement ${check.id}`);
    for (const [i,id] of check.wayIds.entries()) {
        const member = src.memberWays[id.slice(4)];
        if (!member || member.refs[0] !== member.refs.at(-1) || !(member.tags.building || member.tags['building:part']) ||
            !tileFor(check.wayKeys[i]).buildings.some(b => b.id === id)) throw Error(`Missing independent outer ${id}`);
    }
    const old = removeOld(check.id);
    result.set(check.id,{id:check.id,action:'replaced-legacy-relation-with-existing-distinct-ways',oldPieces:old.length,
        relationTags:relation.tags,replacement:check});
}
const output = path.join(root, 'changed-tiles');
fs.mkdirSync(output, {recursive:true});
if (fs.readdirSync(output).length) throw Error('Changed tile directory must be empty');
for (const [key,tile] of tiles) {
    const remove = removed.get(key) || new Set(), add = added.get(key) || [];
    if (!remove.size && !add.length) continue;
    const before = tile.buildings.length;
    tile.buildings = tile.buildings.filter(x => !remove.has(x.id));
    if (before - tile.buildings.length !== remove.size) throw Error(`Unexpected removals ${key}`);
    const ids = new Set(tile.buildings.map(x => x.id));
    for (const b of add) { if (ids.has(b.id)) throw Error(`Duplicate building ${b.id}`); ids.add(b.id); tile.buildings.push(b); }
    if (!tile.buildings.every(b => Number.isFinite(b.ground))) throw Error(`Ground failure ${key}`);
    fs.writeFileSync(path.join(output, manifest.tiles[key].file), JSON.stringify(tile));
}
for (const check of assessment) if (!result.has(check.id)) {
    const source = src.relations[String(check.id)];
    result.set(check.id,{id:check.id, action:'retained-prior-geometry', oldPieces:check.oldPieces,
        reason:incompleteBoundaries.has(check.id) ? 'assembled-boundary-does-not-cover-all-source-ways' : check.reviewAssemblyError || check.previousStatus,
        unrepresentedBoundaries:incompleteBoundaries.get(check.id) || null,
        relationTags:source?.tags || null, suppressedOuter:check.suppressedOuter, outerTags:check.outerTags});
}
const rows = [...result.values()].sort((a,b) => a.id-b.id);
const oldPieces = rows.filter(x => !['retained-prior-geometry','updated-tags-prior-geometry-retained'].includes(x.action)).reduce((n,x)=>n+x.oldPieces,0);
const report = {region:'us-west',baselineReleaseTag:manifest.releaseTag,sourceOsmExtractTimestamp:manifest.osmExtractTimestamp,
    sourcePbfSha256:src.sourcePbfSha256,generatedAt:new Date().toISOString(),reviewed:rows.length,updatedRelations:118,
    explicitDemolitions:4,exactReplacementWays:2,legacyRelationsReplacedByWays:11,retainedRelations:33,retainedPieces:379-oldPieces,latestTagsOnRetainedGeometry:7,
    suppressedOuterWays:79,outerHeightInherited:inheritedCount,changedExistingTiles:[...new Set([...removed.keys(),...added.keys()])].length,newTiles:0,
    note:'Outer ways are not deleted. Suppressed outer-way tags are retained as source metadata; incompatible whole-building and part heights are not merged.',rows};
fs.writeFileSync(path.join(root,'individual-review.json'), JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(root,'overlay-audit.json'), JSON.stringify({...report,rows:undefined},null,2)+'\n');
console.log(JSON.stringify({...report,rows:undefined},null,2));
