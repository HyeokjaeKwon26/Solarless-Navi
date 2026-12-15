#!/usr/bin/env node
// Verify GitHub release asset metadata against an already validated local release.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const [releaseArg, githubArg, outputArg] = process.argv.slice(2);
if (!releaseArg || !githubArg || !outputArg) throw new Error('Expected local release, GitHub release JSON and new output');
const release = path.resolve(releaseArg), output = path.resolve(outputArg);
if (fs.existsSync(output)) throw new Error('Output already exists');
const manifestBytes = fs.readFileSync(path.join(release, 'manifest.json'));
const manifest = JSON.parse(manifestBytes), remote = JSON.parse(fs.readFileSync(path.resolve(githubArg)));
const expected = new Map([['manifest.json', {bytes:manifestBytes.length,sha256:crypto.createHash('sha256').update(manifestBytes).digest('hex') }]]);
for (const pack of Object.values(manifest.packs)) {
    if (path.basename(pack.path) !== pack.path || expected.has(pack.path)) throw new Error('Invalid or duplicate pack path');
    expected.set(pack.path, pack);
}
if (!Array.isArray(remote.assets) || remote.assets.length !== expected.size) throw new Error(`GitHub asset count differs: ${remote.assets?.length} vs ${expected.size}`);
for (const asset of remote.assets) {
    const entry = expected.get(asset.name);
    if (!entry || asset.size !== entry.bytes || asset.digest !== `sha256:${entry.sha256}`) throw new Error(`GitHub asset mismatch: ${asset.name}`);
    expected.delete(asset.name);
}
if (expected.size) throw new Error('Missing GitHub assets');
const result = {releaseTag:manifest.releaseTag,assets:remote.assets.length,verifiedAt:new Date().toISOString(),verification:'GitHub registered size and SHA-256 match local manifest'};
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', {flag:'wx'});
console.log(JSON.stringify(result, null, 2));
