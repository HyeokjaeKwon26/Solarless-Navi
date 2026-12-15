#!/usr/bin/env node
// Check every changed tile against the released baseline, including unrelated
// features, terrain and the fate of every individually reviewed relation.
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.argv[2] || 'dist-release/scene-west-individual-review-20261215-v5');
const report = JSON.parse(fs.readFileSync(path.join(root,'individual-review.json')));
const baseDir = path.resolve('dist-release/scene-refresh-20261214-west/build-latest/generated');
const changeDir = path.join(root,'changed-tiles');
const touched = new Set(report.rows.filter(x=>x.action !== 'retained-prior-geometry').map(x=>x.id));
const oldCounts = new Map(), newCounts = new Map(), unexpected = [];
const idFor = b => { const m = /^relation\/(\d+)\/piece\//.exec(String(b.id)); return m ? Number(m[1]) : null; };
const count = (map,id) => map.set(id,(map.get(id)||0)+1);
const files=fs.readdirSync(changeDir).filter(x=>x.endsWith('.json'));
if (files.length !== report.changedExistingTiles || report.newTiles !== 0) throw Error('Unexpected tile count');
for (const file of files) {
    const before = JSON.parse(fs.readFileSync(path.join(baseDir,file))), after = JSON.parse(fs.readFileSync(path.join(changeDir,file)));
    const separate = tile => { const {buildings,...rest}=tile; return rest; };
    if (JSON.stringify(separate(before)) !== JSON.stringify(separate(after))) throw Error(`Unrelated tile data changed ${file}`);
    const keep = b => !touched.has(idFor(b));
    if (JSON.stringify(before.buildings.filter(keep)) !== JSON.stringify(after.buildings.filter(keep))) throw Error(`Unrelated building changed ${file}`);
    for (const b of before.buildings.filter(x=>!keep(x))) {if (!b.relationFallbackExtractTimestamp) throw Error(`Old provenance missing ${b.id}`);count(oldCounts,idFor(b));}
    for (const b of after.buildings.filter(x=>!keep(x))) {
        const id=idFor(b), row=report.rows.find(x=>x.id===id);count(newCounts,id);
        if ((row.action==='updated-tags-prior-geometry-retained') !== Boolean(b.relationFallbackExtractTimestamp)) throw Error(`Wrong timestamp ${b.id}`);
        if (!Number.isFinite(b.ground) || !Number.isFinite(b.height)) throw Error(`Incomplete building ${b.id}`);
    }
}
for (const row of report.rows.filter(x=>touched.has(x.id))) {
    if (oldCounts.get(row.id)!==row.oldPieces) unexpected.push([row.id,'old',oldCounts.get(row.id),row.oldPieces]);
    const expected=row.action==='updated-from-latest-relation'?row.latestPieces:row.action==='updated-tags-prior-geometry-retained'?row.oldPieces:0;
    if ((newCounts.get(row.id)||0)!==expected) unexpected.push([row.id,'new',newCounts.get(row.id)||0,expected]);
}
if (unexpected.length) throw Error(JSON.stringify(unexpected));
const result={tiles:files.length,reviewed:report.reviewed,changedRelations:touched.size,unrelatedBuildings:'identical',terrainAndOtherTileData:'identical',relationPieces:'verified',verifiedAt:new Date().toISOString()};
fs.writeFileSync(path.join(root,'changed-tile-validation.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));
