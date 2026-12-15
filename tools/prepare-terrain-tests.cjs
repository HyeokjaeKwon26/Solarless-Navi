// The app downloads subsets on demand. CI exercises the entire published reader input.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {mkdir, readFile, writeFile, rename, rm} = require('node:fs/promises');
const {join} = require('node:path');
const {setTimeout: wait} = require('node:timers/promises');
require('../js/ma-roads-index.js');
require('../js/us-fine-index.js');

const releases = 'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download';
const packs = [
    {index: globalThis.MaRoadsIndex, prefix: 'road-', folder: 'ma-roads',
        manifest: [81069, 'fb97b0b39a22aee59056b6d6c6e72b77a58212928d8c92a2ba4a3cd1b14b3d30']},
    {index: globalThis.UsFineIndex, prefix: 'fine-', folder: 'us-fine',
        manifest: [394331, 'f65292ce3f359f5e635a98117ab703ada5e5a661b628e27e3b22e91a47ed457e']}
];

function verify(name, bytes, [size, expected]) {
    assert.equal(bytes.length, size, name + ' length mismatch');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, name + ' SHA-256 mismatch');
    return bytes;
}

async function download(url, size) {
    const response = await fetch(url, {signal: AbortSignal.timeout(45000)});
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('HTTP ' + response.status);
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > size) throw new Error('File exceeds pinned size');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, length);
}

async function prepare(root, pack, {retrieve = download, fresh = false, retryMs = 1000} = {}) {
    const {index, folder, prefix, manifest} = pack;
    const dir = join(root, folder);
    await mkdir(dir, {recursive: true});
    const stats = {tag: index.tag, downloaded: 0, reused: 0, files: 0};
    async function ensure(name, expected) {
        const path = join(dir, name);
        if (!fresh) {
            try {
                const bytes = verify(name, await readFile(path), expected);
                stats.reused++;
                return bytes;
            } catch (error) {
                if (error.code !== 'ENOENT' && error.code !== 'ERR_ASSERTION') throw error;
            }
        }
        let bytes;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                bytes = verify(name, await retrieve(releases + '/' + index.tag + '/' + name, expected[0]), expected);
                break;
            } catch (error) {
                if (attempt === 2) throw new Error(index.tag + '/' + name + ': ' + error.message);
                await wait(retryMs * 2 ** attempt);
            }
        }
        const part = path + '.' + process.pid + '.part';
        try {
            await writeFile(part, bytes, {flag: 'wx'});
            await rename(part, path);
        } finally {
            await rm(part, {force: true});
        }
        stats.downloaded++;
        return bytes;
    }
    const data = JSON.parse(await ensure('manifest.json', manifest));
    assert.equal(data.tag, index.tag);
    assert.deepEqual(data.entries, index.entries, index.tag + ' differs from the app index');
    const queue = Object.entries(index.entries);
    assert.ok(queue.length > 0);
    async function worker() {
        while (queue.length) {
            const [key, expected] = queue.pop();
            assert.match(key, /^[mp][0-9]{3}$/);
            await ensure(prefix + key + '.bin', expected);
            stats.files++;
        }
    }
    await Promise.all(Array.from({length: 4}, worker));
    return stats;
}

async function main() {
    const root = process.argv[2];
    if (!root || root.startsWith('-')) throw new Error('Specify a test data directory');
    for (const pack of packs) {
        const stats = await prepare(root, pack, {fresh: process.argv.includes('--fresh')});
        console.log('%s verified %d binaries and manifest (downloaded %d, reused %d)',
            stats.tag, stats.files, stats.downloaded, stats.reused);
    }
}
if (require.main === module) main().catch(error => { console.error(error); process.exit(1); });
module.exports = {prepare};
