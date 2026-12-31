const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { signedInAdmin, createStash } = require('./helpers/app');

const PASSWORD = 'a long stash password';

test('signing out of the account also signs this browser out of every stash it unlocked', async () => {
    const ctx = await signedInAdmin('admin password 123');
    const bases = [];
    for (const slug of ['locked-one-stash', 'locked-two-stash']) bases.push(await createStash(ctx, slug, { password: PASSWORD }));

    const browser = request.agent(ctx.app);
    await browser.post('/api/auth/login').send({ username: 'admin', password: 'admin password 123' }).expect(200);
    for (const base of bases) {
        await browser.post(`${base}/unlock`).send({ password: PASSWORD }).expect(200);
        await browser.get(base).expect(200);
    }

    await browser.post('/api/auth/logout').expect(200);
    for (const base of bases) await browser.get(base).expect(401);
});
