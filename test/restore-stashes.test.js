// Restoring stashes from an export zip (home page): send the zip, look at what is in it, then choose per stash: create, add into the
// existing one, make a copy under another name, or skip. Round trips through the real export.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { makeApp, PNG } = require('./helpers/app');
const { binary } = require('./helpers/unzip');
const { ZipWriter } = require('../src/utils/zipWriter');
const { PassThrough } = require('node:stream');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';

async function setup(overrides = {}) {
    const ctx = makeApp({ adminPassword: ADMIN, ...overrides });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    const signedIn = async username => {
        await root.post('/api/admin/users').send({ username, password: PASSWORD, role: 'user' }).expect(201);
        const agent = request.agent(ctx.app);
        await agent.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
        return agent;
    };
    const zipOf = async (agent, query = '') => (await agent.get(`/api/me/export${query}`).buffer(true).parse(binary).expect(200)).body;
    const send = (agent, zip) => agent.post('/api/me/restore').set('Content-Type', 'application/zip').send(zip);
    const commit = (agent, id, stashes) => agent.post(`/api/me/restore/${id}`).send({ stashes });
    return { ...ctx, root, signedIn, zipOf, send, commit };
}

// A stash with pinned, tagged, secret and burn notes and a file, for the round trip
async function trip(agent, slug = 'trip') {
    await agent.post('/api/stashes').send({ slug }).expect(201);
    const base = `/api/stashes/${slug}`;
    const first = await agent.post(`${base}/notes`).send({ title: 'Packing list', text: 'passport\nsocks – ünïcode ✓' }).expect(201);
    await agent.post(`${base}/notes`).send({ text: 'just words, no title' }).expect(201);
    const secret = await agent.post(`${base}/notes`).send({ text: 'door code 1234' }).expect(201);
    await agent.post(`${base}/items/bulk`).send({ action: 'secret', ids: [secret.body.id] });
    await agent.post(`${base}/items/${first.body.id}/pin`).send({ pinned: true }).expect(200);
    await agent.put(`${base}/items/${first.body.id}/tags`).send({ tags: ['travel', 'lists'] }).expect(200);
    await agent.post(`${base}/notes`).set('Content-Type', 'text/plain').set('X-Burn-After-Read', '1').send('BURN-TEXT').expect(201);
    await agent.post(`${base}/files`).set('X-File-Name', 'shot.png').set('Content-Type', 'application/octet-stream').send(PNG).expect(201);
    return first.body.id;
}

const itemsOf = async (agent, slug) => (await agent.post(`/api/stashes/${slug}/query`).send({ limit: 100, tz: '0' }).expect(200)).body;

test('a stash exported and deleted comes back whole: notes, titles, pins, tags, secret flag and the file', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await trip(sam);
    const zip = await t.zipOf(sam);
    await sam.delete('/api/stashes/trip').expect(200);

    const preview = (await t.send(sam, zip).expect(200)).body;
    assert.equal(preview.stashes.length, 1);
    const [one] = preview.stashes;
    assert.deepEqual([one.slug, one.notes, one.files, one.skippedBurn, one.taken, one.exists], ['trip', 3, 1, 1, false, false]);
    assert.equal(one.suggestion, 'trip');

    const done = (await t.commit(sam, preview.id, [{ key: one.key, action: 'create' }]).expect(200)).body;
    assert.equal(done.results.length, 1);
    assert.deepEqual([done.results[0].slug, done.results[0].created, done.results[0].notes, done.results[0].files], ['trip', true, 3, 1]);

    const body = await itemsOf(sam, 'trip');
    const notes = body.items.filter(i => i.kind === 'note');
    const packing = notes.find(n => n.title === 'Packing list');
    assert.equal(packing.text, 'passport\nsocks – ünïcode ✓');
    assert.equal(packing.pinned, true);
    assert.deepEqual([...packing.tags].sort(), ['lists', 'travel']);
    assert.ok(notes.some(n => n.secret === true));
    assert.ok(body.items.some(i => i.kind === 'file' && i.fileName === 'shot.png'));
    assert.ok(!JSON.stringify(body).includes('BURN-TEXT'));
    // The untitled note got no made-up title stored (it is derived again)
    const plain = notes.find(n => n.text === 'just words, no title');
    assert.equal(plain.title, 'just words, no title');
    const stash = t.model.findBySlug('trip');
    assert.equal(stash.is_private, 1, 'a restored stash is private');
    assert.equal(stash.password_hash, null);
    const file = body.items.find(i => i.kind === 'file');
    const download = await sam.get(`/api/stashes/trip/files/${file.id}`).buffer(true).parse(binary).expect(200);
    assert.ok(download.body.equals(PNG));
    // It is on the person's own list
    const mine = (await sam.get('/api/me/stashes').expect(200)).body.stashes;
    assert.ok(mine.some(s => s.slug === 'trip' && s.owned));
    // The upload is gone from the waiting list: it cannot be used twice
    await t.commit(sam, preview.id, [{ key: one.key, action: 'create' }]).expect(404);
});

test('a name that is taken: creating is refused, adding into it repeats nothing, a copy gets another name', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await trip(sam);
    const zip = await t.zipOf(sam);

    const preview = (await t.send(sam, zip).expect(200)).body;
    const [one] = preview.stashes;
    assert.deepEqual([one.exists, one.taken, one.canAdd, one.suggestion], [true, true, true, 'trip-2']);
    await t.commit(sam, preview.id, [{ key: one.key, action: 'create' }]).expect(409);

    // Add into the stash that is there: everything is already in it
    const added = (await t.commit(sam, preview.id, [{ key: one.key, action: 'add' }]).expect(200)).body.results[0];
    assert.deepEqual([added.created, added.notes, added.files], [false, 0, 0]);
    assert.equal(added.skipped.already, 4);
    assert.equal((await itemsOf(sam, 'trip')).items.length, 5);

    // A copy under another name (a new waiting upload, as the first one is used up)
    const again = (await t.send(sam, zip).expect(200)).body;
    const copy = (await t.commit(sam, again.id, [{ key: one.key, action: 'copy', name: 'trip-copy' }]).expect(200)).body.results[0];
    assert.deepEqual([copy.slug, copy.created, copy.notes, copy.files], ['trip-copy', true, 3, 1]);
    // ...but not under a name that is taken, or one that is not a valid name
    const third = (await t.send(sam, zip).expect(200)).body;
    await t.commit(sam, third.id, [{ key: one.key, action: 'copy', name: 'trip' }]).expect(409);
    await t.commit(sam, third.id, [{ key: one.key, action: 'copy', name: 'no way!' }]).expect(400);
    await t.commit(sam, third.id, [{ key: one.key, action: 'copy' }]).expect(400);
    // Skip does nothing and the upload is let go
    const skipped = await t.commit(sam, third.id, [{ key: one.key, action: 'skip' }]).expect(200);
    assert.deepEqual(skipped.body.results, []);
    await t.commit(sam, third.id, [{ key: one.key, action: 'skip' }]).expect(404);
});

test('adding into a stash that has some of the notes brings only the missing ones', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    const first = await trip(sam);
    const zip = await t.zipOf(sam);
    await sam.delete(`/api/stashes/trip/items/${first}`).expect(200);
    const preview = (await t.send(sam, zip).expect(200)).body;
    const done = (await t.commit(sam, preview.id, [{ key: preview.stashes[0].key, action: 'add' }]).expect(200)).body.results[0];
    assert.deepEqual([done.notes, done.files, done.skipped.already], [1, 0, 3]);
    assert.ok((await itemsOf(sam, 'trip')).items.some(i => i.title === 'Packing list'));
});

test('someone else\'s stash cannot be added into, only copied, and a waiting upload is only its sender\'s', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    const olive = await t.signedIn('olive');
    await trip(sam);
    const zip = await t.zipOf(sam);
    const preview = (await t.send(olive, zip).expect(200)).body;
    const [one] = preview.stashes;
    assert.deepEqual([one.taken, one.canAdd], [true, false]);
    await t.commit(olive, preview.id, [{ key: one.key, action: 'add' }]).expect(400);
    await t.commit(sam, preview.id, [{ key: one.key, action: 'copy', name: 'sams-copy' }]).expect(404);
    const copy = (await t.commit(olive, preview.id, [{ key: one.key, action: 'copy', name: 'olives-trip' }]).expect(200)).body.results[0];
    assert.equal(copy.slug, 'olives-trip');
    assert.equal(t.model.findBySlug('olives-trip').owner_id, t.users.findByUsername('olive').id);
    // Sam's own is untouched
    assert.equal((await itemsOf(sam, 'trip')).items.length, 5);
});

test('a zip with several stashes restores the ones chosen, and a single-stash export zip works too', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await trip(sam, 'alpha-stash');
    await trip(sam, 'beta-stash');
    const all = await t.zipOf(sam);
    await sam.delete('/api/stashes/alpha-stash').expect(200);
    await sam.delete('/api/stashes/beta-stash').expect(200);
    const preview = (await t.send(sam, all).expect(200)).body;
    assert.deepEqual(preview.stashes.map(s => s.slug), ['alpha-stash', 'beta-stash']);
    const alpha = preview.stashes.find(s => s.slug === 'alpha-stash');
    const beta = preview.stashes.find(s => s.slug === 'beta-stash');
    const done = (await t.commit(sam, preview.id, [{ key: alpha.key, action: 'create' }, { key: beta.key, action: 'skip' }]).expect(200)).body;
    assert.deepEqual(done.results.map(r => r.slug), ['alpha-stash']);
    assert.ok(t.model.findBySlug('alpha-stash'));
    assert.equal(t.model.findBySlug('beta-stash'), null);

    // A stash's own export zip has stash.json at the top
    const single = (await sam.get('/api/stashes/alpha-stash/export').buffer(true).parse(binary).expect(200)).body;
    await sam.delete('/api/stashes/alpha-stash').expect(200);
    const one = (await t.send(sam, single).expect(200)).body;
    assert.deepEqual(one.stashes.map(s => [s.slug, s.notes, s.files]), [['alpha-stash', 3, 1]]);
    await t.commit(sam, one.id, [{ key: one.stashes[0].key, action: 'create' }]).expect(200);
    assert.ok(t.model.findBySlug('alpha-stash'));
});

test('what is not a backup is refused, and nothing is left on the disk', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await t.send(sam, Buffer.from('this is not a zip file at all, just text')).expect(400);
    // A real zip with no stash.json in it
    const sink = new PassThrough();
    const chunks = [];
    sink.on('data', c => chunks.push(c));
    const writer = new ZipWriter(sink);
    await writer.addBuffer('readme.txt', 'hello');
    await writer.finish();
    await t.send(sam, Buffer.concat(chunks)).expect(400).expect(res => assert.match(res.body.error, /no stash in it/));
    await request(t.app).post('/api/me/restore').set('Content-Type', 'application/zip').send(Buffer.from('x')).expect(401);
    const left = fs.existsSync(t.fileStore.tmpDir) ? fs.readdirSync(t.fileStore.tmpDir) : [];
    assert.deepEqual(left, []);
});

test('limits still apply: a note over the size limit, and a file of a kind the stash does not take, are left out and counted', async () => {
    const t = await setup({ maxNoteBytes: 200 });
    const sam = await t.signedIn('sam');
    await sam.post('/api/stashes').send({ slug: 'limits' }).expect(201);
    await sam.post('/api/stashes/limits/notes').send({ text: 'short one' }).expect(201);
    const zip = await t.zipOf(sam);
    // Rewrite the manifest so one note is far too long: build the zip by hand
    const sink = new PassThrough();
    const chunks = [];
    sink.on('data', c => chunks.push(c));
    const writer = new ZipWriter(sink);
    const manifest = { slug: 'limits-two', items: [
        { id: 1, kind: 'note', title: 'ok', createdAt: '2026-01-01T00:00:00Z', path: 'notes/1-ok.txt' },
        { id: 2, kind: 'note', title: 'long', createdAt: '2026-01-02T00:00:00Z', path: 'notes/2-long.txt' },
        { id: 3, kind: 'file', title: 'run.exe', fileName: 'run.exe', createdAt: '2026-01-03T00:00:00Z', path: 'files/3-run.exe' },
        { id: 4, kind: 'note', burn: true, skipped: true },
    ] };
    await writer.addBuffer('stash.json', JSON.stringify(manifest));
    await writer.addBuffer('notes/1-ok.txt', 'fine');
    await writer.addBuffer('notes/2-long.txt', 'x'.repeat(500));
    await writer.addBuffer('files/3-run.exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]));
    await writer.finish();
    assert.ok(zip.length > 0);
    const preview = (await t.send(sam, Buffer.concat(chunks)).expect(200)).body;
    assert.deepEqual([preview.stashes[0].notes, preview.stashes[0].files, preview.stashes[0].skippedBurn], [2, 1, 1]);
    const done = (await t.commit(sam, preview.id, [{ key: preview.stashes[0].key, action: 'create' }]).expect(200)).body.results[0];
    assert.deepEqual([done.notes, done.files, done.skipped.tooLong, done.skipped.refused], [1, 0, 1, 1]);
    const text = (await itemsOf(sam, 'limits-two')).items.map(i => i.text);
    assert.deepEqual(text, ['fine']);
});

test('a damaged entry fails that stash instead of restoring garbage', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await trip(sam);
    const zip = Buffer.from(await t.zipOf(sam));
    // Flip a byte inside the data of a stored file entry (the PNG is stored, not deflated)
    const at = zip.indexOf(PNG.subarray(0, 12));
    assert.ok(at > 0);
    zip[at + 10] ^= 0xff;
    await sam.delete('/api/stashes/trip').expect(200);
    const preview = (await t.send(sam, zip).expect(200)).body;
    const done = (await t.commit(sam, preview.id, [{ key: preview.stashes[0].key, action: 'create' }]).expect(200)).body.results[0];
    assert.match(done.error || '', /damaged/);
    // Nothing half-written is left in the temp folder
    assert.deepEqual(fs.readdirSync(t.fileStore.tmpDir), []);
});

test('the home page has the Restore button and dialog, and its script is plain', () => {
    const view = file => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', file), 'utf8');
    const html = view('account.html');
    assert.match(html, /id="restoreButton"[^>]*\bhidden\b/);
    assert.ok(html.includes('id="restoreDialog"') && html.includes('src="/home-restore.js"'));
    assert.ok(view('account.js').includes("'exportButton', 'restoreButton'"));
    const script = view('home-restore.js');
    assert.ok(!script.includes('innerHTML'));
    assert.ok(script.includes('/api/me/restore'));
});
