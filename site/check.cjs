// Check the exact static artifact before it is sent to Pages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const readme = fs.readFileSync('README.md', 'utf8');
const images = [...html.matchAll(/data-file="([\w-]+)"/g)].map(match => 'screenshots/' + match[1] + '.png');
assert.equal(new Set(images).size, 6);
for (const file of images) {
    const data = fs.readFileSync(path.join(dir, file));
    assert.equal(data.subarray(1,4).toString(), 'PNG');
    assert.ok(readme.includes('docs/' + file), 'Missing in README: ' + file);
}
for (const [,src] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    if (!src.startsWith('https://')) assert.ok(fs.statSync(path.join(dir,src)).isFile());
}
const apk = html.match(/https:\/\/github\.com\/HyeokjaeKwon26\/Solarless-Navi\/releases\/download\/app-v([\d.]+)\/SolarLessNavi-\1\.apk/);
assert.ok(apk && readme.includes(apk[0]), 'APK link must match the README');
console.log('Verified ' + images.length + ' screenshots and APK link for ' + apk[1]);
