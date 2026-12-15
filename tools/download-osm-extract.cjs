#!/usr/bin/env node
// Download a pinned HTTP entity as independently verified resumable ranges.
// The completion marker is written only after all bytes have been assembled
// and their combined SHA-256 has been computed.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const strongEtag = value => /^"[^"\r\n]+"$/.test(value || '');
async function download({url, directory, size, etag, chunkBytes = 4 * 1024 * 1024, concurrency = 8, timeoutMs = 60000, expectedMd5 = null, retrieve = fetch}) {
    if (!/^https:\/\//.test(url) || !Number.isSafeInteger(size) || size <= 0 || !strongEtag(etag)) throw new Error('Expected HTTPS URL, positive size and strong ETag');
    if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Invalid range configuration');
    const root = path.resolve(directory), chunks = path.join(root, 'chunks');
    fs.mkdirSync(chunks, {recursive: true});
    if (expectedMd5 && !/^[a-f0-9]{32}$/.test(expectedMd5)) throw new Error('Invalid publisher MD5');
    // Different Geofabrik mirrors can report different strong ETags for the
    // same dated file. Only accept that when the complete assembled file is
    // checked against the publisher's independent checksum before completion.
    const checksumPin = path.join(root, 'publisher-md5.json');
    if (expectedMd5) {
        if (fs.existsSync(checksumPin)) {
            if (JSON.parse(fs.readFileSync(checksumPin)).md5 !== expectedMd5) throw new Error('Publisher checksum changed');
        } else fs.writeFileSync(checksumPin, JSON.stringify({md5: expectedMd5, source: url + '.md5'}) + '\n', {flag: 'wx'});
    }
    const identity = {url, size, etag, chunkBytes};
    const pin = path.join(root, 'source.json');
    if (fs.existsSync(pin)) {
        if (JSON.stringify(JSON.parse(fs.readFileSync(pin))) !== JSON.stringify(identity)) throw new Error('Existing download is pinned to a different source');
    } else fs.writeFileSync(pin, JSON.stringify(identity, null, 2) + '\n', {flag: 'wx'});
    const queue = [];
    for (let start = 0; start < size; start += chunkBytes) queue.push({start, end: Math.min(size - 1, start + chunkBytes - 1)});
    const count = queue.length;
    let completed = 0, reused = 0;
    async function worker() {
        while (queue.length) {
            const {start, end} = queue.shift();
            const name = String(start).padStart(12, '0'), file = path.join(chunks, name + '.bin'), metadata = path.join(chunks, name + '.json');
            if (fs.existsSync(file) && fs.existsSync(metadata)) {
                const info = JSON.parse(fs.readFileSync(metadata));
                const data = fs.readFileSync(file);
                if (info.start === start && info.end === end && (info.etag === etag || (expectedMd5 && strongEtag(info.etag))) && data.length === end - start + 1 && info.sha256 === sha256(data)) {
                    completed++; reused++; continue;
                }
                throw new Error(`Stored chunk failed verification: ${name}`);
            }
            if (fs.existsSync(file) || fs.existsSync(metadata)) throw new Error(`Incomplete chunk needs inspection: ${name}`);
            let data, failure, responseEtag;
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const response = await retrieve(url, {headers: {Range: `bytes=${start}-${end}`}, signal: AbortSignal.timeout(timeoutMs)});
                    const expectedRange = `bytes ${start}-${end}/${size}`;
                    responseEtag = response.headers.get('etag');
                    if (response.status !== 206 || response.headers.get('content-range') !== expectedRange || !(responseEtag === etag || (expectedMd5 && strongEtag(responseEtag)))) throw new Error(`Source changed or invalid range at ${name}: HTTP ${response.status}, ${response.headers.get('content-range')}, ${responseEtag}`);
                    data = Buffer.from(await response.arrayBuffer());
                    if (data.length !== end - start + 1) throw new Error(`Short range: ${name}`);
                    failure = null; break;
                } catch (error) { failure = error; if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); }
            }
            if (failure) throw failure;
            fs.writeFileSync(file, data, {flag: 'wx'});
            fs.writeFileSync(metadata, JSON.stringify({start, end, etag: responseEtag, sha256: sha256(data)}) + '\n', {flag: 'wx'});
            completed++;
            if (completed % 20 === 0 || completed === count) console.log(`verified ranges ${completed}/${count} (${reused} reused)`);
        }
    }
    await Promise.all(Array.from({length: concurrency}, worker));
    const output = path.join(root, 'extract.osm.pbf');
    if (fs.existsSync(output)) throw new Error('Final extract already exists; inspect before reassembly');
    const fd = fs.openSync(output, 'wx'), hash = crypto.createHash('sha256'), md5 = crypto.createHash('md5');
    try {
        for (let start = 0; start < size; start += chunkBytes) {
            const bytes = fs.readFileSync(path.join(chunks, String(start).padStart(12, '0') + '.bin'));
            let offset = 0;
            while (offset < bytes.length) {
                const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
                if (!written) throw new Error('Failed to write assembled extract');
                offset += written;
            }
            hash.update(bytes);
            md5.update(bytes);
        }
    } finally { fs.closeSync(fd); }
    if (fs.statSync(output).size !== size) throw new Error('Assembled extract has an unexpected size');
    const actualMd5 = md5.digest('hex');
    if (expectedMd5 && actualMd5 !== expectedMd5) throw new Error('Assembled extract failed publisher MD5 verification');
    const result = {...identity, path: output, sha256: hash.digest('hex'), md5: actualMd5, publisherMd5Verified: !!expectedMd5, ranges: count, reused, completedAt: new Date().toISOString()};
    fs.writeFileSync(path.join(root, 'complete.json'), JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
    return result;
}

if (require.main === module) {
    const [url, directory, sizeText, etag] = process.argv.slice(2);
    if (!url || !directory || !sizeText || !etag) throw new Error('Expected HTTPS URL, output directory, byte size and strong ETag');
    download({url, directory, size: Number(sizeText), etag,
        concurrency: Number(process.env.OSM_DOWNLOAD_CONCURRENCY || 8)}).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = {download};
