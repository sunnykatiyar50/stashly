// Export my stashes (home page): GET /api/me/export makes one zip of several stashes, a folder for each, from the stashes the person
// can read: their own, shared with them, and followed ones they still have the password for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { makeApp, PNG } = require('./helpers/app');
const { unzip, binary } = require('./helpers/unzip');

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
    const stash = async (agent, slug, notes = []) => {
        await agent.post('/api/stashes').send({ slug }).expect(201);
        for (const text of notes) await agent.post(`/api/stashes/${slug}/notes`).send({ title: text, text }).expect(201);
    };
    const exportOf = (agent, query = '') => agent.get(`/api/me/export${query}`).buffer(true).parse(binary);
    return { ...ctx, root, signedIn, stash, exportOf };
}

const names = files => [...files.keys()].sort();

test('without a pick it exports every stash you can read, a folder each, with an index at the top', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await t.stash(sam, 'sams-one', ['first note']);
    await t.stash(sam, 'sams-two', ['second note']);
    const res = await t.exportOf(sam).expect(200);
    assert.equal(res.headers['content-type'], 'application/zip');
    assert.match(res.headers['content-disposition'], /^attachment; filename="stashly-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    assert.match(res.headers['cache-control'], /no-store/);
    const files = unzip(res.body);
    const list = names(files);
    assert.ok(list.includes('stashly-export.json'));
    assert.ok(list.includes('sams-one/stash.json') && list.includes('sams-two/stash.json'));
    assert.ok(list.some(n => /^sams-one\/notes\/\d+-first note\.txt$/.test(n)));
    const body = Buffer.from(files.get(list.find(n => /^sams-two\/notes\//.test(n)))).toString('utf8');
    assert.equal(body, 'second note');
    // The folder's own stash.json is what a single export holds (its paths are relative to the folder)
    const manifest = JSON.parse(files.get('sams-one/stash.json').toString('utf8'));
    assert.equal(manifest.slug, 'sams-one');
    assert.ok(manifest.items[0].path.startsWith('notes/'));
    const index = JSON.parse(files.get('stashly-export.json').toString('utf8'));
    assert.deepEqual(index.stashes.map(s => [s.slug, s.folder, s.owned, s.items]).sort(), [['sams-one', 'sams-one', true, 1], ['sams-two', 'sams-two', true, 1]]);
});

test('?stash= picks some, and files come out byte for byte', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await t.stash(sam, 'keep-this', ['text']);
    await t.stash(sam, 'leave-this', ['other']);
    const up = await sam.post('/api/stashes/keep-this/files').set('X-File-Name', 'shot.png').set('Content-Type', 'application/octet-stream').send(PNG).expect(201);
    const files = unzip((await t.exportOf(sam, '?stash=keep-this').expect(200)).body);
    assert.ok(names(files).every(n => n === 'stashly-export.json' || n.startsWith('keep-this/')));
    assert.ok(files.get(`keep-this/files/${up.body.id}-shot.png`).equals(PNG));
    // Several, repeated
    const both = unzip((await t.exportOf(sam, '?stash=keep-this&stash=leave-this').expect(200)).body);
    assert.ok(both.has('leave-this/stash.json') && both.has('keep-this/stash.json'));
});

test('a stash that is not yours to read is refused, and nothing is told about it', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    const olive = await t.signedIn('olive');
    await t.stash(sam, 'sams-vault', ['mine']);
    await t.stash(olive, 'olives-vault', ['hers']);
    await olive.put('/api/stashes/olives-vault/access').send({ mode: 'private' }).expect(200);
    // Not in the list, not exportable by name, and the answer is the same as for a stash that does not exist
    const secret = await t.exportOf(sam, '?stash=olives-vault').expect(404);
    const nothing = await t.exportOf(sam, '?stash=no-such-stash-at-all').expect(404);
    assert.equal(secret.body.toString(), nothing.body.toString());
    await t.exportOf(sam, '?stash=sams-vault&stash=olives-vault').expect(404);
    await t.exportOf(sam, '?stash=').expect(404);
    // Everything: only sam's own
    const files = unzip((await t.exportOf(sam).expect(200)).body);
    assert.ok(names(files).every(n => !n.startsWith('olives-vault')));
    // Signed out
    await t.exportOf(request(t.app)).expect(401);
});

test('stashes shared with you are included, read only ones too', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    const olive = await t.signedIn('olive');
    await t.stash(olive, 'olives-shared', ['for sam']);
    await olive.put('/api/stashes/olives-shared/members').send({ username: 'sam', role: 'view' }).expect(201);
    await olive.put('/api/stashes/olives-shared/access').send({ mode: 'people' }).expect(200);
    const files = unzip((await t.exportOf(sam).expect(200)).body);
    assert.ok(files.has('olives-shared/stash.json'));
    const index = JSON.parse(files.get('stashly-export.json').toString('utf8'));
    assert.deepEqual(index.stashes.map(s => [s.slug, s.owned, s.access]), [['olives-shared', false, 'read only']]);
});

test('burn-after-reading notes are never exported, and a person with nothing gets a plain answer', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await t.exportOf(sam).expect(404).expect(res => assert.match(res.body.toString(), /no stash to export/));
    await t.stash(sam, 'burners', ['kept']);
    await sam.post('/api/stashes/burners/notes').set('Content-Type', 'text/plain').set('X-Burn-After-Read', '1').send('burn me').expect(201);
    const files = unzip((await t.exportOf(sam).expect(200)).body);
    const all = [...files.values()].map(b => b.toString('utf8')).join('\n');
    assert.ok(!all.includes('burn me'));
});

test('the single-stash export still works the same way', async () => {
    const t = await setup();
    const sam = await t.signedIn('sam');
    await t.stash(sam, 'single', ['one']);
    const files = unzip((await sam.get('/api/stashes/single/export').buffer(true).parse(binary).expect(200)).body);
    assert.ok(files.has('stash.json'));
    assert.ok(names(files).some(n => n.startsWith('notes/')));
});

test('the home page has the button and dialog, shown only when signed in, and the script is plain', () => {
    const view = file => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', file), 'utf8');
    const html = view('account.html');
    assert.match(html, /id="exportButton"[^>]*\bhidden\b/);
    assert.ok(html.includes('id="exportDialog"') && html.includes('src="/home-export.js"'));
    assert.ok(view('account.js').includes("'logoutButton', 'exportButton'"));
    const script = view('home-export.js');
    assert.ok(!script.includes('innerHTML'));
    assert.ok(script.includes('/api/me/export'));
});
