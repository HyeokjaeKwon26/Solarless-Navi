#!/usr/bin/env node
// Build a compact, ID-level record from a fully verified local refresh.
const fs = require('node:fs');
const path = require('node:path');
const [rootArg, sourceArg, routeArg, outputArg] = process.argv.slice(2);
if (!rootArg || !sourceArg || !routeArg || !outputArg || fs.existsSync(outputArg)) throw new Error('Expected build root, completed source metadata, paired route result and new output');
const root=path.resolve(rootArg), audit=path.join(root,'audit-latest');
const read=file=>JSON.parse(fs.readFileSync(file));
const comparison=read(path.join(audit,'baseline-relation-comparison.json'));
const blocked=new Map(fs.readFileSync(path.join(audit,'overlay-blocked.jsonl'),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x)).map(x=>[x.id,x.reason]));
const source=read(path.resolve(sourceArg)); delete source.path;
const rows=comparison.rows.filter(row=>row.status!=='prepared_for_overlay'||blocked.has(row.id)).map(row=>blocked.has(row.id)?{...row,status:`overlay_blocked:${blocked.get(row.id)}`} : row);
const evidence={source,wayComparison:read(path.join(root,'build-latest/generated/refresh-comparison.json')),
    relationOverlay:read(path.join(audit,'overlay-audit.json')),unpreparedPriorRelations:rows,
    blockedLatestRelations:[...blocked].map(([id,reason])=>({id,reason})),suppression:read(path.join(audit,'fallback-suppressed-outers.json')),
    validation:read(path.join(audit,'loose-relation-validation.json')),routeComparison:read(path.resolve(routeArg)),released:false};
const repair=path.join(root,'build-latest/generated/elevation-repair.json');
if (fs.existsSync(repair)) {evidence.elevationRepair=read(repair);delete evidence.elevationRepair.backup;}
if (rows.length !== evidence.relationOverlay.previousRelationsRetained) throw new Error('Prior relation audit does not match retained count');
fs.writeFileSync(outputArg,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({retained:rows.length,blockedLatest:blocked.size,routeCases:evidence.routeComparison.cases}));
