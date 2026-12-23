// Signing an AI app in with OAuth (ChatGPT, Claude on the web): discovery, registering, approving, the code trade with PKCE, refresh,
// expiry and revoking. What the app ends up with is a token that works on /mcp like one made by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const { makeApp } = require('./helpers/app');
const { validRedirect } = require('../src/routes/oauthRoutes');
const { MAX_MCP_TOKENS } = require('../src/models/userModel');

const ADMIN = 'admin-pass-123';
const PASSWORD = 'correct horse battery';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const VERIFIER = crypto.randomBytes(32).toString('base64url');
const CHALLENGE = crypto.createHash('sha256').update(VERIFIER).digest('base64url');

async function setup(overrides = {}) {
    const ctx = makeApp({ adminPassword: ADMIN, mcpEnabled: true, publicUrl: 'https://stash.example.com', ...overrides });
    const root = request.agent(ctx.app);
    await root.post('/api/admin/login').send({ password: ADMIN }).expect(200);
    await root.post('/api/admin/users').send({ username: 'sam', password: PASSWORD, role: 'user' }).expect(201);
    const sam = request.agent(ctx.app);
    await sam.post('/api/auth/login').send({ username: 'sam', password: PASSWORD }).expect(200);
    const register = async (extra = {}) => (await request(ctx.app).post('/oauth/register').send({ client_name: 'ChatGPT', redirect_uris: [REDIRECT], ...extra }).expect(201)).body;
    const authorize = (client, extra = {}) => ({
        client_id: client.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'xyz', ...extra,
    });
    // The whole approval: returns the code the app is handed
    const approve = async (agent, client, extra = {}) => {
        const res = await agent.post('/oauth/decision').send({ ...authorize(client, extra), approve: true }).expect(200);
        const url = new URL(res.body.redirect);
        assert.equal(url.origin + url.pathname, REDIRECT);
        assert.equal(url.searchParams.get('state'), 'xyz');
        return url.searchParams.get('code');
    };
    const trade = (body, type = 'form') => {
        const req = request(ctx.app).post('/oauth/token');
        return type === 'form' ? req.type('form').send(body) : req.send(body);
    };
    const exchange = (client, code, extra = {}) => trade({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: VERIFIER, ...extra });
    const initialize = token => request(ctx.app).post('/mcp').set('Authorization', `Bearer ${token}`).send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    return { ...ctx, root, sam, register, authorize, approve, trade, exchange, initialize };
}

test('the two descriptions an app reads first name this server and its endpoints, and a 401 on /mcp points to them', async () => {
    const ctx = await setup();
    const resource = (await request(ctx.app).get('/.well-known/oauth-protected-resource').expect(200)).body;
    assert.equal(resource.resource, 'https://stash.example.com/mcp');
    assert.deepEqual(resource.authorization_servers, ['https://stash.example.com']);
    assert.deepEqual((await request(ctx.app).get('/.well-known/oauth-protected-resource/mcp').expect(200)).body, resource);
    const meta = (await request(ctx.app).get('/.well-known/oauth-authorization-server').expect(200)).body;
    assert.equal(meta.issuer, 'https://stash.example.com');
    assert.equal(meta.authorization_endpoint, 'https://stash.example.com/oauth/authorize');
    assert.equal(meta.token_endpoint, 'https://stash.example.com/oauth/token');
    assert.equal(meta.registration_endpoint, 'https://stash.example.com/oauth/register');
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
    const refused = await request(ctx.app).post('/mcp').send({}).expect(401);
    assert.equal(refused.headers['www-authenticate'], 'Bearer resource_metadata="https://stash.example.com/.well-known/oauth-protected-resource"');
});

test('none of it is there while MCP is off', async () => {
    const ctx = await setup({ mcpEnabled: false });
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/oauth/authorize', '/oauth/request']) {
        await request(ctx.app).get(path).expect(404);
    }
    await request(ctx.app).post('/oauth/register').send({ redirect_uris: [REDIRECT] }).expect(404);
});

test('an app registers with addresses that are safe to send people back to', async () => {
    const ctx = await setup();
    const client = await ctx.register({ client_name: '  Chat\u0000GPT  ' });
    assert.match(client.client_id, /^stc_/);
    assert.equal(client.client_name, 'Chat GPT');
    assert.deepEqual(client.redirect_uris, [REDIRECT]);
    assert.equal(client.token_endpoint_auth_method, 'none');
    for (const bad of [[], ['javascript:alert(1)'], ['http://evil.example.com/cb'], ['https://a.example.com/cb#frag'], ['not a url'], 'https://a.example.com', [REDIRECT, 'data:text/html,x']]) {
        await request(ctx.app).post('/oauth/register').send({ redirect_uris: bad }).expect(400);
    }
    assert.ok(validRedirect('http://127.0.0.1:33418/callback'));
    assert.ok(validRedirect('http://localhost:8080/cb'));
    assert.ok(validRedirect('cursor://anysphere.cursor-mcp/oauth/callback'));
    assert.ok(!validRedirect('http://192.168.1.5/cb'));
    assert.ok(!validRedirect('https://user:pass@a.example.com/cb'));
});

test('the page shows what an app asked for, and refuses a request that is not valid without sending anyone anywhere', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    await request(ctx.app).get('/oauth/authorize').expect(200).expect(res => assert.match(res.text, /src="\/oauth\.js/));
    const ok = await request(ctx.app).get('/oauth/request').query(ctx.authorize(client)).expect(200);
    assert.deepEqual(ok.body, { client: { name: 'ChatGPT' }, returnsTo: 'chatgpt.com' });
    for (const bad of [
        { client_id: 'stc_unknown' },
        { redirect_uri: 'https://evil.example.com/cb' },
        { response_type: 'token' },
        { code_challenge_method: 'plain' },
        { code_challenge: 'short' },
    ]) {
        const res = await request(ctx.app).get('/oauth/request').query(ctx.authorize(client, bad)).expect(400);
        assert.equal(res.body.error, 'invalid_request');
    }
});

test('approving needs a signed-in user, and cancelling sends the app back with access_denied', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    await request(ctx.app).post('/oauth/decision').send({ ...ctx.authorize(client), approve: true }).expect(401);
    const denied = await ctx.sam.post('/oauth/decision').send({ ...ctx.authorize(client), approve: false }).expect(200);
    const url = new URL(denied.body.redirect);
    assert.equal(url.searchParams.get('error'), 'access_denied');
    assert.equal(url.searchParams.get('state'), 'xyz');
    assert.equal(url.searchParams.get('code'), null);
    // A request for an address the app did not register is an error shown to the person, not a redirect
    await ctx.sam.post('/oauth/decision').send({ ...ctx.authorize(client, { redirect_uri: 'https://evil.example.com/cb' }), approve: true }).expect(400);
});

test('the whole sign-in: the code is traded for a token that works on /mcp as the person who approved', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    const code = await ctx.approve(ctx.sam, client);
    const tokens = (await ctx.exchange(client, code).expect(200)).body;
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);
    assert.match(tokens.access_token, /^stm_/);
    assert.match(tokens.refresh_token, /^str_/);
    const hello = (await ctx.initialize(tokens.access_token).expect(200)).body;
    assert.equal(hello.result.serverInfo.name.length > 0, true);
    // It is listed with the person's tokens, marked as an app, under the app's name; it is the person's own
    const list = (await ctx.sam.get('/api/me/mcp-tokens').expect(200)).body.tokens;
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'ChatGPT');
    assert.equal(list[0].app, true);
    assert.equal(JSON.stringify(list).includes(tokens.access_token), false, 'the token itself is never listed');
    // A JSON body works as well as a form
    const again = await ctx.approve(ctx.sam, client);
    await ctx.trade({ grant_type: 'authorization_code', code: again, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: VERIFIER }, 'json').expect(200);
    // Approving the same app again replaces the earlier sign-in (the first token no longer works), it does not pile up
    assert.equal((await ctx.sam.get('/api/me/mcp-tokens').expect(200)).body.tokens.length, 1);
    await ctx.initialize(tokens.access_token).expect(401);
});

test('a code works once, only for the app and address it was given to, and only with the right verifier', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    const other = await ctx.register({ client_name: 'Other' });

    let code = await ctx.approve(ctx.sam, client);
    await ctx.exchange(client, code).expect(200);
    await ctx.exchange(client, code).expect(400).expect(res => assert.equal(res.body.error, 'invalid_grant'));

    code = await ctx.approve(ctx.sam, client);
    await ctx.exchange(client, code, { code_verifier: crypto.randomBytes(32).toString('base64url') }).expect(400);
    // The wrong attempt used the code up: the right verifier no longer helps
    await ctx.exchange(client, code).expect(400);

    code = await ctx.approve(ctx.sam, client);
    await ctx.exchange(other, code).expect(400);
    code = await ctx.approve(ctx.sam, client);
    await ctx.exchange(client, code, { redirect_uri: 'https://elsewhere.example.com/cb' }).expect(400);
    code = await ctx.approve(ctx.sam, client);
    await ctx.exchange(client, code, { code_verifier: 'short' }).expect(400);
    await ctx.trade({ grant_type: 'password', username: 'sam', password: PASSWORD }).expect(400).expect(res => assert.equal(res.body.error, 'unsupported_grant_type'));
    await ctx.exchange(client, 'stc_not-a-code').expect(400);
});

test('a code expires after ten minutes', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    const code = await ctx.approve(ctx.sam, client);
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 11 * 60 * 1000);
    await ctx.exchange(client, code).expect(400);
});

test('the access token lasts an hour, then the refresh token (used once) gets a new pair', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    const first = (await ctx.exchange(client, await ctx.approve(ctx.sam, client)).expect(200)).body;
    await ctx.initialize(first.access_token).expect(200);

    ctx.clock.time = new Date(ctx.clock.time.getTime() + 61 * 60 * 1000);
    await ctx.initialize(first.access_token).expect(401);

    const second = (await ctx.trade({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: client.client_id }).expect(200)).body;
    assert.notEqual(second.access_token, first.access_token);
    assert.notEqual(second.refresh_token, first.refresh_token);
    await ctx.initialize(second.access_token).expect(200);
    // The refresh token was used up
    await ctx.trade({ grant_type: 'refresh_token', refresh_token: first.refresh_token }).expect(400).expect(res => assert.equal(res.body.error, 'invalid_grant'));
    // ...and one given to another app does not work for this one
    const other = await ctx.register({ client_name: 'Other' });
    await ctx.trade({ grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: other.client_id }).expect(400);
    // Still one row, as before
    assert.equal((await ctx.sam.get('/api/me/mcp-tokens').expect(200)).body.tokens.length, 1);

    // After ninety days of not being used, the person has to approve again
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 91 * 24 * 60 * 60 * 1000);
    await ctx.trade({ grant_type: 'refresh_token', refresh_token: second.refresh_token }).expect(400);
});

test('revoking the app signs it out for good, and so does disabling the person', async () => {
    const ctx = await setup();
    const client = await ctx.register();
    const tokens = (await ctx.exchange(client, await ctx.approve(ctx.sam, client)).expect(200)).body;
    const [row] = (await ctx.sam.get('/api/me/mcp-tokens').expect(200)).body.tokens;
    await ctx.sam.delete(`/api/me/mcp-tokens/${row.id}`).expect(200);
    await ctx.initialize(tokens.access_token).expect(401);
    await ctx.trade({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }).expect(400);

    // Another approval, then the account is disabled by the admin
    const next = (await ctx.exchange(client, await ctx.approve(ctx.sam, client)).expect(200)).body;
    const users = (await ctx.root.get('/api/admin/users').expect(200)).body.users || (await ctx.root.get('/api/admin/users')).body;
    const id = (Array.isArray(users) ? users : users.users).find(u => u.username === 'sam').id;
    await ctx.root.patch(`/api/admin/users/${id}`).send({ disabled: true }).expect(200);
    await ctx.initialize(next.access_token).expect(401);
    await ctx.trade({ grant_type: 'refresh_token', refresh_token: next.refresh_token }).expect(400);
});

test('a person cannot hold more than MAX_MCP_TOKENS tokens, but approving an app they already approved is always allowed', async () => {
    const ctx = await setup();
    for (let i = 0; i < MAX_MCP_TOKENS; i++) await ctx.sam.post('/api/me/mcp-tokens').send({ name: `t${i}` }).expect(201);
    const client = await ctx.register();
    const refused = await ctx.sam.post('/oauth/decision').send({ ...ctx.authorize(client), approve: true }).expect(409);
    assert.equal(refused.body.error, 'too_many_tokens');
    // Free one place, approve, and then approving again replaces it instead of needing another
    const [first] = (await ctx.sam.get('/api/me/mcp-tokens').expect(200)).body.tokens;
    await ctx.sam.delete(`/api/me/mcp-tokens/${first.id}`).expect(200);
    await ctx.exchange(client, await ctx.approve(ctx.sam, client)).expect(200);
    await ctx.exchange(client, await ctx.approve(ctx.sam, client)).expect(200);
});

test('the sign-in page is plain script served by this server (nothing inline, nothing from elsewhere)', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'oauth.html'), 'utf8');
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), 'no inline script');
    assert.ok(!/\son\w+="/.test(html), 'no inline handlers');
    assert.ok(!/https?:\/\//.test(html.replace(/<meta[^>]*>/g, '')), 'no address outside this server');
    const script = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'oauth.js'), 'utf8');
    assert.ok(!script.includes('innerHTML'), 'what the app sends is set as text');
});
