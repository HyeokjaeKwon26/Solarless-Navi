#!/usr/bin/env node
// Run after the published data checks in nation-atlas.yml. Inspect local bytes,
// including optional tiles which no city pair happened to exercise.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const index=require('../js/nation-index');
const dir=process.argv[2];
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const manifest=json(path.join(dir,'nation-manifest.json'));
for(const field of ['format','tag','regions'])assert.deepEqual(manifest[field],index[field],field);
const names=new Set(['nation-manifest.json']);
let bytes=0;
for(const region of Object.values(index.regions)){
    for(const [key,entry] of Object.entries(region.files)){
        assert(/^(nation|feeder)-(us|ak|hi|kr)(-\d+-\d+)?$/.test(key));
        assert.equal(entry.name,key+'.gz');
        assert(!names.has(entry.name));names.add(entry.name);
        const buf=fs.readFileSync(path.join(dir,entry.name));
        assert.equal(buf.length,entry.bytes,entry.name);
        assert.equal(createHash('sha256').update(buf).digest('hex'),entry.sha256,entry.name);
        bytes+=buf.length;
    }
}
assert.deepEqual(fs.readdirSync(dir).sort(),[...names].sort());
const g=json('grid.json'),s=json('sample.json'),h=json('holdout.json'),b=json('budget.json');
assert.equal(g.checkedManifest,index.tag);
assert.equal(s.nation,index.tag);assert.equal(h.source.manifestTag,index.tag);
assert.equal(g.failures.length,0);assert.equal(g.expectedHintDirections,g.verifiedGridHints);
assert.equal(g.expectedNullDirections,g.observedExpectedNulls);
assert.equal(s.unexpected,0);assert.equal(s.positive,s.newBoth);assert(s.positive>=245);
assert.equal(h.all.pairs,752);assert.equal(h.all.reasons.missedReachableGrid,0);
assert.equal(h.koreaSensitivity.additional.pairs,130);
assert.equal(h.koreaSensitivity.additional.reasons.missedReachableGrid,0);
for(const region of Object.keys(index.regions)){
    const r=b.regions[region];
    assert(r.inputs>0&&r.planned===r.inputs&&r.bytes.max<=2097152);
}
const summary=[
    '### '+index.tag+' · published prefetch data',
    names.size+' files verified. Compressed payload '+bytes+' bytes.',
    s.newBoth+'/'+s.positive+' selected pairs returned hints in both directions. '+s.negative+' negative pairs held.',
    (h.all.pairs-h.all.bothWithheld-h.all.oneWithheld)+'/'+h.all.pairs+' additional pairs returned both directions. These are grid hints only.'
].join('\n\n')+'\n';
if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
console.log(summary);
