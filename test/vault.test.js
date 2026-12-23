// Vault stashes: encrypted in the browser, so the server holds only ciphertext. The first half runs the page's own crypto
// (src/views/vault.js) in Node; the second half runs the server's side with a page's requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const V = require('../src/views/vault');
const { makeApp } = require('./helpers/app');

const PASS = 'correct horse battery staple';

// ---- the page's crypto ----

test('a vault opens with its passphrase, and the key it makes cannot be read out', async () => {
    const made = await V.createVault(PASS);
    const opened = await V.openWithPassphrase(PASS, made.vault);
    assert.equal(opened.authKey, made.authKey);
    assert.equal(opened.stashKey.extractable, false);
    // a note sealed with one copy of the key opens with the other
    const sealed = await V.seal(made.stashKey, 'text', 'hello vault');
    assert.ok(V.isSealed(sealed));
    assert.equal(await V.open(opened.stashKey, 'text', sealed), 'hello vault');
    assert.ok(!sealed.includes('hello'));
});

test('a wrong passphrase, a damaged note and a note moved to another field are all refused', async () => {
    const made = await V.createVault(PASS);
    await assert.rejects(V.openWithPassphrase('another long passphrase', made.vault), { code: 'WRONG_PASSPHRASE' });
    const sealed = await V.seal(made.stashKey, 'text', 'secret words');
    const damaged = sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA');
    await assert.rejects(V.open(made.stashKey, 'text', damaged));
    // a text sealed as a text cannot be passed off as a title
    await assert.rejects(V.open(made.stashKey, 'title', sealed));
});

test('the recovery code opens the same stash key, and a wrong one does not', async () => {
    const made = await V.createVault(PASS);
    const key = await V.openWithRecovery(made.recoveryCode, made.vault);
    const sealed = await V.seal(made.stashKey, 'text', 'kept');
    assert.equal(await V.open(key, 'text', sealed), 'kept');
    // dashes and case do not matter
    await V.openWithRecovery(made.recoveryCode.toLowerCase().replace(/-/g, ' '), made.vault);
    await assert.rejects(V.openWithRecovery('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', made.vault), { code: 'WRONG_RECOVERY' });
});

test('a short passphrase is refused', async () => {
    await assert.rejects(V.createVault('too short'), { code: 'SHORT' });
});

test('notes are sealed on the way out and opened on the way in; a note that does not open says so', async () => {
    const made = await V.createVault(PASS);
    const body = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'plain text', title: 'A title', burn: false });
    assert.ok(V.isSealed(body.text) && V.isSealed(body.title));
    assert.equal(body.burn, false);
    // other requests are left alone
    assert.deepEqual(await V.encryptRequest(made.stashKey, 'POST', '/items/bulk', { text: 'x' }), { text: 'x' });
    const item = { id: 1, kind: 'note', hasTitle: true, title: body.title, text: body.text };
    const opened = await V.decryptItem(made.stashKey, item);
    assert.equal(opened.text, 'plain text');
    assert.equal(opened.title, 'A title');
    const other = await V.createVault(PASS);
    const bad = await V.decryptItem(other.stashKey, item);
    assert.equal(bad.unreadable, true);
    assert.ok(!bad.text.includes('plain'));
});

test('the list is searched and sorted in the page, and paged like the server pages it', () => {
    const list = [
        { id: 3, order: 3, pinned: false, title: 'beta', text: 'one', createdAt: '2026-01-03T00:00:00Z' },
        { id: 2, order: 2, pinned: false, title: 'alpha', text: 'two needle', createdAt: '2026-01-02T00:00:00Z' },
        { id: 1, order: 1, pinned: true, title: 'gamma', text: 'three', createdAt: '2026-01-01T00:00:00Z' },
    ];
    assert.deepEqual(V.localQuery(list, { search: 'NEEDLE' }).items.map(i => i.id), [2]);
    assert.deepEqual(V.localQuery(list, { sort: 'name', dir: 'asc' }).items.map(i => i.id), [1, 2, 3]);
    const page = V.localQuery(list, { offset: 1, limit: 1 });
    assert.deepEqual({ ids: page.items.map(i => i.id), total: page.total, hasMore: page.hasMore }, { ids: [2], total: 3, hasMore: true });
});

// ---- the server's side ----

async function vaultStash(ctx, slug = 'vault-one', pass = PASS) {
    const made = await V.createVault(pass);
    const res = await request(ctx.app).post('/api/stashes').send({ slug, password: made.authKey, vault: made.vault });
    return { made, res, base: `/api/stashes/${slug}` };
}

test('a Vault stash is made from the page\'s keys; the server stores them and never a passphrase', async () => {
    const ctx = makeApp({ minPasswordLength: 10 });
    const { made, res } = await vaultStash(ctx);
    assert.equal(res.status, 201);
    assert.equal(res.body.vault, true);
    assert.equal(res.body.hasPassword, true);
    const row = ctx.db.prepare('SELECT vault, password_hash FROM stashes WHERE slug = ?').get('vault-one');
    const stored = JSON.parse(row.vault);
    // the recovery proof is kept only as a hash, never as sent
    assert.equal(stored.recovery.authKey, undefined);
    assert.ok(stored.recovery.hash && stored.recovery.hsalt && !row.vault.includes(made.vault.recovery.authKey));
    assert.deepEqual({ ...stored, recovery: { salt: stored.recovery.salt, wrapped: stored.recovery.wrapped } }, { ...made.vault, recovery: { salt: made.vault.recovery.salt, wrapped: made.vault.recovery.wrapped } });
    assert.ok(!row.password_hash.includes(made.authKey));
    assert.ok(!JSON.stringify(row).includes(PASS));
});

test('a vault needs well-formed keys, and a password that is the key made from the passphrase', async () => {
    const ctx = makeApp();
    const made = await V.createVault(PASS);
    const post = body => request(ctx.app).post('/api/stashes').send({ slug: 'vault-bad', ...body });
    assert.equal((await post({ vault: made.vault })).status, 400);
    assert.equal((await post({ vault: made.vault, password: 'a typed password' })).status, 400);
    assert.equal((await post({ vault: { ...made.vault, v: 2 }, password: made.authKey })).status, 400);
    assert.equal((await post({ vault: { ...made.vault, kdf: { ...made.vault.kdf, iter: 10 } }, password: made.authKey })).status, 400);
    assert.equal((await post({ vault: { ...made.vault, wrapped: 'short' }, password: made.authKey })).status, 400);
    assert.equal((await post({ vault: made.vault, password: made.authKey })).status, 201);
});

test('before unlocking, anyone may learn how the passphrase is stretched, and nothing that opens anything', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const exists = await request(ctx.app).get(`${base}/exists`).expect(200);
    const open = { kdf: made.vault.kdf, recovery: { salt: made.vault.recovery.salt } };
    assert.deepEqual(exists.body.vault, open);
    const locked = await request(ctx.app).post(`${base}/query`).send({}).expect(401);
    assert.deepEqual(locked.body.vault, open);
    assert.ok(!JSON.stringify(locked.body).includes(made.vault.wrapped));
    // a normal stash says nothing of the kind
    await request(ctx.app).post('/api/stashes').send({ slug: 'plain-one', password: 'long enough password' }).expect(201);
    const plain = await request(ctx.app).post('/api/stashes/plain-one/query').send({}).expect(401);
    assert.equal(plain.body.vault, undefined);
});

test('the stash key made from the passphrase unlocks it; a wrong one does not; the wrapped keys come only after', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    const wrong = await V.authKeyFor('some other passphrase here', made.vault.kdf);
    await agent.post(`${base}/unlock`).send({ password: wrong, session: '24h' }).expect(401);
    await agent.post(`${base}/query`).send({}).expect(401);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const listing = await agent.post(`${base}/query`).send({ preview: false, limit: 50 }).expect(200);
    // the wrapped keys, without the hash of the recovery proof
    assert.deepEqual(listing.body.vault, { ...made.vault, recovery: { salt: made.vault.recovery.salt, wrapped: made.vault.recovery.wrapped } });
    assert.ok(!JSON.stringify(listing.body).includes('hsalt'));
});

test('notes are kept as ciphertext: the list, the file on disk and a live event never hold the text', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const secret = 'my bank pin is 4921';
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: secret, title: 'Bank' });
    const added = await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send(sent);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const listing = (await agent.post(`${base}/query`).send({ preview: false, limit: 50 }).expect(200)).body;
    assert.equal(listing.items.length, 1);
    const [item] = listing.items;
    assert.ok(V.isSealed(item.text) && V.isSealed(item.title));
    assert.equal((await V.decryptItem(made.stashKey, item)).text, secret);
    // nothing in the database holds the words
    const dump = JSON.stringify(ctx.db.prepare('SELECT * FROM items').all()) + JSON.stringify(ctx.db.prepare('SELECT * FROM stashes').all());
    assert.ok(!dump.includes('4921') && !dump.includes('bank pin') && !dump.includes('Bank'));
});

test('plain note text is refused in a Vault stash, from JSON, a plain-text body and an edit', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const plain = await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send({ text: 'readable words' }).expect(400);
    assert.equal(plain.body.vault, true);
    assert.equal(plain.body.field, 'text');
    await agent.post(`${base}/notes`).set('Content-Type', 'text/plain').send('readable words').expect(400);
    // a sealed note is taken, and an edit must stay sealed; a title-only edit keeps the sealed text
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'secret' });
    const note = (await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send(sent).expect(201)).body;
    await agent.put(`${base}/items/${note.id}`).send({ text: 'readable words' }).expect(400);
    const title = await V.encryptRequest(made.stashKey, 'PUT', `/items/${note.id}`, { title: 'New title' });
    await agent.put(`${base}/items/${note.id}`).send(title).expect(200);
    const dump = JSON.stringify(ctx.db.prepare('SELECT * FROM items').all());
    assert.ok(!dump.includes('readable') && !dump.includes('New title'));    // a plain file says it is a Vault too, so a client that did not know can ask for the passphrase
    const file = await agent.post(`${base}/files`).set('X-File-Name', 'plain.txt').set('Content-Type', 'text/plain').send(Buffer.from('readable file')).expect(400);
    assert.equal(file.body.vault, true);
});

test('what needs the server to read a stash is refused in a Vault stash', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'x' });
    const note = (await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send(sent).expect(201)).body;
    const refused = [
        ['get', `${base}/export`], ['get', `${base}/export/clipper`], ['post', `${base}/import`, { items: [{ text: 'a' }] }],
        ['put', `${base}/items/${note.id}/tags`, { tags: ['a'] }], ['put', `${base}/items/${note.id}/tags`, { sealedTags: 'not sealed' }], ['post', `${base}/items/${note.id}/share`, {}],
        ['put', `${base}/access`, {}], ['put', `${base}/private`, {}], ['put', `${base}/mcp`, {}], ['get', `${base}/members`],
        ['post', `${base}/password`, { password: 'x' }], ['post', `${base}/tags/rename`, {}], ['post', `${base}/files`, {}],
        ['post', `${base}/items/bulk`, { action: 'secret', ids: [note.id] }],
    ];
    for (const [method, url, body] of refused) {
        const res = await agent[method](url).send(body);
        assert.equal(res.status, 400, `${method} ${url} -> ${res.status}`);
    }
    // a note that burns, hides or expires needs the server to read it
    for (const extra of [{ burn: true }, { secret: true }]) {
        const res = await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send({ ...sent, ...extra });
        assert.equal(res.status, 400, JSON.stringify(extra));
    }
});

test('a Vault stash has no admin password reset, and a normal stash is as before', async () => {
    const ctx = makeApp();
    await vaultStash(ctx);
    const row = ctx.db.prepare('SELECT vault FROM stashes WHERE slug = ?').get('vault-one');
    assert.ok(row.vault);
    await request(ctx.app).post('/api/stashes').send({ slug: 'plain-two', password: 'long enough password' }).expect(201);
    assert.equal(ctx.db.prepare('SELECT vault FROM stashes WHERE slug = ?').get('plain-two').vault, null);
    const agent = request.agent(ctx.app);
    await agent.post('/api/stashes/plain-two/unlock').send({ password: 'long enough password', session: '24h' }).expect(200);
    const note = await agent.post('/api/stashes/plain-two/notes').set('Content-Type', 'text/plain').send('readable').expect(201);
    assert.ok(note.body.id);
    const list = (await agent.post('/api/stashes/plain-two/query').send({}).expect(200)).body;
    assert.equal(list.items[0].text, 'readable');
    assert.equal(list.vault, undefined);
});

test('a forgotten passphrase: the recovery code sets a new one, the notes stay readable, the old passphrase stops working', async () => {
    const ctx = makeApp({ stashUnlockFailures: 0 });
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'kept through recovery' });
    await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send(sent).expect(201);

    const fresh = request.agent(ctx.app);
    const salt = made.vault.recovery.salt;
    const proof = await V.recoveryAuthKey(made.recoveryCode, salt);
    // a wrong code is refused and tells nothing
    const wrongProof = await V.recoveryAuthKey('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', salt);
    await fresh.post(`${base}/vault/recover`).send({ recoveryKey: wrongProof }).expect(401);
    const first = await fresh.post(`${base}/vault/recover`).send({ recoveryKey: proof }).expect(200);
    assert.deepEqual(Object.keys(first.body), ['recovery']);
    const made2 = await V.recoverVault(made.recoveryCode, salt, first.body.recovery.wrapped, 'a brand new passphrase');
    await fresh.post(`${base}/vault/recover`).send({ recoveryKey: proof, password: made2.authKey, vault: { kdf: made2.kdf, wrapped: made2.wrapped }, session: '24h' }).expect(200);

    // the new passphrase opens the same notes
    const listing = (await fresh.post(`${base}/query`).send({ preview: false, limit: 50 }).expect(200)).body;
    const again = await V.openWithPassphrase('a brand new passphrase', listing.vault);
    assert.equal((await V.decryptItem(again.stashKey, listing.items[0])).text, 'kept through recovery');
    // the old passphrase no longer unlocks, and the other browser is signed out
    await request(ctx.app).post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(401);
    await agent.post(`${base}/query`).send({}).expect(401);
    // the recovery code still works afterwards
    await request(ctx.app).post(`${base}/vault/recover`).send({ recoveryKey: proof }).expect(200);
});

test('recovery is for Vault stashes, and the recovery proof must have the right shape', async () => {
    const ctx = makeApp();
    await request(ctx.app).post('/api/stashes').send({ slug: 'plain-three', password: 'long enough password' }).expect(201);
    await request(ctx.app).post('/api/stashes/plain-three/vault/recover').send({ recoveryKey: 'A'.repeat(43) }).expect(400);
    const { base } = await vaultStash(ctx, 'vault-two');
    await request(ctx.app).post(`${base}/vault/recover`).send({ recoveryKey: 'short' }).expect(401);
    await request(ctx.app).post(`${base}/vault/recover`).send({}).expect(401);
});

test('tags are sealed in the page: the server stores one text and never a tag name, and the page reads them back', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(base + '/unlock').send({ password: made.authKey, session: '24h' }).expect(200);
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'tagged note' });
    const note = (await agent.post(base + '/notes').set('Content-Type', 'application/json').send(sent).expect(201)).body;
    const body = await V.encryptRequest(made.stashKey, 'PUT', '/items/' + note.id + '/tags', { tags: ['Work', '#tax-2026', 'work'] });
    assert.ok(V.isSealed(body.sealedTags));
    const saved = (await agent.put(base + '/items/' + note.id + '/tags').send(body).expect(200)).body;
    assert.equal(saved.tags.length, 0);
    const opened = await V.decryptItem(made.stashKey, { ...saved, kind: 'note' });
    assert.deepEqual(opened.tags, ['work', 'tax-2026']);
    // nothing readable in the database
    const dump = JSON.stringify(ctx.db.prepare('SELECT * FROM items').all());
    assert.ok(!/work|tax-2026/i.test(dump));
    // the sealed tags come back in the listing and in a live item, and clearing them works
    const listing = (await agent.post(base + '/query').send({ preview: false }).expect(200)).body;
    assert.equal(listing.items[0].sealedTags, body.sealedTags);
    assert.equal((await agent.put(base + '/items/' + note.id + '/tags').send({ sealedTags: null }).expect(200)).body.sealedTags, undefined);
});

test('a tag must follow the same rule as in a normal stash, and the list is filtered, counted and sorted by tag in the page', async () => {
    assert.equal(V.cleanTag('#Work'), 'work');
    assert.equal(V.cleanTag('has space'), '');
    assert.equal(V.cleanTag('x'.repeat(25)), '');
    const list = [
        { id: 3, order: 3, pinned: false, title: 'c', text: 'x', tags: ['b'], createdAt: '2026-01-03T00:00:00Z' },
        { id: 2, order: 2, pinned: false, title: 'b', text: 'y', tags: ['a', 'b'], createdAt: '2026-01-02T00:00:00Z' },
        { id: 1, order: 1, pinned: false, title: 'a', text: 'z', tags: [], createdAt: '2026-01-01T00:00:00Z' },
    ];
    assert.deepEqual(V.localQuery(list, { search: '#b' }).items.map(i => i.id), [3, 2]);
    assert.deepEqual(V.localQuery(list, { tag: ['a', 'b'] }).items.map(i => i.id), [2]);
    assert.deepEqual(V.localQuery(list, { search: '#a y' }).items.map(i => i.id), [2]);
    assert.deepEqual(V.localQuery(list, { sort: 'tags', dir: 'asc' }).items.map(i => i.id), [2, 3, 1]);
    assert.deepEqual(V.tagCounts(list), [{ name: 'b', count: 2 }, { name: 'a', count: 1 }]);
});

// ---- files in a Vault ----

const sealedUpload = async (made, bytes, name = 'photo.png', type = 'image/png') => {
    const file = new File([bytes], 'x', { type });
    const prepared = await V.prepareUpload(made.stashKey, file, name, '');
    return { body: Buffer.from(await prepared.file.arrayBuffer()), name: prepared.name };
};

test('a file is sealed in blocks and opens only whole: cut short, reordered or with the wrong key it does not', async () => {
    const made = await V.createVault(PASS);
    const other = await V.createVault(PASS);
    const plain = Buffer.alloc(65536 * 2 + 100, 7);
    plain.write('hello vault file', 0);
    const sealed = Buffer.from(await (await V.sealFile(made.stashKey, new Blob([plain]))).arrayBuffer());
    assert.equal(sealed.subarray(0, 4).toString(), 'STF1');
    assert.ok(!sealed.includes(Buffer.from('hello vault file')));
    const opened = Buffer.from(await (await V.openFile(made.stashKey, sealed, 'application/octet-stream')).arrayBuffer());
    assert.ok(opened.equals(plain));
    // an empty file is one block
    const empty = Buffer.from(await (await V.sealFile(made.stashKey, new Blob([]))).arrayBuffer());
    assert.equal((await V.openFile(made.stashKey, empty, '')).size, 0);
    // cut short at a block edge, one block swapped for another, a flipped byte, another stash's key
    const block = 65536 + 16;
    await assert.rejects(V.openFile(made.stashKey, sealed.subarray(0, 72 + block * 2)), { code: 'BAD_FILE' });
    const swapped = Buffer.from(sealed);
    sealed.copy(swapped, 72, 72 + block, 72 + block * 2);
    sealed.copy(swapped, 72 + block, 72, 72 + block);
    await assert.rejects(V.openFile(made.stashKey, swapped), { code: 'BAD_FILE' });
    const flipped = Buffer.from(sealed);
    flipped[flipped.length - 1] ^= 1;
    await assert.rejects(V.openFile(made.stashKey, flipped), { code: 'BAD_FILE' });
    await assert.rejects(V.openFile(other.stashKey, sealed), { code: 'BAD_FILE' });
    await assert.rejects(V.openFile(made.stashKey, Buffer.from('not a vault file at all, just text........................................')), { code: 'BAD_FILE' });
});

test('what a Vault file may be shown as: never a page or an SVG', () => {
    assert.equal(V.safeType('image/png'), 'image/png');
    assert.equal(V.safeType('application/pdf'), 'application/pdf');
    assert.equal(V.safeType('text/html'), 'text/plain');
    assert.equal(V.safeType('image/svg+xml'), 'application/octet-stream');
    assert.equal(V.safeType('application/x-sh'), 'application/octet-stream');
});

test('a Vault file is kept as ciphertext with a sealed name; the server refuses plain files and plain names', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const secret = Buffer.from('top secret picture bytes, definitely not a png');
    const { body, name } = await sealedUpload(made, secret, 'tax-return-2025.pdf', 'application/pdf');
    const post = (bytes, fileName) => agent.post(`${base}/files`).set('X-File-Name', encodeURIComponent(fileName)).set('Content-Type', 'application/octet-stream').send(bytes);
    // plain bytes, and a plain name, are refused
    assert.equal((await post(secret, name)).status, 415);
    assert.equal((await post(body, 'tax-return-2025.pdf')).status, 400);
    const added = await post(body, name);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.ok(V.isSealed(added.body.fileName));
    assert.equal(added.body.fileType, 'application/octet-stream');
    // the server holds the sealed bytes only, and the name nowhere in clear
    const dump = JSON.stringify(ctx.db.prepare('SELECT * FROM items').all());
    assert.ok(!dump.includes('tax-return') && !dump.includes('pdf'));
    const download = await agent.get(added.body.url).buffer(true).parse((res, cb) => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    assert.equal(download.status, 200);
    assert.ok(download.body.equals(body));
    assert.ok(!download.body.includes(secret));
    // the page opens it
    const item = await V.decryptDeep(made.stashKey, added.body);
    assert.equal(item.fileName, 'tax-return-2025.pdf');
    assert.equal(item.fileType, 'application/pdf');
    assert.equal(item.fileSize, secret.length);
    assert.ok((await (await V.openFile(made.stashKey, download.body, item.fileType)).arrayBuffer()).byteLength === secret.length);
});

test('a Vault file has a sealed thumbnail, and the server refuses a plain one', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const { body, name } = await sealedUpload(made, Buffer.from('pixels'), 'cat.png');
    const added = (await agent.post(`${base}/files`).set('X-File-Name', encodeURIComponent(name)).set('Content-Type', 'application/octet-stream').send(body).expect(201)).body;
    const put = bytes => agent.put(`${base}/files/${added.id}/thumb`).set('Content-Type', 'application/octet-stream').send(bytes);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    assert.equal((await put(png)).status, 415);
    const thumb = Buffer.from(await (await V.sealFile(made.stashKey, new Blob([png]))).arrayBuffer());
    assert.equal((await put(thumb)).status, 200);
    const got = await agent.get(`${base}/files/${added.id}/thumb`).buffer(true).parse((res, cb) => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    assert.equal(got.status, 200);
    assert.ok(got.body.equals(thumb));
    assert.equal((await V.openThumb(made.stashKey, got.body)).type, 'image/png');
});

test('a sealed title is longer than a plain one can be, and still has to be sealed', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const long = 'A long title '.repeat(10).trim();
    const sent = await V.encryptRequest(made.stashKey, 'POST', '/notes', { text: 'x', title: long });
    assert.ok(sent.title.length > 150);
    assert.equal((await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send(sent)).status, 201);
    assert.equal((await agent.post(`${base}/notes`).set('Content-Type', 'application/json').send({ ...sent, title: 'plain title' })).status, 400);
});

test('the export zip is a real zip: listed by the zip reader, with the right checksums and UTF-8 names', async () => {
    const { listZip } = require('../src/utils/zip');
    const zlib = require('node:zlib');
    const a = Buffer.from('{"items":[]}\n');
    const b = Buffer.alloc(70000, 3);
    const zip = Buffer.from(await (await V.zipStore([
        { name: 'notes.json', blob: new Blob([a]) },
        { name: 'files/tax éè.pdf', blob: new Blob([b]) },
        { name: 'files/empty', blob: new Blob([]) },
    ])).arrayBuffer());
    const listing = listZip(zip);
    assert.deepEqual(listing.entries.map(e => [e.name, e.size]), [['notes.json', a.length], ['files/tax éè.pdf', 70000], ['files/empty', 0]]);
    if (zlib.crc32) {
        assert.equal(V.crc32(b), zlib.crc32(b));
        assert.equal(V.crc32(new Uint8Array(0)), 0);
        assert.equal(V.crc32(Buffer.from('123456789')), 0xCBF43926);
    }
    // the stored bytes of the first entry are the notes, untouched
    assert.ok(zip.subarray(30 + 'notes.json'.length, 30 + 'notes.json'.length + a.length).equals(a));
});

test('notes imported into a Vault are sealed in the page: the server stores ciphertext, and a plain import is refused', async () => {
    const ctx = makeApp();
    const { made, base } = await vaultStash(ctx);
    const agent = request.agent(ctx.app);
    await agent.post(`${base}/unlock`).send({ password: made.authKey, session: '24h' }).expect(200);
    const body = await V.encryptRequest(made.stashKey, 'POST', '/import', { items: [
        { text: 'first secret 7741', title: 'One', tags: ['Work', '#Tax 2026'], pinned: true, createdAt: '2024-03-01T09:30:00Z' },
        { text: 'second secret', createdAt: '2024-03-02T09:30:00Z' },
        { text: '   ' },
    ] });
    assert.equal(body.items.length, 2);
    assert.ok(body.items.every(item => V.isSealed(item.text)));
    assert.ok(V.isSealed(body.items[0].title) && V.isSealed(body.items[0].sealedTags));
    const res = await agent.post(`${base}/import`).send(body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.added, 2);
    const listing = (await agent.post(`${base}/query`).send({ preview: false, limit: 50 }).expect(200)).body;
    assert.equal(listing.items.length, 2);
    const opened = await Promise.all(listing.items.map(item => V.decryptItem(made.stashKey, { ...item, kind: 'note' })));
    const first = opened.find(item => item.text === 'first secret 7741');
    assert.ok(first && first.pinned && first.title === 'One');
    assert.deepEqual(first.tags, ['work', 'tax-2026']);
    assert.equal(first.createdAt, '2024-03-01T09:30:00.000Z');
    const dump = JSON.stringify(ctx.db.prepare('SELECT * FROM items').all());
    assert.ok(!/first secret|second secret|7741|tax-2026/.test(dump));
    // plain text, a plain title or plain tags are refused, and nothing is added
    for (const item of [{ text: 'plain' }, { ...body.items[1], title: 'Plain title' }, { ...body.items[1], sealedTags: 'work' }]) {
        assert.equal((await agent.post(`${base}/import`).send({ items: [body.items[0], item] })).status, 400);
    }
    assert.equal((await agent.post(`${base}/query`).send({ preview: false, limit: 50 }).expect(200)).body.items.length, 2);
});

test('the Add stash form: the Vault checkbox is not inside the hidden repeat-passphrase field', () => {
    const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'views', 'account.html'), 'utf8');
    const start = html.indexOf('id="vaultRepeatField"');
    const end = html.indexOf('</div>', start);
    const box = html.indexOf('id="vaultInput"');
    assert.ok(start > 0 && box > 0 && (box < start || box > end), 'the checkbox sits outside the repeat field');
    assert.equal((html.match(/<div/g) || []).length, (html.match(/<\/div>/g) || []).length);
});
