const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {mkdtemp, readFile, readdir, writeFile, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {prepare} = require('../tools/prepare-terrain-tests.cjs');

const pin = bytes => [bytes.length, createHash('sha256').update(bytes).digest('hex')];
async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'solarless-terrain-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const data = Buffer.from('road');
    const index = {tag: 'test', entries: {m000: pin(data)}};
    const manifest = Buffer.from(JSON.stringify(index));
    const pack = {index, folder: 'ma-roads', prefix: 'road-', manifest: pin(manifest)};
    const dir = join(root, pack.folder);
    const run = (binary = () => data, fresh = false) => prepare(root, pack, {
        fresh, retryMs: 0, retrieve: url => url.endsWith('/manifest.json') ? manifest : binary()
    });
    return {run, data, pack, dir, path: join(dir, 'road-m000.bin')};
}

test('CI validates every restored pack, repairs damaged data and bypasses cache for release checks', async t => {
    const {run, data, path} = await fixture(t);
    assert.equal((await run()).downloaded, 2);
    assert.equal((await run()).reused, 2);
    await writeFile(path, 'xxxx');
    assert.equal((await run()).downloaded, 1);
    assert.deepEqual(await readFile(path), data);
    assert.equal((await run(undefined, true)).downloaded, 2);
});

test('bad archive hashes, short responses and failed retries cannot supply a road file', async t => {
    const {run, dir, data} = await fixture(t);
    await assert.rejects(run(() => Buffer.from('xxxx')), /road-m000.bin: .*SHA-256 mismatch/);
    await assert.rejects(run(() => Buffer.from('x')), /length mismatch/);
    await assert.rejects(run(() => { throw new Error('HTTP 404'); }), /HTTP 404/);
    assert.deepEqual(await readdir(dir), ['manifest.json']);
    let attempts = 0;
    const result = await run(() => {
        if (++attempts === 1) throw new Error('timeout');
        return data;
    });
    assert.equal(attempts, 2);
    assert.equal(result.files, 1);
});

test('CI rejects a changed manifest or mismatched production index before downloading binaries', async t => {
    const {run, pack, dir} = await fixture(t);
    const hash = pack.manifest[1];
    pack.manifest[1] = '0'.repeat(64);
    await assert.rejects(run(), /manifest.json: .*SHA-256 mismatch/);
    pack.manifest[1] = hash;
    pack.index.entries.m001 = pack.index.entries.m000;
    await assert.rejects(run(), /differs from the app index/);
    assert.deepEqual(await readdir(dir), ['manifest.json']);
});
