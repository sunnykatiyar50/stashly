const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const request = require('supertest');
const { BlockCipher, CipherError, plainSizeOf, BLOCK_SIZE, HEADER_LENGTH, TAG_LENGTH } = require('../src/utils/blockCipher');
const { generateBackupKeys, checkPublicKey, sealForAdmin, openBackup, PUBLIC_PREFIX, SECRET_PREFIX } = require('../src/utils/backupCrypto');
const { signedInAdmin, PNG } = require('./helpers/app');
const { unzip, binary } = require('./helpers/unzip');

const dirs = [];
process.on('exit', () => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stashly-bk-')); dirs.push(dir); return dir; };

async function collect(stream) {
    const parts = [];
    for await (const part of stream) parts.push(part);
    return Buffer.concat(parts);
}

// Runs bytes through a stream (a cipher) and returns what came out
function through(transform, bytes) {
    return new Promise((resolve, reject) => {
        const parts = [];
        transform.on('data', part => parts.push(part));
        transform.on('end', () => resolve(Buffer.concat(parts)));
        transform.on('error', reject);
        // in uneven pieces, like a real stream
        for (let at = 0; at < bytes.length; at += 40000) transform.write(bytes.subarray(at, at + 40000));
        transform.end();
    });
}

const SIZES = [0, 1, BLOCK_SIZE - 1, BLOCK_SIZE, BLOCK_SIZE + 1, 2 * BLOCK_SIZE, 3 * BLOCK_SIZE + 7];

// ---- the block cipher ----

test('data round trips at the block boundaries, and is not readable once sealed', async () => {
    const cipher = new BlockCipher(crypto.randomBytes(32));
    for (const size of SIZES) {
        const bytes = crypto.randomBytes(size);
        const file = path.join(tempDir(), 'f');
        fs.writeFileSync(file, await through(cipher.sealStream(), bytes));
        assert.equal(plainSizeOf(fs.statSync(file).size), size, `size ${size}`);
        assert.ok((await collect(cipher.openStream(file))).equals(bytes), `size ${size}`);
        if (size > 100) assert.equal(fs.readFileSync(file).indexOf(bytes.subarray(0, 64)), -1);
    }
});

test('a byte range spanning blocks comes back exactly', async () => {
    const cipher = new BlockCipher(crypto.randomBytes(32));
    const bytes = crypto.randomBytes(3 * BLOCK_SIZE + 123);
    const file = path.join(tempDir(), 'f');
    fs.writeFileSync(file, await through(cipher.sealStream(), bytes));
    for (const [start, end] of [[0, 0], [5, BLOCK_SIZE - 1], [BLOCK_SIZE - 3, BLOCK_SIZE + 3], [100, 3 * BLOCK_SIZE + 50], [bytes.length - 1, bytes.length - 1]]) {
        assert.ok((await collect(cipher.openStream(file, { range: { start, end } }))).equals(bytes.subarray(start, end + 1)), `${start}-${end}`);
    }
});

test('a changed, cut, wrong-key or foreign file fails to open', async () => {
    const cipher = new BlockCipher(crypto.randomBytes(32));
    const bytes = crypto.randomBytes(2 * BLOCK_SIZE + 10);
    const sealed = await through(cipher.sealStream(), bytes);
    const at = name => { const file = path.join(tempDir(), name); return file; };

    const flipped = Buffer.from(sealed);
    flipped[HEADER_LENGTH + 100] ^= 1;
    const a = at('flipped');
    fs.writeFileSync(a, flipped);
    await assert.rejects(collect(cipher.openStream(a)), CipherError);

    // cut at a block boundary: it looks whole, but its last block was not marked as the last
    const b = at('cut');
    fs.writeFileSync(b, sealed.subarray(0, HEADER_LENGTH + 2 * (BLOCK_SIZE + TAG_LENGTH)));
    await assert.rejects(collect(cipher.openStream(b)), CipherError);

    const c = at('good');
    fs.writeFileSync(c, sealed);
    await assert.rejects(collect(new BlockCipher(crypto.randomBytes(32)).openStream(c)), CipherError);

    const d = at('junk');
    fs.writeFileSync(d, Buffer.alloc(200));
    await assert.rejects(collect(cipher.openStream(d)), CipherError);
    assert.throws(() => new BlockCipher(Buffer.alloc(5)), CipherError);
});

// ---- the backup keys ----

test('generated keys have recognisable names, and differ every time', () => {
    const one = generateBackupKeys();
    assert.ok(one.publicKey.startsWith(PUBLIC_PREFIX));
    assert.ok(one.secretKey.startsWith(SECRET_PREFIX));
    assert.notEqual(one.publicKey, generateBackupKeys().publicKey);
    assert.equal(checkPublicKey(one.publicKey), null);
});

test('only a public key is accepted for the server; the secret key and rubbish are refused with a clear reason', () => {
    const { publicKey, secretKey } = generateBackupKeys();
    assert.match(checkPublicKey(secretKey), /SECRET backup key.*off the server/);
    assert.match(checkPublicKey('hello'), /not a public backup key/);
    assert.match(checkPublicKey(publicKey.slice(0, -6)), /damaged or cut short/);
    assert.match(checkPublicKey(`${PUBLIC_PREFIX}${'A'.repeat(43)}x`), /damaged/);
    assert.equal(checkPublicKey(`  ${publicKey}\n`), null);
    assert.match(checkPublicKey(''), /not a public backup key/);
});

test('a backup sealed for the public key opens with the secret key, and only with that one', async () => {
    const { publicKey, secretKey } = generateBackupKeys();
    const bytes = crypto.randomBytes(3 * BLOCK_SIZE + 99);
    const file = path.join(tempDir(), 'b.enc');
    fs.writeFileSync(file, await through(sealForAdmin(publicKey), bytes));
    assert.ok(!fs.readFileSync(file).includes(bytes.subarray(0, 64)));
    assert.ok((await collect(openBackup(secretKey, file))).equals(bytes));

    await assert.rejects(collect(openBackup(generateBackupKeys().secretKey, file)), CipherError);
    // the public key cannot open it
    assert.throws(() => openBackup(publicKey, file), err => err.code === 'BAD_KEY' && /Decrypting needs the secret/.test(err.message));
});

test('two backups of the same data differ, and an unrelated file is refused', async () => {
    const { publicKey, secretKey } = generateBackupKeys();
    const bytes = Buffer.from('same content');
    const a = await through(sealForAdmin(publicKey), bytes);
    const b = await through(sealForAdmin(publicKey), bytes);
    assert.notDeepEqual(a, b);
    const junk = path.join(tempDir(), 'junk');
    fs.writeFileSync(junk, Buffer.alloc(100, 7));
    assert.throws(() => openBackup(secretKey, junk), err => err.code === 'DAMAGED' && /not an encrypted Stashly backup/.test(err.message));
});

// ---- the admin backup ----

const PASSWORD = 'admin-pass-123';
const backupOf = agent => agent.get('/api/admin/backup').buffer(true).parse(binary);

async function seeded(ctx) {
    await request(ctx.app).post('/api/stashes').send({ slug: 'precious-stash' }).expect(201);
    await request(ctx.app).post('/api/stashes/precious-stash/notes').send({ title: 'Hello', text: 'private backed up text' }).expect(201);
    await request(ctx.app).post('/api/stashes/precious-stash/files').set('X-File-Name', 'shot.png').send(PNG).expect(201);
}

test('without a backup key the backup is the plain zip, as before', async () => {
    const ctx = await signedInAdmin(PASSWORD);
    await seeded(ctx);
    const res = await backupOf(ctx.admin).expect(200);
    assert.equal(res.headers['content-type'], 'application/zip');
    assert.match(res.headers['content-disposition'], /\.zip"$/);
    assert.ok(unzip(res.body).has('stashly.sqlite'));
});

test('with a backup key the download is encrypted, holds no readable data, and opens with the secret key', async () => {
    const { publicKey, secretKey } = generateBackupKeys();
    const ctx = await signedInAdmin(PASSWORD);
    await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: publicKey } }).expect(200);
    await seeded(ctx);

    const res = await backupOf(ctx.admin).expect(200);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.match(res.headers['content-disposition'], /stashly-backup-2026-01-15\.zip\.enc"$/);
    assert.match(res.headers['cache-control'], /no-store/);
    for (const secret of ['private backed up text', 'precious-stash', 'SQLite format', 'PK\u0003\u0004']) {
        assert.equal(res.body.indexOf(Buffer.from(secret)), -1, secret);
    }

    const file = path.join(tempDir(), 'backup.zip.enc');
    fs.writeFileSync(file, res.body);
    const zip = unzip(await collect(openBackup(secretKey, file)));
    assert.ok(zip.has('stashly.sqlite'));
    assert.equal([...zip.keys()].filter(name => name.startsWith('files/')).length, 1);

    // the snapshot inside is the real database
    const copy = path.join(tempDir(), 'stashly.sqlite');
    fs.writeFileSync(copy, zip.get('stashly.sqlite'));
    const db = new DatabaseSync(copy, { readOnly: true });
    assert.equal(db.prepare("SELECT text FROM items WHERE kind = 'note'").get().text, 'private backed up text');
    db.close();

    // nothing is left in the temp folder either
    assert.deepEqual(fs.existsSync(ctx.fileStore.tmpDir) ? fs.readdirSync(ctx.fileStore.tmpDir) : [], []);
});

test('an empty server still gives an encrypted backup', async () => {
    const { publicKey, secretKey } = generateBackupKeys();
    const ctx = await signedInAdmin(PASSWORD);
    await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: publicKey } }).expect(200);
    const file = path.join(tempDir(), 'e.enc');
    fs.writeFileSync(file, (await backupOf(ctx.admin).expect(200)).body);
    assert.deepEqual([...unzip(await collect(openBackup(secretKey, file))).keys()], ['stashly.sqlite']);
});

test('removing the key goes back to plain zips; the setting only accepts a public key', async () => {
    const { publicKey, secretKey } = generateBackupKeys();
    const ctx = await signedInAdmin(PASSWORD);

    const refused = await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: secretKey } }).expect(400);
    assert.match(refused.body.errors.backupPublicKey, /SECRET backup key/);
    await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: 'nonsense' } }).expect(400);
    // nothing was applied
    assert.equal((await backupOf(ctx.admin).expect(200)).headers['content-type'], 'application/zip');

    await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: publicKey } }).expect(200);
    assert.equal((await backupOf(ctx.admin).expect(200)).headers['content-type'], 'application/octet-stream');
    await ctx.admin.put('/api/admin/settings').send({ values: { backupPublicKey: '' } }).expect(200);
    assert.equal((await backupOf(ctx.admin).expect(200)).headers['content-type'], 'application/zip');
});

test('the setting is on the settings page as a Security setting', async () => {
    const ctx = await signedInAdmin(PASSWORD);
    const res = await ctx.admin.get('/api/admin/settings').expect(200);
    const field = res.body.fields.find(f => f.key === 'backupPublicKey');
    assert.ok(field);
    assert.equal(field.group, 'Security');
    assert.equal(field.value, '');
});

// ---- the command line tool ----

test('npm run backup-tool: generate-keys, then decrypt a backup; a wrong key or an existing output is refused', async () => {
    const tool = (args, input) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'scripts', 'backup-tool.js'), ...args], { encoding: 'utf8', input });

    const made = tool(['generate-keys']);
    assert.equal(made.status, 0);
    const publicKey = made.stdout.match(/stashly-backup-public-1:\S+/)[0];
    const secretKey = made.stdout.match(/stashly-backup-secret-1:\S+/)[0];
    assert.equal(checkPublicKey(publicKey), null);

    const dir = tempDir();
    const bytes = crypto.randomBytes(200000);
    const enc = path.join(dir, 'backup.zip.enc');
    fs.writeFileSync(enc, await through(sealForAdmin(publicKey), bytes));
    const keyFile = path.join(dir, 'secret.txt');
    fs.writeFileSync(keyFile, `${secretKey}\n`);

    const out = path.join(dir, 'backup.zip');
    const ok = tool(['decrypt', enc, '--key-file', keyFile]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(fs.readFileSync(out).equals(bytes));
    assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.partial')), []);

    // it will not overwrite
    const again = tool(['decrypt', enc, '--key-file', keyFile]);
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /already exists/);

    // a wrong key fails and leaves nothing behind
    const other = path.join(dir, 'other.txt');
    fs.writeFileSync(other, generateBackupKeys().secretKey);
    const wrong = tool(['decrypt', enc, '--key-file', other, '--out', path.join(dir, 'wrong.zip')]);
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /damaged, was changed, or was made with another key/);
    assert.ok(!fs.existsSync(path.join(dir, 'wrong.zip')));
    assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.partial')), []);

    // the public key cannot decrypt, a file that is not a backup is refused, and no arguments gives the usage
    fs.writeFileSync(other, publicKey);
    assert.match(tool(['decrypt', enc, '--key-file', other, '--out', path.join(dir, 'x.zip')]).stderr, /needs the secret one/);
    assert.notEqual(tool(['nonsense']).status, 0);
    assert.match(tool(['decrypt']).stderr, /Say which encrypted backup/);
});
