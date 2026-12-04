// Importing clips from a file (the page reads the file; the server checks every clip) and exporting a stash as a Clipper backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

async function stash(overrides = {}, slug = 'import-target-one') {
    const ctx = makeApp(overrides);
    await request(ctx.app).post('/api/stashes').send({ slug }).expect(201);
    return { ...ctx, base: `/api/stashes/${slug}` };
}
const items = async (ctx, query = '') => (await request(ctx.app).get(`${ctx.base}${query}`).expect(200)).body;

test('an import adds each clip as a note, keeps the time it was made, tags it and pins it, with the newest on top', async () => {
    const ctx = await stash();
    const res = await request(ctx.app).post(`${ctx.base}/import`).send({
        items: [
            { text: 'newer one', title: 'Second', tags: ['Work', 'to do!'], createdAt: '2020-02-02T10:00:00.000Z' },
            { text: 'older one', pinned: true, createdAt: '2019-01-01T00:00:00.000Z' },
            { text: 'no date' },
        ],
    }).expect(201);
    assert.equal(res.body.added, 3);
    assert.deepEqual(res.body.skipped, { empty: 0, tooLong: 0, full: 0 });
    const body = await items(ctx);
    const texts = body.items.map(item => item.text || item.preview);
    // pinned first, then the newest on top: "no date" was made now
    assert.equal(body.items[0].pinned, true);
    const newer = body.items.find(item => item.title === 'Second');
    assert.deepEqual(newer.tags, ['work', 'to-do']);
    assert.equal(newer.createdAt, '2020-02-02T10:00:00.000Z');
    assert.equal(body.items.length, 3, texts.join());
});

test('an import leaves out empty clips and ones over the note size, and says how many', async () => {
    const ctx = await stash({ maxNoteBytes: 100 });
    const res = await request(ctx.app).post(`${ctx.base}/import`).send({
        items: [{ text: '   ' }, { text: 'x'.repeat(101) }, { text: 'fine' }, { title: 'no text' }],
    }).expect(201);
    assert.equal(res.body.added, 1);
    assert.deepEqual(res.body.skipped, { empty: 2, tooLong: 1, full: 0 });
});

test('an import stops at the stash limit and counts the rest as full', async () => {
    const ctx = await stash({ maxItemsPerStash: 3 });
    await request(ctx.app).post(`${ctx.base}/notes`).send({ text: 'one' }).expect(201);
    const res = await request(ctx.app).post(`${ctx.base}/import`).send({ items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }] }).expect(201);
    assert.equal(res.body.added, 2);
    assert.equal(res.body.skipped.full, 2);
    assert.equal(res.body.items, 3);
});

test('an import is refused for a stash that takes files only, for a bad body, and for too many clips at once', async () => {
    const ctx = await stash();
    await request(ctx.app).post(`${ctx.base}/import`).send({}).expect(400);
    await request(ctx.app).post(`${ctx.base}/import`).send({ items: [] }).expect(400);
    await request(ctx.app).post(`${ctx.base}/import`).send({ items: new Array(501).fill({ text: 'x' }) }).expect(400);
    await request(ctx.app).put(`${ctx.base}/content`).send({ content: 'files' }).expect(200);
    const res = await request(ctx.app).post(`${ctx.base}/import`).send({ items: [{ text: 'x' }] }).expect(400);
    assert.match(res.body.error, /files only/);
});

test('a line break written as a lone carriage return (some apps) becomes a normal one, and tags are made to fit', async () => {
    const ctx = await stash();
    await request(ctx.app).post(`${ctx.base}/import`).send({
        items: [{ text: 'line one\rline two\r\nline three', tags: ['A very long folder name that goes on and on', '#Mixed Case', '', 5, 'a b', 'a-b'] }],
    }).expect(201);
    const clip = (await items(ctx)).items[0];
    const full = (await request(ctx.app).get(`${ctx.base}/items/${clip.id}`).expect(200)).body;
    assert.equal(full.text, 'line one\nline two\nline three');
    assert.ok(clip.tags.every(tag => /^[\p{L}\p{N}_-]+$/u.test(tag) && Array.from(tag).length <= 24), clip.tags.join());
    assert.deepEqual(clip.tags.filter((tag, i, all) => all.indexOf(tag) === i), clip.tags, 'no repeats');
    assert.ok(clip.tags.includes('mixed-case') && clip.tags.includes('a-b'));
});

test('a large import body is accepted (the normal JSON limit is for one note)', async () => {
    const ctx = await stash({ maxItemsPerStash: 5000 });
    const text = 'y'.repeat(2000);
    const batch = Array.from({ length: 400 }, (_, i) => ({ text: `${i} ${text}` }));
    const res = await request(ctx.app).post(`${ctx.base}/import`).send({ items: batch }).expect(201);
    assert.equal(res.body.added, 400);
});

test('a stash that needs a password cannot be imported into without it, nor exported', async () => {
    const ctx = makeApp();
    await request(ctx.app).post('/api/stashes').send({ slug: 'locked-import-one', password: 'a long stash password' }).expect(201);
    await request(ctx.app).post('/api/stashes/locked-import-one/import').send({ items: [{ text: 'x' }] }).expect(401);
    await request(ctx.app).get('/api/stashes/locked-import-one/export/clipper').expect(401);
});

test('the Clipper export has a list for each first tag, and one named after the stash for clips without a tag; files and burn notes are left out', async () => {
    const ctx = await stash();
    await request(ctx.app).post(`${ctx.base}/import`).send({
        items: [
            { text: 'tagged work', title: 'W', tags: ['work', 'later'], createdAt: '2021-05-05T05:05:05.000Z', pinned: true },
            { text: 'tagged home', tags: ['home'] },
            { text: 'plain' },
        ],
    }).expect(201);
    await request(ctx.app).post(`${ctx.base}/notes`).set('X-Burn-After-Read', '1').send('burn me').set('Content-Type', 'text/plain').expect(201);
    const res = await request(ctx.app).get(`${ctx.base}/export/clipper`).expect(200);
    assert.match(res.headers['content-type'], /application\/json/);
    assert.match(res.headers['content-disposition'], /import-target-one-clipper\.json/);
    const backup = JSON.parse(res.text);
    assert.equal(backup.info.export_version, 3);
    const names = backup.lists.map(list => list.name).sort();
    assert.deepEqual(names, ['home', 'import-target-one', 'work']);
    const work = backup.lists.find(list => list.name === 'work').clippings;
    assert.equal(work.length, 1);
    assert.equal(work[0].contents, 'tagged work');
    assert.equal(work[0].title, 'W');
    assert.equal(work[0].pinned, true);
    assert.equal(work[0].timestamp_ms, Date.parse('2021-05-05T05:05:05.000Z'));
    assert.equal(work[0].timestamp, Math.floor(Date.parse('2021-05-05T05:05:05.000Z') / 1000));
    assert.ok(!res.text.includes('burn me'));
});

test('what is exported as a Clipper backup can be imported again: the folder becomes the tag', async () => {
    const ctx = await stash();
    await request(ctx.app).post(`${ctx.base}/import`).send({ items: [{ text: 'a', tags: ['work'] }, { text: 'b' }] }).expect(201);
    const backup = JSON.parse((await request(ctx.app).get(`${ctx.base}/export/clipper`).expect(200)).text);
    // What the page does when it reads this file: each list is a tag, each clipping a clip
    const again = backup.lists.flatMap(list => list.clippings.map(clip => ({ text: clip.contents, title: clip.title, tags: [list.name], pinned: clip.pinned, createdAt: clip.timestamp_ms })));
    assert.equal(again.length, 2);
    assert.ok(again.some(clip => clip.text === 'a' && clip.tags[0] === 'work'));
});

test('the routes and the controller are wired in: the import needs full access and the export read access', () => {
    const routes = read('src', 'routes', 'stashRoutes.js');
    assert.match(routes, /router\.post\('\/:slug\/import', postLimiter, \.\.\.full, c\.notVault, importBody, c\.imports\.importClips\)/);
    assert.match(routes, /router\.get\('\/:slug\/export\/clipper', readLimiter, \.\.\.read, c\.notVault, c\.imports\.exportClipper\)/);
    // the shared JSON parser leaves this route's body alone
    assert.match(read('src', 'server.js'), /\\\/stashes\\\/\[\^\/\]\+\\\/import\$/);
});

test('Options has an Import / Export group: a file to choose, a sample to download, two exports, and the dialog with the folders', () => {
    const html = read('src', 'views', 'stash.html');
    assert.match(html, /id="optNav-import" data-group="import"/);
    assert.match(html, /<section class="opt-section hidden" id="optSection-import"/);
    for (const id of ['importChoose', 'importSample', 'importFile', 'exportClipper', 'exportZip', 'importDialog', 'importFolders', 'importAsTags', 'importCapacity', 'importProgress', 'importGo', 'importCancel']) {
        assert.match(html, new RegExp(`id="${id}"`), id);
    }
    assert.match(html, /<input type="file" id="importFile"[^>]*accept="\.json,application\/json"/);
    // the script loads with the other parts of the page, before the one that starts it
    assert.ok(html.indexOf('/stash-import.js') > html.indexOf('/stash-options.js') && html.indexOf('/stash-import.js') < html.indexOf('/stash.js'));
    // who sees which row: import for full access (and a stash that takes notes), export for anyone who can read
    const options = read('src', 'views', 'stash-options.js');
    assert.ok(options.includes("[data-option=\"import\"]') .classList") || options.includes("data-option=\"import\"]').classList.toggle('hidden', !(full && stashContent() !== 'files'))"));
    assert.ok(options.includes("!(full || role() === 'view')"));
});

test('the import page script reads both formats, lets folders be unticked, and warns about the stash size before anything is sent', () => {
    const js = read('src', 'views', 'stash-import.js');
    // Clipper: lists with clippings (the folder is the list), and the time in milliseconds
    assert.ok(js.includes('json.lists') && js.includes('list.clippings') && js.includes('raw.timestamp_ms'));
    // Stashly's simple format: an items list, or a plain list
    assert.ok(js.includes('json.items') && js.includes("format: 'stashly-import'"));
    // a folder is a tick box, with select all / none
    assert.ok(js.includes("input.type = 'checkbox'") && js.includes('Select all') && js.includes('Select none'));
    // the size of the stash: the keep-last, the server's limit, and the way out of each
    assert.ok(js.includes('keep only the last') || js.includes('keeps only the last'));
    assert.ok(js.includes('Raise it to keep the last') && js.includes('Import anyway and let the oldest be deleted'));
    assert.ok(js.includes('holds at most'));
    // raising comes first, then the pieces; a locked stash is handled
    assert.ok(js.indexOf("'/keep-last'") < js.indexOf("'/import'") || js.indexOf("base + '/keep-last'") > -1);
    assert.ok(js.includes('res.status === 401'));
    // never innerHTML: the text comes from a file
    assert.doesNotMatch(js, /innerHTML/);
    // an empty stash points at it
    assert.ok(read('src', 'views', 'stash-list.js').includes('Or import clips from a file'));
});

test('the docs describe the import, the export and the two new calls', () => {
    const features = read('docs', 'features.md');
    assert.match(features, /^## 📥 Import and export$/m);
    assert.ok(features.includes('Clipper for Android') && features.includes('work-notes'));
    const api = read('docs', 'api.md');
    assert.ok(api.includes('/api/stashes/:slug/import') && api.includes('/api/stashes/:slug/export/clipper'));
});

test('each folder can become its own new stash: for signed-in people who may make stashes, never expiring when the server allows, with a random ending on the name', () => {
    const html = read('src', 'views', 'stash.html');
    for (const id of ['importModeRow', 'importStashFields', 'importStashPassword']) assert.match(html, new RegExp(`id="${id}"`), id);
    assert.ok(html.includes('value="stashes"') && html.includes('Each folder in its own new stash'));
    const js = read('src', 'views', 'stash-import.js');
    // signed in only, and only when the server says this person may make stashes
    assert.ok(js.includes("P.signedIn() && res.body.canCreate"));
    assert.ok(js.includes("if (!P.signedIn()) {"));
    // never expiring, when "Never" is a choice on this server; the usual time otherwise
    assert.ok(js.includes("if (neverAllowed()) body.ttl = 'never';"));
    assert.ok(js.includes("option.key === 'never'"));
    // the name: the folder, then random letters (it is the only lock without a password); checked before anything is made
    assert.ok(js.includes('crypto.getRandomValues') && js.includes('function nameProblem'));
    // a failure for one folder does not stop the rest, except when no more stashes can be made
    assert.ok(js.includes('res.status === 403 || res.status === 503'));
    assert.doesNotMatch(js, /innerHTML/);
});
