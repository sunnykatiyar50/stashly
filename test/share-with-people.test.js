// Sharing a stash with named people: they open it signed in, without the password, with the access the owner chose.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';
const STASH_PASSWORD = 'stash password one';

async function setup(names = ['olive', 'sam', 'robin']) {
    const ctx = makeApp({ adminPassword: ADMIN });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    for (const username of names) await root.post('/api/admin/users').send({ username, password: PASSWORD, role: 'user' }).expect(201);
    const agents = {};
    for (const username of names) {
        agents[username] = request.agent(ctx.app);
        await agents[username].post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
    }
    return { ...ctx, root, ...agents };
}

// Olive's password-protected stash with one note
async function lockedStash(ctx, slug = 'olives-locked-stash') {
    await ctx.olive.post('/api/stashes').send({ slug, password: STASH_PASSWORD }).expect(201);
    await ctx.olive.post(`/api/stashes/${slug}/notes`).send({ text: 'for the team' }).expect(201);
    return `/api/stashes/${slug}`;
}

const share = (agent, base, username, role = 'full') => agent.put(`${base}/members`).send({ username, role });

test('the owner shares a stash by username and the person opens it without the password', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    // Before: sam is locked out like anyone
    await ctx.sam.get(base).expect(401);

    const added = await share(ctx.olive, base, 'Sam', 'full').expect(201);
    assert.equal(added.body.member.username, 'sam');
    assert.equal(added.body.member.role, 'full');

    const opened = await ctx.sam.get(base).expect(200);
    assert.equal(opened.body.role, 'full');
    assert.equal(opened.body.items[0].text, 'for the team');
    await ctx.sam.post(`${base}/notes`).send({ text: 'from sam' }).expect(201);
    // Not a manager: no settings, no sharing
    assert.equal(opened.body.canManage, false);
    await share(ctx.sam, base, 'robin').expect(403);
    await ctx.sam.put(`${base}/private`).send({ private: true }).expect(403);
    await ctx.sam.delete(base).expect(403);

    // Someone else is still locked out
    await ctx.robin.get(base).expect(401);
    assert.deepEqual((await ctx.olive.get(`${base}/members`).expect(200)).body.members.map(m => [m.username, m.role]), [['sam', 'full']]);
});

test('read-only people can read but not change anything', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam', 'view').expect(201);
    const opened = await ctx.sam.get(base).expect(200);
    assert.equal(opened.body.role, 'view');
    await ctx.sam.post(`${base}/notes`).send({ text: 'nope' }).expect(403);
    await ctx.sam.delete(`${base}/items/${opened.body.items[0].id}`).expect(403);
    // Changing the role takes effect at once
    await share(ctx.olive, base, 'sam', 'full').expect(200);
    await ctx.sam.post(`${base}/notes`).send({ text: 'now allowed' }).expect(201);
});

test('the access holds through a password change, unlike a follow, and ends only when the owner removes the person', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam').expect(201);
    await ctx.sam.get(base).expect(200);

    await ctx.olive.post(`${base}/password`).send({ newPassword: 'a brand new password' }).expect(200);
    await ctx.sam.get(base).expect(200);
    await ctx.olive.post(`${base}/sign-out-others`).expect(200);
    await ctx.sam.get(base).expect(200);

    await ctx.olive.delete(`${base}/members/sam`).expect(200);
    await ctx.sam.get(base).expect(401);
    await ctx.olive.delete(`${base}/members/sam`).expect(404);
});

test('a shared stash shows in My stashes with its role; removing the person takes it out', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam', 'view').expect(201);
    const mine = (await ctx.sam.get('/api/me/stashes').expect(200)).body.stashes;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].slug, 'olives-locked-stash');
    assert.equal(mine[0].role, 'view');
    assert.equal(mine[0].shared, true);
    assert.equal(mine[0].owned, false);
    assert.equal(mine[0].needsPassword, false);
    // It stays there when the password changes
    await ctx.olive.post(`${base}/password`).send({ newPassword: 'a brand new password' }).expect(200);
    assert.equal((await ctx.sam.get('/api/me/stashes').expect(200)).body.stashes[0].needsPassword, false);

    await ctx.olive.delete(`${base}/members/sam`).expect(200);
    assert.deepEqual((await ctx.sam.get('/api/me/stashes').expect(200)).body.stashes, []);
});

test('a person who also follows with the password keeps that follow when the sharing is removed', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await ctx.sam.post('/api/me/stashes').send({ slug: 'olives-locked-stash', password: STASH_PASSWORD }).expect(200);
    await share(ctx.olive, base, 'sam').expect(201);
    await ctx.olive.delete(`${base}/members/sam`).expect(200);
    // Their own follow still works while the password is unchanged
    await ctx.sam.get(base).expect(200);
});

test('private stashes open for the people they are shared with, and for nobody else', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await ctx.olive.put(`${base}/private`).send({ private: true }).expect(200);
    await ctx.sam.get(base).expect(404);
    await share(ctx.olive, base, 'sam', 'view').expect(201);
    assert.equal((await ctx.sam.get(base).expect(200)).body.role, 'view');
    await ctx.robin.get(base).expect(404);
    assert.equal((await ctx.sam.get('/api/me/stashes').expect(200)).body.stashes.length, 1);
    // Someone who only knows the password is still shut out while it is private
    const guest = request.agent(ctx.app);
    await guest.post(`${base}/unlock`).send({ password: STASH_PASSWORD }).expect(404);
    await ctx.olive.delete(`${base}/members/sam`).expect(200);
    await ctx.sam.get(base).expect(404);
});

test('someone who is not signed in can still open a password stash with the password', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam').expect(201);
    const guest = request.agent(ctx.app);
    await guest.get(base).expect(401);
    await guest.post(`${base}/unlock`).send({ password: STASH_PASSWORD }).expect(200);
    await guest.get(base).expect(200);
});

test('only an existing active account can be added, never yourself, and a role has to be named', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    const missing = await share(ctx.olive, base, 'nobody-here').expect(404);
    assert.match(missing.body.error, /no active account/);
    // A disabled account answers the same way
    const sam = (await ctx.root.get('/api/admin/users').expect(200)).body.users.find(u => u.username === 'sam');
    await ctx.root.patch(`/api/admin/users/${sam.id}`).send({ disabled: true }).expect(200);
    assert.deepEqual((await share(ctx.olive, base, 'sam').expect(404)).body, missing.body);
    await share(ctx.olive, base, 'olive').expect(400);
    await share(ctx.olive, base, 'robin', 'owner').expect(400);
    await ctx.olive.put(`${base}/members`).send({ role: 'full' }).expect(400);
});

test('a stash with no owner and a Clipboard stash cannot be shared', async () => {
    const ctx = await setup();
    await request(ctx.app).post('/api/stashes').send({ slug: 'a-guest-stash-name' }).expect(201);
    const guest = await share(ctx.olive, '/api/stashes/a-guest-stash-name', 'sam').expect(403);
    assert.match(guest.body.error, /no owner/);
    const clip = (await ctx.olive.post('/api/me/clipboard').expect(201)).body;
    const refused = await share(ctx.olive, `/api/stashes/${clip.slug}`, 'sam').expect(403);
    assert.match(refused.body.error, /only for you/);
});

test('a stash can be shared with at most 20 people', async () => {
    const ctx = await setup(['olive']);
    const base = await lockedStash(ctx);
    for (let i = 1; i <= 21; i++) {
        ctx.db.prepare("INSERT INTO users (username, password_hash, password_salt, role, created_at) VALUES (?, 'h', 's', 'user', '2026-01-01T00:00:00Z')").run(`person${String(i).padStart(2, '0')}`);
    }
    for (let i = 1; i <= 20; i++) await share(ctx.olive, base, `person${String(i).padStart(2, '0')}`).expect(201);
    const over = await share(ctx.olive, base, 'person21').expect(409);
    assert.match(over.body.error, /at most 20/);
    // Changing the role of someone already on the list is fine at the cap
    await share(ctx.olive, base, 'person01', 'view').expect(200);
    assert.equal((await ctx.olive.get(`${base}/members`).expect(200)).body.members.length, 20);
});

test('a person leaves a shared stash by unfollowing it', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam').expect(201);
    await ctx.sam.delete('/api/me/stashes/olives-locked-stash').expect(200);
    await ctx.sam.get(base).expect(401);
    assert.deepEqual((await ctx.olive.get(`${base}/members`).expect(200)).body.members, []);
});

test('deleting an account takes it off every list it was on', async () => {
    const ctx = await setup();
    const base = await lockedStash(ctx);
    await share(ctx.olive, base, 'sam').expect(201);
    const sam = (await ctx.root.get('/api/admin/users').expect(200)).body.users.find(u => u.username === 'sam');
    await ctx.root.delete(`/api/admin/users/${sam.id}`).expect(200);
    assert.deepEqual((await ctx.olive.get(`${base}/members`).expect(200)).body.members, []);
});

// ---- the "share with" suggestions ----

test('suggestions: signed in only, two characters or more, at most five, active accounts, never yourself, only names', async () => {
    const ctx = await setup(['olive', 'sam', 'samantha', 'sammy', 'samuel', 'samira', 'samson', 'sally']);
    await request(ctx.app).get('/api/me/users/suggest?q=sam').expect(401);
    assert.deepEqual((await ctx.olive.get('/api/me/users/suggest?q=s').expect(200)).body, { users: [] });
    assert.deepEqual((await ctx.olive.get('/api/me/users/suggest').expect(200)).body, { users: [] });

    const found = (await ctx.olive.get('/api/me/users/suggest?q=SAM').expect(200)).body.users;
    assert.equal(found.length, 5);
    assert.deepEqual(found.map(u => u.username), ['sam', 'samantha', 'samira', 'sammy', 'samson']);
    assert.deepEqual(Object.keys(found[0]).sort(), ['displayName', 'username']);
    // Never the person asking
    assert.ok(!(await ctx.olive.get('/api/me/users/suggest?q=ol').expect(200)).body.users.some(u => u.username === 'olive'));
    assert.deepEqual((await ctx.sam.get('/api/me/users/suggest?q=sam').expect(200)).body.users.map(u => u.username), ['samantha', 'samira', 'sammy', 'samson', 'samuel']);
    // It matches the start of a username, not the middle, and the wildcard characters are not wildcards
    assert.deepEqual((await ctx.olive.get('/api/me/users/suggest?q=ally').expect(200)).body, { users: [] });
    assert.deepEqual((await ctx.olive.get('/api/me/users/suggest?q=%25%25').expect(200)).body, { users: [] });
    assert.deepEqual((await ctx.olive.get('/api/me/users/suggest?q=s_').expect(200)).body, { users: [] });
    // A disabled account is not suggested
    const samira = (await ctx.root.get('/api/admin/users').expect(200)).body.users.find(u => u.username === 'samira');
    await ctx.root.patch(`/api/admin/users/${samira.id}`).send({ disabled: true }).expect(200);
    assert.ok(!(await ctx.olive.get('/api/me/users/suggest?q=sam').expect(200)).body.users.some(u => u.username === 'samira'));
});

test('an older database gets the sharing table, empty', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { DatabaseSync } = require('node:sqlite');
    const { connect } = require('../src/database/sqlite');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stashly-members-'));
    try {
        const file = path.join(dir, 'old.sqlite');
        connect(file).close();
        const raw = new DatabaseSync(file);
        raw.exec('DROP TABLE stash_members');
        raw.exec('PRAGMA user_version = 16');
        raw.close();
        const db = connect(file);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stash_members').get().n, 0);
        db.close();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
