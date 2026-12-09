// Groups of stashes: a user files stashes in their list under names of their choice; the groups are per person.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';

async function setup() {
    const ctx = makeApp({ adminPassword: ADMIN });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    for (const name of ['sam', 'kim']) await root.post('/api/admin/users').send({ username: name, password: PASSWORD, role: 'user' }).expect(201);
    const sign = async name => { const a = request.agent(ctx.app); await a.post('/api/auth/login').send({ username: name, password: PASSWORD }).expect(200); return a; };
    const sam = await sign('sam');
    for (const slug of ['stash-aaaaaaaa', 'stash-bbbbbbbb', 'stash-cccccccc']) {
        await request(ctx.app).post('/api/stashes').send({ slug }).expect(201);
        await sam.post('/api/me/stashes').send({ slug }).expect(200);
    }
    return { ...ctx, sam, kim: await sign('kim') };
}

const groups = async agent => Object.fromEntries((await agent.get('/api/me/stashes').expect(200)).body.stashes.map(s => [s.slug, s.group]));

test('a stash can be filed under a group and taken out again', async () => {
    const { sam } = await setup();
    assert.ok(Object.values(await groups(sam)).every(g => g === null));
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'Work' }).expect(200);
    assert.equal((await groups(sam))['stash-aaaaaaaa'], 'Work');
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: '' }).expect(200);
    assert.equal((await groups(sam))['stash-aaaaaaaa'], null);
});

test('names are tidied, and a name that differs only in case joins the existing group', async () => {
    const { sam } = await setup();
    const first = await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: '  Work    stuff ' }).expect(200);
    assert.equal(first.body.group, 'Work stuff');
    const second = await sam.put('/api/me/stashes/stash-bbbbbbbb/group').send({ group: 'WORK STUFF' }).expect(200);
    assert.equal(second.body.group, 'Work stuff');
});

test('bad input is refused: unknown stash, a name that is not text or is too long', async () => {
    const { sam } = await setup();
    await sam.put('/api/me/stashes/not-in-my-list/group').send({ group: 'x' }).expect(404);
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 5 }).expect(400);
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'x'.repeat(31) }).expect(400);
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'x'.repeat(30) }).expect(200);
});

test('groups belong to one person', async () => {
    const ctx = await setup();
    await ctx.kim.post('/api/me/stashes').send({ slug: 'stash-aaaaaaaa' }).expect(200);
    await ctx.sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'Work' }).expect(200);
    assert.equal((await groups(ctx.kim))['stash-aaaaaaaa'], null);
});

test('a group can be renamed, merged into another, or dissolved', async () => {
    const { sam } = await setup();
    await sam.put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'Work' }).expect(200);
    await sam.put('/api/me/stashes/stash-bbbbbbbb/group').send({ group: 'Home' }).expect(200);
    const renamed = await sam.put('/api/me/groups').send({ from: 'work', to: 'Office' }).expect(200);
    assert.equal(renamed.body.moved, 1);
    assert.equal((await groups(sam))['stash-aaaaaaaa'], 'Office');
    // Renaming into an existing group joins the two, keeping that group's spelling
    await sam.put('/api/me/groups').send({ from: 'Home', to: 'office' }).expect(200);
    const merged = await groups(sam);
    assert.equal(merged['stash-aaaaaaaa'], 'Office');
    assert.equal(merged['stash-bbbbbbbb'], 'Office');
    // No new name: the group goes, the stashes stay in the list
    await sam.put('/api/me/groups').send({ from: 'Office' }).expect(200);
    const after = await groups(sam);
    assert.deepEqual(Object.keys(after).sort(), ['stash-aaaaaaaa', 'stash-bbbbbbbb', 'stash-cccccccc']);
    assert.ok(Object.values(after).every(g => g === null));
    await sam.put('/api/me/groups').send({ from: 'Office' }).expect(404);
    await sam.put('/api/me/groups').send({}).expect(400);
});

test('sign-in is needed', async () => {
    const { app } = await setup();
    await request(app).put('/api/me/stashes/stash-aaaaaaaa/group').send({ group: 'x' }).expect(401);
    await request(app).put('/api/me/groups').send({ from: 'x' }).expect(401);
});

test('Move to a Group lists the groups you have to pick from, and a new name makes a new group', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src/views/account.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'src/views/account.js'), 'utf8');
    assert.ok(html.includes('id="groupChoices"') && html.includes('id="groupHint"'));
    assert.ok(!html.includes('<datalist id="groupNames">'), 'the hidden suggestion list is replaced by visible choices');
    assert.match(js, /choice\.addEventListener\('click', function \(\) \{\s*\$\('groupName'\)\.value = name;/);
    assert.match(js, /'A new group "' \+ typed \+ '" will be made\.'/);
    assert.match(js, /'Create and move' : 'Save'/);
});
