// Guest stashes (made by someone who is not signed in, so they have no owner): they last at most a week, take only the safe
// file types and are counted against their own limit, so guests can use the server but not fill it or keep things on it for
// good. Signed-in users are held to none of it, and their new stashes never expire by default. (The test helper switches
// these rules off for the older tests; they are switched back on here.)
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');
const { loadConfig } = require('../src/config');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BINARY = Buffer.from([1, 0, 2, 0, 255, 254]);

// The rules as a real server starts with them ("Never" allowed, guests at most 7 days, safe files only, 250 guest stashes)
const GUEST_RULES = { guestMaxTtl: '7d', guestSafeFilesOnly: true, maxGuestStashes: 250, allowNoExpiry: true, ttlOptions: loadConfig({}).ttlOptions, defaultTtlUser: 'never' };

async function accountApp(overrides = {}) {
    const ctx = makeApp({ adminPassword: ADMIN, ...GUEST_RULES, ...overrides });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    return { ...ctx, root };
}
async function user(ctx, username) {
    await ctx.root.post('/api/admin/users').send({ username, password: PASSWORD, role: 'user' }).expect(201);
    const agent = request.agent(ctx.app);
    await agent.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
    return agent;
}
const upload = (agent, slug, name) =>
    agent.post(`/api/stashes/${slug}/files`).set('X-File-Name', name).set('Content-Type', 'application/octet-stream').send(BINARY);

test('a real server starts with the guest rules on, and "Never" as the signed-in default', () => {
    const config = loadConfig({});
    assert.equal(config.guestMaxTtl, '7d');
    assert.equal(config.guestSafeFilesOnly, true);
    assert.equal(config.maxGuestStashes, 250);
    assert.equal(config.allowNoExpiry, true);
    assert.equal(config.defaultTtlUser, 'never');
    assert.equal(config.defaultTtl, '1d');
    // ALLOW_NO_EXPIRY=false takes "Never" away, and the signed-in default goes back to 30 days
    const off = loadConfig({ ALLOW_NO_EXPIRY: 'false' });
    assert.equal(off.allowNoExpiry, false);
    assert.equal(off.defaultTtlUser, '30d');
    assert.equal(loadConfig({ MAX_GUEST_STASHES: '40' }).maxGuestStashes, 40);
});

test('a guest gets expiry choices up to 7 days, starting on 1 day; a signed-in user gets all of them, starting on Never', async () => {
    const ctx = await accountApp();
    const guest = (await request(ctx.app).get('/api/config').expect(200)).body;
    assert.deepEqual(guest.ttlOptions.map(o => o.key), ['1h', '8h', '1d', '7d']);
    assert.equal(guest.defaultTtl, '1d');
    assert.deepEqual(guest.guest, { maxTtl: '7d', maxTtlLabel: '7 days', safeFilesOnly: true });

    const sam = await user(ctx, 'sam');
    const signedIn = (await sam.get('/api/config').expect(200)).body;
    assert.deepEqual(signedIn.ttlOptions.map(o => o.key), ['1h', '8h', '1d', '7d', '30d', '1y', 'never']);
    assert.equal(signedIn.defaultTtl, 'never');
    // a stash made with no expiry chosen never expires
    const made = await sam.post('/api/stashes').send({ slug: 'sams-forever' }).expect(201);
    assert.equal(made.body.expiresAt, null);
});

test('a guest cannot make a stash that lasts longer than 7 days, and is told to sign in for that', async () => {
    const ctx = await accountApp();
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-week-stash', ttl: '7d' }).expect(201);
    for (const ttl of ['30d', '1y', 'never']) {
        const res = await request(ctx.app).post('/api/stashes').send({ slug: `guest-long-${ttl}`, ttl }).expect(400);
        assert.equal(res.body.field, 'ttl');
        assert.match(res.body.error, /at most 7 days\. Sign in/);
    }
    // an expiry that is no choice at all keeps its own message
    assert.match((await request(ctx.app).post('/api/stashes').send({ slug: 'guest-odd-ttl', ttl: '3w' }).expect(400)).body.error, /listed expiry/);
    // a signed-in user is not limited
    const sam = await user(ctx, 'sam');
    await sam.post('/api/stashes').send({ slug: 'sams-year-stash', ttl: '1y' }).expect(201);
});

test('a guest stash cannot be extended past 7 days from now, and an older long one restarts at 7 days', async () => {
    const ctx = await accountApp();
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-extend-cap', ttl: '1d' }).expect(201);
    const body = (await request(ctx.app).get('/api/stashes/guest-extend-cap').expect(200)).body;
    assert.deepEqual(body.extendChoices.map(c => c.key), ['7d']);
    const refused = await request(ctx.app).post('/api/stashes/guest-extend-cap/extend').send({ ttl: '30d' }).expect(400);
    assert.match(refused.body.error, /at most 7 days from now/);
    await request(ctx.app).post('/api/stashes/guest-extend-cap/extend').send({ ttl: 'never' }).expect(400);
    const week = await request(ctx.app).post('/api/stashes/guest-extend-cap/extend').send({ ttl: '7d' }).expect(200);
    assert.equal(week.body.expiresAt, new Date(ctx.clock.time.getTime() + 7 * DAY).toISOString());

    // A guest stash made with 30 days before the rule: restarting its timer gives it 7 days, not another 30
    const old = ctx.model.findBySlug('guest-extend-cap');
    ctx.model.setExpiry(old.id, 30 * DAY, ctx.clock.time);
    const restart = await request(ctx.app).post('/api/stashes/guest-extend-cap/extend').expect(200);
    assert.equal(restart.body.expiresAt, new Date(ctx.clock.time.getTime() + 7 * DAY).toISOString());

    // A signed-in user's own stash is not limited
    const sam = await user(ctx, 'sam');
    await sam.post('/api/stashes').send({ slug: 'sams-extend-free', ttl: '1d' }).expect(201);
    await sam.post('/api/stashes/sams-extend-free/extend').send({ ttl: '1y' }).expect(200);
});

test('guest stashes stop at their own limit, and people with accounts can still create', async () => {
    const ctx = await accountApp({ maxGuestStashes: 2 });
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-count-one' }).expect(201);
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-count-two' }).expect(201);
    const full = await request(ctx.app).post('/api/stashes').send({ slug: 'guest-count-three' }).expect(503);
    assert.match(full.body.error, /limit of guest stashes\. Sign in/);
    const sam = await user(ctx, 'sam');
    await sam.post('/api/stashes').send({ slug: 'sams-after-guests' }).expect(201);
    // 0 means no separate limit
    ctx.settings.update({ maxGuestStashes: 0 });
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-count-three' }).expect(201);
});

test('a guest stash takes only the safe file types and nobody can allow more; a stash with an owner can', async () => {
    const ctx = await accountApp();
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-files-safe' }).expect(201);
    const body = (await request(ctx.app).get('/api/stashes/guest-files-safe').expect(200)).body;
    assert.equal(body.fileTypes, 'safe');
    assert.equal(body.fileTypesLocked, true);
    await upload(request(ctx.app), 'guest-files-safe', 'app.apk').expect(415);
    const refused = await request(ctx.app).put('/api/stashes/guest-files-safe/file-types').send({ fileTypes: 'any' }).expect(403);
    assert.match(refused.body.error, /only the safe list/);
    await request(ctx.app).put('/api/stashes/guest-files-safe/file-types').send({ fileTypes: 'safe' }).expect(200);

    // A guest stash that chose more before the rule is still held to the safe list
    ctx.model.setFileTypes(ctx.model.findBySlug('guest-files-safe').id, 'any');
    await upload(request(ctx.app), 'guest-files-safe', 'app.apk').expect(415);

    const sam = await user(ctx, 'sam');
    await sam.post('/api/stashes').send({ slug: 'sams-files-any' }).expect(201);
    assert.equal((await sam.get('/api/stashes/sams-files-any').expect(200)).body.fileTypesLocked, false);
    await sam.put('/api/stashes/sams-files-any/file-types').send({ fileTypes: 'any' }).expect(200);
    await upload(sam, 'sams-files-any', 'app.apk').expect(201);

    // The admin can turn the rule off: the guest stash's own choice counts again
    ctx.settings.update({ guestSafeFilesOnly: false });
    await upload(request(ctx.app), 'guest-files-safe', 'app.apk').expect(201);
});

test('the Guests tab of Server Settings changes the rules at once', async () => {
    const ctx = await accountApp();
    const fields = (await ctx.root.get('/api/admin/settings').expect(200)).body.fields.filter(f => f.group === 'Guests');
    assert.deepEqual(fields.map(f => f.key), ['requireLoginToCreate', 'guestMaxTtl', 'defaultTtl', 'maxGuestStashes', 'guestSafeFilesOnly']);
    // "Never" is not a guest maximum
    assert.ok(!fields.find(f => f.key === 'guestMaxTtl').options.some(o => o.value === 'never'));
    await ctx.root.put('/api/admin/settings').send({ values: { guestMaxTtl: 'never' } }).expect(400);

    await ctx.root.put('/api/admin/settings').send({ values: { guestMaxTtl: '1d' } }).expect(200);
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-after-cut', ttl: '7d' }).expect(400);
    assert.deepEqual((await request(ctx.app).get('/api/config').expect(200)).body.ttlOptions.map(o => o.key), ['1h', '8h', '1d']);
    await ctx.root.put('/api/admin/settings').send({ values: { guestMaxTtl: '30d' } }).expect(200);
    await request(ctx.app).post('/api/stashes').send({ slug: 'guest-after-raise', ttl: '30d' }).expect(201);
});
