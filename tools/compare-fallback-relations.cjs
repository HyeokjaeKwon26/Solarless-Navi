#!/usr/bin/env node
// Classify every prior relation against the extracted and assembled OSM data.
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const [auditArg, dbArg, outputArg] = process.argv.slice(2);
if (!auditArg || !dbArg || !outputArg) throw new Error('Expected audit directory, original index and new output');
const audit = path.resolve(auditArg), output = path.resolve(outputArg);
if (fs.existsSync(output)) throw new Error('Output already exists');
const lines = name => fs.readFileSync(path.join(audit, name), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const db = new DatabaseSync(path.resolve(dbArg), {readOnly: true});
const expected = process.env.SCENE_RELATION_FALLBACK_BASE_HASH;
if (!expected || db.prepare('SELECT value FROM meta WHERE key=?').get('releaseHash')?.value !== expected ||
    db.prepare('SELECT value FROM meta WHERE key=?').get('relationFallbackMode')?.value !== 'true' ||
    !db.prepare('SELECT value FROM meta WHERE key=?').get('indexComplete')) throw new Error('Original relation index is missing or mismatched');
const original = db.prepare('SELECT relation_id AS id,count(*) AS pieces FROM relation_pieces GROUP BY relation_id').all();
db.close();
const prepared = new Set(lines('scene-relations.jsonl').map(row => row.id));
const rejected = new Map(lines('assembly-rejected.jsonl').map(row => [row.id, row.reason]));
const multipolygons = new Set(lines('all-relations.jsonl').map(row => row.id));
const candidates = new Set(lines('building-relations.jsonl').map(row => row.id));
const counts = {}, rows = [];
for (const {id, pieces} of original) {
    const status = prepared.has(id) ? 'prepared_for_overlay' : rejected.has(id) ? `assembly_rejected:${rejected.get(id)}` :
        candidates.has(id) ? 'other_unprepared_candidate' : multipolygons.has(id) ? 'no_longer_building_candidate' : 'not_found_as_multipolygon';
    counts[status] = (counts[status] || 0) + 1;
    rows.push({id, pieces, status});
}
fs.writeFileSync(output, JSON.stringify({counts, rows}, null, 2), {flag:'wx'});
console.log(JSON.stringify(counts, null, 2));
