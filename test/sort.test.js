// Sorting the clip list: by name, date added, date modified or tag, in either direction; pinned clips stay on top.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp, createStash } = require('./helpers/app');

const addNote = (ctx, base, body) => request(ctx.app).post(`${base}/notes`).send(body).expect(201);
const texts = async (ctx, base, query) => (await request(ctx.app).get(`${base}?${query}`).expect(200)).body.items.map(item => item.text);

// Four clips added a minute apart, oldest first: "banana", "Apple", "cherry" (with a title), then "date"
async function fruit(ctx) {
    const base = await createStash(ctx, 'sorted');
    const added = {};
    for (const [text, extra] of [['banana', {}], ['Apple', {}], ['text of the third', { title: 'Cherry' }], ['date', {}]]) {
        added[text] = (await addNote(ctx, base, { text, ...extra })).body;
        ctx.clock.time = new Date(ctx.clock.time.getTime() + 60000);
    }
    return { base, added };
}

test('the default order is still the saved place order, newest on top', async () => {
    const ctx = makeApp();
    const { base } = await fruit(ctx);
    assert.deepEqual(await texts(ctx, base, ''), ['date', 'text of the third', 'Apple', 'banana']);
});

test('sorted by name: what the list shows (the title, else the text), ignoring case', async () => {
    const ctx = makeApp();
    const { base } = await fruit(ctx);
    assert.deepEqual(await texts(ctx, base, 'sort=name'), ['Apple', 'banana', 'text of the third', 'date']);
    assert.deepEqual(await texts(ctx, base, 'sort=name&dir=desc'), ['date', 'text of the third', 'banana', 'Apple']);
});

test('sorted by date added, newest first unless the direction says otherwise', async () => {
    const ctx = makeApp();
    const { base } = await fruit(ctx);
    assert.deepEqual(await texts(ctx, base, 'sort=added'), ['date', 'text of the third', 'Apple', 'banana']);
    assert.deepEqual(await texts(ctx, base, 'sort=added&dir=asc'), ['banana', 'Apple', 'text of the third', 'date']);
});

test('sorted by date modified: an edit brings a clip up, and a clip never edited counts from when it was added', async () => {
    const ctx = makeApp();
    const { base, added } = await fruit(ctx);
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 60000);
    await request(ctx.app).put(`${base}/items/${added.banana.id}`).send({ text: 'banana', title: 'Banana, edited' }).expect(200);
    assert.deepEqual(await texts(ctx, base, 'sort=modified'), ['banana', 'date', 'text of the third', 'Apple']);
    assert.deepEqual(await texts(ctx, base, 'sort=modified&dir=asc'), ['Apple', 'text of the third', 'date', 'banana']);
});

test('sorted by tag: the first tag in the alphabet, and clips without a tag come last in either direction', async () => {
    const ctx = makeApp();
    const { base, added } = await fruit(ctx);
    const tag = (name, tags) => request(ctx.app).put(`${base}/items/${added[name].id}/tags`).send({ tags }).expect(200);
    await tag('banana', ['work', 'alpha']);
    await tag('Apple', ['zeta']);
    await tag('date', ['Beta']);
    assert.deepEqual(await texts(ctx, base, 'sort=tags'), ['banana', 'date', 'Apple', 'text of the third']);
    assert.deepEqual(await texts(ctx, base, 'sort=tags&dir=desc'), ['Apple', 'date', 'banana', 'text of the third']);
});

test('pinned clips stay on top of every order', async () => {
    const ctx = makeApp();
    const { base, added } = await fruit(ctx);
    await request(ctx.app).post(`${base}/items/${added.date.id}/pin`).send({ pinned: true }).expect(200);
    assert.deepEqual(await texts(ctx, base, 'sort=name'), ['date', 'Apple', 'banana', 'text of the third']);
    assert.deepEqual(await texts(ctx, base, 'sort=added&dir=asc'), ['date', 'banana', 'Apple', 'text of the third']);
});

test('a secret note is sorted by its title only, never by its hidden text', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'secret-sort');
    await addNote(ctx, base, { text: 'zzz hidden', secret: true });
    await addNote(ctx, base, { text: 'mmm open' });
    const body = (await request(ctx.app).get(`${base}?sort=name`).expect(200)).body.items;
    // no title: sorted as empty, so it comes first; the open note follows
    assert.deepEqual(body.map(item => item.secret), [true, false]);
});

test('sorting works together with search, paging and the total', async () => {
    const ctx = makeApp();
    const { base } = await fruit(ctx);
    const first = (await request(ctx.app).post(`${base}/query`).send({ sort: 'name', limit: 2 }).expect(200)).body;
    assert.deepEqual(first.items.map(item => item.text), ['Apple', 'banana']);
    assert.equal(first.total, 4);
    assert.equal(first.hasMore, true);
    const second = (await request(ctx.app).post(`${base}/query`).send({ sort: 'name', limit: 2, offset: 2 }).expect(200)).body;
    assert.deepEqual(second.items.map(item => item.text), ['text of the third', 'date']);
    assert.deepEqual(await texts(ctx, base, 'sort=name&search=a'), ['Apple', 'banana', 'date']);
});

test('an unknown sort or direction is refused, not ignored', async () => {
    const ctx = makeApp();
    const { base } = await fruit(ctx);
    const bad = await request(ctx.app).get(`${base}?sort=size`).expect(400);
    assert.equal(bad.body.field, 'sort');
    assert.equal((await request(ctx.app).get(`${base}?sort=name&dir=up`).expect(400)).body.field, 'dir');
    assert.equal((await request(ctx.app).get(`${base}?dir=asc`).expect(400)).body.field, 'dir');
    // Not a way into the SQL
    await request(ctx.app).get(`${base}?sort=${encodeURIComponent('name; DROP TABLE items')}`).expect(400);
    await request(ctx.app).post(`${base}/query`).send({ sort: ['name'] }).expect(400);
    await request(ctx.app).post(`${base}/query`).send({ sort: { by: 'name' } }).expect(400);
    assert.equal((await texts(ctx, base, '')).length, 4);
});
