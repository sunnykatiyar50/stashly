// Who can open a stash, in one call: private, specific people, the password, or anyone (PUT /api/stashes/:slug/access).
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';
const STASH_PASSWORD = 'a long stash password';

async function setup() {
    const ctx = makeApp({ adminPassword: ADMIN });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    for (const username of ['olive', 'sam']) await root.post('/api/admin/users').send({ username, password: PASSWORD, role: 'user' }).expect(201);
    const sign = async username => {
        const agent = request.agent(ctx.app);
        await agent.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
        return agent;
    };
    return { ...ctx, olive: await sign('olive'), sam: await sign('sam') };
}
const put = (agent, slug, body) => agent.put(`/api/stashes/${slug}/access`).send(body);
const SLUG = 'a-long-enough-stash-name';

test('the four modes: password, public, private and people, each with what it does to who can open the stash', async () => {
    const t = await setup();
    await t.olive.post('/api/stashes').send({ slug: SLUG }).expect(201);
    const stranger = () => request(t.app).get(`/api/stashes/${SLUG}`);
    assert.equal((await stranger()).status, 200, 'a new stash with no password is open to anyone with the name');

    // Anyone with the password: a password is needed, and it takes effect for everyone else at once
    assert.equal((await put(t.olive, SLUG, { mode: 'password' })).status, 400);
    assert.equal((await put(t.olive, SLUG, { mode: 'password', password: 'x'.repeat(t.config.minPasswordLength - 1) })).status, 400);
    const locked = await put(t.olive, SLUG, { mode: 'password', password: STASH_PASSWORD }).expect(200);
    assert.deepEqual([locked.body.mode, locked.body.private, locked.body.hasPassword], ['password', false, true]);
    assert.equal((await stranger()).status, 401);
    await t.olive.post(`/api/stashes/${SLUG}/notes`).send({ text: 'the owner needs no password' }).expect(201);

    // Choosing it again with no password keeps the one it has
    await put(t.olive, SLUG, { mode: 'password' }).expect(200);
    assert.equal((await stranger()).status, 401);

    // Specific people and Only me: both private, nobody else gets in, even with the password
    await put(t.olive, SLUG, { mode: 'people' }).expect(200);
    await t.olive.put(`/api/stashes/${SLUG}/members`).send({ username: 'sam', role: 'full' }).expect(201);
    assert.equal((await t.sam.get(`/api/stashes/${SLUG}`)).status, 200, 'a person on the list opens it');
    assert.equal((await stranger()).status, 404, 'a private stash looks like it does not exist');
    const only = await put(t.olive, SLUG, { mode: 'private' }).expect(200);
    assert.equal(only.body.private, true);
    assert.equal(only.body.hasPassword, true, 'the password is kept for when it is public again');

    // Anyone with the link: the password is taken off, and a stranger can read and add
    const open = await put(t.olive, SLUG, { mode: 'public' }).expect(200);
    assert.deepEqual([open.body.mode, open.body.private, open.body.hasPassword], ['public', false, false]);
    assert.equal((await stranger()).status, 200);
    await request(t.app).post(`/api/stashes/${SLUG}/notes`).send({ text: 'from a stranger' }).expect(201);
});

test('only the owner can change it, and a name too short to be the only lock cannot go public', async () => {
    const t = await setup();
    await t.olive.post('/api/stashes').send({ slug: SLUG, password: STASH_PASSWORD }).expect(201);
    assert.equal((await put(t.sam, SLUG, { mode: 'public' })).status, 401, 'someone with no access is asked for the password first');
    // A guest's stash has no owner: nobody can use this
    await request(t.app).post('/api/stashes').send({ slug: 'guests-open-stash', password: STASH_PASSWORD }).expect(201);
    const guest = request.agent(t.app);
    await guest.post('/api/stashes/guests-open-stash/unlock').send({ password: STASH_PASSWORD }).expect(200);
    assert.equal((await put(guest, 'guests-open-stash', { mode: 'public' })).status, 403);

    assert.equal((await put(t.olive, SLUG, { mode: 'sideways' })).status, 400);

    await t.olive.post('/api/stashes').send({ slug: 'tiny-one', password: STASH_PASSWORD }).expect(201);
    const short = await put(t.olive, 'tiny-one', { mode: 'public' });
    if (t.config.minOpenNameLength > 'tiny-one'.length) {
        assert.equal(short.status, 400);
        assert.match(short.body.error, /at least/);
    } else {
        assert.equal(short.status, 200);
    }
});

test('the Access options show one choice of four, with the people list under Specific people', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src/views/stash.html'), 'utf8');
    const values = [...html.matchAll(/name="stashAccess" value="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(values, ['private', 'people', 'password', 'public']);
    assert.ok(!html.includes('id="privateToggle"'), 'the old Private switch is gone');
    assert.ok(html.indexOf('data-option="access"') < html.indexOf('data-option="people"'));
});

test('the owner can share with people under every access choice, not only Specific people', () => {
    const js = fs.readFileSync(path.join(__dirname, '..', 'src/views/stash-options.js'), 'utf8');
    assert.ok(js.includes(`document.querySelector('[data-option="people"]').classList.toggle('hidden', !owner);`));
    assert.ok(!js.includes("!(owner && accessChoice === 'people')"));
});

test('the people list script has the page state it reads (it used to throw after loading and show a false "Could not reach the server")', () => {
    const js = fs.readFileSync(path.join(__dirname, '..', 'src/views/stash-people.js'), 'utf8');
    assert.ok(js.includes('var state = P.state;'));
});
