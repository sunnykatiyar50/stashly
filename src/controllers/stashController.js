const { generateSlug, parseSlug } = require('../utils/slug');
const { hashPassword, verifyPassword, MAX_PASSWORD } = require('../utils/password');
const { signToken, verifyToken, parseCookies, generateLinkToken, hashLinkToken, linkTokenMatches } = require('../utils/token');
const { dateRange } = require('../utils/time');
const { parseTitle, deriveTitle } = require('../utils/title');
const { parseTag, parseTags, tagsOf, splitSearch, MAX_TAGS } = require('../utils/tags');
const { emailReady } = require('../utils/mailer');
const { UnlockLockout } = require('../utils/lockout');
const { once } = require('events');
const { noopAudit } = require('../utils/auditLog');
const { noopMetrics } = require('../utils/metrics');
const { grantRole, normalizeUsername } = require('../models/userModel');
const { ClipShareController } = require('./stash/clipShareController');
const { TagController } = require('./stash/tagController');
const { ImportController } = require('./stash/importController');
const { MemberController } = require('./stash/memberController');
const { FileController } = require('./stash/fileController');
const { parseVault, parseRewrap, vaultOf, vaultView, vaultPublic, isAuthKey, isSealed, parseSealedTitle } = require('../utils/vault');
const { MAX_BULK, CONTENT_KINDS, contentOf, FILE_MODES, fileTypesOf, fileTypesLocked } = require('./stash/shared');
const { guestTtlOptions } = require('../utils/settings');

// Three cookies per stash: full access (the password), or one of the two share links. The names cannot collide,
// because the prefixes differ before the stash name starts.
const cookieName = slug => `stashly_${slug}`;
const ROLE_COOKIES = { view: slug => `stashlyv_${slug}`, drop: slug => `stashlyd_${slug}` };
// What a share link signs: its own label plus the hash of its token, so a new link voids cookies from the old one
const roleSubject = (slug, kind) => `${slug}:${kind}`;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// The most clips one reorder may move (a stash holds at most a few thousand; a page shows them all)
const MAX_REORDER = 5000;
// The most items one listing can be asked for with `limit` (the extension asks for a few; without a limit, all come)
const MAX_LIST_LIMIT = 200;
// A listing asked for with `preview` carries only this many characters of each note (the rest comes from
// GET .../items/:id), so a stash full of large notes does not make every page load huge
const PREVIEW_CHARS = 2000;
// Said when something a Vault stash cannot do is asked of one
const VAULT_MESSAGE = 'Not available in a Vault stash: the server cannot read it.';
// A note in a Vault stash is sealed in the browser. Plain text is refused, so a client that does not know the stash is a
// Vault (an old page, the extension, curl) can never leave readable text in it.
const VAULT_TEXT_MESSAGE = 'This is a Vault stash: its notes are encrypted in the browser. Unlock it with its passphrase.';

// The first PREVIEW_CHARS characters of a note, without cutting a character in half
function previewOf(text) {
    if (text.length <= PREVIEW_CHARS) return text;
    const code = text.charCodeAt(PREVIEW_CHARS - 1);
    return text.slice(0, code >= 0xd800 && code <= 0xdbff ? PREVIEW_CHARS - 1 : PREVIEW_CHARS);
}

// The optional `limit` of a listing: undefined for none, a whole number from 1 to MAX_LIST_LIMIT, or an error
function parseLimit(value) {
    if (value === undefined || value === null || value === '') return { value: undefined };
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) return { error: `limit must be a whole number from 1 to ${MAX_LIST_LIMIT}.` };
    return { value: Math.min(n, MAX_LIST_LIMIT) };
}
// The optional `offset` of a listing (how many items to skip): undefined for none, or a whole number from 0, or an error
function parseOffset(value) {
    if (value === undefined || value === null || value === '') return { value: undefined };
    const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
    if (!Number.isSafeInteger(n) || n < 0) return { error: 'offset must be a whole number, 0 or more.' };
    return { value: n };
}

// The optional `sort` of a listing (name, added, modified or tags) and `dir` (asc or desc): { value } is undefined for the
// saved place order, or an error. The direction is optional (each sort has its usual one).
const SORT_NAMES = ['name', 'added', 'modified', 'tags'];
function parseSort(sort, dir) {
    const empty = value => value === undefined || value === null || value === '';
    if (empty(sort)) {
        // The saved order has no direction to choose
        return empty(dir) ? { value: undefined } : { error: 'dir only goes with sort.', field: 'dir' };
    }
    if (typeof sort !== 'string' || !SORT_NAMES.includes(sort)) return { error: `sort must be one of: ${SORT_NAMES.join(', ')}.`, field: 'sort' };
    if (!empty(dir) && dir !== 'asc' && dir !== 'desc') return { error: 'dir must be asc or desc.', field: 'dir' };
    return { value: { by: sort, dir: empty(dir) ? undefined : dir } };
}

const RESERVED_MESSAGE = 'That name belonged to a stash that was deleted, expired or renamed recently, so it is reserved for now. Pick another.';

const MAX_DISPLAY_NAME = 60;

class StashController {
    // audit(event, { req, stash, actor, detail }) writes the audit log and metrics counts what is worth counting; both
    // do nothing unless the app passes real ones (see utils/auditLog.js and utils/metrics.js)
    // users (the follow list) and userAuth (who is signed in) are only given when accounts exist; without them nothing
    // about accounts is consulted
    constructor({ model, events, config, secret, now = () => new Date(), isAdmin = () => false, audit = noopAudit, metrics = noopMetrics, users = null, userAuth = null }) {
        this.users = users;
        this.userAuth = userAuth;
        this.audit = audit;
        this.metrics = metrics;
        this.isAdmin = isAdmin;
        this.model = model;
        this.events = events;
        this.config = config;
        this.secret = secret;
        this.now = now;
        this.lockout = new UnlockLockout({ config, now });
        // The rest of the stash routes, each a controller of its own that reads this one's helpers (see stash/part.js)
        this.clips = new ClipShareController(this);
        this.tags = new TagController(this);
        this.imports = new ImportController(this);
        this.members = new MemberController(this);
        this.files = new FileController(this);
    }

    // Wrong-password counts per stash name (read by the tests)
    get failures() {
        return this.lockout.global;
    }

    // Resumable uploads being written right now (read by the tests)
    get uploadLocks() {
        return this.files.uploadLocks;
    }

    // ---- presentation ----

    // A burn-after-reading note never leaves the server in a list or live event: its text only comes out of /reveal.
    // A note with no title of its own would show its first words as a title, so secret and burn notes get a plain one.
    // preview: cut a long note's text for a listing (text is then only the start, and truncated is true)
    presentItem(slug, row, { preview = false } = {}) {
        const isFile = row.kind === 'file';
        const burn = !isFile && Boolean(row.burn);
        const secret = !isFile && Boolean(row.secret);
        const generic = burn ? 'Burn-after-reading note' : secret ? 'Secret note' : null;
        const full = isFile || burn ? null : row.text;
        // A row read with its text already cut (listItems previewChars) carries the whole length in text_length
        const length = full === null ? 0 : row.text_length !== undefined && row.text_length !== null ? row.text_length : full.length;
        const cut = preview && full !== null && length > PREVIEW_CHARS;
        return {
            id: row.id,
            kind: row.kind,
            // Notes: the given title, or the first words of the text when there is none.
            // Files: the given title, or the file's name.
            title: isFile ? row.title || row.file_name : row.title || generic || deriveTitle(row.text),
            hasTitle: Boolean(row.title),
            text: cut ? previewOf(full) : full,
            // Only in a preview listing: the text above is just the start of a longer note
            ...(cut ? { truncated: true, textLength: length } : {}),
            burn,
            secret,
            pinned: Boolean(row.pinned),
            tags: tagsOf(row),
            ...(row.sealed_tags ? { sealedTags: row.sealed_tags } : {}),
            // The item's place in the list (higher is nearer the top); the page sorts by it
            order: row.sort_order,
            editedAt: row.edited_at || null,
            expiresAt: isFile ? null : row.expires_at || null,
            fileName: isFile ? row.file_name : null,
            fileType: isFile ? row.file_type : null,
            fileSize: isFile ? row.file_size : null,
            isImage: isFile && row.file_type.startsWith('image/'),
            url: isFile ? `/api/stashes/${slug}/files/${row.id}` : null,
            // A small picture for the list, when the page has made one (the bytes never travel in a listing)
            thumbUrl: isFile && row.has_thumb ? `/api/stashes/${slug}/files/${row.id}/thumb` : null,
            createdAt: row.created_at,
        };
    }

    limits() {
        const c = this.config;
        return {
            maxNoteBytes: c.maxNoteBytes,
            maxFileBytes: c.maxFileBytes,
            maxStashBytes: c.maxStashBytes,
            maxItemsPerStash: c.maxItemsPerStash,
            maxFilesPerStash: c.maxFilesPerStash,
            maxThumbBytes: c.maxThumbBytes,
        };
    }

    // ---- middleware ----

    // Whether a stash with this name exists, and whether it has a password. Nothing else is told. A private stash looks
    // like one that does not exist, to everyone but its owner.
    exists = (req, res) => {
        const stash = this.liveStash(req.params.slug);
        if (!stash || this.hiddenFrom(req.user, stash)) return res.status(404).json({ exists: false });
        res.json({ exists: true, locked: Boolean(stash.password_hash), ...(stash.vault ? { vault: vaultPublic(stash) } : {}) });
    };

    // Finds the stash named in the URL. A stash whose time is up is deleted on the spot.
    loadStash = (req, res, next) => {
        const stash = this.liveStash(req.params.slug);
        if (!stash || this.hiddenFrom(req.user, stash)) return res.status(404).json({ error: 'This stash has expired or does not exist.' });
        req.stash = stash;
        next();
    };

    // A private stash is the owner's alone. (If its owner's account is gone it has no owner to keep it for, and goes back
    // to being opened by its password, or its name.)
    isPrivate(stash) {
        return Boolean(stash && stash.is_private && stash.owner_id);
    }

    // True when this visitor must not even learn that the stash is there: it is private and they are neither its owner nor
    // someone it is shared with
    hiddenFrom(user, stash) {
        return this.isPrivate(stash) && !this.ownedBy(user, stash) && !this.memberRole(user, stash);
    }

    // The stash with this name, or null when there is none. A stash whose time is up is deleted on the spot.
    liveStash(slug) {
        const stash = this.model.findBySlug(String(slug || '').toLowerCase());
        if (stash && stash.expires_at && stash.expires_at <= this.now().toISOString()) {
            this.model.deleteStash(stash.id, this.now());
            this.events.closeAll(stash.slug, 'stash-gone', { reason: 'expired' });
            this.audit('stash.deleted', { stash, actor: 'system', detail: { reason: 'expired' } });
            return null;
        }
        return stash || null;
    }

    // What this visitor may do in this stash: 'full' (no password, or unlocked), 'view' (a read-only link),
    // 'drop' (a drop-box link: can add, cannot read) or null (locked out).
    roleOf(req, stash, user = req.user) {
        return this.access(req, stash, user).role;
    }

    // The role, plus the valid sign-in token it came from ({ expiresAt, signedInAt }; none for a stash with no password,
    // or when the access comes from the signed-in user's follow list).
    // `user` is the signed-in user (req.user unless the caller has looked them up again, as a live stream does on each
    // heartbeat). A follow only counts while its snapshot still matches the stash (see grantRole), so it ends with a
    // password change, "sign out other devices" or a replaced read-only link, exactly as a cookie does. A cookie that
    // gives more than the follow wins.
    access(req, stash, user = req.user) {
        // The owner of a stash (the signed-in user who created it) always has full access, password or not
        if (this.ownedBy(user, stash)) return { role: 'full', token: null };
        // People the owner shared the stash with named: the password does not matter to them, and a private stash is open
        // to them too
        const member = this.memberRole(user, stash);
        // Private: no password, share link or follow opens it (they stay as they were, and work again when it is not private)
        if (this.isPrivate(stash)) return member ? { role: member, token: null } : { role: null, token: null };
        const base = this.accessByPassword(req, stash, user);
        if (member === 'full' && base.role !== 'full') return { role: 'full', token: null };
        if (member === 'view' && base.role !== 'full') return { role: 'view', token: null };
        return base;
    }

    // What the person shared this stash with named may do ('full', 'view' or null)
    memberRole(user, stash) {
        if (!user || !stash || !this.users) return null;
        return this.users.getMemberRole(user.id, stash.id);
    }

    // The rest of access: no sharing by name, only the password, a share link or a follow of the password
    accessByPassword(req, stash, user) {
        if (!stash.password_hash) return { role: 'full', token: null };
        const cookies = parseCookies(req.headers.cookie);
        const now = this.now().getTime();
        const full = verifyToken(this.secret, stash.slug, this.saltFor(stash, 'full'), cookies[cookieName(stash.slug)], now);
        if (full) return { role: 'full', token: full };
        const granted = this.grantFor(user, stash);
        if (granted === 'full') return { role: 'full', token: null };
        for (const kind of ['view', 'drop']) {
            if (!stash[`${kind}_token_hash`]) continue;
            const token = verifyToken(this.secret, roleSubject(stash.slug, kind), this.saltFor(stash, kind), cookies[ROLE_COOKIES[kind](stash.slug)], now);
            if (token) return { role: kind, token };
        }
        if (granted) return { role: granted, token: null };
        return { role: null, token: null };
    }

    // Whether this user made this stash. A stash made by a guest (or whose owner was deleted) has no owner.
    ownedBy(user, stash) {
        return Boolean(user && stash && stash.owner_id && stash.owner_id === user.id);
    }

    isOwner(req, stash = req.stash) {
        return this.ownedBy(req.user, stash);
    }

    // Whether this is the stash the signed-in user's copied text goes to
    isClipboardTarget(req, stash) {
        if (!req.user || !this.users) return false;
        const target = this.users.getClipboardStash(req.user.id);
        return Boolean(target && target.id === stash.id);
    }

    // What the user's follow of this stash lets them do right now ('full', 'view' or null)
    grantFor(user, stash) {
        if (!user || !this.users) return null;
        return grantRole(this.users.getFollow(user.id, stash.id), stash);
    }

    // The person who changed a stash's password or signed out the other devices stays in (their cookie is renewed). If
    // they follow the stash, their follow is renewed the same way; everyone else's follow stops working.
    renewOwnFollow(req, stash) {
        if (!req.user || !this.users) return;
        const follow = this.users.getFollow(req.user.id, stash.id);
        if (!follow || follow.grant_role !== 'full') return;
        this.users.follow(req.user.id, stash.id, { role: 'full', salt: stash.password_salt, version: stash.session_version || 0, viewHash: null }, this.now());
    }

    // What a sign-in cookie is tied to: the password's salt (or the share link's hash), and the stash's session
    // version, which "Sign out other devices" raises to end every sign-in at once. Version 0 leaves the salt as it
    // was, so sign-ins made before the version existed keep working.
    saltFor(stash, kind) {
        const base = kind === 'full' ? stash.password_salt : stash[`${kind}_token_hash`];
        const version = stash.session_version || 0;
        return version ? `${base}.v${version}` : base;
    }

    // Route guard: the roles that may use the route. A locked-out visitor is asked for the password; a share-link
    // visitor who goes beyond what the link allows is told no.
    allow = (...roles) => (req, res, next) => {
        const { role, token } = this.access(req, req.stash);
        if (!role) return res.status(401).json({ error: 'This stash is locked. Enter the password.', locked: true, ...(req.stash.vault ? { vault: vaultPublic(req.stash) } : {}) });
        if (!roles.includes(role)) {
            return res.status(403).json({ error: role === 'view' ? 'This link is read-only.' : 'This drop-box link can only add things.', role });
        }
        req.role = role;
        req.signIn = token;
        next();
    };

    // ---- guests: someone who is not signed in. Their stashes have no owner, last at most guestMaxTtl and are counted ----

    guestMaxOption() {
        const options = guestTtlOptions(this.config);
        return options[options.length - 1] || { key: '7d', label: '7 days', ms: 7 * DAY };
    }

    // The expiry choices this visitor gets: all of them when signed in, those up to the guest maximum otherwise
    ttlOptionsFor(req) {
        return req.user ? this.config.ttlOptions : guestTtlOptions(this.config);
    }

    // What the expiry box starts on: the admin's choice for people who are signed in, the guests' one for everyone else
    // (the longest choice they have when that one is not among them)
    defaultTtlFor(req) {
        const options = this.ttlOptionsFor(req);
        const wanted = req.user ? this.config.defaultTtlUser : this.config.defaultTtl;
        if (options.some(option => option.key === wanted)) return wanted;
        return options.length ? options[options.length - 1].key : wanted;
    }

    // ---- handlers ----

    appConfig = (req, res) => {
        res.json({
            // Shown at the bottom of the left menu
            version: this.config.version || null,
            ttlOptions: this.ttlOptionsFor(req).map(({ key, label }) => ({ key, label })),
            defaultTtl: this.defaultTtlFor(req),
            // What a guest's stash is held to, for the notice in the create form
            guest: { maxTtl: this.guestMaxOption().key, maxTtlLabel: this.guestMaxOption().label, safeFilesOnly: Boolean(this.config.guestSafeFilesOnly) },
            limits: this.limits(),
            allowNoExpiry: this.config.allowNoExpiry,
            minOpenNameLength: this.config.minOpenNameLength,
            minPasswordLength: this.config.minPasswordLength,
            sessionOptions: this.config.sessionOptions.map(({ key, label }) => ({ key, label })),
            defaultSession: this.config.defaultSession,
            itemTtlOptions: this.config.itemTtlOptions.map(({ key, label }) => ({ key, label })),
            // false when creating is limited (to admins, or to signed-in users) and the visitor does not qualify
            canCreate: this.canCreate(req),
            // Who may create: 'open' (anyone, the default), 'login' (signed-in users and admins) or 'admin'
            createRule: this.config.requireAdminToCreate ? 'admin' : this.config.requireLoginToCreate ? 'login' : 'open',
            adminEnabled: Boolean(this.config.adminPassword),
            // Whether the server can send email (the pages offer "email this link" and the like only when it can)
            emailEnabled: emailReady(this.config),
            accountsEnabled: Boolean(this.config.adminPassword),
        });
    };

    // Anyone, unless the admin limited it: to admins (the ADMIN_PASSWORD admin or a user with the admin role), or to
    // anyone signed in. Visitors without an account keep opening and using stashes either way.
    canCreate(req) {
        if (this.config.requireAdminToCreate) return this.isAdmin(req);
        if (this.config.requireLoginToCreate) return this.isAdmin(req) || Boolean(req.user);
        return true;
    }

    // A name another stash gave up recently (deleted, expired or renamed away) is kept from new stashes for a while:
    // a device or script still using it would otherwise send its notes to whoever took the name next
    nameReserved(slug) {
        const days = this.config.reserveOldNamesDays;
        if (!days) return false;
        return this.model.isRetired(slug, new Date(this.now().getTime() - days * DAY));
    }

    suggest = (req, res) => {
        let slug = generateSlug();
        for (let i = 0; i < 5 && this.model.findBySlug(slug); i++) slug = generateSlug();
        res.json({ slug });
    };

    create = async (req, res) => {
        if (!this.canCreate(req)) {
            return this.config.requireAdminToCreate
                ? res.status(403).json({ error: 'Only the admin can create stashes on this server. Sign in at /admin first.' })
                : res.status(403).json({ error: 'You need to sign in to create stashes on this server. Sign in at /account first.' });
        }
        const body = req.body || {};
        const parsed = parseSlug(body.slug);
        if (parsed.error) return res.status(400).json({ error: parsed.error, field: 'slug' });

        const ttlKey = body.ttl || this.defaultTtlFor(req);
        const ttl = this.ttlOptionsFor(req).find(option => option.key === ttlKey);
        if (!ttl) {
            const longer = !req.user && this.config.ttlOptions.some(option => option.key === ttlKey);
            return res.status(400).json({
                error: longer ? `A guest stash lasts at most ${this.guestMaxOption().label}. Sign in to keep one longer.` : 'Pick one of the listed expiry times.',
                field: 'ttl',
            });
        }

        // A Vault stash: the page made the key material in the browser (utils/vault.js). Its "password" is a key derived from the
        // passphrase, so the password rules (which are about what a person types) do not apply to it.
        let vault = null;
        if (body.vault !== undefined && body.vault !== null) {
            const parsedVault = parseVault(body.vault);
            if (parsedVault.error) return res.status(400).json({ error: parsedVault.error, field: 'vault' });
            if (!isAuthKey(body.password)) return res.status(400).json({ error: 'A vault needs the key made from its passphrase.', field: 'password' });
            vault = parsedVault.value;
            const proof = await hashPassword(parsedVault.recoveryAuthKey);
            vault.recovery.hash = proof.hash;
            vault.recovery.hsalt = proof.salt;
        }

        let password = null;
        if (body.password !== undefined && body.password !== null && body.password !== '') {
            const min = this.config.minPasswordLength;
            if (!vault && (typeof body.password !== 'string' || body.password.length < min || body.password.length > MAX_PASSWORD)) {
                return res
                    .status(400)
                    .json({ error: `The password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'password' });
            }
            password = body.password;
        }

        // A signed-in person can ask for the stash to be private from the start ({ private: true }): only they can open it, so its
        // name is not what protects it and the minimum name length below does not apply (opening it up later does need a long name)
        const makePrivate = body.private === true && Boolean(req.user) && !vault;

        // Without a password the name is the only lock, so it must be long enough not to be guessed
        const minName = this.config.minOpenNameLength;
        if (!password && !makePrivate && minName && parsed.slug.length < minName) {
            return res.status(400).json({
                error: `Without a password the name must be at least ${minName} characters. Add a password, or use a longer name.`,
                field: 'slug',
            });
        }

        if (this.nameReserved(parsed.slug)) return res.status(409).json({ error: RESERVED_MESSAGE, field: 'slug' });

        // Guests share a smaller limit, so they can never use up the server's and lock out the people with accounts
        if (!req.user && this.config.maxGuestStashes && this.model.countGuestStashes() >= this.config.maxGuestStashes) {
            return res.status(503).json({ error: 'This server has reached its limit of guest stashes. Sign in to create one, or try again later.' });
        }
        if (this.model.countStashes() >= this.config.maxStashes) {
            return res.status(503).json({ error: 'This server has reached its limit of stashes. Try again later.' });
        }

        const hashed = password ? await hashPassword(password) : { hash: null, salt: null };
        try {
            const stash = this.model.createStash({
                slug: parsed.slug,
                passwordHash: hashed.hash,
                passwordSalt: hashed.salt,
                ttlMs: ttl.ms,
                // A signed-in user owns what they create; a guest's stash has no owner
                ownerId: req.user ? req.user.id : null,
                vault: vault ? JSON.stringify(vault) : null,
                now: this.now(),
            });
            if (makePrivate) {
                this.model.setPrivate(stash.id, true);
                this.audit('stash.private', { req, stash, detail: { private: true, via: 'create' } });
            }
            // A person who lets assistants use their new stashes gets this one switched on, with the secret and burn notes kept from them.
            // Never a Vault stash: an assistant cannot read it.
            if (!vault && req.user && this.users && this.users.getMcpDefault(req.user.id)) this.model.setMcp(stash.id, { access: true, hideSensitive: true });
            // The creator is let in without retyping the password
            if (stash.password_hash) this.setAccessCookie(req, res, stash);
            this.audit('stash.created', { req, stash, detail: { password: Boolean(password), ttl: ttl.key, owned: Boolean(req.user) } });
            // A signed-in user follows what they create: it shows up on their page without typing the password again
            if (req.user && this.users) {
                this.users.follow(req.user.id, stash.id, { role: 'full', salt: stash.password_salt, version: stash.session_version || 0, viewHash: null }, this.now());
                this.audit('user.followed', { req, stash, actor: 'user', detail: { user: req.user.id, role: 'full', via: 'create' } });
            }
            res.status(201).json({
                slug: stash.slug,
                url: `/s/${stash.slug}`,
                createdAt: stash.created_at,
                expiresAt: stash.expires_at,
                hasPassword: Boolean(stash.password_hash),
                ...(vault ? { vault: true } : {}),
            });
        } catch (err) {
            if (err.code === 'DUPLICATE') return res.status(409).json({ error: err.message, field: 'slug' });
            throw err;
        }
    };

    // Always HttpOnly and SameSite=Strict. Secure follows the connection, or is forced with COOKIE_SECURE=true
    // (for a TLS proxy that Express was not told about).
    // durationMs is how long this browser stays signed in (the person's choice), never past the end of the stash.
    // signedInAt is when this browser first signed in: a session can be changed later, but never made to run past the
    // longest session length counted from then, so a copied cookie cannot be kept alive forever.
    // Returns when the session ends (ms).
    setAccessCookie(req, res, stash, kind = 'full', durationMs = this.sessionMs(null), signedInAt = null) {
        const now = this.now().getTime();
        const since = Number.isFinite(signedInAt) ? signedInAt : now;
        const stashEnd = stash.expires_at ? new Date(stash.expires_at).getTime() : Infinity;
        const expiresAt = Math.max(now, Math.min(now + durationMs, since + this.maxSessionMs(), stashEnd));
        const [name, subject] =
            kind === 'full' ? [cookieName(stash.slug), stash.slug] : [ROLE_COOKIES[kind](stash.slug), roleSubject(stash.slug, kind)];
        const salt = this.saltFor(stash, kind);
        const secure = this.config.cookieSecure === 'true' ? true : this.config.cookieSecure === 'false' ? false : req.secure;
        res.cookie(name, signToken(this.secret, subject, salt, expiresAt, since), {
            httpOnly: true,
            sameSite: 'strict',
            secure,
            path: '/',
            maxAge: Math.max(0, expiresAt - now),
        });
        return expiresAt;
    }

    // The longest session on offer: no sign-in lasts longer than this from when it started
    maxSessionMs() {
        return Math.max(...this.config.sessionOptions.map(option => option.ms));
    }

    // When the visitor's current sign-in started (null for an older cookie that does not say, or no password)
    signedInAt(req) {
        return req.signIn && Number.isFinite(req.signIn.signedInAt) ? req.signIn.signedInAt : null;
    }

    // How long a session lasts, from one of the listed choices (the default when none is given). null when the choice
    // is not on the list.
    sessionOptionFor(key) {
        const wanted = key === undefined || key === null || key === '' ? this.config.defaultSession : key;
        return this.config.sessionOptions.find(option => option.key === wanted) || null;
    }

    sessionMs(key) {
        const option = this.sessionOptionFor(key) || this.config.sessionOptions[this.config.sessionOptions.length - 1];
        return option.ms;
    }

    cookieFor(slug, kind) {
        return kind === 'full' ? cookieName(slug) : ROLE_COOKIES[kind](slug);
    }

    // When this browser's session for the stash ends. The cookie's first part is its (signed) expiry time.
    sessionEnd(req, stash, role) {
        if (!stash.password_hash || !role) return null;
        const token = parseCookies(req.headers.cookie)[this.cookieFor(stash.slug, role)];
        const expiresAt = Number(String(token || '').split('.')[0]);
        return Number.isFinite(expiresAt) && expiresAt > 0 ? new Date(expiresAt).toISOString() : null;
    }

    // Wrong passwords are counted by this.lockout (see utils/lockout.js). Sends the 429 and returns true when this
    // visitor must wait before trying this stash's password again.
    refuseIfLocked(req, res, extra = {}) {
        const wait = this.lockout.locked(req.stash.slug, req.ip);
        if (!wait) return false;
        const minutes = Math.max(1, Math.ceil(wait / 60000));
        res.status(429)
            .set('Retry-After', String(Math.ceil(wait / 1000)))
            .json({ error: `Too many wrong passwords for this stash. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`, ...extra });
        return true;
    }

    // How long this browser has left on its sign-in, to carry over when the password, the name or the sessions change
    remainingSession(req, stash) {
        const end = this.sessionEnd(req, stash, 'full');
        return end ? Math.max(0, new Date(end).getTime() - this.now().getTime()) : this.sessionMs(null);
    }

    // A wrong password: counted for the lockout, in the metrics and in the audit log (with the address, never the
    // password). The log also says when this wrong guess is the one that locks the visitor out.
    noteFailure(req, stash, via) {
        const wasLocked = this.lockout.locked(stash.slug, req.ip) > 0;
        this.lockout.note(stash.slug, req.ip);
        this.metrics.inc('stashly_unlock_failures_total');
        this.audit('stash.unlock_failed', { req, stash, detail: { via } });
        if (!wasLocked && this.lockout.locked(stash.slug, req.ip) > 0) this.audit('stash.locked_out', { req, stash });
    }

    unlock = async (req, res) => {
        const stash = req.stash;
        if (!stash.password_hash) return res.json({ ok: true, hasPassword: false });
        // Too many wrong passwords for this stash: refuse before even checking, so guessing gets nowhere
        if (this.refuseIfLocked(req, res, { locked: true })) return;
        const password = req.body && req.body.password;
        const session = this.sessionOptionFor(req.body && req.body.session);
        if (!session) return res.status(400).json({ error: 'Pick one of the listed session lengths.', field: 'session' });
        if (!(await verifyPassword(password, stash.password_hash, stash.password_salt))) {
            this.noteFailure(req, stash, 'unlock');
            return res.status(401).json({ error: 'That password is not right.', locked: true });
        }
        this.lockout.clear(stash.slug);
        this.setAccessCookie(req, res, stash, 'full', session.ms);
        res.json({ ok: true, sessionEndsAt: new Date(this.now().getTime() + session.ms).toISOString() });
    };

    // A Vault stash's way back in when the passphrase is forgotten. The recovery code proves itself with a key made from it
    // (the server keeps a hash, as for a password, and the wrong-password limit applies). Sent alone, the proof is answered with
    // the stash key wrapped by the code: the page opens it, wraps it again under a new passphrase and sends that with the proof.
    recoverVault = async (req, res) => {
        const stash = req.stash;
        const vault = vaultOf(stash);
        if (!vault) return res.status(400).json({ error: 'This is not a Vault stash.' });
        if (this.refuseIfLocked(req, res)) return;
        const { recoveryKey, password, vault: next } = req.body || {};
        if (!isAuthKey(recoveryKey) || !(await verifyPassword(recoveryKey, vault.recovery.hash, vault.recovery.hsalt))) {
            this.noteFailure(req, stash, 'vault_recover');
            return res.status(401).json({ error: 'That recovery code is not right.' });
        }
        if (password === undefined) return res.json({ recovery: { wrapped: vault.recovery.wrapped } });
        const rewrap = parseRewrap(next);
        if (rewrap.error) return res.status(400).json({ error: rewrap.error, field: 'vault' });
        if (!isAuthKey(password)) return res.status(400).json({ error: 'A vault needs the key made from its passphrase.', field: 'password' });
        const session = this.sessionOptionFor(req.body.session) || this.sessionOptionFor(this.config.sessionOptions[0].key);
        const hashed = await hashPassword(password);
        // Everyone else is signed out: a new password means a new salt, which the sign-in cookies are tied to
        this.model.setVault(stash.id, JSON.stringify({ ...vault, kdf: rewrap.kdf, wrapped: rewrap.wrapped }));
        const updated = this.model.setPassword(stash.id, hashed.hash, hashed.salt);
        this.lockout.clear(stash.slug);
        this.setAccessCookie(req, res, updated, 'full', session.ms);
        this.audit('stash.vault_recovered', { req, stash });
        this.events.closeAll(stash.slug, 'access-changed', { origin: this.withOrigin({}, req).origin });
        res.json({ ok: true, sessionEndsAt: new Date(this.now().getTime() + session.ms).toISOString() });
    };

    // Signs this browser out of the stash: every cookie it holds for it is cleared. It works whatever the role, and
    // even when the cookie is already invalid, so the button never fails.
    logout = (req, res) => {
        for (const kind of ['full', 'view', 'drop']) res.clearCookie(this.cookieFor(req.stash.slug, kind), { path: '/' });
        res.json({ ok: true });
    };

    // Changes how much longer this browser stays signed in (a new session length from now, never past the stash's end)
    setSession = (req, res) => {
        const stash = req.stash;
        const session = this.sessionOptionFor(req.body && req.body.session);
        if (!session || !(req.body && req.body.session)) return res.status(400).json({ error: 'Pick one of the listed session lengths.', field: 'session' });
        if (!stash.password_hash) return res.status(400).json({ error: 'This stash has no password, so there is no session to change.' });
        // An older cookie does not say when it signed in, so its limit is counted from now
        const ends = this.setAccessCookie(req, res, stash, req.role, session.ms, this.signedInAt(req));
        const stashEnd = stash.expires_at ? new Date(stash.expires_at).getTime() : Infinity;
        // capped: the choice was cut short by the longest-session limit (not by the stash's own end)
        const capped = ends < this.now().getTime() + session.ms && ends < stashEnd;
        res.json({ ok: true, sessionEndsAt: new Date(ends).toISOString(), capped });
    };

    // Renames the stash (full access only). The address changes, so:
    //  - the old name stops working at once, and is free for anyone to take;
    //  - on a password-protected stash everyone else is signed out (their sign-in is tied to the old name), while this
    //    browser is signed in again under the new name for the time it had left;
    //  - the read-only and drop-box links are cancelled, since they carry the old name.
    // Open pages are told the new address and follow it.
    rename = (req, res) => {
        const stash = req.stash;
        const parsed = parseSlug(req.body && req.body.slug);
        if (parsed.error) return res.status(400).json({ error: parsed.error, field: 'slug' });
        if (parsed.slug === stash.slug) return res.status(400).json({ error: 'That is already the name of this stash.', field: 'slug' });
        // The same rule as creating: without a password the name is the only lock, so it has to be long enough (a private stash is
        // locked by its owner's sign-in instead)
        const minName = this.config.minOpenNameLength;
        if (!stash.password_hash && !this.isPrivate(stash) && minName && parsed.slug.length < minName) {
            return res.status(400).json({ error: `Without a password the name must be at least ${minName} characters.`, field: 'slug' });
        }

        if (this.nameReserved(parsed.slug)) return res.status(409).json({ error: RESERVED_MESSAGE, field: 'slug' });

        const remaining = this.remainingSession(req, stash);
        let updated;
        try {
            updated = this.model.renameStash(stash.id, parsed.slug, this.now());
        } catch (err) {
            if (err.code === 'DUPLICATE') return res.status(409).json({ error: err.message, field: 'slug' });
            throw err;
        }

        // A wrong-password count belongs to the stash, not the name
        this.lockout.rename(stash.slug, updated.slug);
        for (const kind of ['full', 'view', 'drop']) res.clearCookie(this.cookieFor(stash.slug, kind), { path: '/' });
        if (updated.password_hash) this.setAccessCookie(req, res, updated, 'full', remaining, this.signedInAt(req));
        this.audit('stash.renamed', { req, stash: updated, detail: { from: this.audit.tag(stash.slug), to: this.audit.tag(updated.slug) } });
        this.events.closeAll(stash.slug, 'stash-renamed', { slug: updated.slug, origin: this.withOrigin({}, req).origin });
        res.json({ ok: true, slug: updated.slug, url: `/s/${updated.slug}` });
    };

    // The owner passes the stash on to another user (by username). Only the owner can: someone who merely knows the password
    // cannot, and neither can an admin (they can only give an ownerless stash an owner). The previous owner stays on as a
    // follower with the access they had; the new owner can change the password to end that. The new owner is told nothing but
    // finds it in My stashes, marked Yours.
    transferOwner = (req, res) => {
        const stash = req.stash;
        if (!this.users) return res.status(404).json({ error: 'Accounts are not enabled on this server.' });
        if (!this.isOwner(req, stash)) return res.status(403).json({ error: 'Only the owner of this stash can transfer it.' });
        const to = this.users.findByUsername(normalizeUsername(req.body && req.body.username));
        // The same answer for a name that does not exist and an account that is switched off
        if (!to || to.disabled) return res.status(404).json({ error: 'No active user has that username.', field: 'username' });
        if (to.id === req.user.id) return res.status(400).json({ error: 'You already own this stash.', field: 'username' });
        if (!this.users.setStashOwner(stash, to.id, req.user.id, this.now())) return res.status(404).json({ error: 'That stash does not exist (it may have expired).' });
        this.audit('stash.ownership_transferred', { req, stash, detail: { to: to.id } });
        res.json({ ok: true, owner: to.username });
    };

    // Changes the stash's password. Stashly has no accounts, so there is no separate "owner": the owner is whoever knows
    // the current password, and they prove it again here (so a browser someone walked away from cannot be used to take
    // the stash over). Wrong guesses count towards the same lockout as unlocking.
    //
    // Only a stash that already has a password can be changed. On a stash without one, anyone with its name could set a
    // password and lock everyone else out, so that is not offered (the admin can do it).
    changePassword = async (req, res) => {
        const stash = req.stash;
        if (!stash.password_hash) return res.status(400).json({ error: 'This stash has no password to change.' });
        const { currentPassword, newPassword } = req.body || {};
        const min = this.config.minPasswordLength;
        if (typeof newPassword !== 'string' || newPassword.length < min || newPassword.length > MAX_PASSWORD) {
            return res.status(400).json({ error: `The new password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'newPassword' });
        }
        // The owner is signed in to their account, which is proof enough: they may set a new password without the old one
        // (they never had to type it to get in). Everyone else proves they know it.
        const owner = this.isOwner(req, stash);
        if (!owner) {
            if (this.refuseIfLocked(req, res)) return;
            if (!(await verifyPassword(currentPassword, stash.password_hash, stash.password_salt))) {
                this.noteFailure(req, stash, 'password_change');
                return res.status(401).json({ error: 'That is not the current password.', field: 'currentPassword' });
            }
        }
        if (typeof currentPassword === 'string' && newPassword === currentPassword) {
            return res.status(400).json({ error: 'The new password is the same as the current one.', field: 'newPassword' });
        }

        // This browser stays signed in for as long as it had left; everyone else is signed out (a new password means a
        // new salt, which the sign-in cookies are tied to), and the read-only and drop-box links are cancelled
        const remaining = this.remainingSession(req, stash);
        const hashed = await hashPassword(newPassword);
        const updated = this.model.setPassword(stash.id, hashed.hash, hashed.salt);
        this.lockout.clear(stash.slug);
        const ends = this.setAccessCookie(req, res, updated, 'full', remaining, this.signedInAt(req));
        this.renewOwnFollow(req, updated);
        this.audit('stash.password_changed', { req, stash });
        this.events.closeAll(stash.slug, 'access-changed', { origin: this.withOrigin({}, req).origin });
        res.json({ ok: true, sessionEndsAt: new Date(ends).toISOString() });
    };

    // Ends every other sign-in to this stash (other browsers, a forgotten shared computer, a copied cookie), and the
    // sessions opened from read-only and drop-box links. This browser stays signed in for the time it had left. The
    // links themselves still work; cancel them under Share links to stop new visits.
    signOutOthers = (req, res) => {
        const stash = req.stash;
        if (!stash.password_hash) return res.status(400).json({ error: 'This stash has no password, so nobody is signed in to it.' });
        const remaining = this.remainingSession(req, stash);
        const updated = this.model.bumpSessionVersion(stash.id);
        const ends = this.setAccessCookie(req, res, updated, 'full', remaining, this.signedInAt(req));
        this.renewOwnFollow(req, updated);
        this.audit('stash.sessions_signed_out', { req, stash });
        this.events.closeAll(stash.slug, 'access-changed', { origin: this.withOrigin({}, req).origin });
        res.json({ ok: true, sessionEndsAt: new Date(ends).toISOString() });
    };

    // ---- share links (password-protected stashes only) ----
    // Without a password the name already gives full access, so a limited link would limit nothing.

    // The page opens /s/name#view=TOKEN (or #drop=TOKEN) and trades the token for a cookie here
    redeem = (req, res) => {
        const stash = req.stash;
        const token = req.body && req.body.token;
        const kind = ['view', 'drop'].find(k => linkTokenMatches(token, stash[`${k}_token_hash`]));
        if (!stash.password_hash || !kind) return res.status(401).json({ error: 'That link is not valid any more.' });
        this.setAccessCookie(req, res, stash, kind, this.sessionMs(req.body && req.body.session));
        res.json({ ok: true, role: kind });
    };

    createShareLink = (req, res) => {
        const stash = req.stash;
        const kind = req.body && req.body.kind;
        if (!['view', 'drop'].includes(kind)) return res.status(400).json({ error: 'Pick a read-only link or a drop-box link.' });
        if (!stash.password_hash) {
            return res.status(400).json({ error: 'Share links need a password on the stash. Without one, the name already gives full access.' });
        }
        const token = generateLinkToken();
        this.model.setShareToken(stash.id, kind, hashLinkToken(token));
        this.audit('stash.share_link_created', { req, stash, detail: { kind } });
        // The token is shown once. It is in the fragment (#), which browsers never send to the server.
        res.status(201).json({ kind, token, path: `/s/${stash.slug}#${kind}=${token}` });
    };

    revokeShareLink = (req, res) => {
        const kind = req.params.kind;
        if (!['view', 'drop'].includes(kind)) return res.status(404).json({ error: 'No such link.' });
        this.model.setShareToken(req.stash.id, kind, null);
        this.audit('stash.share_link_revoked', { req, stash: req.stash, detail: { kind } });
        res.json({ ok: true });
    };

    get = (req, res) => {
        // The page sends its search in the body (POST .../query), so the words never appear in an address that a
        // proxy logs; GET with ?search= still works for scripts
        const out = this.listing(req, req.method === 'POST' ? req.body || {} : req.query);
        res.status(out.status).json(out.body);
    };

    // The first page of a stash, to send inside the stash page itself (see the /s/:slug route), or null when it is not
    // sent that way. Only for a visitor who proves they know the stash beyond its name: an unlocked password stash
    // (cookie or follow), its owner, or someone who follows it. For anyone else (a stash with no password reached by
    // its name alone, a locked one, one that does not exist) nothing is added, so the page says nothing about the name
    // that the API's own rate limits for guessing do not already cover, and the page asks the API as before.
    initialPage(req, slug) {
        const stash = this.model.findBySlug(String(slug || '').toLowerCase());
        if (!stash || (stash.expires_at && stash.expires_at <= this.now().toISOString())) return null;
        if (stash.vault) return null;
        const { role, token } = this.access(req, stash);
        if (!role) return null;
        const known = Boolean(stash.password_hash) || this.ownedBy(req.user, stash) || Boolean(this.memberRole(req.user, stash)) ||
            Boolean(req.user && this.users && this.users.getFollow(req.user.id, stash.id));
        if (!known) return null;
        req.stash = stash;
        req.role = role;
        req.signIn = token;
        // The same request the page makes for its first page (stash-load.js queryFor)
        const out = this.listing(req, { preview: true, limit: 100, offset: 0, fullFirst: true });
        return out.status === 200 ? out.body : null;
    }

    // A stash's listing for this visitor as { status, body }: one page of items (or all of them) with the stash's details
    listing(req, input) {
        const stash = req.stash;
        const range = dateRange(input);
        if (range.error) return { status: 400, body: { error: range.error } };
        // "#work" words in the search box (and `tag`, one name or a list) narrow the list to clips that carry every one
        // of those tags; the other words search the text as before
        const typed = splitSearch(typeof input.search === 'string' ? input.search.trim().slice(0, 200) : '');
        const search = typed.text;
        const asked = parseTags(input.tag === undefined ? [] : Array.isArray(input.tag) ? input.tag : [input.tag]);
        if (asked.error) return { status: 400, body: { error: asked.error, field: 'tag' } };
        const tags = Array.from(new Set([...typed.tags, ...asked.value]));
        // Optional: only the first `limit` items (pinned, then newest), with `total` still counting every match
        const preview = input.preview === true || input.preview === '1' || input.preview === 'true';
        const limit = parseLimit(input.limit);
        if (limit.error) return { status: 400, body: { error: limit.error, field: 'limit' } };
        // Optional: skip the first `offset` items, to read a long list a page at a time (limit + offset)
        const offset = parseOffset(input.offset);
        if (offset.error) return { status: 400, body: { error: offset.error, field: 'offset' } };
        const skip = offset.value || 0;
        // Optional: another order than the saved one (pinned clips still come first)
        const sort = parseSort(input.sort, input.dir);
        if (sort.error) return { status: 400, body: { error: sort.error, field: sort.field } };
        // Optional, with a preview: the first item of the first page comes in full. The page opens that one straight
        // away, so a long note does not cost a second request.
        const fullFirst = preview && skip === 0 && (input.fullFirst === true || input.fullFirst === '1' || input.fullFirst === 'true');

        // A drop-box visitor can add but not read: they get the stash's shape and no items or counts
        const dropOnly = req.role === 'drop';
        const filters = { search, tags, from: range.from, to: range.to, now: this.now() };
        // Only the start of each long note is read from the database when the listing is a preview
        let rows = dropOnly ? [] : this.model.listItems(stash.id, { ...filters, limit: limit.value, offset: skip, sort: sort.value, previewChars: preview ? PREVIEW_CHARS : undefined });
        // The first note of the first page comes in full
        if (fullFirst && rows.length && rows[0].text_length > PREVIEW_CHARS) {
            const whole = this.model.getItem(stash.id, rows[0].id);
            if (whole) rows = [whole, ...rows.slice(1)];
        }
        // The whole list is only counted when the rows above are not already all of it (a full page, or a page that
        // starts past the first item)
        const counted = !dropOnly && (skip > 0 || (limit.value && rows.length === limit.value));
        const total = dropOnly ? 0 : counted ? this.model.countItems(stash.id, filters) : rows.length;
        // A later page asked for with `slim`: the items and the counts only. The stash's details, tags and usage came
        // with the first page, so they are not worked out again for every page.
        if (skip > 0 && (input.slim === true || input.slim === '1' || input.slim === 'true')) {
            return { status: 200, body: {
                slug: stash.slug,
                role: req.role,
                total,
                hasMore: skip + rows.length < total,
                items: rows.map(row => this.presentItem(stash.slug, row, { preview })),
            } };
        }
        return { status: 200, body: {
            slug: stash.slug,
            role: req.role,
            hasPassword: Boolean(stash.password_hash),
            // A Vault stash: the key settings and wrapped keys the page needs to open it (see utils/vault.js). Titles and texts below are ciphertext.
            ...(stash.vault ? { vault: vaultView(stash) } : {}),
            // Whether the signed-in visitor made this stash (it is then always in their list, and they need no password)
            owned: this.isOwner(req, stash),
            // When an admin last chose this stash's password, so the people using it can see it happened
            passwordResetAt: req.role === 'drop' ? null : stash.password_reset_at || null,
            createdAt: stash.created_at,
            expiresAt: stash.expires_at,
            // Only someone with full access sees which share links exist
            shareLinks: req.role === 'full' ? { view: Boolean(stash.view_token_hash), drop: Boolean(stash.drop_token_hash) } : null,
            // When this browser's sign-in ends (only a password-protected stash has one)
            sessionEndsAt: this.sessionEnd(req, stash, req.role),
            // Whether this person manages the stash: its owner, or anyone with full access on a guest's stash. The page shows the
            // stash's settings (name, expiry, tags, what it holds, delete) only to them.
            canManage: this.canManage(req, stash),
            canExtend: this.canManage(req, stash) && Boolean(stash.ttl_ms),
            // What it can be extended to (only for someone who may), so the page can offer the choice
            extendChoices: this.canManage(req, stash) ? this.extendChoices(stash) : [],
            // Whether this server lets stashes never expire (an admin setting); the Extend dialog says so when it does not
            neverAllowed: Boolean(this.config.allowNoExpiry),
            keepLast: stash.keep_last || null,
            content: contentOf(stash),
            // Whether an untitled note's first line shows only as its title
            firstLineTitle: Boolean(stash.first_line_title),
            // Whether only the owner can open it (the page shows the switch to the owner only)
            private: this.isPrivate(stash),
            // AI assistants (MCP): whether this server runs the endpoint, and (for whoever manages the stash) what this stash allows them
            mcpEnabled: Boolean(this.config.mcpRunning),
            mcp: this.canManage(req, stash) ? { access: Boolean(stash.mcp_access), hideSensitive: Boolean(stash.mcp_hide_sensitive) } : null,
            // The display name the owner gave it (null = show its name), and whether this is the stash the signed-in user's
            // copied text goes to ("Copy from clipboard to stash")
            label: stash.label || null,
            clipboardTarget: this.isClipboardTarget(req, stash),
            fileTypes: fileTypesOf(stash, this.config),
            // A guest's stash may be held to the safe list by the admin: the page then shows the setting without the other choices
            fileTypesLocked: fileTypesLocked(stash, this.config),
            usage: dropOnly ? { items: 0, files: 0, bytes: 0 } : this.model.usage(stash.id),
            limits: this.limits(),
            // Every match, not just this page
            total,
            // True when items remain after this page, so a page can offer "Show more" without doing the sums
            hasMore: skip + rows.length < total,
            // Every tag in use in the stash, with how many clips carry it (for the tag filter and the editor's suggestions)
            tags: dropOnly ? [] : this.model.tagCounts(stash.id, this.now()).map(entry => ({ name: entry.tag, count: entry.count })),
            items: rows.map((row, i) => this.presentItem(stash.slug, row, { preview: preview && !(fullFirst && i === 0) })),
        } };
    }

    // One item in full: the way to get the whole text of a note that a preview listing cut short
    getItem = (req, res) => {
        const id = Number(req.params.id);
        const row = Number.isInteger(id) ? this.model.getLiveItem(req.stash.id, id, this.now()) : null;
        if (!row) return res.status(404).json({ error: 'Item not found.' });
        res.json(this.presentItem(req.stash.slug, row));
    };

    // The per-note options: from the JSON body of the page, or from headers when the body is plain text (curl)
    noteOptions(req) {
        const json = typeof req.body === 'string' ? null : req.body || {};
        const truthy = value => value === true || /^(1|true|yes|on)$/i.test(String(value || ''));
        const burn = json ? truthy(json.burn) : truthy(req.get('x-burn-after-read'));
        const secret = json ? truthy(json.secret) : truthy(req.get('x-secret'));
        const key = json ? json.expires : req.get('x-expires');
        if (key === undefined || key === null || key === '') return { burn, secret, ttl: null };
        const ttl = this.config.itemTtlOptions.find(option => option.key === key);
        if (!ttl) return { error: 'Pick one of the listed note expiry times.' };
        return { burn, secret, ttl };
    }

    addNote = (req, res) => {
        const stash = req.stash;
        // JSON { title?, text } from the page, or a plain-text body from curl (which has no title)
        const raw = typeof req.body === 'string' ? req.body : req.body && req.body.text;
        if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'Write something first.', field: 'text' });
        const title = this.titleOf(stash, typeof req.body === 'string' ? undefined : req.body && req.body.title);
        if (title.error) return res.status(400).json({ error: title.error, field: 'title' });
        const text = raw.replace(/\r\n/g, '\n');
        if (stash.vault && !isSealed(text, Infinity)) return res.status(400).json({ error: VAULT_TEXT_MESSAGE, field: 'text', vault: true });
        if (Buffer.byteLength(text) > this.config.maxNoteBytes) {
            return res.status(413).json({ error: `A note can be at most ${Math.round(this.config.maxNoteBytes / 1024)} KB.`, field: 'text' });
        }
        if (this.model.usage(stash.id).items >= this.config.maxItemsPerStash) {
            return res.status(413).json({ error: `This stash is full (${this.config.maxItemsPerStash} items). Delete something first.` });
        }
        const options = this.noteOptions(req);
        if (options.error) return res.status(400).json({ error: options.error, field: 'expires' });
        if (stash.vault && (options.burn || options.secret || options.ttl)) return res.status(400).json({ error: VAULT_MESSAGE, vault: true });
        const now = this.now();
        // A note never outlives its stash
        let expiresAt = options.ttl ? new Date(now.getTime() + options.ttl.ms) : null;
        if (expiresAt && stash.expires_at && expiresAt.toISOString() > stash.expires_at) expiresAt = new Date(stash.expires_at);
        const row = this.model.addNote(stash.id, text, now, title.value, {
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
            burn: options.burn,
            secret: options.secret,
        });
        const item = this.presentItem(stash.slug, row);
        this.events.publish(stash.slug, 'item-added', this.withOrigin(item, req));
        this.trim(stash);
        res.status(201).json(item);
    };

    // Live events carry which page added the item (an id the page made up), so a page can tell its own notes from
    // ones that arrived from another device. It is not stored.
    withOrigin(item, req) {
        const origin = String(req.get('x-tab-id') || '').slice(0, 40);
        return { ...item, origin: /^[A-Za-z0-9_-]+$/.test(origin) ? origin : null };
    }

    // "Keep the last N": deletes the oldest unpinned items beyond N, and tells open pages
    trim(stash) {
        const fresh = this.model.getStashById(stash.id);
        const removed = fresh && fresh.keep_last ? this.model.trimToLast(stash.id, fresh.keep_last) : [];
        for (const id of removed) this.events.publish(stash.slug, 'item-deleted', { id });
        return removed;
    }

    // Optimistic concurrency for edits. The page sends `baseEditedAt`: the editedAt of the item as it last saw it (null
    // if it had never been edited). If the item has been edited since, nothing is changed and the answer is a 409 with
    // the current item in full, so the person can overwrite it or take it. A request that leaves `baseEditedAt` out
    // is not checked at all (scripts written before this existed keep working, last write wins). Sends the answer and
    // returns true when there is a conflict (or the value is malformed).
    editConflict(req, res, row) {
        const base = req.body ? req.body.baseEditedAt : undefined;
        if (base === undefined) return false;
        if (base !== null && typeof base !== 'string') {
            res.status(400).json({ error: 'baseEditedAt must be the editedAt of the item you are changing, or null.', field: 'baseEditedAt' });
            return true;
        }
        if (base === (row.edited_at || null)) return false;
        res.status(409).json({
            error: `Someone else changed this ${row.kind === 'file' ? 'file' : 'note'} while you were editing.`,
            conflict: true,
            item: this.presentItem(req.stash.slug, row),
        });
        return true;
    }

    // Edits a note's title and text in place, or a file's title. Burn notes cannot be edited: their text is not on
    // the page to change.
    editNote = (req, res) => {
        const stash = req.stash;
        const id = Number(req.params.id);
        const row = Number.isInteger(id) ? this.model.getLiveItem(stash.id, id, this.now()) : null;
        if (!row) return res.status(404).json({ error: 'Item not found.' });
        if (row.kind === 'note' && row.burn) return res.status(400).json({ error: 'A burn-after-reading note cannot be edited.' });
        if (this.editConflict(req, res, row)) return;
        if (row.kind === 'file') return this.editFileTitle(req, res, row);
        // Without `text` only the title changes and the note keeps its text (the title in the page is edited by clicking it)
        const titleOnly = Boolean(req.body) && req.body.text === undefined;
        if (titleOnly && req.body.title === undefined) return res.status(400).json({ error: 'Send the title, the text, or both.', field: 'title' });
        const raw = titleOnly ? row.text : req.body && req.body.text;
        if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'A note cannot be empty.', field: 'text' });
        const title = this.titleOf(stash, req.body.title);
        if (title.error) return res.status(400).json({ error: title.error, field: 'title' });
        const text = raw.replace(/\r\n/g, '\n');
        if (!titleOnly && stash.vault && !isSealed(text, Infinity)) return res.status(400).json({ error: VAULT_TEXT_MESSAGE, field: 'text', vault: true });
        // A note already stored is kept as it is, even if the size limit was lowered since
        if (!titleOnly && Buffer.byteLength(text) > this.config.maxNoteBytes) {
            return res.status(413).json({ error: `A note can be at most ${Math.round(this.config.maxNoteBytes / 1024)} KB.`, field: 'text' });
        }
        const updated = this.model.updateNote(stash.id, id, { text, title: title.value }, this.now());
        const item = this.presentItem(stash.slug, updated);
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    };

    // A file's title: { title } (empty or null goes back to the file's name). The download keeps the real name.
    editFileTitle(req, res, row) {
        const stash = req.stash;
        if (req.body && req.body.text !== undefined) return res.status(400).json({ error: "A file's content cannot be edited, only its title.", field: 'text' });
        const title = this.titleOf(stash, req.body && req.body.title);
        if (title.error) return res.status(400).json({ error: title.error, field: 'title' });
        const updated = this.model.setFileTitle(stash.id, row.id, title.value, this.now());
        const item = this.presentItem(stash.slug, updated);
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    }

    setPinned = (req, res) => {
        const stash = req.stash;
        const id = Number(req.params.id);
        const pinned = req.body && req.body.pinned;
        if (typeof pinned !== 'boolean') return res.status(400).json({ error: 'Say whether to pin or unpin.' });
        const row = Number.isInteger(id) ? this.model.getLiveItem(stash.id, id, this.now()) : null;
        const updated = row ? this.model.setPinned(stash.id, id, pinned) : null;
        if (!updated) return res.status(404).json({ error: 'Item not found.' });
        const item = this.presentItem(stash.slug, updated);
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    };

    // Puts clips in a new order. The body lists ids top to bottom; only those clips move, among their own places.
    reorder = (req, res) => {
        const stash = req.stash;
        const ids = req.body && req.body.ids;
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_REORDER || !ids.every(id => Number.isInteger(id) && id > 0)) {
            return res.status(400).json({ error: 'Send the clip ids in their new order.' });
        }
        if (new Set(ids).size !== ids.length) return res.status(400).json({ error: 'A clip is listed twice.' });
        const orders = this.model.reorderItems(stash.id, ids);
        if (!orders) return res.status(404).json({ error: 'Some of those clips are gone. Refresh and try again.' });
        this.events.publish(stash.slug, 'items-reordered', { orders });
        res.json({ orders });
    };

    // What the stash takes: notes and files ('all'), notes only, or files only. What is already there stays.
    setContent = (req, res) => {
        const value = req.body && req.body.content;
        if (!CONTENT_KINDS.includes(value)) return res.status(400).json({ error: 'Pick notes and files, notes only, or files only.' });
        this.model.setContent(req.stash.id, value);
        this.events.publish(req.stash.slug, 'content-changed', { content: value });
        res.json({ content: value });
    };

    // The display name: free text that need not be unique, shown instead of the stash's name at the top of the page and in
    // lists. People still open the stash by its name. Only the owner sets it; empty clears it.
    setDisplayName = (req, res) => {
        if (!this.isOwner(req)) {
            return res.status(403).json({ error: req.stash.owner_id ? 'Only the owner of this stash can set its display name.' : 'Only a stash made while signed in has a display name. This one has no owner.' });
        }
        const raw = req.body && req.body.name;
        if (raw !== null && raw !== undefined && typeof raw !== 'string') return res.status(400).json({ error: 'The display name must be text.', field: 'name' });
        // Plain text on one line: control characters go, runs of spaces become one
        const name = (raw || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (name.length > MAX_DISPLAY_NAME) return res.status(400).json({ error: `The display name can be at most ${MAX_DISPLAY_NAME} characters.`, field: 'name' });
        this.model.setLabel(req.stash.id, name || null);
        this.events.publish(req.stash.slug, 'label-changed', { label: name || null });
        res.json({ label: name || null });
    };

    // ---- private stashes ----

    // Only the owner, signed in, can make a stash private or open it up again
    setPrivate = (req, res) => {
        const value = req.body && req.body.private;
        if (typeof value !== 'boolean') return res.status(400).json({ error: 'Send "private": true or false.' });
        if (!this.isOwner(req)) {
            return res.status(403).json({ error: req.stash.owner_id ? 'Only the owner of this stash can make it private.' : 'Only a stash made while signed in can be private. This one has no owner.' });
        }
        this.model.setPrivate(req.stash.id, value);
        this.audit('stash.private', { req, stash: req.stash, detail: { private: value } });
        res.json({ private: value });
    };

    // Who can open the stash, in one call, by one of four modes:
    //   private   only the owner, signed in (and nobody else, whatever they know)
    //   people    private, and open to the accounts the owner shares it with (the list is under /members)
    //   password  anyone who knows the password; a password is needed, and an existing one is kept when none is sent
    //   public    anyone with the name, no password
    // Only the owner can change it. A new password signs everyone else out and cancels the share links; so does taking it off.
    setAccess = async (req, res) => {
        const stash = req.stash;
        const mode = req.body && req.body.mode;
        if (!['private', 'people', 'password', 'public'].includes(mode)) {
            return res.status(400).json({ error: 'Send "mode": private, people, password or public.', field: 'mode' });
        }
        if (!this.isOwner(req, stash)) {
            return res.status(403).json({ error: stash.owner_id ? 'Only the owner of this stash can change who can open it.' : 'Only a stash made while signed in has an owner who can do that.' });
        }
        const password = req.body.password;
        if (mode === 'password') {
            const min = this.config.minPasswordLength;
            const given = typeof password === 'string' && password.length > 0;
            if (!stash.password_hash && !given) return res.status(400).json({ error: 'Choose a password for this stash.', field: 'password' });
            if (given && (password.length < min || password.length > MAX_PASSWORD)) {
                return res.status(400).json({ error: `The password must be ${min} to ${MAX_PASSWORD} characters.`, field: 'password' });
            }
        }
        if (mode === 'public') {
            const minName = this.config.minOpenNameLength;
            if (minName && stash.slug.length < minName) {
                return res.status(400).json({ error: `Without a password the name is the only lock, so it must be at least ${minName} characters. Rename the stash first, or keep a password.`, field: 'mode' });
            }
        }

        const remaining = this.remainingSession(req, stash);
        let updated = stash;
        let signedOut = false;
        if (mode === 'password' && typeof password === 'string' && password.length > 0) {
            const hashed = await hashPassword(password);
            updated = this.model.setPassword(stash.id, hashed.hash, hashed.salt);
            this.lockout.clear(stash.slug);
            signedOut = true;
        } else if (mode === 'public' && stash.password_hash) {
            updated = this.model.clearPassword(stash.id);
            this.lockout.clear(stash.slug);
            signedOut = true;
        }
        const wantPrivate = mode === 'private' || mode === 'people';
        if (Boolean(stash.is_private) !== wantPrivate) updated = this.model.setPrivate(stash.id, wantPrivate);

        let sessionEndsAt = null;
        if (updated.password_hash && signedOut) {
            const ends = this.setAccessCookie(req, res, updated, 'full', remaining, this.signedInAt(req));
            sessionEndsAt = new Date(ends).toISOString();
            this.renewOwnFollow(req, updated);
        }
        if (signedOut) this.events.closeAll(stash.slug, 'access-changed', { origin: this.withOrigin({}, req).origin });
        this.audit('stash.access', { req, stash: updated, detail: { mode } });
        res.json({
            mode,
            private: Boolean(updated.is_private),
            hasPassword: Boolean(updated.password_hash),
            shareLinks: { view: Boolean(updated.view_token_hash), drop: Boolean(updated.drop_token_hash) },
            sessionEndsAt
        });
    };

    // ---- AI assistants (MCP) ----

    // Whether assistants may use this stash (off until the person who manages it turns it on), and whether they are kept from its
    // secret and burn-after-reading notes (on unless turned off). Sending only one of the two leaves the other as it was.
    setMcp = (req, res) => {
        const { access, hideSensitive } = req.body || {};
        if (access !== undefined && typeof access !== 'boolean') return res.status(400).json({ error: 'Send "access": true or false.', field: 'access' });
        if (hideSensitive !== undefined && typeof hideSensitive !== 'boolean') return res.status(400).json({ error: 'Send "hideSensitive": true or false.', field: 'hideSensitive' });
        if (access === undefined && hideSensitive === undefined) return res.status(400).json({ error: 'Send "access", "hideSensitive", or both.' });
        const stash = req.stash;
        const next = {
            access: access === undefined ? Boolean(stash.mcp_access) : access,
            hideSensitive: hideSensitive === undefined ? Boolean(stash.mcp_hide_sensitive) : hideSensitive,
        };
        this.model.setMcp(stash.id, next);
        this.audit('stash.mcp', { req, stash, detail: next });
        res.json(next);
    };

    // Which files the stash takes: the safe list, anything except programs, or anything. Files already in it stay.
    setFileTypes = (req, res) => {
        const value = req.body && req.body.fileTypes;
        if (!FILE_MODES.includes(value)) return res.status(400).json({ error: 'Pick the safe list, any file except programs, or any file.' });
        if (value !== 'safe' && fileTypesLocked(req.stash, this.config)) {
            return res.status(403).json({ error: 'A guest stash takes only the safe list of file types on this server.' });
        }
        this.model.setFileTypes(req.stash.id, value);
        this.events.publish(req.stash.slug, 'file-types-changed', { fileTypes: value });
        res.json({ fileTypes: value });
    };

    // Whether the page shows an untitled note's first line only as its title, not again in the text. The note is not changed.
    setFirstLineTitle = (req, res) => {
        const value = req.body && req.body.firstLineTitle;
        if (typeof value !== 'boolean') return res.status(400).json({ error: 'Send "firstLineTitle": true or false.' });
        this.model.setFirstLineTitle(req.stash.id, value);
        this.events.publish(req.stash.slug, 'first-line-title-changed', { firstLineTitle: value });
        res.json({ firstLineTitle: value });
    };

    // Run before the body is read, so a stash that takes no files refuses an upload without receiving it
    acceptsNotes = (req, res, next) => {
        if (contentOf(req.stash) === 'files') return res.status(403).json({ error: 'This stash only takes files.' });
        next();
    };

    // What needs the server to read, share or reach into a stash is not available in a Vault stash
    notVault = (req, res, next) => {
        if (req.stash && req.stash.vault) return res.status(400).json({ error: VAULT_MESSAGE, vault: true });
        next();
    };

    // A title is plain text, or in a Vault stash one sealed text
    titleOf(stash, raw) {
        return stash.vault ? parseSealedTitle(raw) : parseTitle(raw);
    }

    acceptsFiles = (req, res, next) => {
        if (contentOf(req.stash) === 'notes') return res.status(403).json({ error: 'This stash only takes notes, not files.' });
        next();
    };

    // How many unpinned items the stash keeps (null keeps everything). Lowering it trims straight away.
    setKeepLast = (req, res) => {
        const stash = req.stash;
        const value = req.body && req.body.keepLast;
        const keep = value === null || value === undefined || value === '' || value === 0 ? null : Number(value);
        if (keep !== null && (!Number.isInteger(keep) || keep < 1 || keep > this.config.maxItemsPerStash)) {
            return res.status(400).json({ error: `Pick a number from 1 to ${this.config.maxItemsPerStash}, or keep everything.` });
        }
        this.model.setKeepLast(stash.id, keep);
        const removed = this.trim(stash);
        res.json({ keepLast: keep, removed: removed.length });
    };

    // The first stash limit that adding an item (a file of `size` bytes, or a note) would break, as { status, error }, or
    // null when it fits. Used for uploads and for bringing a deleted item back, which must obey the same limits.
    limitProblem(stash, { file, size = 0 }) {
        const usage = this.model.usage(stash.id);
        const c = this.config;
        if (usage.items >= c.maxItemsPerStash) {
            return { status: 413, error: `This stash is full (${c.maxItemsPerStash} items). Delete something first.` };
        }
        if (!file) return null;
        if (usage.files >= c.maxFilesPerStash) return { status: 413, error: `A stash can hold ${c.maxFilesPerStash} files. Delete one first.` };
        if (usage.bytes + size > c.maxStashBytes) {
            return { status: 413, error: `This stash would pass its ${Math.round(c.maxStashBytes / 1048576)} MB limit.` };
        }
        if (this.model.totalBytes() + size > c.maxTotalBytes) return { status: 507, error: 'The server is out of file space. Try again later.' };
        return null;
    }

    latest = (req, res) => {
        // Reading a burn note deletes it, so only full access gets burn notes here
        const row = this.model.latestNote(req.stash.id, this.now(), { includeBurn: req.role === 'full' });
        if (!row) return res.status(404).type('text/plain').send('No notes yet.\n');
        if (row.burn) {
            // A GET must never change anything: a link preview, a prefetch or a retried request would use the note up.
            // Using it up takes a POST.
            if (req.method !== 'POST') {
                return res
                    .status(409)
                    .type('text/plain; charset=utf-8')
                    .send('The newest note burns after reading. Fetch it with POST (curl -X POST) to read it and delete it.\n');
            }
            this.burn(req.stash, row, req);
        }
        res.type('text/plain; charset=utf-8').send(row.text);
    };

    // Deletes a note that has been read and tells every open page
    burn(stash, row, req) {
        this.audit('item.deleted', { req, stash, detail: { kind: row.kind, reason: 'burned' } });
        // The model overwrites the text and empties the write-ahead log, so it cannot be read back from the files
        this.model.deleteItem(stash.id, row.id);
        this.events.publish(stash.slug, 'item-deleted', { id: row.id, burned: true });
    }

    // Returns the text of a burn-after-reading note, once: it is deleted as it is handed over
    reveal = (req, res) => {
        const id = Number(req.params.id);
        const row = Number.isInteger(id) ? this.model.getLiveItem(req.stash.id, id, this.now()) : null;
        if (!row || row.kind !== 'note' || !row.burn) {
            return res.status(404).json({ error: 'That note is gone, or it does not burn after reading.' });
        }
        this.burn(req.stash, row, req);
        res.set('Cache-Control', 'no-store').json({ id: row.id, text: row.text });
    };

    // A person's delete. With undo on, the item goes to the trash for UNDO_SECONDS and can be restored; the answer says
    // until when (undoUntil, or null when it is gone for good). Never kept: burn-after-reading and secret notes (their
    // point is that they cannot be read back), and a note already past its own expiry.
    deleteItem = (req, res) => {
        const stash = req.stash;
        const id = Number(req.params.id);
        const now = this.now();
        const removed = this.removeOne(stash, id, now);
        if (!removed) return res.status(404).json({ error: 'Item not found.' });
        this.audit('item.deleted', { req, stash, detail: { kind: removed.kind, undoable: removed.undoable } });
        this.events.publish(stash.slug, 'item-deleted', { id });
        res.json({ ok: true, undoUntil: removed.undoable ? this.undoUntil(now) : null });
    };

    // Takes one item out of the stash: into the trash when it can be undone, else gone for good. Returns null when
    // there is no such item, else { kind, undoable }. The caller audits and tells the open pages.
    removeOne(stash, id, now) {
        const row = Number.isInteger(id) ? this.model.getItem(stash.id, id) : null;
        if (!row) return null;
        const expired = Boolean(row.expires_at) && row.expires_at <= now.toISOString();
        const undoable = this.config.undoSeconds > 0 && !row.burn && !row.secret && !expired;
        if (undoable) this.model.trashItem(stash.id, id, now);
        else this.model.deleteItem(stash.id, id);
        return { kind: row.kind, undoable };
    }

    undoUntil(now) {
        return new Date(now.getTime() + this.config.undoSeconds * 1000).toISOString();
    }

    // Brings a deleted item back, with the same id, place in the list and pin. It must still be inside the undo window,
    // and the stash's limits are checked again, because things may have been added since.
    restore = (req, res) => {
        const stash = req.stash;
        const result = this.restoreOne(stash, Number(req.params.id), this.now());
        if (result.error) return res.status(result.status).json({ error: result.error });
        this.audit('item.restored', { req, stash, detail: { kind: result.row.kind } });
        const item = this.presentItem(stash.slug, result.row);
        this.events.publish(stash.slug, 'item-added', this.withOrigin(item, req));
        res.json(item);
    };

    // Puts one trashed item back. Returns { row } or { status, error }. The caller audits and tells the open pages.
    restoreOne(stash, id, now) {
        const gone = { status: 404, error: 'That item cannot be brought back any more.' };
        const seconds = this.config.undoSeconds;
        const row = seconds > 0 && Number.isInteger(id) ? this.model.getTrashed(stash.id, id, new Date(now.getTime() - seconds * 1000)) : null;
        if (!row) return gone;
        // Gone for good if its own expiry passed meanwhile, or its file has vanished from the disk
        if ((row.expires_at && row.expires_at <= now.toISOString()) || (row.kind === 'file' && !this.model.files.exists(id))) {
            this.model.dropTrashed(stash.id, id);
            return gone;
        }
        const problem = this.limitProblem(stash, { file: row.kind === 'file', size: row.file_size });
        if (problem) return { status: problem.status, error: problem.error };
        // "Keep the last N" is not applied here: the item would often be the oldest and vanish again at once. The next
        // new item trims the stash as usual.
        return { row: this.model.restoreItem(stash.id, id) };
    }

    // Many clips at once: delete them, bring deleted ones back (the Undo of a bulk delete), or pin or unpin them. The
    // body is { action: 'delete' | 'restore' | 'pin' | 'unpin', ids: [...] }. Each clip follows the same rules as doing
    // it one by one; clips that are no longer there are skipped, not an error, so a list that is a little out of date
    // still works. One audit line and one live event per clip.
    bulkItems = (req, res) => {
        const stash = req.stash;
        const action = req.body && req.body.action;
        const ids = req.body && req.body.ids;
        if (!['delete', 'restore', 'pin', 'unpin', 'tag', 'untag', 'secret'].includes(action)) {
            return res.status(400).json({ error: 'Say what to do: delete, restore, pin, unpin, tag, untag or secret.' });
        }
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BULK || !ids.every(id => Number.isInteger(id) && id > 0)) {
            return res.status(400).json({ error: `Send between 1 and ${MAX_BULK} clip ids.` });
        }
        if (stash.vault && action === 'secret') return res.status(400).json({ error: VAULT_MESSAGE, vault: true });
        const unique = Array.from(new Set(ids));
        const now = this.now();

        if (action === 'delete') {
            const deleted = [];
            const undoable = [];
            const missing = [];
            unique.forEach(id => {
                const removed = this.removeOne(stash, id, now);
                if (!removed) { missing.push(id); return; }
                deleted.push(id);
                if (removed.undoable) undoable.push(id);
                this.events.publish(stash.slug, 'item-deleted', { id });
            });
            if (deleted.length) this.audit('items.deleted', { req, stash, detail: { count: deleted.length, undoable: undoable.length } });
            return res.json({ deleted, undoable, missing, undoUntil: undoable.length ? this.undoUntil(now) : null });
        }

        if (action === 'restore') {
            const items = [];
            const missing = [];
            let problem = null;
            for (const id of unique) {
                const result = this.restoreOne(stash, id, now);
                if (result.error) {
                    // A limit (too many items, too much space) applies to the rest as well: stop there
                    if (result.status !== 404) { problem = result; break; }
                    missing.push(id);
                    continue;
                }
                const item = this.presentItem(stash.slug, result.row);
                items.push(item);
                this.events.publish(stash.slug, 'item-added', this.withOrigin(item, req));
            }
            if (items.length) this.audit('items.restored', { req, stash, detail: { count: items.length } });
            return res.json({ items, missing, error: problem ? problem.error : null });
        }

        if (action === 'tag' || action === 'untag') {
            // One tag added to, or removed from, every named clip. A clip already at the tag limit is reported in `full`.
            const tag = parseTag(req.body.tag);
            if (tag.error) return res.status(400).json({ error: tag.error, field: 'tag' });
            const items = [];
            const missing = [];
            const full = [];
            unique.forEach(id => {
                const live = this.model.getLiveItem(stash.id, id, now);
                const changed = live ? this.model.changeTag(stash.id, id, tag.value, action === 'tag', MAX_TAGS) : null;
                if (!changed) { missing.push(id); return; }
                if (changed.full) { full.push(id); return; }
                const item = this.presentItem(stash.slug, changed);
                items.push(item);
                this.events.publish(stash.slug, 'item-updated', item);
            });
            return res.json({ items, missing, full });
        }

        if (action === 'secret') {
            // Notes become secret (masked in the page). Files cannot be, so they are reported in `skipped`, not changed.
            const items = [];
            const missing = [];
            const skipped = [];
            unique.forEach(id => {
                const row = this.model.getLiveItem(stash.id, id, now);
                if (!row) { missing.push(id); return; }
                if (row.kind !== 'note') { skipped.push(id); return; }
                const updated = this.model.setSecret(stash.id, id);
                if (!updated) { missing.push(id); return; }
                const item = this.presentItem(stash.slug, updated);
                items.push(item);
                this.events.publish(stash.slug, 'item-updated', item);
            });
            if (items.length) this.audit('items.secret', { req, stash, detail: { count: items.length } });
            return res.json({ items, missing, skipped });
        }

        const pinned = action === 'pin';
        const items = [];
        const missing = [];
        unique.forEach(id => {
            const row = this.model.getLiveItem(stash.id, id, now);
            const updated = row ? this.model.setPinned(stash.id, id, pinned) : null;
            if (!updated) { missing.push(id); return; }
            const item = this.presentItem(stash.slug, updated);
            items.push(item);
            this.events.publish(stash.slug, 'item-updated', item);
        });
        res.json({ items, missing });
    };

    // Who may manage a stash (change when it expires, rename it, organize it, delete it, change what it holds): someone with full
    // access, except that a stash with an owner is the owner's (a person who only knows its password cannot, and neither can an
    // admin: they may extend a guest's stash)
    canManage(req, stash) {
        return req.role === 'full' && (!stash.owner_id || this.isOwner(req, stash));
    }

    // The lengths the stash can be extended to, as the page offers them: only those that end later than it ends now ("Never"
    // when the server allows it), and the one that is the stash's own length marked as the way to restart its timer
    // Route guard: only someone who may manage this stash gets through (run after loadStash and the full-access check)
    manageOnly = (req, res, next) => {
        if (!this.canManage(req, req.stash)) return res.status(403).json({ error: 'Only the owner of this stash can do that.' });
        next();
    };

    // The lengths a stash may be given: a guest's stash (no owner) only up to the guest maximum
    lengthsFor(stash) {
        return stash.owner_id ? this.config.ttlOptions : guestTtlOptions(this.config);
    }

    extendChoices(stash, now = this.now()) {
        if (!stash.ttl_ms) return [];
        const current = stash.expires_at ? new Date(stash.expires_at).getTime() : Infinity;
        return this.lengthsFor(stash)
            .filter(option => option.ms === null || now.getTime() + option.ms > current)
            .map(option => ({ key: option.key, label: option.label, ms: option.ms, restart: option.ms === stash.ttl_ms, never: option.ms === null }));
    }

    // Extends the stash. Without a body it restarts the timer for the stash's own length (as before); { ttl: "7d" } picks a
    // length from the list (the same keys as when a stash is made), which must end later than it ends now.
    extend = (req, res) => {
        const stash = req.stash;
        if (!this.canManage(req, stash)) return res.status(403).json({ error: 'Only the owner of this stash can change when it expires.' });
        const now = this.now();
        const key = req.body && req.body.ttl;
        let updated;
        if (key === undefined || key === null || key === '') {
            // A guest's stash made before the guest maximum (or before it was lowered) restarts at the maximum
            const max = this.guestMaxOption();
            updated = !stash.owner_id && stash.ttl_ms && stash.ttl_ms > max.ms ? this.model.setExpiry(stash.id, max.ms, now) : this.model.extend(stash.id, now);
            if (!updated) return res.status(400).json({ error: 'This stash never expires, so there is nothing to extend.' });
        } else {
            const option = this.lengthsFor(stash).find(item => item.key === key);
            if (!option) {
                const longer = !stash.owner_id && this.config.ttlOptions.some(item => item.key === key);
                return res.status(400).json({ error: longer ? `A guest stash can last at most ${this.guestMaxOption().label} from now.` : 'Pick one of the listed lengths.', field: 'ttl' });
            }
            if (!stash.ttl_ms) return res.status(400).json({ error: 'This stash never expires, so there is nothing to extend.' });
            const until = option.ms === null ? Infinity : now.getTime() + option.ms;
            const current = stash.expires_at ? new Date(stash.expires_at).getTime() : Infinity;
            if (until <= current) return res.status(409).json({ error: 'That ends sooner than the stash does now. Pick a longer time.', field: 'ttl' });
            updated = this.model.setExpiry(stash.id, option.ms, now);
        }
        this.events.publish(updated.slug, 'stash-extended', { expiresAt: updated.expires_at });
        this.audit('stash.extended', { req, stash: updated, detail: { by: this.isOwner(req, updated) ? 'owner' : 'visitor', ttl: key || 'restart' } });
        res.json({ expiresAt: updated.expires_at, canExtend: Boolean(updated.ttl_ms), extendChoices: this.extendChoices(updated, now) });
    };

    remove = (req, res) => {
        const stash = req.stash;
        this.model.deleteStash(stash.id, this.now());
        this.audit('stash.deleted', { req, stash, detail: { reason: 'visitor' } });
        this.events.closeAll(stash.slug, 'stash-gone', { reason: 'deleted' });
        res.json({ ok: true });
    };

    stream = (req, res) => {
        const slug = req.stash.slug;
        // Checked on every heartbeat: an expired sign-in, a revoked link or a deleted stash ends the stream instead of
        // letting it keep receiving notes. 'view' and 'full' are the roles that may read.
        const verify = () => {
            const stash = this.model.findBySlug(slug);
            if (!stash) return 'stash-gone';
            if (stash.expires_at && stash.expires_at <= this.now().toISOString()) return 'stash-gone';
            // The signed-in user is looked up again, so a user who was disabled or signed out stops receiving
            const user = this.userAuth ? this.userAuth.resolve(req) : null;
            return ['full', 'view'].includes(this.roleOf(req, stash, user)) ? null : 'access-changed';
        };
        this.events.subscribe(slug, req, res, {
            verify,
            ip: req.ip,
            maxPerStash: this.config.maxStreamsPerStash,
            maxPerIp: this.config.maxStreamsPerIp,
        });
    };

    // Called on a timer: removes stashes whose time is up and tells anyone still looking at them
    cleanup = () => {
        const removed = this.model.purgeExpired(this.now());
        for (const slug of removed) {
            this.audit('stash.deleted', { stash: slug, actor: 'system', detail: { reason: 'expired' } });
            this.events.closeAll(slug, 'stash-gone', { reason: 'expired' });
        }
        for (const item of this.model.purgeExpiredItems(this.now())) this.events.publish(item.slug, 'item-deleted', { id: item.id });
        // Clip links whose time is up (they stop working on their own at their time; this only tidies the table)
        this.model.purgeExpiredShares(this.now());
        // Deleted items whose undo time is up are removed for good (with undo turned off, everything waiting goes)
        this.model.purgeTrash(new Date(this.now().getTime() - this.config.undoSeconds * 1000));
        // Resumable uploads that got no new piece for UPLOAD_IDLE_HOURS are given up (one with a piece arriving is left)
        const idle = this.model.idleUploads(new Date(this.now().getTime() - this.config.uploadIdleHours * HOUR));
        this.model.dropUploads(idle.filter(id => !this.files.uploadLocks.has(id)));
        // Names reserved long enough are free again
        if (this.config.reserveOldNamesDays) this.model.purgeRetired(new Date(this.now().getTime() - this.config.reserveOldNamesDays * DAY));
        // Forget wrong-password counts whose window has passed
        this.lockout.sweep();
        return removed;
    };
}

module.exports = StashController;
