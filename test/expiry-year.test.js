// A stash can last a year, and people who are signed in start on 30 days.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';
const DAY = 86400000;

async function setup() {
    const ctx = makeApp({ adminPassword: ADMIN });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    await root.post('/api/admin/users').send({ username: 'olive', password: PASSWORD, role: 'user' }).expect(201);
    const olive = request.agent(ctx.app);
    await olive.post('/api/auth/login').send({ username: 'olive', password: PASSWORD }).expect(200);
    return { ...ctx, root, olive };
}

test('"1 year" is one of the expiry choices, after 30 days and before "Never"', async () => {
    const ctx = await setup();
    const keys = (await request(ctx.app).get('/api/config').expect(200)).body.ttlOptions.map(o => o.key);
    assert.deepEqual(keys, ['1h', '8h', '1d', '7d', '30d', '1y']);
    const never = makeApp({ adminPassword: ADMIN, allowNoExpiry: true, ttlOptions: require('../src/config').loadConfig({ ALLOW_NO_EXPIRY: 'true' }).ttlOptions });
    assert.deepEqual((await request(never.app).get('/api/config').expect(200)).body.ttlOptions.map(o => o.key).slice(-2), ['1y', 'never']);
});

test('a stash made with 1 year ends 365 days later, and a shorter stash can be extended to it', async () => {
    const ctx = await setup();
    const year = await ctx.olive.post('/api/stashes').send({ slug: 'a-year-long-stash', ttl: '1y' }).expect(201);
    assert.equal((new Date(year.body.expiresAt) - new Date(year.body.createdAt)) / DAY, 365);
    await ctx.olive.post('/api/stashes').send({ slug: 'a-week-long-stash', ttl: '7d' }).expect(201);
    const extended = await ctx.olive.post('/api/stashes/a-week-long-stash/extend').send({ ttl: '1y' }).expect(200);
    assert.ok(extended.body.expiresAt);
});

test('a clip link can last a year too', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const view = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'stash-clipshare.js'), 'utf8');
    assert.ok(view.includes("{ key: '1y', label: '1 year' }"));
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'stash', 'clipShareController.js'), 'utf8').includes("'1y': 365 * DAY"));
});

test('the expiry box starts on 30 days for someone signed in, and on the usual default for everyone else', async () => {
    const ctx = await setup();
    assert.equal((await request(ctx.app).get('/api/config').expect(200)).body.defaultTtl, '1d');
    assert.equal((await ctx.olive.get('/api/config').expect(200)).body.defaultTtl, '30d');
    // A stash made with no expiry chosen gets the same default
    const mine = await ctx.olive.post('/api/stashes').send({ slug: 'olives-default-stash' }).expect(201);
    assert.equal((new Date(mine.body.expiresAt) - new Date(mine.body.createdAt)) / DAY, 30);
    const guest = await request(ctx.app).post('/api/stashes').send({ slug: 'a-guests-default-stash' }).expect(201);
    assert.equal((new Date(guest.body.expiresAt) - new Date(guest.body.createdAt)) / DAY, 1);
});

test('the admin can change the signed-in default; it must be one of the expiry choices', async () => {
    const ctx = await setup();
    const field = (await ctx.root.get('/api/admin/settings').expect(200)).body.fields.find(f => f.key === 'defaultTtlUser');
    assert.equal(field.value, '30d');
    assert.deepEqual(field.options.map(o => o.value), ['1h', '8h', '1d', '7d', '30d', '1y']);
    await ctx.root.put('/api/admin/settings').send({ values: { defaultTtlUser: '1y' } }).expect(200);
    assert.equal((await ctx.olive.get('/api/config').expect(200)).body.defaultTtl, '1y');
    await ctx.root.put('/api/admin/settings').send({ values: { defaultTtlUser: '99d' } }).expect(400);
});
