const express = require('express');
const rateLimit = require('express-rate-limit');

// Sign in, your own account, and the stashes you follow. Mounted at /api. All of it answers 404 when accounts are off.
function createUserRoutes({ controller, restore, config }) {
    const router = express.Router();
    const c = controller;

    // Only wrong passwords count, like the admin sign-in, so typing it right never blocks anyone
    const wrongPasswords = () =>
        rateLimit({
            windowMs: 15 * 60 * 1000,
            limit: () => config.rateUserLogin,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            skipSuccessfulRequests: true,
            message: { error: 'Too many wrong passwords. Try again in a few minutes.' },
        });
    // The "share with" box asks as the owner types: a generous limit, so it cannot be used to list the accounts quickly
    const suggestLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 60,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { error: 'Too many searches. Wait a moment.' },
    });
    const exportLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { error: 'Too many exports. Try again in a few minutes.' },
    });
    // A restore is two requests (the zip, then the choices), and a name clash means another go: more room than an export
    const restoreLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 40,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { error: 'Too many restores. Try again in a few minutes.' },
    });
    const loginLimiter = wrongPasswords();
    const passwordLimiter = wrongPasswords();
    // Following a stash checks its password, so it is limited like unlocking one (wrong ones only, per address)...
    const followLimiter = rateLimit({
        windowMs: 30 * 60 * 1000,
        limit: config.rateUnlock,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        skipSuccessfulRequests: true,
        message: { error: 'Too many wrong passwords. Try again in a few minutes.' },
    });
    // ...and, like every route that names a stash, only requests for a stash that does not exist count here, with the
    // tighter limit, so names cannot be guessed quickly through the follow form
    const missLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: config.rateNotFound,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        requestWasSuccessful: (req, res) => res.statusCode !== 404,
        skipSuccessfulRequests: true,
        message: { error: 'Too many stashes that do not exist. Slow down.' },
    });

    router.post('/auth/login', c.enabledOnly, loginLimiter, c.login);
    router.post('/auth/logout', c.enabledOnly, c.logout);
    // Reset by email. Every request counts (the answer is always the same), so nobody can mail-bomb an address
    const resetLimiter = limit => rateLimit({
        windowMs: 15 * 60 * 1000,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { error: 'Too many attempts. Try again in a few minutes.' },
    });
    router.post('/auth/forgot', c.enabledOnly, resetLimiter(5), c.forgot);
    router.post('/auth/reset', c.enabledOnly, resetLimiter(10), c.reset);
    router.get('/me', c.me);
    router.patch('/me', c.requireUser, passwordLimiter, c.updateProfile);
    router.post('/me/password',c.requireUser, passwordLimiter, c.changePassword);
    router.put('/me/email', c.requireUser, passwordLimiter, c.setEmail);
    router.put('/me/accent', c.requireUser, c.setAccent);
    router.get('/me/mcp-default', c.requireUser, c.getMcpDefault);
    router.put('/me/mcp-default', c.requireUser, c.setMcpDefault);
    router.get('/me/mcp-tokens', c.requireUser, c.listMcpTokens);
    router.post('/me/mcp-tokens', c.requireUser, c.createMcpToken);
    router.delete('/me/mcp-tokens/:id', c.requireUser, c.revokeMcpToken);
    router.get('/me/users/suggest', c.requireUser, suggestLimiter, c.suggestUsers);
    router.get('/me/clipboard', c.requireUser, c.clipboardStash);
    router.put('/me/clipboard', c.requireUser, followLimiter, c.setClipboardStash);
    router.post('/me/clipboard/notes', c.requireUser, c.saveClipboardNote);
    router.get('/me/stashes', c.requireUser, c.listStashes);
    // A zip of several of your stashes, one folder each (a big job: a few a quarter of an hour)
    router.get('/me/export', c.requireUser, exportLimiter, c.exportStashes);
    // Restore from such a zip, in two steps: send the zip (the answer lists what is in it), then say what to do with each stash
    router.post('/me/restore', c.requireUser, restoreLimiter, restore.upload);
    router.post('/me/restore/:id', c.requireUser, restoreLimiter, restore.commit);
    router.delete('/me/restore/:id', c.requireUser, restore.cancel);
    router.post('/me/stashes', c.requireUser, followLimiter, missLimiter, c.follow);
    router.delete('/me/stashes/:slug', c.requireUser, c.unfollow);
    router.post('/me/stashes/:slug/seen', c.requireUser, c.seen);
    router.put('/me/stashes/:slug/group', c.requireUser, c.setGroup);
    router.put('/me/groups', c.requireUser, c.renameGroup);
    router.put('/me/stashes/:slug/pin', c.requireUser, c.pin);
    router.delete('/me/stashes/:slug/pin', c.requireUser, c.unpin);

    return router;
}

module.exports = createUserRoutes;
