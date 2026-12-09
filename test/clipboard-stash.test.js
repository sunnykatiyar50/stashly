// The Clipboard stash: a private stash made for a signed-in user, where their copied text is saved.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';

async function setup(overrides = {}) {
    const ctx = makeApp({ adminPassword: ADMIN, ...overrides });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    for (const username of ['olive', 'sam']) await root.post('/api/admin/users').send({ username, password: PASSWORD, role: 'user' }).expect(201);
    const signIn = async username => {
        const agent = request.agent(ctx.app);
        await agent.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
        return agent;
    };
    return { ...ctx, root, olive: await signIn('olive'), sam: await signIn('sam') };
}

// ---- choosing the stash copied text goes to ----

const choose = (agent, slug) => agent.put('/api/me/clipboard').send({ slug });
const stashOf = (agent, slug, password = 'stash password one') => agent.post('/api/stashes').send({ slug, password });

test('nobody has a stash chosen until they pick one; any stash they own can be picked, and it stays an ordinary stash', async () => {
    const ctx = await setup();
    assert.deepEqual((await ctx.olive.get('/api/me/clipboard').expect(200)).body, { enabled: true, slug: null, label: null });
    await stashOf(ctx.olive, 'olives-clip-one').expect(201);
    const picked = await choose(ctx.olive, 'olives-clip-one').expect(200);
    assert.deepEqual(picked.body, { enabled: true, slug: 'olives-clip-one', label: null });
    assert.deepEqual((await ctx.olive.get('/api/me/clipboard').expect(200)).body, picked.body);
    // The stash page and the dashboard say it is the target; nothing else about the stash changes
    const view = (await ctx.olive.get('/api/stashes/olives-clip-one').expect(200)).body;
    assert.equal(view.clipboardTarget, true);
    assert.equal(view.label, null);
    const listed = (await ctx.olive.get('/api/me/stashes').expect(200)).body.stashes.find(s => s.slug === 'olives-clip-one');
    assert.equal(listed.clipboardTarget, true);
    // It can be renamed and given a display name like any other
    await ctx.olive.post('/api/stashes/olives-clip-one/rename').send({ slug: 'olives-clip-two' }).expect(200);
    await ctx.olive.put('/api/stashes/olives-clip-two/display-name').send({ name: 'Clips' }).expect(200);
    assert.equal((await ctx.olive.get('/api/me/clipboard').expect(200)).body.label, 'Clips');
    // Picking none clears it
    assert.deepEqual((await choose(ctx.olive, null).expect(200)).body, { enabled: true, slug: null, label: null });
});

test('each person has their own choice, and nobody can pick a stash they cannot add to', async () => {
    const ctx = await setup();
    await stashOf(ctx.olive, 'olives-clip-three').expect(201);
    await choose(ctx.olive, 'olives-clip-three').expect(200);
    // Sam has not opened it: it is not one of his stashes
    await choose(ctx.sam, 'olives-clip-three').expect(404);
    await choose(ctx.sam, 'no-such-stash-here').expect(404);
    await choose(ctx.sam, 42).expect(404);
    assert.deepEqual((await ctx.sam.get('/api/me/clipboard').expect(200)).body, { enabled: true, slug: null, label: null });
});

test('only a signed-in user can read or change it', async () => {
    const ctx = await setup();
    await request(ctx.app).get('/api/me/clipboard').expect(401);
    await request(ctx.app).put('/api/me/clipboard').send({ slug: 'x' }).expect(401);
});

test('if the chosen stash is deleted, nothing is chosen any more', async () => {
    const ctx = await setup();
    await stashOf(ctx.olive, 'olives-clip-four').expect(201);
    await choose(ctx.olive, 'olives-clip-four').expect(200);
    await ctx.olive.delete('/api/stashes/olives-clip-four').expect(200);
    assert.deepEqual((await ctx.olive.get('/api/me/clipboard').expect(200)).body, { enabled: true, slug: null, label: null });
    await save(ctx.olive, 'text').expect(409);
});

test('the admin can turn it off for everyone', async () => {
    const ctx = await setup();
    await stashOf(ctx.olive, 'olives-clip-five').expect(201);
    await choose(ctx.olive, 'olives-clip-five').expect(200);
    const field = (await ctx.root.get('/api/admin/settings').expect(200)).body.fields.find(f => f.key === 'allowClipboardCapture');
    assert.equal(field.type, 'bool');
    assert.equal(field.value, true);
    await ctx.root.put('/api/admin/settings').send({ values: { allowClipboardCapture: false } }).expect(200);
    assert.equal((await ctx.olive.get('/api/me/clipboard').expect(200)).body.enabled, false);
    await choose(ctx.olive, 'olives-clip-five').expect(403);
    await save(ctx.olive, 'text').expect(403);
    await ctx.root.put('/api/admin/settings').send({ values: { allowClipboardCapture: true } }).expect(200);
    await save(ctx.olive, 'text').expect(201);
});

test('an older database gets the pointer column, empty for every user', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { DatabaseSync } = require('node:sqlite');
    const { connect, SCHEMA_VERSION } = require('../src/database/sqlite');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stashly-clip-'));
    try {
        const file = path.join(dir, 'old.sqlite');
        connect(file).close();
        const raw = new DatabaseSync(file);
        raw.exec('ALTER TABLE users DROP COLUMN clipboard_stash_id');
        raw.exec('PRAGMA user_version = 14');
        raw.close();
        const db = connect(file);
        assert.ok(db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'clipboard_stash_id'));
        db.close();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('an older database gets the label column, and a Clipboard stash made before it is labelled', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { DatabaseSync } = require('node:sqlite');
    const { connect } = require('../src/database/sqlite');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stashly-label-'));
    try {
        const file = path.join(dir, 'old.sqlite');
        connect(file).close();
        const raw = new DatabaseSync(file);
        raw.exec('ALTER TABLE stashes DROP COLUMN label');
        raw.exec('PRAGMA user_version = 15');
        raw.exec("INSERT INTO stashes (slug, created_at) VALUES ('keyonly', '2025-01-01T00:00:00Z'), ('plain-one', '2025-01-01T00:00:00Z')");
        raw.exec("INSERT INTO users (username, password_hash, password_salt, role, created_at, clipboard_stash_id) VALUES ('olive', 'h', 's', 'user', '2025-01-01T00:00:00Z', 1)");
        raw.close();
        const db = connect(file);
        const labels = Object.fromEntries(db.prepare('SELECT slug, label FROM stashes').all().map(r => [r.slug, r.label]));
        assert.deepEqual(labels, { keyonly: 'Clipboard', 'plain-one': null });
        db.close();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ---- the display name of any stash an owner has ----

test('the owner can give a stash a display name that need not be unique; the stash is still opened by its name', async () => {
    const ctx = await setup();
    await ctx.olive.post('/api/stashes').send({ slug: 'olives-stash-one', password: 'stash password one' }).expect(201);
    await ctx.sam.post('/api/stashes').send({ slug: 'sams-stash-one', password: 'stash password one' }).expect(201);
    const set = (agent, slug, name) => agent.put(`/api/stashes/${slug}/display-name`).send({ name });

    // Two users can both call their stash the same thing; the names (keys) stay unique
    assert.deepEqual((await set(ctx.olive, 'olives-stash-one', 'Work notes').expect(200)).body, { label: 'Work notes' });
    assert.deepEqual((await set(ctx.sam, 'sams-stash-one', 'Work notes').expect(200)).body, { label: 'Work notes' });
    const view = (await ctx.olive.get('/api/stashes/olives-stash-one').expect(200)).body;
    assert.equal(view.label, 'Work notes');
    assert.equal(view.slug, 'olives-stash-one');
    assert.equal(view.clipboardTarget, false);
    const listed = (await ctx.olive.get('/api/me/stashes').expect(200)).body.stashes.find(s => s.slug === 'olives-stash-one');
    assert.equal(listed.label, 'Work notes');

    // It is not a way to find or open a stash: typing it where a name goes finds nothing
    await request(ctx.app).get('/api/stashes/work%20notes/exists').expect(404);
    await request(ctx.app).get('/api/stashes/olives-stash-one/exists').expect(200);

    // Spaces are tidied, control characters go, empty clears it
    assert.equal((await set(ctx.olive, 'olives-stash-one', '  My   big\tlist\n ').expect(200)).body.label, 'My big list');
    assert.equal((await set(ctx.olive, 'olives-stash-one', '').expect(200)).body.label, null);
    assert.equal((await set(ctx.olive, 'olives-stash-one', 'Work notes').expect(200)).body.label, 'Work notes');
    assert.equal((await set(ctx.olive, 'olives-stash-one', null).expect(200)).body.label, null);
    await set(ctx.olive, 'olives-stash-one', 'x'.repeat(61)).expect(400);
    await set(ctx.olive, 'olives-stash-one', 42).expect(400);
});

test('only the owner can set a display name; a guest stash has none', async () => {
    const ctx = await setup();
    await ctx.olive.post('/api/stashes').send({ slug: 'olives-stash-two' }).expect(201);
    // Someone who is not the owner, signed in or not
    await ctx.sam.put('/api/stashes/olives-stash-two/display-name').send({ name: 'Mine now' }).expect(403);
    await request(ctx.app).put('/api/stashes/olives-stash-two/display-name').send({ name: 'Mine now' }).expect(403);
    // A guest stash has no owner: it is shown by its name
    await request(ctx.app).post('/api/stashes').send({ slug: 'a-guest-stash-one' }).expect(201);
    const guest = await request(ctx.app).put('/api/stashes/a-guest-stash-one/display-name').send({ name: 'Nope' }).expect(403);
    assert.match(guest.body.error, /no owner/);
});

test('a stash with a display name can still be renamed (its name, the key), and keeps the display name', async () => {
    const ctx = await setup();
    await ctx.olive.post('/api/stashes').send({ slug: 'olives-stash-three' }).expect(201);
    await ctx.olive.put('/api/stashes/olives-stash-three/display-name').send({ name: 'Keep me' }).expect(200);
    await ctx.olive.post('/api/stashes/olives-stash-three/rename').send({ slug: 'olives-renamed-three' }).expect(200);
    assert.equal((await ctx.olive.get('/api/stashes/olives-renamed-three').expect(200)).body.label, 'Keep me');
});

// ---- saving copied text ----

const chosen = async agent => { await stashOf(agent, 'olives-clip-main').expect(201); await choose(agent, 'olives-clip-main').expect(200); };


const save = (agent, text, device) => agent.post('/api/me/clipboard/notes').send({ text, device });
const noteList = async (agent, slug) => (await agent.get(`/api/stashes/${slug}`).expect(200)).body.items;

test('saving copied text adds a note to the chosen stash, tagged with the device', async () => {
    const ctx = await setup();
    await chosen(ctx.olive);
    const first = await save(ctx.olive, 'first copy', 'Chrome Windows').expect(201);
    assert.equal(first.body.saved, true);
    assert.equal(first.body.slug, 'olives-clip-main');
    const items = await noteList(ctx.olive, first.body.slug);
    assert.equal(items.length, 1);
    assert.equal(items[0].text, 'first copy');
    assert.deepEqual(items[0].tags, ['chrome-windows']);
    // It can be filtered by that device like any tag
    const filtered = (await ctx.olive.get(`/api/stashes/${first.body.slug}?tag=chrome-windows`).expect(200)).body;
    assert.equal(filtered.total, 1);
});

test('text that repeats the newest note is skipped, however many devices send it; older text is saved again', async () => {
    const ctx = await setup();
    await chosen(ctx.olive);
    const a = await save(ctx.olive, 'same text', 'Chrome Windows').expect(201);
    const dup = await save(ctx.olive, 'same text', 'Safari iOS').expect(200);
    assert.deepEqual(dup.body, { saved: false, duplicate: true, slug: a.body.slug });
    await save(ctx.olive, 'something else', 'Safari iOS').expect(201);
    await save(ctx.olive, 'same text', 'Chrome Windows').expect(201);
    const texts = (await noteList(ctx.olive, a.body.slug)).map(i => i.text);
    assert.deepEqual(texts.sort(), ['same text', 'same text', 'something else']);
});

test('the device name is tidied into a tag, and a name with nothing usable just leaves the note untagged', async () => {
    const ctx = await setup();
    await chosen(ctx.olive);
    const one = await save(ctx.olive, 'one', '  Chrome / Windows 11!! ').expect(201);
    await save(ctx.olive, 'two', '???').expect(201);
    await save(ctx.olive, 'three').expect(201);
    await save(ctx.olive, 'four', 'x'.repeat(60)).expect(201);
    const byText = Object.fromEntries((await noteList(ctx.olive, one.body.slug)).map(i => [i.text, i.tags]));
    assert.deepEqual(byText.one, ['chrome-windows-11']);
    assert.deepEqual(byText.two, []);
    assert.deepEqual(byText.three, []);
    assert.equal(byText.four.length, 1);
    assert.ok(byText.four[0].length <= 24);
});

test('saving needs a sign-in, some text, and text within the note size', async () => {
    const ctx = await setup({ maxNoteBytes: 100 });
    await chosen(ctx.olive);
    await request(ctx.app).post('/api/me/clipboard/notes').send({ text: 'hi' }).expect(401);
    await save(ctx.olive, '   ').expect(400);
    await save(ctx.olive, 42).expect(400);
    await save(ctx.olive, 'x'.repeat(101)).expect(413);
    await save(ctx.olive, 'x'.repeat(100)).expect(201);
});

test('each user saves to their own chosen stash', async () => {
    const ctx = await setup();
    await chosen(ctx.olive);
    await stashOf(ctx.sam, 'sams-clip-main').expect(201);
    await choose(ctx.sam, 'sams-clip-main').expect(200);
    const olive = await save(ctx.olive, 'olive text', 'Chrome Windows').expect(201);
    const sam = await save(ctx.sam, 'sam text', 'Chrome Windows').expect(201);
    assert.equal(olive.body.slug, 'olives-clip-main');
    assert.equal(sam.body.slug, 'sams-clip-main');
    assert.deepEqual((await noteList(ctx.olive, 'olives-clip-main')).map(i => i.text), ['olive text']);
});

test('saving before a stash is chosen says so', async () => {
    const ctx = await setup();
    const refused = await save(ctx.olive, 'no place for it').expect(409);
    assert.equal(refused.body.needsStash, true);
});

// ---- what the pages call the two directions ----

test('the pages name the two directions "Copy from stash to clipboard" and "Copy from clipboard to stash", in Options, the phone menu and My stashes', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', name), 'utf8');
    const stash = read('stash.html');
    assert.match(stash, /id="autoCopyInput" \/> Copy from stash to clipboard/);
    assert.match(stash, /id="clipToStashInput" \/> Copy from clipboard to stash/);
    const more = read('stash-more.js');
    assert.ok(more.includes("'Copy from stash to clipboard'") && more.includes("'Copy from clipboard to stash'"));
    // My stashes offers the same switch in each stash's menu; there is no separate card for it
    assert.ok(read('account.js').includes("{ label: 'Copy from clipboard to stash', icon: CLIPBOARD_PATHS, onClick: function () { saveClipboardHere(stash); } }"));
    assert.doesNotMatch(read('account.html'), /clipboardCard/);
    // The old mirror-image names are gone from the pages
    for (const name of ['stash.html', 'stash-more.js', 'stash-options.js', 'clipboard.js', 'account.js', 'account.html']) {
        assert.doesNotMatch(read(name), /Copy clipboard to stash|Auto-copy new notes|Save my clipboard here/, name);
    }
    // No page talks about a "Clipboard stash" any more
    for (const name of ['account.html', 'account.js', 'stash-core.js', 'stash-options.js', 'clipboard.js']) assert.doesNotMatch(read(name), /Clipboard stash/, name);
});

// ---- only the display name is shown; the stash's name is on hover and copied on click ----

test('a stash with a display name shows only that name: its own name is on hover, and a click on the stash title copies it', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', name), 'utf8');
    // No second, small copy of the name next to the display name on any page
    assert.doesNotMatch(read('stash.html'), /id="stashKey"/);
    for (const name of ['stash-core.js', 'account.js', 'share.js']) assert.doesNotMatch(read(name), /stashKey|follow-key|share-target-key/, name);
    // The stash page: the title carries the name as its tooltip and copies it on click or Enter
    const core = read('stash-core.js');
    assert.ok(core.includes("$('stashTitle').title = slug"));
    assert.ok(core.includes("$('stashTitle').addEventListener('click', copyStashName)"));
    assert.ok(core.includes('copyText(slug)'));
    assert.match(read('stash.html'), /id="stashTitle"[^>]*tabindex="0" role="button"/);
    // Lists and the share page: the name is the tooltip of the display name
    assert.ok(read('account.js').includes('open.title = stash.slug'));
    assert.ok(read('share.js').includes('shownName.title = target.slug'));
    assert.ok(read('account-nav.js').includes("stash.label + ' (' + stash.slug + ')'"));
});
