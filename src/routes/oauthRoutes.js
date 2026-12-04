const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { generateLinkToken, hashLinkToken } = require('../utils/token');

// Signing an AI app in with OAuth, for the ones that cannot be given a token to paste (ChatGPT, Claude on the web). It follows the
// MCP authorization rules: the app finds out where to sign in from /.well-known/oauth-protected-resource (named in the 401 of /mcp),
// registers itself (POST /oauth/register), sends the person to /oauth/authorize to approve it, and then trades the code it is
// handed for tokens (POST /oauth/token). Only public apps with PKCE (S256) are supported: nothing secret is kept by an app.
//
// What an app ends up with is an access token that acts exactly like one made under User Settings > MCP: it is a row of mcp_tokens,
// so it is listed and revoked there, and the stashes it reaches are the ones their owner switched on for assistants. The difference
// is that it expires (an hour), and a refresh token (used once, 90 days) gets the app a new one without asking the person again.
// Mounted only while the MCP server runs.
const CODE_MS = 10 * 60 * 1000;
const ACCESS_MS = 60 * 60 * 1000;
const REFRESH_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_CLIENTS = 500;
const MAX_REDIRECTS = 10;
const MAX_TOKENS = 10; // the same number of sign-ins a person can have as the user controller allows
const MAX_NAME = 40;
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'about:', 'blob:', 'ftp:', 'ws:', 'wss:']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

// https, plain http only to this very computer (an app's own listener), or an app's own address scheme (cursor://...), never a
// page that could run a script. The address must name no fragment.
function validRedirect(value) {
    if (typeof value !== 'string' || !value || value.length > 500) return false;
    let url;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:') return LOOPBACK.has(url.hostname);
    return !FORBIDDEN_SCHEMES.has(url.protocol);
}

function cleanName(value) {
    const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
    return name.slice(0, MAX_NAME) || 'An AI assistant';
}

// The PKCE challenge of a verifier: base64url of its SHA-256
const challengeOf = verifier => crypto.createHash('sha256').update(verifier).digest('base64url');
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

function sameText(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createOAuthRoutes({ users, userAuth, config, audit, now = () => new Date() }) {
    const router = express.Router();
    const base = req => config.publicUrl || `${req.protocol}://${req.get('host')}`;

    // Codes handed out and not yet used: kept in memory (they live ten minutes, and one lost by a restart only makes the app ask
    // again), by the hash of the code
    const codes = new Map();
    const sweep = () => {
        const at = now().getTime();
        for (const [key, entry] of codes) if (entry.expires < at) codes.delete(key);
    };

    const limiter = (limit, windowMs, extra = {}) =>
        rateLimit({ windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'too_many_requests', error_description: 'Too many requests, slow down.' }, ...extra });
    const registerLimiter = limiter(20, 60 * 60 * 1000);
    // Only requests that failed count, so an app that does everything right is never held up
    const tokenLimiter = limiter(60, 15 * 60 * 1000, { requestWasSuccessful: (req, res) => res.statusCode < 400, skipSuccessfulRequests: true });
    const decisionLimiter = limiter(60, 15 * 60 * 1000);
    const lookupLimiter = limiter(120, 60 * 1000);

    const jsonBody = express.json({ limit: '10kb' });
    const formBody = express.urlencoded({ extended: false, limit: '10kb' });

    // ---- where to sign in: the two descriptions an app reads first ----

    const protectedResource = (req, res) => {
        res.set('Cache-Control', 'no-store').json({
            resource: `${base(req)}/mcp`,
            authorization_servers: [base(req)],
            bearer_methods_supported: ['header'],
            scopes_supported: ['mcp'],
            resource_name: 'Stashly',
        });
    };
    router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], protectedResource);

    router.get('/.well-known/oauth-authorization-server', (req, res) => {
        const origin = base(req);
        res.set('Cache-Control', 'no-store').json({
            issuer: origin,
            authorization_endpoint: `${origin}/oauth/authorize`,
            token_endpoint: `${origin}/oauth/token`,
            registration_endpoint: `${origin}/oauth/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            scopes_supported: ['mcp'],
        });
    });

    // ---- an app introduces itself ----

    router.post('/oauth/register', registerLimiter, jsonBody, (req, res) => {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
        if (!uris.length || uris.length > MAX_REDIRECTS || !uris.every(validRedirect)) {
            return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'Send redirect_uris: up to 10 addresses, each https (or http on this computer, or the app\'s own scheme), without a #.' });
        }
        users.pruneOAuthClients(now());
        if (users.countOAuthClients() >= MAX_CLIENTS) {
            return res.status(503).json({ error: 'temporarily_unavailable', error_description: 'Too many apps are registered. Try again later.' });
        }
        const client = { id: `stc_${generateLinkToken().slice(0, 22)}`, name: cleanName(body.client_name), redirectUris: [...new Set(uris)] };
        users.createOAuthClient(client, now());
        res.status(201).set('Cache-Control', 'no-store').json({
            client_id: client.id,
            client_id_issued_at: Math.floor(now().getTime() / 1000),
            client_name: client.name,
            redirect_uris: client.redirectUris,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
        });
    });

    // ---- the person approves it (the page is /oauth/authorize; these are what its script asks) ----

    // What an authorization request is asking for, or why it is refused. Nothing is sent back to the app's address here: a wrong
    // client or address is shown to the person, never redirected to.
    const checkRequest = q => {
        if (!userAuth.enabled) return { error: 'Accounts are not enabled on this server, so there is nobody to sign in as.' };
        const client = users.getOAuthClient(q.client_id);
        if (!client) return { error: 'This app is not registered here. Start again from the app.' };
        if (typeof q.redirect_uri !== 'string' || !client.redirectUris.includes(q.redirect_uri)) return { error: 'The address the app asked to be sent back to is not one it registered.' };
        if (q.response_type !== 'code') return { error: 'Only response_type=code is supported.' };
        if (q.code_challenge_method !== 'S256' || typeof q.code_challenge !== 'string' || !/^[A-Za-z0-9\-_]{43}$/.test(q.code_challenge)) {
            return { error: 'The app has to use PKCE with S256 (code_challenge_method=S256).' };
        }
        return { client };
    };

    router.get('/oauth/request', lookupLimiter, (req, res) => {
        const found = checkRequest(req.query);
        if (found.error) return res.status(400).json({ error: 'invalid_request', error_description: found.error });
        let host = '';
        try {
            host = new URL(req.query.redirect_uri).host || new URL(req.query.redirect_uri).protocol;
        } catch { /* validated when registered */ }
        res.set('Cache-Control', 'no-store').json({ client: { name: found.client.name }, returnsTo: host });
    });

    const redirectBack = (uri, params) => {
        const url = new URL(uri);
        for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') url.searchParams.set(key, value);
        return url.toString();
    };

    router.post('/oauth/decision', decisionLimiter, jsonBody, (req, res) => {
        // The sign-in cookie only goes along with requests made from this site's own pages (it is SameSite=Strict)
        if (!req.user) return res.status(401).json({ error: 'sign_in', error_description: 'Sign in first.' });
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const found = checkRequest(body);
        if (found.error) return res.status(400).json({ error: 'invalid_request', error_description: found.error });
        const state = typeof body.state === 'string' ? body.state.slice(0, 500) : undefined;
        if (body.approve !== true) {
            audit('oauth.denied', { req, actor: 'user', detail: { user: req.user.id, client: found.client.id } });
            return res.json({ redirect: redirectBack(body.redirect_uri, { error: 'access_denied', error_description: 'The user did not approve.', state }) });
        }
        if (!users.hasOAuthToken(req.user.id, found.client.id) && users.countMcpTokens(req.user.id) >= MAX_TOKENS) {
            return res.status(409).json({ error: 'too_many_tokens', error_description: `You already have ${MAX_TOKENS} tokens. Revoke one under User Settings > MCP first.` });
        }
        sweep();
        if (codes.size > 2000) return res.status(503).json({ error: 'temporarily_unavailable', error_description: 'Try again in a moment.' });
        const code = `stc_${generateLinkToken()}`;
        codes.set(hashLinkToken(code), {
            clientId: found.client.id,
            userId: req.user.id,
            redirectUri: body.redirect_uri,
            challenge: body.code_challenge,
            expires: now().getTime() + CODE_MS,
        });
        audit('oauth.approved', { req, actor: 'user', detail: { user: req.user.id, client: found.client.id } });
        res.json({ redirect: redirectBack(body.redirect_uri, { code, state }) });
    });

    // ---- the app trades its code (or refresh token) for tokens ----

    const failure = (res, error, description, status = 400) => res.status(status).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json({ error, error_description: description });

    // A new access token and refresh token; the answer the app gets
    const tokenAnswer = access => ({
        access_token: access.token,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_MS / 1000),
        refresh_token: access.refresh,
        scope: 'mcp',
    });
    const newTokens = () => {
        const token = `stm_${generateLinkToken()}`;
        const refresh = `str_${generateLinkToken()}`;
        const at = now().getTime();
        return {
            token,
            refresh,
            row: {
                accessHash: hashLinkToken(token),
                last4: token.slice(-4),
                accessExpiresAt: new Date(at + ACCESS_MS).toISOString(),
                refreshHash: hashLinkToken(refresh),
                refreshExpiresAt: new Date(at + REFRESH_MS).toISOString(),
            },
        };
    };

    router.post('/oauth/token', tokenLimiter, jsonBody, formBody, (req, res) => {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
        if (body.grant_type === 'authorization_code') {
            const key = typeof body.code === 'string' ? hashLinkToken(body.code) : '';
            const entry = codes.get(key);
            // A code works once, whatever comes of it
            codes.delete(key);
            if (!entry || entry.expires < now().getTime()) return failure(res, 'invalid_grant', 'The code is wrong or has expired.');
            if (body.client_id !== entry.clientId || body.redirect_uri !== entry.redirectUri) return failure(res, 'invalid_grant', 'The code was not given to this app and address.');
            if (typeof body.code_verifier !== 'string' || !VERIFIER.test(body.code_verifier) || !sameText(challengeOf(body.code_verifier), entry.challenge)) {
                return failure(res, 'invalid_grant', 'The code_verifier does not match.');
            }
            const user = users.findById(entry.userId);
            const client = users.getOAuthClient(entry.clientId);
            if (!user || user.disabled || !client) return failure(res, 'invalid_grant', 'This sign-in is no longer valid.');
            const fresh = newTokens();
            users.issueOAuthToken(user.id, client.id, { name: client.name, ...fresh.row }, now());
            audit('oauth.token_issued', { req, actor: 'mcp', detail: { user: user.id, client: client.id, grant: 'code' } });
            return res.json(tokenAnswer(fresh));
        }
        if (body.grant_type === 'refresh_token') {
            const found = typeof body.refresh_token === 'string' ? users.findOAuthByRefreshHash(hashLinkToken(body.refresh_token), now()) : null;
            if (!found) return failure(res, 'invalid_grant', 'The refresh token is wrong, used already, expired or revoked.');
            if (body.client_id && body.client_id !== found.client_id) return failure(res, 'invalid_grant', 'The refresh token was not given to this app.');
            const fresh = newTokens();
            users.rotateOAuthToken(found.id, fresh.row);
            audit('oauth.token_issued', { req, actor: 'mcp', detail: { user: found.user_id, client: found.client_id, grant: 'refresh' } });
            return res.json(tokenAnswer(fresh));
        }
        failure(res, 'unsupported_grant_type', 'Use grant_type authorization_code or refresh_token.');
    });

    return router;
}

module.exports = { createOAuthRoutes, validRedirect };
