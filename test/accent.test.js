const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp } = require('./helpers/app');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', name), 'utf8');

test('every theme colour in the picker has its values in the stylesheet, and the server takes the same names', () => {
    const picker = [...read('theme.js').matchAll(/\['([a-z]+)', '[A-Z][a-z]+', '#[0-9a-f]{6}'\]/g)].map(m => m[1]);
    const styled = [...read('styles.css').matchAll(/:root\[data-accent="([a-z]+)"\]/g)].map(m => m[1]);
    const server = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'userController.js'), 'utf8').match(/const ACCENTS = \[(.*)\];/)[1];
    assert.deepEqual(picker, ['blue', ...styled]);
    assert.deepEqual(picker, [...server.matchAll(/'([a-z]+)'/g)].map(m => m[1]));
});

test('a theme colour is kept with the account: signed-in only, listed names only, and back to blue', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    await request(ctx.app).put('/api/me/accent').send({ accent: 'green' }).expect(401);
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: 'admin-pass-123' }).expect(200);
    await root.post('/api/admin/users').send({ username: 'sam', password: 'correct horse battery', role: 'user' }).expect(201);
    const sam = request.agent(ctx.app);
    await sam.post('/api/auth/login').send({ username: 'sam', password: 'correct horse battery' }).expect(200);

    assert.equal((await sam.get('/api/me').expect(200)).body.accent, undefined);
    await sam.put('/api/me/accent').send({ accent: 'mauve' }).expect(400);
    await sam.put('/api/me/accent').send({ accent: 'green' }).expect(200);
    assert.equal((await sam.get('/api/me').expect(200)).body.accent, 'green');
    await sam.put('/api/me/accent').send({ accent: 'blue' }).expect(200);
    assert.equal((await sam.get('/api/me').expect(200)).body.accent, undefined);
});
