const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {download} = require('../tools/download-osm-extract.cjs');

test('OSM extract downloader validates ranges, resumes and rejects a changed source', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-extract-test-'));
    const data = Buffer.from('abcdefghijkl'), etag = '"fixture"';
    const retrieve = async (_, {headers}) => {
        const [, first, last] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
        return new Response(data.subarray(Number(first), Number(last) + 1), {status: 206, headers: {
            'content-range': `bytes ${first}-${last}/${data.length}`, etag
        }});
    };
    try {
        const result = await download({url: 'https://example.test/data', directory: root, size: data.length, etag, chunkBytes: 4, concurrency: 2, retrieve});
        assert.deepEqual(fs.readFileSync(result.path), data);
        fs.unlinkSync(result.path); fs.unlinkSync(path.join(root, 'complete.json'));
        const resumed = await download({url: 'https://example.test/data', directory: root, size: data.length, etag, chunkBytes: 4, concurrency: 2, retrieve: () => { throw Error('should reuse'); }});
        assert.equal(resumed.reused, 3);
        await assert.rejects(download({url: 'https://example.test/data', directory: root, size: data.length, etag: '"changed"', chunkBytes: 4, retrieve}), /different source/);
    } finally {
        assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(root, {recursive: true, force: true});
    }
});

test('different mirror ETags require a matching publisher checksum', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-extract-mirror-'));
    const data = Buffer.from('abcdefghijkl');
    const retrieve = async (_, {headers}) => {
        const [, first, last] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
        return new Response(data.subarray(Number(first), Number(last) + 1), {status: 206, headers: {
            'content-range': `bytes ${first}-${last}/${data.length}`, etag: `"mirror-${first}"`
        }});
    };
    try {
        const expectedMd5 = crypto.createHash('md5').update(data).digest('hex');
        const result = await download({url: 'https://example.test/data', directory: path.join(root, 'good'), size: data.length,
            etag: '"original"', chunkBytes: 4, concurrency: 2, expectedMd5, retrieve});
        assert.equal(result.publisherMd5Verified, true);
        assert.deepEqual(fs.readFileSync(result.path), data);
        await assert.rejects(download({url: 'https://example.test/data', directory: path.join(root, 'bad'), size: data.length,
            etag: '"original"', chunkBytes: 4, expectedMd5: '0'.repeat(32), retrieve}), /failed publisher MD5/);
        assert.equal(fs.existsSync(path.join(root, 'bad', 'complete.json')), false);
    } finally {
        assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(root, {recursive: true, force: true});
    }
});

test('OSM extract downloader never completes if an HTTP range belongs to another entity', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-extract-changed-'));
    const retrieve = async () => new Response(Buffer.from('abcd'), {status: 206, headers: {
        'content-range': 'bytes 0-3/4', etag: '"new"'
    }});
    try {
        await assert.rejects(download({url: 'https://example.test/data', directory: root, size: 4,
            etag: '"old"', chunkBytes: 4, concurrency: 1, retrieve}), /Source changed/);
        assert.equal(fs.existsSync(path.join(root, 'complete.json')), false);
        assert.equal(fs.existsSync(path.join(root, 'extract.osm.pbf')), false);
    } finally {
        assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(root, {recursive: true, force: true});
    }
});
