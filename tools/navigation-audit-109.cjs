// Offline fixtures only. Private drive archives and manually collected ratings
// are deliberately outside this command and its public report.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const root = path.join(__dirname, '..');
const qa = path.join(root, 'dist-release', 'qa109');
const load = file => JSON.parse(fs.readFileSync(path.join(qa, file), 'utf8'));
const read = (cmd, ...args) => execFileSync(process.execPath, ['tools/' + cmd + '.cjs', ...args],
    {cwd:root, windowsHide:true, encoding:'utf8', stdio:['ignore','pipe','inherit']});

function check(selection, worker, fixed) {
    assert.equal(selection.tag, 'app-v1.3.108');
    assert.equal(selection.count, 2000);
    for (const mode of ['shade', 'glare']) {
        const s = selection[mode];
        assert.equal(s.pairs, 673);
        assert.equal(s.changedFastest, 0);
        assert(s.candidate.compared >= s.before.compared);
        assert(s.candidate.selectedExposureSec <= s.before.selectedExposureSec);
        assert.equal(s.pairs, s.improvedByMoreThanOneSecond + s.unchangedWithinOneSecond + s.worseByMoreThanOneSecond);
    }
    assert.equal(worker.source, selection.tag);
    assert(worker.candidate.bytes > 0 && worker.candidate.bytes <= 192 * 1024);
    assert.equal(worker.candidate.recovery.prior, 0);
    assert.equal(worker.candidate.recovery.additional, 0);
    for (const mode of ['departure','recovery']) {
        const current = worker.candidate[mode];
        assert.equal(current.requested, 200);
        assert(current.accepted >= worker.baseline[mode].accepted);
        assert.equal(current.reasons.timeout || 0, 0);
    }
    if (fixed) {
        assert.equal(fixed.baseline, selection.tag);
        assert.equal(fixed.cases, 90);
        assert.equal(fixed.matched, 209);
        assert.deepEqual(fixed.overBudget, [0, 0]);
        assert.deepEqual(fixed.passageMismatch, [0, 0]);
    }
    return {selection, worker, fixed:fixed || null};
}

function main() {
    const args = process.argv.slice(2);
    assert(args.every(a => ['--reuse', '--fixed'].includes(a)), 'Expected --reuse and/or --fixed');
    fs.mkdirSync(qa, {recursive:true});
    if (!args.includes('--reuse')) {
        console.log('Testing ambiguous roads, paired decisions, and worker constraints');
        read('device-gps-qa');
        read('solar-selection-109', '2000', '4');
        read('solar-worker-109');
        if (args.includes('--fixed')) {
            console.log('Replaying five cached regions');
            for (const version of [['--before'], []]) for (const region of ['NE','SO','MW','WE','KR']) {
                read('compare-route104', '--against108', '--region=' + region, ...version);
            }
            fs.writeFileSync(path.join(qa, '90.json'), read('compare-route104','--against108','--summary'));
        }
    }
    const result = check(load('solar-selection-109-2000.json').report, load('solar-worker-109.json'),
        args.includes('--fixed') ? load('90.json') : null);
    fs.writeFileSync(path.join(qa, 'navigation-audit.json'), JSON.stringify(result, null, 2) + '\n');
    console.log('Navigation decision and resource checks passed.');
}

if (require.main === module) main();
module.exports = {check};
