const express = require('express');
const rateLimit = require('express-rate-limit');
const { hashLinkToken } = require('../utils/token');
const { createServer, StashlyApi } = require('../utils/mcp');

// The server's own MCP endpoint, POST /mcp (the "Streamable HTTP" transport, answering every request with plain JSON). It is
// only mounted when the MCP server is switched on in Admin > Server Settings > MCP when Stashly starts.
//
// Every request needs an access token (Authorization: Bearer <token>). A token belongs to a user, who makes it under User Settings > Access tokens
// (only its hash is stored), and the request acts as that user: the tools reach Stashly's own API signed in as them, on the very
// connection address the request arrived at, so every limit and rule of the server applies, and so do the user's own rights
// (stashes they own or were given, private ones included). On top of that a stash has to be switched on for MCP by its owner
// (Options > Access): any other stash is answered as if it did not exist. The tools are the same ones bin/stashly-mcp.js offers.
function createMcpRoutes({ model, users, userAuth, config, audit, activity, now = () => new Date() }) {
    const router = express.Router();

    // One client per user: it keeps the unlock cookies and the passwords of stashes that user's assistants made, so a stash made by
    // one call can be used by the next, and nothing one user unlocked is ever used for another
    const clients = new Map();
    const clientFor = user => {
        let api = clients.get(user.id);
        if (!api) {
            api = new StashlyApi('http://127.0.0.1', '');
            clients.set(user.id, api);
        }
        return api;
    };

    // When each user's assistants made stashes in the last 24 hours (kept in memory: a restart starts the count again)
    const made = new Map();
    const madeBy = userId => {
        const cutoff = now().getTime() - 24 * 3600 * 1000;
        const list = (made.get(userId) || []).filter(at => at > cutoff);
        made.set(userId, list);
        return list;
    };

    // Only wrong or missing tokens count towards it (a correct request never adds to the count); an address that has tried too
    // many has to wait before anything it sends is looked at, so tokens cannot be guessed at speed
    const guessLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 30,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        requestWasSuccessful: (req, res) => res.statusCode !== 401,
        skipSuccessfulRequests: true,
        message: { error: 'Too many requests with a wrong token. Try again in a few minutes.' },
    });
    const readLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: () => Math.max(config.rateRead, 1),
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { error: 'Too many requests, slow down.' },
    });

    const authorize = (req, res, next) => {
        // Tells an app where this server's sign-in is described (OAuth, see routes/oauthRoutes.js), so it can start it
        const metadata = `${config.publicUrl || `${req.protocol}://${req.get('host')}`}/.well-known/oauth-protected-resource`;
        const unauthorized = error => res.status(401).set('WWW-Authenticate', `Bearer resource_metadata="${metadata}"`).json({ error });
        const match = /^Bearer (.+)$/i.exec(req.get('authorization') || '');
        const found = match ? users.findMcpTokenByHash(hashLinkToken(match[1].trim()), now()) : null;
        if (!found) return unauthorized('A valid access token is needed (Authorization: Bearer <token>). Make one under User Settings > Access tokens.');
        users.touchMcpToken(found.token_id, now());
        req.mcp = { user: found, tokenId: found.token_id, tokenName: found.token_name, last4: found.token_last4, app: Boolean(found.token_client_id) };
        next();
    };

    // The MCP specification asks a server on HTTP to check where a request came from, so a web page in the person's browser cannot
    // drive it (DNS rebinding). Assistants are programs and send no Origin; a browser always does. One is let through only when
    // it is this server's own address.
    const sameOrigin = (req, res, next) => {
        const origin = req.get('origin');
        if (!origin) return next();
        let allowed = [];
        try { allowed = [new URL(config.publicUrl || `${req.protocol}://${req.get('host')}`).origin, `${req.protocol}://${req.get('host')}`]; } catch { /* a bad PUBLIC_URL allows only the host the request came to */ }
        if (allowed.includes(origin)) return next();
        res.status(403).json({ error: 'This address does not accept requests from web pages on other sites.' });
    };

    // JSON-RPC bodies; as large as the API allows a note to be, plus the envelope
    const body = (req, res, next) => express.json({ limit: `${Math.ceil((config.maxNoteBytes * 2) / 1024) + 4}kb` })(req, res, next);

    // The address this very request came in on, so the tools can call back into the same server whatever it is bound to
    // (an address bound to one interface only, a container, a port mapping)
    const localBase = req => {
        const host = req.socket.localAddress || '127.0.0.1';
        return `http://${host.includes(':') ? `[${host}]` : host}:${req.socket.localPort}`;
    };

    router.post('/', sameOrigin, readLimiter, guessLimiter, authorize, body, async (req, res) => {
        const message = req.body;
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one JSON-RPC message as application/json.' } });
        }
        const user = req.mcp.user;
        // This request's own view of the user's client: its own addresses and sign-in. The links given back use the server's public
        // address when it is set (Admin > Server Settings > Email > Address of this server), else the host the client called; the caller
        // holds the access token, so that is not a visitor's input to distrust.
        const scoped = Object.create(clientFor(user));
        scoped.base = localBase(req);
        scoped.publicBase = config.publicUrl || `${req.protocol}://${req.get('host')}`;
        scoped.userCookie = userAuth.internalCookie(user);
        scoped.whoami = async () => ({
            username: user.username,
            token: req.mcp.tokenName || 'unnamed',
            last4: req.mcp.last4 || '',
            app: Boolean(req.mcp.app),
            stashes: (await scoped.mine()).length,
        });
        // Whether the stash is switched on for assistants. A stash that is not there passes (the call says so), and a stash that is
        // off is described exactly like one that is not there.
        scoped.policy = async name => {
            const stash = model.findBySlug(name);
            if (!stash) return { allowed: true, hideSensitive: true };
            return { allowed: Boolean(stash.mcp_access), hideSensitive: Boolean(stash.mcp_hide_sensitive) };
        };
        // A runaway assistant could otherwise fill the server's stash limit for everyone: one person's assistants may make only so
        // many stashes in 24 hours (0 turns it off)
        scoped.beforeCreate = async () => {
            const cap = config.mcpStashesPerDay;
            if (!(cap > 0)) return null;
            const recent = madeBy(user.id);
            if (recent.length < cap) return null;
            return `Assistants acting for this person have already made ${recent.length} stashes in the last 24 hours, the most this server allows (${cap}). Use one that exists (list_stashes), or ask them to make more by hand or to wait.`;
        };
        // A stash an assistant makes is its user's own: switched on for assistants, with the secret and burn notes kept from them, and
        // private (only its owner opens it) unless the assistant was told to make it open (a link or a password)
        scoped.created = async (name, { open } = {}) => {
            madeBy(user.id).push(now().getTime());
            const stash = model.findBySlug(name);
            if (!stash) return { private: false };
            model.setMcp(stash.id, { access: true, hideSensitive: true });
            if (open || !stash.owner_id) return { private: false };
            model.setPrivate(stash.id, true);
            return { private: true };
        };
        // The stashes of this user that assistants may use: their own and the ones shared with them (and open ones they follow),
        // only when the owner switched MCP on. A stash that needs a password they have not given is left out: it could not be opened.
        scoped.mine = async () => {
            users.ensureOwnerFollows(user.id);
            return users.listFollows(user.id, now())
                .filter(row => row.mcp_access && (row.owner_id === user.id || row.member_role || (!row.is_private && !row.password_hash)))
                .map(row => ({
                    slug: row.slug,
                    label: row.label || null,
                    owned: row.owner_id === user.id,
                    role: row.owner_id === user.id ? 'full' : row.member_role || 'view',
                    hasPassword: Boolean(row.password_hash),
                    expiresAt: row.expires_at || null,
                    pinned: row.pinned_at ? 1 : 0,
                    latest: row.latest_at || row.added_at || '',
                }))
                .sort((a, b) => b.pinned - a.pinned || (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0));
        };
        const mcp = createServer({
            api: scoped,
            // The stash the call touched goes in as the usual keyed hash, like every other audit line (never its name)
            onTool: (tool, failed, stash) => {
                audit('mcp.tool_called', { req, stash: stash || undefined, actor: 'mcp', detail: { tool, failed: Boolean(failed), user: user.id, token: req.mcp.tokenId } });
                const row = stash && typeof stash === 'object' ? stash : stash ? model.findBySlug(stash) : null;
                if (activity) activity.add({ req, action: `AI assistant: ${tool}${failed ? ' (failed)' : ''}`, stash: row, userId: user.id, status: failed ? 400 : 200 });
            },
        });
        try {
            const reply = await mcp.handle(message);
            // A notification (no id) gets no body
            if (!reply) return res.status(202).end();
            res.set('Cache-Control', 'no-store').json(reply);
        } catch (err) {
            console.error('MCP request failed:', err && err.message);
            res.status(500).json({ jsonrpc: '2.0', id: message.id === undefined ? null : message.id, error: { code: -32603, message: 'Internal error' } });
        }
    });

    // There is no event stream and no session to end: a client that asks for them is told so
    router.all('/', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Send MCP messages with POST.' }));
    return router;
}

module.exports = { createMcpRoutes };
