const { loadConfig } = require('../../src/config');
const { connect } = require('../../src/database/sqlite');
const { StashModel } = require('../../src/models/stashModel');
const { StashEvents } = require('../../src/utils/events');
const { FileStore } = require('../../src/utils/fileStore');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../src/server');

// Each app gets its own folder for uploaded files, removed when the test run ends
const fileDirs = [];
process.on('exit', () => {
    for (const dir of fileDirs) fs.rmSync(dir, { recursive: true, force: true });
});
function newFileStore() {
    return new FileStore(tempDir('stashly-files-'));
}

// A new empty folder, removed when the test run ends
function tempDir(prefix = 'stashly-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    fileDirs.push(dir);
    return dir;
}

// The path of a database file as an early release made it (before the versioned migrations): only the stashes and
// items tables, and items without a title unless `itemTitle` is set. `setup(db)` may add rows before it is closed.
function oldDatabase({ itemTitle = false, setup } = {}) {
    const { DatabaseSync } = require('node:sqlite');
    const file = path.join(tempDir(), 'old.sqlite');
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE stashes (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, password_hash TEXT, password_salt TEXT, ttl_ms INTEGER, created_at TEXT NOT NULL, expires_at TEXT)');
    old.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, stash_id INTEGER NOT NULL REFERENCES stashes(id) ON DELETE CASCADE, kind TEXT NOT NULL, text TEXT, file_name TEXT, file_type TEXT, file_size INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL${itemTitle ? ', title TEXT' : ''})`);
    if (setup) setup(old);
    old.close();
    return file;
}

// An app on an in-memory database with a clock the test can move
// Pass `db` to start another app on the same database (to check that saved settings survive a restart)
// Pass `logOut` / `auditOut` (functions that take one line) to collect the access log and audit log lines
// Pass `secret` to use another server secret (saved settings that are encrypted need the same one to be read again)
function makeApp(overrides = {}, { db = connect(':memory:'), fileStore = newFileStore(), logOut, auditOut, secret = 'test-secret' } = {}) {
    // The name-length and per-stash lockout rules are off by default here so the older tests can use short names and
    // many wrong passwords; the tests for those rules switch them on.
    // "Never" is off here as it was before it became the default (ALLOW_NO_EXPIRY=false), and guest stashes are not held
    // to the guest limits (any expiry, any file types, no count), so the older tests can use guest stashes freely; the
    // tests for those rules (guest-limits.test.js) switch them on.
    const config = loadConfig({ ALLOW_NO_EXPIRY: 'false' }, {
        rateCreate: 1000, ratePost: 1000, rateUpload: 1000, rateUnlock: 1000, rateUserLogin: 1000,
        minOpenNameLength: 0, stashUnlockFailures: 0,
        guestMaxTtl: 'never', guestSafeFilesOnly: false, maxGuestStashes: 0,
        // Short passwords and reusing a deleted stash's name keep the older tests simple; the tests for those rules
        // switch them on
        minPasswordLength: 4, reserveOldNamesDays: 0,
        ...overrides,
    });
    const model = new StashModel(db, fileStore);
    const events = new StashEvents({ heartbeatMs: 1e9 });
    const clock = { time: new Date('2026-01-15T12:00:00Z') };
    const { app, activity, controller, settings, metrics, audit, users, userController, mailer } = createApp({
        config, model, events, secret, now: () => new Date(clock.time), logOut, auditOut,
    });
    return { app, activity, db, model, events, controller, settings, clock, config, fileStore, metrics, audit, users, userController, mailer };
}

// Creates a stash (body adds password, ttl...) and returns its API address
async function createStash(ctx, slug, body = {}) {
    const request = require('supertest');
    await request(ctx.app).post('/api/stashes').send({ slug, ...body }).expect(201);
    return `/api/stashes/${slug}`;
}

// An app with the admin area on (ADMIN_PASSWORD = password) and an agent signed in as the admin: { ...ctx, admin }
async function signedInAdmin(password, overrides = {}, options) {
    const request = require('supertest');
    const ctx = makeApp({ adminPassword: password, ...overrides }, options);
    const admin = request.agent(ctx.app);
    await admin.post('/api/admin/login').send({ password }).expect(200);
    return { ...ctx, admin };
}

const PNG =Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(32, 65)]);

module.exports = { makeApp, newFileStore, tempDir, oldDatabase, createStash, signedInAdmin, PNG, PDF };
