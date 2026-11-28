// The extension sends a big file in pieces (a resumable upload), like the web page, and a small one in one request. Its
// common.js is run here as the browser runs it, against a real server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const request = require('supertest');
const { makeApp, createStash } = require('./helpers/app');

// common.js in a context of its own, with `fetch` to watch (and break) the requests it makes
function loadCommon(fetchImpl) {
    const context = vm.createContext({ fetch: fetchImpl, setTimeout, URL, encodeURIComponent, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'common.js'), 'utf8'), context);
    return context;
}

async function serve(t) {
    const ctx = makeApp({ maxFileBytes: 30 * 1024 * 1024 });
    const server = await new Promise(resolve => { const s = ctx.app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    return { ctx, origin: `http://127.0.0.1:${server.address().port}` };
}

const MB = 1024 * 1024;
const bigText = size => new File([Buffer.alloc(size, 'a')], 'big.txt', { type: 'text/plain' });

test('a big file goes up in pieces and arrives whole; a small one is one request', async t => {
    const { ctx, origin } = await serve(t);
    await createStash(ctx, 'ext-upload');
    const seen = [];
    const common = loadCommon((url, init = {}) => { seen.push(`${init.method || 'GET'} ${new URL(url).pathname}`); return fetch(url, init); });

    const progress = [];
    const big = await common.sendFile(origin, 'ext-upload', bigText(9 * MB), { onProgress: done => progress.push(done) });
    assert.equal(big.ok, true, JSON.stringify(big.data));
    assert.equal(big.data.fileSize, 9 * MB);
    assert.deepEqual(seen.filter(line => line.startsWith('PATCH')).length, 3, 'three 4 MB pieces');
    assert.ok(seen.includes('POST /api/stashes/ext-upload/uploads'));
    assert.equal(progress[progress.length - 1], 1);
    const download = await request(ctx.app).get(`/api/stashes/ext-upload/files/${big.data.id}`).buffer(true).parse((res, done) => {
        let length = 0;
        res.on('data', chunk => { length += chunk.length; });
        res.on('end', () => done(null, length));
    }).expect(200);
    assert.equal(download.body, 9 * MB);

    seen.length = 0;
    const small = await common.sendFile(origin, 'ext-upload', new File(['hello'], 'small.txt', { type: 'text/plain' }));
    assert.equal(small.ok, true);
    assert.deepEqual(seen, ['POST /api/stashes/ext-upload/files']);
});

test('a piece lost on the way is sent again from where the server says the upload stands', async t => {
    const { ctx, origin } = await serve(t);
    await createStash(ctx, 'ext-retry');
    let broken = 0;
    const common = loadCommon((url, init = {}) => {
        // The second piece fails once, as a dropped connection does
        if (init.method === 'PATCH' && init.headers['Upload-Offset'] === String(4 * MB) && broken++ === 0) return Promise.reject(new TypeError('network'));
        return fetch(url, init);
    });
    const result = await common.sendFile(origin, 'ext-retry', bigText(9 * MB), { retryDelayMs: 1 });
    assert.equal(result.ok, true, JSON.stringify(result.data));
    assert.equal(result.data.fileSize, 9 * MB);
    assert.equal(broken, 2, 'failed once, then went through');
});

test('a piece that keeps failing cancels the upload, and a locked stash is refused before any piece', async t => {
    const { ctx, origin } = await serve(t);
    await createStash(ctx, 'ext-fail');
    const common = loadCommon((url, init = {}) => (init.method === 'PATCH' ? Promise.reject(new TypeError('network')) : fetch(url, init)));
    const failed = await common.sendFile(origin, 'ext-fail', bigText(9 * MB), { retryDelayMs: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.status, 0);
    // Nothing is left open on the server
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM uploads').get().n, 0);

    await createStash(ctx, 'ext-locked', { password: 'correct horse' });
    const plain = loadCommon(fetch);
    const locked = await plain.sendFile(origin, 'ext-locked', bigText(9 * MB));
    assert.equal(locked.status, 401);
});
