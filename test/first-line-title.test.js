const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp, createStash } = require('./helpers/app');

test('the first line shows as the title only, unless the stash turns that off', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'first-line');
    const read = async () => (await request(ctx.app).get(base).expect(200)).body.firstLineTitle;
    assert.equal(await read(), true);

    const off = await request(ctx.app).put(`${base}/first-line-title`).send({ firstLineTitle: false }).expect(200);
    assert.deepEqual(off.body, { firstLineTitle: false });
    assert.equal(await read(), false);

    await request(ctx.app).put(`${base}/first-line-title`).send({ firstLineTitle: 'yes' }).expect(400);
    assert.equal(await read(), false);
});
