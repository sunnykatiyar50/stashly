const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';

async function setUp() {
    const ctx = makeApp({ adminPassword: ADMIN });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    await root.post('/api/admin/users').send({ username: 'sam', password: PASSWORD, role: 'user' }).expect(201);
    const sam = request.agent(ctx.app);
    await sam.post('/api/auth/login').send({ username: 'sam', password: 'wrong password here' }).expect(401);
    await sam.post('/api/auth/login').send({ username: 'sam', password: PASSWORD }).expect(200);
    return { ...ctx, root, sam };
}

const actions = body => body.entries.map(entry => entry.action);

test('a signed-in user sees what they did, with the address and browser, and no note text', async () => {
    const ctx = await setUp();
    await ctx.sam.post('/api/stashes').send({ slug: 'sams-open-one' }).expect(201);
    await ctx.sam.post('/api/stashes/sams-open-one/notes').set('User-Agent', 'TestBrowser/1.0').send({ text: 'very secret words' }).expect(201);

    const res = await ctx.sam.get('/api/me/activity').expect(200);
    assert.deepEqual(actions(res.body), ['Added a note', 'Created a stash', 'Signed in', 'Failed: signed in']);
    const added = res.body.entries[0];
    assert.equal(added.actor, 'sam');
    assert.equal(added.stash, 'sams-open-one');
    assert.equal(added.userAgent, 'TestBrowser/1.0');
    assert.ok(added.ip);
    assert.ok(!JSON.stringify(res.body).includes('very secret words'));
    assert.deepEqual(actions((await ctx.sam.get('/api/me/activity?q=note').expect(200)).body), ['Added a note']);
});

test('admins see what anyone did on public stashes, and nothing about protected ones', async () => {
    const ctx = await setUp();
    const guest = request(ctx.app);
    await guest.post('/api/stashes').send({ slug: 'open-to-all' }).expect(201);
    await guest.post('/api/stashes/open-to-all/notes').send({ text: 'hello' }).expect(201);
    await ctx.sam.post('/api/stashes').send({ slug: 'locked-away', password: 'hunter2hunter2' }).expect(201);
    await guest.delete('/api/stashes/open-to-all').expect(200);

    const res = await ctx.root.get('/api/admin/activity').expect(200);
    assert.deepEqual(actions(res.body), ['Deleted a stash', 'Added a note', 'Created a stash']);
    assert.ok(res.body.entries.every(entry => entry.actor === 'Guest' && entry.stash === 'open-to-all'));
    // The owner still sees their protected stash in their own list
    assert.ok((await ctx.sam.get('/api/me/activity').expect(200)).body.entries.some(entry => entry.stash === 'locked-away'));
});

test('the activity log is private: no guest reads it, no user reads the admin view, and old lines are pruned', async () => {
    const ctx = await setUp();
    await request(ctx.app).get('/api/me/activity').expect(401);
    await request(ctx.app).get('/api/admin/activity').expect(401);
    await ctx.sam.get('/api/admin/activity').expect(401);
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 91 * 86400000);
    ctx.activity.prune();
    assert.equal(ctx.model.db.prepare('SELECT COUNT(*) AS n FROM activity').get().n, 0);
});
