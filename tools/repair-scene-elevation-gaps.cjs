#!/usr/bin/env node
// Repair only identified missing ground/terrain in a scratch merged scene.
const fs = require('node:fs');
const path = require('node:path');
const {SceneElevationStore,terrainGridForKey} = require('./scene-elevation.cjs');
const [region, looseArg, hgtArg, backupArg] = process.argv.slice(2);
if (!region || !looseArg || !hgtArg || !backupArg) throw new Error('Expected region, loose scene, HGT directory and new backup directory');
const loose=path.resolve(looseArg), backup=path.resolve(backupArg);
if (fs.existsSync(backup)) throw new Error('Backup already exists');
if (fs.existsSync(path.join(loose,'elevation-repair.json'))) throw new Error('Repair report already exists');
const manifestPath=path.join(loose,'manifest.json'), comparisonPath=path.join(loose,'refresh-comparison.json');
const manifest=JSON.parse(fs.readFileSync(manifestPath)), comparison=JSON.parse(fs.readFileSync(comparisonPath));
const old=JSON.parse(fs.readFileSync(path.join('data','scene',region,'manifest.json')));
if (manifest.terrainDeferred !== false || comparison.region !== region || !manifest.sourceMetadata?.relationFallback ||
    comparison.oldTilesWithTerrainGaps !== 0 || !(comparison.missingGround || comparison.newTilesWithTerrainGaps)) throw new Error('Unexpected scene or gap state');
const elevation=new SceneElevationStore(path.resolve(hgtArg)), repairs=[];
let fixedGround=0,fixedTerrain=0,scanned=0;
for (const entry of manifest.tiles) {
    const file=path.join(loose,entry.path), raw=fs.readFileSync(file,'utf8');
    // Merge writes compact JSON and records the terrain count for every tile.
    // Its coverage flag also catches a missing or invalid ground property.
    if (entry.terrain === 2601 && !raw.includes('"ground":null') && !raw.includes('"buildingGround":false')) {
        if (++scanned%5000===0) console.log(`scanned ${scanned}/${manifest.tiles.length} tiles`);
        continue;
    }
    const tile=JSON.parse(raw);
    const missing=tile.buildings.filter(b => b.ground == null || !Number.isFinite(Number(b.ground)));
    const needsTerrain=tile.terrain.length !== 2601;
    if (missing.length || needsTerrain) {
        if (needsTerrain && old.tiles[entry.key]) throw new Error(`Existing terrain is incomplete: ${entry.key}`);
        for (const b of missing) {
            if (!b.polygon?.length) throw new Error(`Missing building geometry: ${b.id}`);
            const center=b.polygon.reduce((sum,p)=>({lat:sum.lat+p[0],lng:sum.lng+p[1]}),{lat:0,lng:0});
            const value=elevation.sample(center.lat/b.polygon.length,center.lng/b.polygon.length);
            if (value == null || !Number.isFinite(Number(value))) throw new Error(`Ground remains missing: ${b.id}`);
            b.ground=value; fixedGround++;
        }
        if (needsTerrain) {
            tile.terrain=terrainGridForKey(entry.key,tile.grid,elevation);
            if (tile.terrain.length !== 2601) throw new Error(`Terrain remains incomplete: ${entry.key}`);
            fixedTerrain++;
        }
        tile.sceneCoverage.buildingGround=tile.buildings.every(b=>b.ground!=null&&Number.isFinite(Number(b.ground)));
        tile.sceneCoverage.terrain=tile.terrain.length===2601;
        repairs.push({entry,tile,groundIds:missing.map(b=>b.id),terrain:needsTerrain});
    }
    if (++scanned%5000===0) console.log(`scanned ${scanned}/${manifest.tiles.length} tiles`);
}
if (fixedGround !== comparison.missingGround || fixedTerrain !== comparison.newTilesWithTerrainGaps || elevation.missingFiles.size || elevation.voidFiles.size) throw new Error('Unexpected repair count or remaining missing HGT');
fs.mkdirSync(backup,{recursive:true});
fs.copyFileSync(manifestPath,path.join(backup,'manifest.json'),fs.constants.COPYFILE_EXCL);
fs.copyFileSync(comparisonPath,path.join(backup,'refresh-comparison.json'),fs.constants.COPYFILE_EXCL);
for (const {entry} of repairs) fs.copyFileSync(path.join(loose,entry.path),path.join(backup,entry.path),fs.constants.COPYFILE_EXCL);
for (const {entry,tile} of repairs) {
    const bytes=Buffer.from(JSON.stringify(tile));fs.writeFileSync(path.join(loose,entry.path),bytes);
    entry.bytes=bytes.length;entry.terrain=tile.terrain.length;entry.buildings=tile.buildings.length;
}
comparison.missingGround=0; comparison.newTilesWithTerrainGaps=0; comparison.recoveredGround+=fixedGround;
comparison.missingHgtFiles=[]; comparison.voidHgtFiles=[];
Object.assign(manifest.sourceMetadata.terrain,{missingGround:0,newTilesWithTerrainGaps:0,recoveredGround:comparison.recoveredGround,missingHgtFiles:[],voidHgtFiles:[]});
fs.writeFileSync(comparisonPath,JSON.stringify(comparison,null,2));
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2));
const report={fixedGround,fixedTerrain,repairs:repairs.map(r=>({tile:r.entry.key,groundIds:r.groundIds,terrain:r.terrain})),backup};
fs.writeFileSync(path.join(loose,'elevation-repair.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report,null,2));
