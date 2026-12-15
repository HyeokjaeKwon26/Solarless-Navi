#!/usr/bin/env node
// Adapt a complete, verified loose scene manifest for the relation overlay.
const fs = require('node:fs');
const path = require('node:path');
const [sourceArg, targetArg] = process.argv.slice(2);
if (!sourceArg || !targetArg) throw new Error('Expected loose manifest and new output path');
const source = path.resolve(sourceArg), target = path.resolve(targetArg);
if (fs.existsSync(target)) throw new Error('Target already exists');
const m = JSON.parse(fs.readFileSync(source));
if (m.terrainDeferred !== false || !Array.isArray(m.tiles) || !m.tiles.length || !m.sourceMetadata?.relationFallback) throw new Error('Expected merged scene with relation fallback provenance');
const tiles = {};
for (const entry of m.tiles) {
    if (!entry.key || !entry.path || path.basename(entry.path) !== entry.path || tiles[entry.key]) throw new Error('Invalid loose tile entry');
    if (!fs.existsSync(path.join(path.dirname(source), entry.path))) throw new Error(`Missing tile ${entry.path}`);
    tiles[entry.key] = {file: entry.path};
}
fs.writeFileSync(target, JSON.stringify({...m, tiles}, null, 2) + '\n', {flag:'wx'});
console.log(`prepared ${Object.keys(tiles).length} loose tile mappings`);
