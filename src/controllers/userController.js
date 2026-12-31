// Accounts: sign in and out, change your own password, follow stashes and see them on one page, and (for admins) manage
// the users. No handler ever returns a password, a hash or a salt, and none puts a username, password, token or stash
// name in the audit log (a user is named there by id, a stash by the usual keyed hash).
const { hashPassword, verifyPassword, MAX_PASSWORD } = require('../utils/password');
const { parseTag } = require('../utils/tags');
const { linkTokenMatches, signToken, verifyToken, parseCookies, generateLinkToken, hashLinkToken } = require('../utils/token');
const { validAddress } = require('../utils/mailer');
const templates = require('../utils/emailTemplates');
const { UnlockLockout } = require('../utils/lockout');
const { noopAudit } = require('../utils/auditLog');
const { noopMetrics } = require('../utils/metrics');
const { ZipWriter, safeEntryName } = require('../utils/zipWriter');
const { planExport, writeEntries, fitsTogether } = require('../utils/stashExport');
const { grantRole, normalizeUsername, USERNAME_PATTERN, ROLES, MAX_MCP_TOKENS } = require('../models/userModel');
const MAX_PINS = 20;
const MAX_GROUP = 30;
const MAX_GROUPS = 30;
const RESET_MINUTES = 60;
const RESET_COOLDOWN_MS = 5 * 60 * 1000;
const BAD_LINK = 'This link is not valid or has expired. Ask for a new one.';

const GENERIC_LOGIN_ERROR = 'That username or password is not right.';
const NOT_ENABLED = 'Accounts are not enabled on this server.';
const MAX_DISPLAY_NAME = 60;
const MAX_TOKEN_NAME = 40;
const MANAGED_MESSAGE = 'This account is set by ADMIN_USERNAME and ADMIN_PASSWORD in the server environment.';

// Ids are numbers in the address; anything else is "no such user"
const idOf = req => {
    const id = Number(req.params.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const ACCENTS = ['blue', 'indigo', 'purple', 'pink', 'orange', 'green', 'teal', 'cyan', 'sky', 'fuchsia', 'rose', 'amber', 'slate'];

// The optional display name: undefined stays undefined (no change), null or empty clears it
function parseDisplayName(value) {
    if (value === undefined) return { value: undefined };
    if (value === null || value === '') return { value: null };
    if (typeof value !== 'string') return { error: 'The display name must be text.' };
    const name = value.trim();
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) return { error: 'The display name cannot hold control characters.' };
    if (name.length > MAX_DISPLAY_NAME) return { error: `The display name can be at most ${MAX_DISPLAY_NAME} characters.` };
    return { value: name || null };
}

// The optional email address: undefined stays undefined (no change), null or empty clears it. Stored lowercase.
function parseEmail(value) {
    if (value === undefined) return { value: undefined };
    if (value === null || value === '') return { value: null };
    if (typeof value !== 'string') return { error: 'The email address must be text.' };
    const email = value.trim().toLowerCase();
    if (!validAddress(email)) return { error: 'That is not a valid email address.' };
    return { value: email };
}

// A read-only or drop-box link as people have it: the token itself, or the whole address ".../s/NAME#view=TOKEN".
// Parsed leniently. Returns { kind: 'view' | 'drop' | null, token } (kind is null for a bare token) or null.
function parseLink(value) {
    if (typeof value !== 'string') return null;
    const text = value.trim().slice(0, 2000);
    const tagged = /[#&?](view|drop)=([A-Za-z0-9_-]{16,128})/.exec(text);
    if (tagged) return { kind: tagged[1], token: tagged[2] };
    return /^[A-Za-z0-9_-]{16,128}$/.test(text) ? { kind: null, token: text } : null;
}

// The stash name out of a whole address (".../s/NAME#..."), or the text itself when it is already a name
function slugFrom(value) {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    const inAddress = /\/s\/([^/?#\s]+)/.exec(text);
    let name = inAddress ? inAddress[1] : text;
    try {
        name = decodeURIComponent(name);
    } catch {
        // keep it as typed
    }
    return name.toLowerCase().slice(0, 100);
}

class UserController {
    // stashes: the StashController, so following uses its lockout counters and its rules for who may do what
    constructor({ model, users, userAuth, adminAuth, config, stashes, mailer = null, secret = '', now = () => new Date(), audit = noopAudit, metrics = noopMetrics }) {
        this.model = model;
        this.users = users;
        this.userAuth = userAuth;
        this.adminAuth = adminAuth;
        this.config = config;
        this.stashes = stashes;
        this.mailer = mailer;
        this.secret = secret;
        // When a reset link was last sent for a user, so one account cannot be mailed over and over
        this.resetSentAt = new Map();
        // The last emails started in the background (a reply never waits for the mail server): tests wait for it
        this.pending = Promise.resolve();
        this.now = now;
        this.audit = audit;
        this.metrics = metrics;
        // The wrong-password counts of sign-ins, in their own instance of the stash lockout (same rules, same settings).
        // Keyed "user:<username>", so a username's counts can never meet a stash's.
        this.lockout = new UnlockLockout({ config, now });
        this.dummy = null;
    }

    // A real hash to check against when the username does not exist, so an unknown username costs the same scrypt work
    // as a wrong password and the response time does not tell the two apart
    dummyCredentials() {
        if (!this.dummy) this.dummy = hashPassword('not-a-real-password-for-timing-only');
        return this.dummy;
    }

    cleanup = () => {
        this.lockout.sweep();
        const cutoff = this.now().getTime() - RESET_COOLDOWN_MS;
        for (const [id, at] of this.resetSentAt) if (at < cutoff) this.resetSentAt.delete(id);
    };

    // ---- password reset by email ----

    // Reset links need working email AND the address of this server (the links never use the request's Host header)
    get resetReady() {
        return Boolean(this.mailer && this.mailer.enabled && this.mailer.publicUrl);
    }

    resetSalt(user) {
        return `${user.password_salt}|${user.email}|v${user.session_version}`;
    }

    // "<user id>.<expiry>.<signature>". The signature covers the password salt, the email and the session version, so the
    // link stops working the moment the password is changed (single use), the email changes or sessions are ended.
    resetLink(user) {
        const expiresAt = this.now().getTime() + RESET_MINUTES * 60 * 1000;
        const token = `${user.id}.${signToken(this.secret, `reset:${user.id}`, this.resetSalt(user), expiresAt)}`;
        // In the fragment: it never reaches the server's logs, a proxy or a Referer header
        return `${this.mailer.publicUrl}/account#reset=${token}`;
    }

    // The user a reset token is for, or null
    userForToken(token) {
        const match = typeof token === 'string' ? /^(\d{1,12})\.(.{1,200})$/.exec(token) : null;
        const user = match ? this.users.findById(Number(match[1])) : null;
        if (!user || user.disabled || user.managed || !user.email) return null;
        return verifyToken(this.secret, `reset:${user.id}`, this.resetSalt(user), match[2], this.now().getTime()) ? user : null;
    }

    async sendReset(user, byAdmin) {
        return this.mailer.send({
            to: user.email,
            ...templates.resetEmail({ serverName: this.config.smtpFromName || 'Stashly', username: user.username, link: this.resetLink(user), minutes: RESET_MINUTES, byAdmin }),
        });
    }

    // Starts emails without waiting for them; a failure is only audited by the caller
    background(task) {
        this.pending = Promise.all([this.pending, Promise.resolve(task).catch(() => {})]).then(() => {});
    }

    // Always the same answer, whether or not an account matches, so this cannot be used to find out who has an account or
    // an email address. The mail goes out in the background so the answer does not take longer when one is sent.
    forgot = (req, res) => {
        if (!this.resetReady) return res.status(409).json({ error: 'Password reset by email is not set up on this server. Ask your administrator.' });
        const raw = req.body && req.body.identifier;
        if (typeof raw !== 'string' || !raw.trim() || raw.length > 254) return res.status(400).json({ error: 'Enter your username or email address.' });
        const text = raw.trim().toLowerCase();
        const found = text.includes('@') ? this.users.findByEmail(text) : [this.users.findByUsername(normalizeUsername(text))];
        const now = this.now().getTime();
        const targets = found.filter(user => user && !user.disabled && !user.managed && validAddress(user.email || '') && now - (this.resetSentAt.get(user.id) || 0) >= RESET_COOLDOWN_MS);
        for (const user of targets) this.resetSentAt.set(user.id, now);
        this.audit('user.reset_requested', { req, actor: 'visitor', detail: { matched: targets.length } });
        this.background(Promise.all(targets.map(async user => {
            try {
                await this.sendReset(user, false);
            } catch (err) {
                this.audit('email.send_failed', { req, actor: 'visitor', detail: { kind: 'reset', reason: err.code || 'failed' } });
            }
        })));
        res.json({ ok: true });
    };

    // Chooses a new password with the link from the email. Every session of the user ends; they sign in again.
    reset = async (req, res) => {
        const { token, password } = req.body || {};
        const min = this.config.minPasswordLength;
        if (typeof password !== 'string' || password.length < min || password.length > MAX_PASSWORD) {
            return res.status(400).json({ error: `The password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'password' });
        }
        const user = this.userForToken(token);
        if (user) req.activityUserId = user.id;
        if (!user) return res.status(400).json({ error: BAD_LINK, field: 'token' });
        const hashed = await hashPassword(password);
        // Checked again after the slow hashing: a second use of the same link in parallel must lose
        if (!this.userForToken(token)) return res.status(400).json({ error: BAD_LINK, field: 'token' });
        this.users.setPassword(user.id, hashed.hash, hashed.salt);
        this.lockout.clear(`user:${user.username}`);
        this.audit('user.password_reset_by_link', { req, actor: 'visitor', detail: { user: user.id } });
        if (this.mailer && this.mailer.enabled) {
            this.background(this.mailer.send({ to: user.email, ...templates.passwordChangedEmail({ serverName: this.config.smtpFromName || 'Stashly', username: user.username }) }));
        }
        res.json({ ok: true });
    };

    // The admin sends the user a reset link to their address
    emailReset = async (req, res) => {
        const user = this.editable(req, res);
        if (!user) return;
        if (!this.resetReady) return res.status(409).json({ error: 'Email is not ready. Set it up under Settings > Email, including the public address of this server.' });
        if (!user.email) return res.status(409).json({ error: 'This user has no email address. Add one first.' });
        try {
            await this.sendReset(user, true);
            this.audit('user.reset_link_sent', { req, actor: 'admin', detail: { user: user.id } });
            res.json({ ok: true });
        } catch (err) {
            this.audit('email.send_failed', { req, actor: 'admin', detail: { kind: 'reset', reason: err.code || 'failed' } });
            res.status(err.code === 'rate' ? 429 : 502).json({ error: err.message, detail: err.detail || '' });
        }
    };

    // Sets or clears your own email address. The current password is asked for: a session someone walked away from must
    // not be able to point the reset links somewhere else.
    setEmail = async (req, res) => {
        if (req.user.managed) return res.status(409).json({ error: MANAGED_MESSAGE });
        const { email, currentPassword } = req.body || {};
        const parsed = parseEmail(email);
        if (parsed.error || parsed.value === undefined) return res.status(400).json({ error: parsed.error || 'Enter an email address.', field: 'email' });
        const user = this.users.findById(req.user.id);
        const key = `user:${user.username}`;
        if (this.refuseIfLocked(res, key, req.ip)) return;
        if (typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, user.password_hash, user.password_salt))) {
            this.lockout.note(key, req.ip);
            this.audit('user.login_failed', { req, actor: 'user', detail: { via: 'email_change', user: user.id } });
            return res.status(401).json({ error: 'That is not your current password.', field: 'currentPassword' });
        }
        if (parsed.value !== (user.email || null)) {
            this.users.update(user.id, { email: parsed.value });
            this.audit('user.email_changed', { req, actor: 'user', detail: { user: user.id, cleared: parsed.value === null } });
            // The old address is told, so a takeover of the account does not go unnoticed
            if (user.email && this.mailer && this.mailer.enabled) {
                this.background(this.mailer.send({ to: user.email, ...templates.emailChangedEmail({ serverName: this.config.smtpFromName || 'Stashly', username: user.username }) }));
            }
        }
        res.json({ ok: true, email: parsed.value });
    };

    // Your own details, from the settings page: any of { displayName, username, email }. Only what is sent changes. The
    // name is harmless, but the username (how you sign in) and the email (where reset links go) are what takes an account
    // over, so changing either asks for the current password, like changing the password itself does. Sessions follow the
    // account's id, so you stay signed in under the new username.
    updateProfile = async (req, res) => {
        if (req.user.managed) return res.status(409).json({ error: MANAGED_MESSAGE });
        const body = req.body || {};
        const user = this.users.findById(req.user.id);
        const changes = {};
        if (body.displayName !== undefined) {
            const name = parseDisplayName(body.displayName);
            if (name.error) return res.status(400).json({ error: name.error, field: 'displayName' });
            if (name.value !== (user.display_name || null)) changes.displayName = name.value;
        }
        if (body.username !== undefined) {
            const username = normalizeUsername(body.username);
            if (!USERNAME_PATTERN.test(username)) {
                return res.status(400).json({ error: 'The username must be 3 to 40 letters, numbers, dots, dashes or underscores.', field: 'username' });
            }
            if (username !== user.username) changes.username = username;
        }
        if (body.email !== undefined) {
            const mail = parseEmail(body.email);
            if (mail.error) return res.status(400).json({ error: mail.error, field: 'email' });
            if (mail.value !== (user.email || null)) changes.email = mail.value;
        }
        const sensitive = changes.username !== undefined || changes.email !== undefined;
        if (sensitive) {
            const key = `user:${user.username}`;
            if (this.refuseIfLocked(res, key, req.ip)) return;
            const password = body.currentPassword;
            if (typeof password !== 'string' || !(await verifyPassword(password, user.password_hash, user.password_salt))) {
                this.lockout.note(key, req.ip);
                this.audit('user.login_failed', { req, actor: 'user', detail: { via: 'profile_change', user: user.id } });
                return res.status(401).json({ error: 'That is not your current password.', field: 'currentPassword' });
            }
        }
        const keys = Object.keys(changes);
        let updated = user;
        if (keys.length) {
            try {
                updated = this.users.update(user.id, changes);
            } catch (err) {
                if (err.code === 'DUPLICATE') return res.status(409).json({ error: err.message, field: 'username' });
                throw err;
            }
            if (changes.username !== undefined) this.lockout.clear(`user:${user.username}`);
            this.audit('user.profile_updated', { req, actor: 'user', detail: { user: user.id, keys } });
            // The old address is told, so a takeover of the account does not go unnoticed
            if (changes.email !== undefined && user.email && this.mailer && this.mailer.enabled) {
                this.background(this.mailer.send({ to: user.email, ...templates.emailChangedEmail({ serverName: this.config.smtpFromName || 'Stashly', username: updated.username }) }));
            }
        }
        res.json({ ok: true, user: this.userAuth.present(updated) });
    };

    // ---- guards ----

    enabledOnly =(req, res, next) => {
        if (!this.userAuth.enabled) return res.status(404).json({ error: NOT_ENABLED });
        next();
    };

    requireUser = (req, res, next) => {
        if (!this.userAuth.enabled) return res.status(404).json({ error: NOT_ENABLED });
        if (!req.user) return res.status(401).json({ error: 'Sign in first.', signedIn: false });
        next();
    };

    refuseIfLocked(res, key, ip) {
        const wait = this.lockout.locked(key, ip);
        if (!wait) return false;
        const minutes = Math.max(1, Math.ceil(wait / 60000));
        res.status(429)
            .set('Retry-After', String(Math.ceil(wait / 1000)))
            .json({ error: `Too many wrong attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.` });
        return true;
    }

    // ---- signing in ----

    login = async (req, res) => {
        const body = req.body || {};
        const username = normalizeUsername(body.username);
        if (!username || typeof body.password !== 'string' || !body.password) {
            return res.status(400).json({ error: 'Enter your username and password.' });
        }
        // Counted for the name as typed, whether or not such a user exists, so the lockout does not reveal which names exist
        const key = `user:${username.slice(0, 80)}`;
        if (this.refuseIfLocked(res, key, req.ip)) return;

        const user = this.users.findByUsername(username);
        // Whose activity this attempt belongs to (nobody is signed in yet)
        if (user) req.activityUserId = user.id;
        const target = user || (await this.dummyCredentials());
        const matches = await verifyPassword(body.password, target.password_hash || target.hash, target.password_salt || target.salt);
        if (!user || user.disabled || !matches) {
            const wasLocked = this.lockout.locked(key, req.ip) > 0;
            this.lockout.note(key, req.ip);
            this.metrics.inc('stashly_user_logins_total', ['failure']);
            this.audit('user.login_failed', { req, actor: 'visitor', detail: { via: 'login' } });
            if (!wasLocked && this.lockout.locked(key, req.ip) > 0) this.audit('user.locked_out', { req, actor: 'visitor' });
            // The same answer for an unknown name, a wrong password and a disabled account
            return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
        }
        this.lockout.clear(key);
        this.users.touchLogin(user.id, this.now());
        this.userAuth.startSession(req, res, user);
        this.metrics.inc('stashly_user_logins_total', ['success']);
        this.audit('user.login_succeeded', { req, actor: 'user', detail: { user: user.id } });
        res.json({ ok: true, user: this.userAuth.present(user) });
    };

    logout = (req, res) => {
        if (req.user) this.audit('user.logout', { req, actor: 'user', detail: { user: req.user.id } });
        this.userAuth.endSession(res);
        // Signing out of the account also signs this browser out of every stash it unlocked (by password or share link),
        // so nothing stays open for the next person at this computer
        for (const name of Object.keys(parseCookies(req.headers.cookie))) {
            if (/^stashly[vd]?_/.test(name)) res.clearCookie(name, { path: '/' });
        }
        res.json({ ok: true });
    };

    // 200 either way, so a page can ask who is signed in
    me = (req, res) => {
        if (!this.userAuth.enabled) return res.json({ enabled: false });
        const accent = req.user ? this.users.getAccent(req.user.id) : 'blue';
        // (accent is left out for the usual blue)
        res.json({ enabled: true, user: req.user || null, ...(accent !== 'blue' && { accent }), resetByEmail: this.resetReady, mcp: { running: Boolean(this.config.mcpRunning), path: '/mcp' } });
    };

    // The theme colour of this person's screens. The names are those of views/theme.js and styles.css.
    setAccent = (req, res) => {
        const accent = req.body && req.body.accent;
        if (!ACCENTS.includes(accent)) return res.status(400).json({ error: `Send "accent": one of ${ACCENTS.join(', ')}.` });
        this.users.setAccent(req.user.id, accent);
        res.json({ accent });
    };

    // ---- your MCP access tokens ----
    // A token lets an AI assistant act as you (and only on the stashes whose owner switched MCP on). Each has a name, so you can
    // tell where it is used, and its last four characters, so you can match it to the one in a client's settings. The token itself
    // is shown once, when it is made: only its hash is kept.
    presentMcpToken(row) {
        return { id: row.id, name: row.name, last4: row.last4 || '', createdAt: row.created_at, lastUsedAt: row.last_used_at || null, app: Boolean(row.client_id) };
    }

    // Whether the stashes you make from now on start switched on for assistants (with secret and burn notes kept from them)
    getMcpDefault = (req, res) => res.json({ running: Boolean(this.config.mcpRunning), enabled: this.users.getMcpDefault(req.user.id) });

    setMcpDefault = (req, res) => {
        const enabled = req.body && req.body.enabled;
        if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Send "enabled": true or false.' });
        this.users.setMcpDefault(req.user.id, enabled);
        this.audit('user.mcp_default', { req, actor: 'user', detail: { user: req.user.id, enabled } });
        res.json({ running: Boolean(this.config.mcpRunning), enabled });
    };

    listMcpTokens = (req, res) => {
        res.json({ running: Boolean(this.config.mcpRunning), path: '/mcp', max: MAX_MCP_TOKENS, tokens: this.users.listMcpTokens(req.user.id).map(row => this.presentMcpToken(row)) });
    };

    createMcpToken = (req, res) => {
        if (!this.config.mcpRunning) return res.status(409).json({ error: 'The MCP server is not running on this server. The admin turns it on in Settings > MCP.' });
        const raw = req.body && req.body.name;
        const name = typeof raw === 'string' ? raw.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
        if (!name) return res.status(400).json({ error: 'Name the token after where it is used, for example "Claude Code on my laptop".', field: 'name' });
        if (name.length > MAX_TOKEN_NAME) return res.status(400).json({ error: `The name can be at most ${MAX_TOKEN_NAME} characters.`, field: 'name' });
        if (this.users.countMcpTokens(req.user.id) >= MAX_MCP_TOKENS) return res.status(409).json({ error: `You can have ${MAX_MCP_TOKENS} tokens. Revoke one you no longer use first.` });
        const token = `stm_${generateLinkToken()}`;
        const row = this.users.createMcpToken(req.user.id, { name, hash: hashLinkToken(token), last4: token.slice(-4) }, this.now());
        this.audit('user.mcp_token_created', { req, actor: 'user', detail: { user: req.user.id, token: row.id } });
        res.status(201).json({ ...this.presentMcpToken(row), token });
    };

    revokeMcpToken = (req, res) => {
        const id = idOf(req);
        if (!id || !this.users.deleteMcpToken(id, req.user.id)) return res.status(404).json({ error: 'No such token.' });
        this.audit('user.mcp_token_revoked', { req, actor: 'user', detail: { user: req.user.id, token: id } });
        res.json({ ok: true });
    };

    // Changes your own password. The current one is asked for again (a browser someone walked away from cannot be used
    // to take the account over), wrong guesses count towards the sign-in lockout, and every other session ends while
    // this one carries on.
    changePassword = async (req, res) => {
        // The environment's admin account has the password ADMIN_PASSWORD; changing it here would be undone at the next start
        if (req.user.managed) return res.status(409).json({ error: MANAGED_MESSAGE });
        const { currentPassword, newPassword } = req.body || {};
        const min = this.config.minPasswordLength;
        if (typeof newPassword !== 'string' || newPassword.length < min || newPassword.length > MAX_PASSWORD) {
            return res.status(400).json({ error: `The new password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'newPassword' });
        }
        const user = this.users.findById(req.user.id);
        const key = `user:${user.username}`;
        if (this.refuseIfLocked(res, key, req.ip)) return;
        if (!(await verifyPassword(currentPassword, user.password_hash, user.password_salt))) {
            this.lockout.note(key, req.ip);
            this.audit('user.login_failed', { req, actor: 'user', detail: { via: 'password_change', user: user.id } });
            return res.status(401).json({ error: 'That is not your current password.', field: 'currentPassword' });
        }
        if (newPassword === currentPassword) {
            return res.status(400).json({ error: 'The new password is the same as the current one.', field: 'newPassword' });
        }
        const hashed = await hashPassword(newPassword);
        const updated = this.users.setPassword(user.id, hashed.hash, hashed.salt);
        this.lockout.clear(key);
        this.userAuth.startSession(req, res, updated);
        this.audit('user.password_changed', { req, actor: 'user', detail: { user: user.id } });
        res.json({ ok: true });
    };

    // ---- following stashes ----

    // What the snapshot of a grant holds (see grantRole in models/userModel.js)
    snapshot(stash, role) {
        return {
            role,
            salt: stash.password_salt || null,
            version: stash.session_version || 0,
            viewHash: role === 'view' ? stash.view_token_hash : null,
        };
    }

    // Follow a stash, proving access the way the stash asks for it: nothing for a stash with no password (the name is the
    // proof), the password, or a read-only link. { current: true } follows with the access this browser already has
    // (the stash page's Follow button). Wrong passwords count towards the same lockout as unlocking, so this cannot be
    // used to guess a password more cheaply than the unlock form allows.
    follow = async (req, res) => {
        const body = req.body || {};
        const link = parseLink(body.link);
        const slug = slugFrom(body.slug) || slugFrom(typeof body.link === 'string' ? body.link : '');
        if (!slug) return res.status(400).json({ error: 'Enter the stash name.', field: 'slug' });
        const stash = this.stashes.liveStash(slug);
        if (!stash || this.stashes.hiddenFrom(req.user, stash)) return res.status(404).json({ error: 'This stash has expired or does not exist.' });
        // So the access log tags this request with the stash (as a hash) like any other stash request
        req.stash = stash;

        // A stash you made is always in your list, with full access: there is nothing to follow
        if (this.stashes.ownedBy(req.user, stash)) {
            this.users.ensureOwnerFollows(req.user.id);
            return res.json({ ok: true, slug: stash.slug, role: 'full', owned: true });
        }

        let role = null;
        if (body.current === true) {
            const access = this.stashes.access(req, stash);
            role = access.role;
            if (role === 'drop') return res.status(400).json({ error: 'A drop-box link cannot be followed: there is nothing in it to read.' });
            if (!role) return res.status(401).json({ error: 'This stash is locked. Enter the password.', locked: true });
        } else if (!stash.password_hash) {
            role = 'full';
        } else {
            const password = typeof body.password === 'string' && body.password ? body.password : null;
            if (!password && !link) return res.status(401).json({ error: 'This stash is locked. Enter the password or a read-only link.', locked: true });
            if (this.stashes.refuseIfLocked(req, res, { locked: true })) return;
            if (password) {
                if (!(await verifyPassword(password, stash.password_hash, stash.password_salt))) {
                    this.stashes.noteFailure(req, stash, 'follow');
                    return res.status(401).json({ error: 'That password is not right.', locked: true });
                }
                this.stashes.lockout.clear(stash.slug);
                role = 'full';
            } else {
                // A drop-box token is checked too, only to say that it cannot be followed
                const kinds = link.kind ? [link.kind] : ['view', 'drop'];
                const kind = kinds.find(k => linkTokenMatches(link.token, stash[`${k}_token_hash`]));
                if (!kind) {
                    this.stashes.noteFailure(req, stash, 'follow');
                    return res.status(401).json({ error: 'That link is not valid any more.', locked: true });
                }
                if (kind === 'drop') return res.status(400).json({ error: 'A drop-box link cannot be followed: there is nothing in it to read.' });
                role = 'view';
            }
        }

        req.role = role;
        this.users.follow(req.user.id, stash.id, this.snapshot(stash, role), this.now());
        this.audit('user.followed', { req, stash, actor: 'user', detail: { user: req.user.id, role } });
        res.json({ ok: true, slug: stash.slug, role });
    };

    // Usernames that start with what the owner typed in the "share with" box: at most 5 active accounts, only their username
    // and display name, and nothing for fewer than 2 characters. Only for someone signed in, and rate limited.
    suggestUsers = (req, res) => {
        const typed = this.normalize(req.query.q);
        if (typed.length < 2 || typed.length > 40) return res.json({ users: [] });
        const found = this.users.suggestUsers(typed, { excludeId: req.user.id, limit: 5 });
        res.json({ users: found.map(row => ({ username: row.username, displayName: row.display_name || null })) });
    };

    normalize(value) {
        return normalizeUsername(Array.isArray(value) ? value[0] : value);
    }

    unfollow = (req, res) => {
        const stash = this.model.findBySlug(String(req.params.slug || '').toLowerCase());
        // Your own stashes stay in your list: only stashes made by someone else (or a guest) can be unfollowed
        if (stash && this.stashes.ownedBy(req.user, stash)) {
            return res.status(409).json({ error: 'You made this stash, so it stays in your list.', owned: true });
        }
        // Unfollowing something that is not followed (or gone) is fine: the list ends up without it either way
        // Someone a stash is shared with leaves it by unfollowing
        if (stash) this.users.removeMember(stash.id, req.user.id);
        if (stash && this.users.unfollow(req.user.id, stash.id)) this.audit('user.unfollowed', { req, stash, actor: 'user', detail: { user: req.user.id } });
        res.json({ ok: true });
    };

    // The stash page calls this after it loads (and while it is open), so "new" counts only what arrived since the
    // user last looked
    seen = (req, res) => {
        const stash = this.model.findBySlug(String(req.params.slug || '').toLowerCase());
        if (stash) this.users.markSeen(req.user.id, stash.id, this.now());
        res.json({ ok: true });
    };

    // Pin (PUT) or unpin (DELETE) a stash in your list. Only stashes already in the list can be pinned, and only a few.
    pin = (req, res) => this.setPin(req, res, true);
    unpin = (req, res) => this.setPin(req, res, false);

    setPin(req, res, pinned) {
        const stash = this.model.findBySlug(String(req.params.slug || '').toLowerCase());
        if (stash) this.users.ensureOwnerFollows(req.user.id);
        const row = stash ? this.users.getFollow(req.user.id, stash.id) : null;
        if (!row) return res.status(404).json({ error: 'That stash is not in your list.' });
        if (pinned && !row.pinned_at && this.users.countPinned(req.user.id) >= MAX_PINS) {
            return res.status(409).json({ error: 'You can pin up to ' + MAX_PINS + ' stashes. Unpin one first.' });
        }
        this.users.setPinned(req.user.id, stash.id, pinned, this.now());
        res.json({ ok: true, pinned });
    }

    // ---- groups of stashes ----

    // A group name as stored: single spaces, up to MAX_GROUP characters. '' when there is nothing left.
    cleanGroup(raw) {
        return Array.from(String(raw === undefined || raw === null ? '' : raw).split(/\s+/).filter(Boolean).join(' ')).slice(0, MAX_GROUP).join('');
    }

    // A name that matches a group already in use without regard to case takes that group's spelling, so "work" joins "Work"
    sameGroup(userId, name) {
        const lower = name.toLowerCase();
        return this.users.listGroups(userId).find(existing => existing.toLowerCase() === lower) || name;
    }

    // Files a stash of yours under a group (PUT, body { group }); an empty or missing group takes it out of its group
    setGroup = (req, res) => {
        const stash = this.model.findBySlug(String(req.params.slug || '').toLowerCase());
        if (stash) this.users.ensureOwnerFollows(req.user.id);
        const row = stash ? this.users.getFollow(req.user.id, stash.id) : null;
        if (!row) return res.status(404).json({ error: 'That stash is not in your list.' });
        const raw = req.body && req.body.group;
        if (raw !== undefined && raw !== null && typeof raw !== 'string') return res.status(400).json({ error: 'The group must be text.' });
        if (typeof raw === 'string' && Array.from(raw.trim()).length > MAX_GROUP) return res.status(400).json({ error: 'A group name can have up to ' + MAX_GROUP + ' characters.' });
        let group = this.cleanGroup(raw);
        if (group) {
            group = this.sameGroup(req.user.id, group);
            if (group !== row.group_name && !this.users.listGroups(req.user.id).includes(group) && this.users.listGroups(req.user.id).length >= MAX_GROUPS) {
                return res.status(409).json({ error: 'You can have up to ' + MAX_GROUPS + ' groups. Empty one first.' });
            }
        }
        this.users.setGroup(req.user.id, stash.id, group);
        res.json({ ok: true, group: group || null });
    };

    // Renames a group, or (with no "to") dissolves it: its stashes stay in your list, with no group. Body { from, to }.
    renameGroup = (req, res) => {
        const from = this.cleanGroup(req.body && req.body.from);
        const raw = req.body && req.body.to;
        if (raw !== undefined && raw !== null && typeof raw !== 'string') return res.status(400).json({ error: 'The new name must be text.' });
        if (typeof raw === 'string' && Array.from(raw.trim()).length > MAX_GROUP) return res.status(400).json({ error: 'A group name can have up to ' + MAX_GROUP + ' characters.' });
        if (!from) return res.status(400).json({ error: 'Say which group.' });
        const groups = this.users.listGroups(req.user.id);
        const current = groups.find(name => name.toLowerCase() === from.toLowerCase());
        if (!current) return res.status(404).json({ error: 'That group is not in your list.' });
        let to = this.cleanGroup(raw);
        // Renaming into another group merges the two
        if (to) to = groups.find(name => name.toLowerCase() === to.toLowerCase() && name !== current) || to;
        const moved = this.users.renameGroup(req.user.id, current, to);
        res.json({ ok: true, moved, group: to || null });
    };

    // ---- copy clipboard to stash ----

    // Whether the admin lets people copy their clipboard into a stash (Admin > Server Settings)
    clipboardAllowed() {
        return this.config.allowClipboardCapture !== false;
    }

    // Whether the user may add notes to this stash: they own it, or it was shared with them (or opened with a full grant)
    canAddTo(userId, stash) {
        if (stash.owner_id === userId) return true;
        this.users.ensureOwnerFollows(userId);
        const row = this.users.listFollows(userId, this.now()).find(r => r.stash_id === stash.id);
        if (!row) return false;
        return (row.member_role || grantRole(row, row)) === 'full';
    }

    // The stash the user chose for "Copy from clipboard to stash", or null: none chosen, it is gone or expired, or they can no
    // longer add to it
    clipboardTarget(userId) {
        const chosen = this.users.getClipboardStash(userId);
        if (!chosen) return null;
        const stash = this.stashes.liveStash(chosen.slug);
        return stash && this.canAddTo(userId, stash) ? stash : null;
    }

    clipboardState(userId) {
        const stash = this.clipboardTarget(userId);
        return { enabled: this.clipboardAllowed(), slug: stash ? stash.slug : null, label: stash ? stash.label || null : null };
    }

    clipboardStash = (req, res) => res.json(this.clipboardState(req.user.id));

    // Picks the stash copied text goes to (one per person), or { slug: null } to pick none
    setClipboardStash = (req, res) => {
        if (!this.clipboardAllowed()) return res.status(403).json({ error: 'The admin has turned off copying the clipboard to a stash.' });
        const raw = req.body && req.body.slug;
        if (raw === null || raw === undefined || raw === '') {
            this.users.setClipboardStash(req.user.id, null);
            return res.json(this.clipboardState(req.user.id));
        }
        const stash = typeof raw === 'string' ? this.stashes.liveStash(raw.toLowerCase()) : null;
        if (!stash || !this.canAddTo(req.user.id, stash)) {
            return res.status(404).json({ error: 'That stash is not one you can add to.', field: 'slug' });
        }
        this.users.setClipboardStash(req.user.id, stash.id);
        res.json(this.clipboardState(req.user.id));
    };

    // The tag a device's saves carry: "Chrome Windows" becomes "chrome-windows" (null when nothing usable is left)
    deviceTag(raw) {
        if (typeof raw !== 'string') return null;
        const word = raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/g, '');
        const tag = word ? parseTag(word) : null;
        return tag && tag.value ? tag.value : null;
    }

    // Saves copied text to the stash the user chose. The same text as the newest note is skipped (two devices that share a
    // clipboard would both save it), and the note is tagged with the device that saved it.
    saveClipboardNote = (req, res) => {
        if (!this.clipboardAllowed()) return res.status(403).json({ error: 'The admin has turned off copying the clipboard to a stash.' });
        const raw = req.body && req.body.text;
        if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'There is no text to save.', field: 'text' });
        const text = raw.replace(/\r\n/g, '\n');
        if (Buffer.byteLength(text) > this.config.maxNoteBytes) {
            return res.status(413).json({ error: `A note can be at most ${Math.round(this.config.maxNoteBytes / 1024)} KB.`, field: 'text' });
        }
        const stash = this.clipboardTarget(req.user.id);
        if (!stash) return res.status(409).json({ error: 'Pick a stash to copy your clipboard to first.', needsStash: true });
        if (this.model.latestNoteText(stash.id) === text) return res.json({ saved: false, duplicate: true, slug: stash.slug });
        if (this.model.usage(stash.id).items >= this.config.maxItemsPerStash) {
            return res.status(413).json({ error: `That stash is full (${this.config.maxItemsPerStash} items). Delete some items first.` });
        }
        const now = this.now();
        let row = this.model.addNote(stash.id, text, now, null, { expiresAt: null, burn: false, secret: false });
        const tag = this.deviceTag(req.body.device);
        if (tag) row = this.model.setTags(stash.id, row.id, [tag]) || row;
        this.stashes.events.publish(stash.slug, 'item-added', this.stashes.withOrigin(this.stashes.presentItem(stash.slug, row), req));
        this.stashes.trim(stash);
        res.status(201).json({ saved: true, slug: stash.slug, label: stash.label || null });
    };

    // The stashes this person can read right now, for the export: their own, the ones shared with them by name, and the ones they
    // follow and still have the password for. Someone else's private stash is not there unless it was shared with them.
    readableStashes(user) {
        this.users.ensureOwnerFollows(user.id);
        return this.users.listFollows(user.id, this.now())
            .filter(row => !(row.is_private && row.owner_id && row.owner_id !== user.id && !row.member_role))
            // A Vault stash is ciphertext to the server: it cannot be exported or restored into here
            .filter(row => !row.is_vault)
            .map(row => ({ row, owned: row.owner_id === user.id, role: row.owner_id === user.id ? 'full' : row.member_role || grantRole(row, row) }))
            .filter(found => found.role);
    }

    // Several of your stashes in one zip: a folder per stash, each holding what a single stash's export holds (stash.json, notes/,
    // files/), and stashly-export.json at the top listing them. ?stash=a&stash=b picks some; without it, every stash you can read.
    // Written entry by entry straight to the response, like the single export, so a large account never sits in memory. A burn-after-
    // reading note is never exported (reading one uses it up).
    exportStashes = async (req, res) => {
        const readable = this.readableStashes(req.user);
        let chosen = readable;
        if (req.query.stash !== undefined) {
            const asked = [].concat(req.query.stash).filter(value => typeof value === 'string');
            const slugs = new Set(asked);
            chosen = readable.filter(found => slugs.has(found.row.slug));
            if (!slugs.size || chosen.length !== slugs.size) return res.status(404).json({ error: 'One of those stashes is not there, or you cannot open it any more.' });
        }
        if (!chosen.length) return res.status(404).json({ error: 'You have no stash to export yet.' });
        if (chosen.length > 500) return res.status(413).json({ error: 'Pick at most 500 stashes at a time.' });
        const now = this.now();
        const folders = new Set();
        const folderOf = slug => {
            let name = safeEntryName(slug, 100, 'stash');
            for (let n = 2; folders.has(name.toLowerCase()); n++) name = `${safeEntryName(slug, 90, 'stash')}-${n}`;
            folders.add(name.toLowerCase());
            return name;
        };
        const plans = chosen.map(found => {
            const stash = this.model.findBySlug(found.row.slug);
            const rows = this.model.listItems(stash.id, { now });
            return { found, stash, folder: folderOf(found.row.slug), plan: planExport({ stash, rows, fileSize: id => this.model.files.size(id), now }) };
        });
        const index = Buffer.from(JSON.stringify({
            exportedAt: now.toISOString(),
            stashes: plans.map(p => ({ slug: p.stash.slug, folder: p.folder, owned: p.found.owned, access: p.found.role === 'view' ? 'read only' : 'full', items: p.plan.entries.filter(e => e.kind !== 'buffer').length })),
        }, null, 2) + '\n');
        // Checked before a byte is sent, so the answer can still be a clean error instead of a broken download
        if (!plans.every(p => p.plan.fits) || !fitsTogether(plans.map(p => p.plan), [{ name: 'stashly-export.json', size: index.length }])) {
            return res.status(413).json({ error: 'That is too much to export as one zip (the limit is 4 GB or 65535 entries). Pick fewer stashes.' });
        }
        this.metrics.inc('stashly_exports_total');
        this.audit('user.exported', { req, actor: 'user', detail: { user: req.user.id, stashes: plans.length } });
        res.set({
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="stashly-export-${now.toISOString().slice(0, 10)}.zip"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
        });
        const zip = new ZipWriter(res, { now });
        try {
            await zip.addBuffer('stashly-export.json', index);
            for (const p of plans) await writeEntries(zip, p.plan.entries, { files: this.model.files, prefix: `${p.folder}/` });
            await zip.finish();
        } catch {
            // Part of the zip has gone out already: cut the connection, so the download fails instead of looking complete but short
            res.destroy();
        }
    };

    // The dashboard. A grant that no longer works shows only that the password is needed again: no counts, no times, so
    // nothing about a stash leaks to someone who can no longer open it. Working grants come first, newest activity first.
    listStashes = (req, res) => {
        // Own stashes are always listed: make sure each has its row before reading the list
        this.users.ensureOwnerFollows(req.user.id);
        // Someone else's private stash is not shown at all: nothing about it leaks, and it comes back when it is opened up
        const rows = this.users.listFollows(req.user.id, this.now()).filter(row => !(row.is_private && row.owner_id && row.owner_id !== req.user.id && !row.member_role));
        const out = rows.map(row => {
            const owned = row.owner_id === req.user.id;
            // The owner needs no password, so an owned stash never "needs the password again"
            const role = owned ? 'full' : row.member_role || grantRole(row, row);
            if (!role) return { slug: row.slug, label: row.label || null, role: null, needsPassword: true, owned: false, addedAt: row.added_at, pinned: Boolean(row.pinned_at), group: row.group_name || null };
            return {
                slug: row.slug,
                label: row.label || null,
                clipboardTarget: Boolean(row.is_clipboard_target),
                // For your own stashes: whether AI assistants may use it (the stash's Options > Access has the choice)
                mcpAccess: owned ? Boolean(row.mcp_access) : null,
                // Shared with you by name (it holds whatever happens to the password)
                shared: Boolean(row.member_role),
                owned,
                role,
                needsPassword: false,
                hasPassword: Boolean(row.password_hash),
                items: row.items,
                files: row.files,
                newItems: row.new_items,
                latestAt: row.latest_at || null,
                expiresAt: row.expires_at || null,
                addedAt: row.added_at,
                pinned: Boolean(row.pinned_at),
                group: row.group_name || null,
            };
        });
        const pinnedAt = new Map(rows.map(row => [row.slug, row.pinned_at || '']));
        const key = row => row.latestAt || row.addedAt;
        out.sort((a, b) => {
            // Pinned ones first (the one pinned first on top), then your own stashes, then the ones you follow that still open, then the ones that need the password
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (a.pinned) return pinnedAt.get(a.slug) < pinnedAt.get(b.slug) ? -1 : 1;
            if (Boolean(a.owned) !== Boolean(b.owned)) return a.owned ? -1 : 1;
            if (a.needsPassword !== b.needsPassword) return a.needsPassword ? 1 : -1;
            return key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0;
        });
        res.json({ stashes: out });
    };

    // ---- admin: manage users ----

    presentAdmin(row) {
        return {
            id: row.id,
            username: row.username,
            displayName: row.display_name || null,
            email: row.email || null,
            role: row.role,
            disabled: Boolean(row.disabled),
            // Set in the server's environment: the page shows no buttons for it
            managed: Boolean(row.managed),
            createdAt: row.created_at,
            lastLoginAt: row.last_login_at || null,
            stashCount: row.stash_count !== undefined ? row.stash_count : undefined,
        };
    }

    // True for the ADMIN_PASSWORD admin. A user with the admin role has no such standing: they cannot take their own
    // admin rights, access or account away.
    isRoot(req) {
        return this.adminAuth.isRoot(req);
    }

    // Finds the user in the address, or answers 404
    target(req, res) {
        const id = idOf(req);
        const user = id ? this.users.findById(id) : null;
        if (!user) res.status(404).json({ error: 'There is no such user.' });
        return user;
    }

    // Like target(), for the actions that change an account: the environment's admin account cannot be changed here
    editable(req, res) {
        const user = this.target(req, res);
        if (!user) return null;
        if (user.managed) {
            res.status(409).json({ error: MANAGED_MESSAGE });
            return null;
        }
        return user;
    }

    isSelf(req, user) {
        return Boolean(req.user) && req.user.id === user.id && !this.isRoot(req);
    }

    list = (req, res) => {
        res.json({ users: this.users.list().map(row => this.presentAdmin(row)) });
    };

    create = async (req, res) => {
        const body = req.body || {};
        const username = normalizeUsername(body.username);
        if (!USERNAME_PATTERN.test(username)) {
            return res.status(400).json({ error: 'The username must be 3 to 40 letters, numbers, dots, dashes or underscores.', field: 'username' });
        }
        const name = parseDisplayName(body.displayName);
        if (name.error) return res.status(400).json({ error: name.error, field: 'displayName' });
        const mail = parseEmail(body.email);
        if (mail.error) return res.status(400).json({ error: mail.error, field: 'email' });
        const role = body.role === undefined ? 'user' : body.role;
        if (!ROLES.includes(role)) return res.status(400).json({ error: 'The role must be admin or user.', field: 'role' });
        const min = this.config.minPasswordLength;
        if (typeof body.password !== 'string' || body.password.length < min || body.password.length > MAX_PASSWORD) {
            return res.status(400).json({ error: `The password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'password' });
        }
        const hashed = await hashPassword(body.password);
        try {
            const user = this.users.create({
                username,
                displayName: name.value === undefined ? null : name.value,
                email: mail.value === undefined ? null : mail.value,
                hash: hashed.hash,
                salt: hashed.salt,
                role,
                createdBy: this.isRoot(req) || !req.user ? 'admin' : req.user.username,
                now: this.now(),
            });
            this.audit('user.created', { req, actor: 'admin', detail: { user: user.id, role } });
            res.status(201).json(this.presentAdmin({ ...user, stash_count: 0 }));
        } catch (err) {
            if (err.code === 'DUPLICATE') return res.status(409).json({ error: err.message, field: 'username' });
            throw err;
        }
    };

    update = (req, res) => {
        const user = this.editable(req, res);
        if (!user) return;
        const body = req.body || {};
        const changes = {};
        if (body.username !== undefined) {
            const username = normalizeUsername(body.username);
            if (!USERNAME_PATTERN.test(username)) {
                return res.status(400).json({ error: 'The username must be 3 to 40 letters, numbers, dots, dashes or underscores.', field: 'username' });
            }
            if (username !== user.username) changes.username = username;
        }
        if (body.role !== undefined) {
            if (!ROLES.includes(body.role)) return res.status(400).json({ error: 'The role must be admin or user.', field: 'role' });
            if (body.role !== user.role) changes.role = body.role;
        }
        if (body.disabled !== undefined) {
            if (typeof body.disabled !== 'boolean') return res.status(400).json({ error: 'Say whether the account is disabled.', field: 'disabled' });
            if (body.disabled !== Boolean(user.disabled)) changes.disabled = body.disabled;
        }
        if (body.displayName !== undefined) {
            const name = parseDisplayName(body.displayName);
            if (name.error) return res.status(400).json({ error: name.error, field: 'displayName' });
            if (name.value !== (user.display_name || null)) changes.displayName = name.value;
        }
        if (body.email !== undefined) {
            const mail = parseEmail(body.email);
            if (mail.error) return res.status(400).json({ error: mail.error, field: 'email' });
            if (mail.value !== (user.email || null)) changes.email = mail.value;
        }
        // An admin account cannot lock itself out of admin (the ADMIN_PASSWORD admin can do anything; it is not a user)
        if (this.isSelf(req, user) && (changes.role !== undefined || changes.disabled === true)) {
            return res.status(400).json({ error: 'You cannot demote or disable your own account. Ask another admin.' });
        }
        const keys = Object.keys(changes);
        let updated = user;
        if (keys.length) {
            try {
                updated = this.users.update(user.id, changes);
            } catch (err) {
                if (err.code === 'DUPLICATE') return res.status(409).json({ error: err.message, field: 'username' });
                throw err;
            }
            // The old name's failed-sign-in count is of no use to the new one
            if (changes.username !== undefined) this.lockout.clear(`user:${user.username}`);
            this.audit('user.updated', { req, actor: 'admin', detail: { user: user.id, keys } });
        }
        res.json(this.presentAdmin({ ...updated, stash_count: this.users.list().find(row => row.id === user.id).stash_count }));
    };

    // The admin sets a new password for the user (for a forgotten one) and tells them; every session of the user ends
    resetPassword = async (req, res) => {
        const user = this.editable(req, res);
        if (!user) return;
        const password = req.body && req.body.password;
        const min = this.config.minPasswordLength;
        if (typeof password !== 'string' || password.length < min || password.length > MAX_PASSWORD) {
            return res.status(400).json({ error: `The password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'password' });
        }
        const hashed = await hashPassword(password);
        this.users.setPassword(user.id, hashed.hash, hashed.salt);
        this.lockout.clear(`user:${user.username}`);
        this.audit('user.password_reset', { req, actor: 'admin', detail: { user: user.id } });
        res.json({ ok: true });
    };

    signOut = (req, res) => {
        const user = this.editable(req, res);
        if (!user) return;
        this.users.bumpSession(user.id);
        this.audit('user.signed_out', { req, actor: 'admin', detail: { user: user.id } });
        // An admin signing out their own account everywhere ends their session too: that is what was asked
        res.json({ ok: true });
    };

    // Removes the account and its follow list. The stashes it followed are not touched.
    remove = (req, res) => {
        const user = this.editable(req, res);
        if (!user) return;
        if (this.isSelf(req, user)) return res.status(400).json({ error: 'You cannot delete your own account. Ask another admin.' });
        this.users.remove(user.id);
        this.lockout.clear(`user:${user.username}`);
        this.audit('user.deleted', { req, actor: 'admin', detail: { user: user.id } });
        res.json({ ok: true });
    };
}

module.exports = UserController;
