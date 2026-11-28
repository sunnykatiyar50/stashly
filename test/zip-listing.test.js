// Listing a zip on disk reads only its end and its list of entries, never the whole file, and gives the same answer as
// listing it in memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const { listZip, listZipFile } = require('../src/utils/zip');
const { makeZip } = require('../scripts/build-extension');
const { makeApp, createStash } = require('./helpers/app');

// A reader over a buffer that counts what it was asked for
function reader(buffer) {
    const reads = [];
    const read = async (start, length) => { reads.push(length); return buffer.subarray(start, start + length); };
    return { read, reads };
}

test('a big zip is listed from its end and its directory, with the same answer as in memory', async () => {
    // Random bytes do not compress, so this zip is about 3 MB
    const zip = makeZip([
        { name: 'docs/readme.txt', data: Buffer.from('hello') },
        { name: 'big.bin', data: crypto.randomBytes(3 * 1024 * 1024) },
        { name: 'docs/', data: Buffer.alloc(0) },
    ]);
    const { read, reads } = reader(zip);
    const listing = await listZipFile(read, zip.length);
    assert.deepEqual(listing, listZip(zip));
    assert.deepEqual(listing.entries.map(e => e.name), ['docs/readme.txt', 'big.bin', 'docs/']);
    assert.equal(listing.entries[1].size, 3 * 1024 * 1024);
    assert.equal(reads.length, 2);
    assert.ok(reads.reduce((a, b) => a + b, 0) < 70 * 1024, `read ${reads.join(' + ')} bytes of ${zip.length}`);
});

test('a zip with a comment, a cut-off zip and something that is not a zip', async () => {
    const plain = makeZip([{ name: 'a.txt', data: Buffer.from('a') }]);
    // A comment after the end record (its length is the record's last two bytes)
    const comment = Buffer.from('made by a test');
    const withComment = Buffer.concat([plain, comment]);
    withComment.writeUInt16LE(comment.length, plain.length - 2);
    assert.deepEqual((await listZipFile(reader(withComment).read, withComment.length)).entries.map(e => e.name), ['a.txt']);

    // The directory points past the end record: damaged
    const broken = Buffer.from(plain);
    broken.writeUInt32LE(broken.length, broken.length - 6);
    assert.deepEqual(await listZipFile(reader(broken).read, broken.length), { error: 'The zip file is damaged.' });

    const notZip = Buffer.from('just some text, long enough to have room for an end record');
    assert.deepEqual(await listZipFile(reader(notZip).read, notZip.length), { error: 'This does not look like a zip file.' });
    assert.deepEqual(await listZipFile(reader(Buffer.alloc(3)).read, 3), { error: 'This does not look like a zip file.' });
});

test('the contents route lists an uploaded zip', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'zip-list');
    const zip = makeZip([{ name: 'one.txt', data: Buffer.from('1') }, { name: 'two/three.txt', data: Buffer.from('3') }]);
    const up = await request(ctx.app).post(`${base}/files`).set('X-File-Name', 'pack.zip').set('Content-Type', 'application/octet-stream').send(zip).expect(201);
    const listed = await request(ctx.app).get(`${base}/files/${up.body.id}/contents`).expect(200);
    assert.deepEqual(listed.body, { entries: [{ name: 'one.txt', size: 1, isDir: false }, { name: 'two/three.txt', size: 1, isDir: false }], total: 2, truncated: false });
});
