#!/usr/bin/env node
// Compare saved route calculations only when the inputs and runtime match.
const fs = require('node:fs');
const [oldPath, newPath, outputPath] = process.argv.slice(2);
if (!oldPath || !newPath || !outputPath || fs.existsSync(outputPath)) throw new Error('Expected old result, new result and unused output path');
const old = JSON.parse(fs.readFileSync(oldPath)), fresh = JSON.parse(fs.readFileSync(newPath));
if (old.version !== 'old' || fresh.version !== 'new' || old.rows.length !== fresh.rows.length || !old.rows.length ||
    JSON.stringify(old.codeHashes) !== JSON.stringify(fresh.codeHashes) || JSON.stringify(old.runtimeHashes) !== JSON.stringify(fresh.runtimeHashes) ||
    old.candidateSha256 !== fresh.candidateSha256) throw new Error('Route candidates, runtime or calculation code differ');
const rows = old.rows.map((a, i) => {
    const b = fresh.rows[i];
    if (a.id !== b.id || a.region !== b.region || a.timeCase !== b.timeCase || a.departureUtc !== b.departureUtc ||
        a.candidateCount !== b.candidateCount || a.fastest.id !== b.fastest.id) throw new Error(`Unmatched route condition ${a.id}`);
    for (const route of [a.fastest, b.fastest]) if (!Number.isFinite(route.confirmedShadeTimeRatio) ||
        !Number.isFinite(route.uncertainOcclusionTimeRatio) || !Number.isFinite(route.sceneCoverage?.segmentRatio)) throw new Error(`Incomplete scene result ${a.id}`);
    return {id:a.id, region:a.region, timeCase:a.timeCase, departureUtc:a.departureUtc,
        oldConfirmed:a.fastest.confirmedShadeTimeRatio, newConfirmed:b.fastest.confirmedShadeTimeRatio,
        deltaPercentagePoints:100*(b.fastest.confirmedShadeTimeRatio-a.fastest.confirmedShadeTimeRatio),
        oldUncertain:a.fastest.uncertainOcclusionTimeRatio, newUncertain:b.fastest.uncertainOcclusionTimeRatio,
        oldShade:a.shade.id, newShade:b.shade.id, oldCoverage:a.fastest.sceneCoverage, newCoverage:b.fastest.sceneCoverage};
});
const report = {candidateSha256:old.candidateSha256, codeHashes:old.codeHashes, runtimeHashes:old.runtimeHashes,
    generatedAt:new Date().toISOString(), cases:rows.length,
    maxAbsDeltaPercentagePoints:Math.max(...rows.map(row => Math.abs(row.deltaPercentagePoints))),
    changedSelections:rows.filter(row => row.oldShade !== row.newShade).length, rows};
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', {flag:'wx'});
console.log(JSON.stringify({cases:report.cases,maxAbsDeltaPercentagePoints:report.maxAbsDeltaPercentagePoints,changedSelections:report.changedSelections}));
