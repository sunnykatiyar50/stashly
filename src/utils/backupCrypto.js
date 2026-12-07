const crypto = require('crypto');
const fs = require('fs');
const { BlockCipher, CipherError } = require('./blockCipher');

// Encrypted backups. The server holds only a PUBLIC key; the matching secret key stays with the admin, off the server.
// So a backup that leaves the server cannot be opened by anyone who gets hold of it, and not by the server either.
//
// How: for each backup the server makes a one-off X25519 key pair, combines its secret half with the admin's public key
// into a shared secret, and derives the backup's encryption key from that (HKDF). It then throws its secret half away
// and writes the public half at the front of the file. Only the holder of the admin's secret key can make the same
// shared secret again. File layout: `STB1`, the one-off public key (32 bytes), then the blocks of blockCipher.js.
//
// Keys are written as `stashly-backup-public-1:<base64url>` and `stashly-backup-secret-1:<base64url>`. The words in them
// are there so the secret key is never pasted where the public one belongs.
const MAGIC = Buffer.from('STB1');
const HEAD = MAGIC.length + 32;
const PUBLIC_PREFIX = 'stashly-backup-public-1:';
const SECRET_PREFIX = 'stashly-backup-secret-1:';
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');

const keyError = message => new CipherError('BAD_KEY', message);

function parse(text, prefix, what) {
    const value = String(text || '').trim();
    if (value.startsWith(prefix === PUBLIC_PREFIX ? SECRET_PREFIX : PUBLIC_PREFIX)) {
        throw keyError(prefix === PUBLIC_PREFIX
            ? 'That is the SECRET backup key. Keep it off the server, and paste the public key here.'
            : 'That is the public backup key. Decrypting needs the secret one.');
    }
    if (!value.startsWith(prefix)) throw keyError(`That is not a ${what}. It should start with ${prefix}`);
    const raw = Buffer.from(value.slice(prefix.length), 'base64url');
    if (raw.length !== 32 || value.slice(prefix.length) !== raw.toString('base64url')) throw keyError(`That ${what} is damaged or cut short.`);
    return raw;
}

const publicKeyObject = raw => crypto.createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
const secretKeyObject = raw => crypto.createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: 'der', type: 'pkcs8' });
const rawPublic = key => key.export({ format: 'der', type: 'spki' }).subarray(SPKI.length);

// A new key pair as two strings: the public one goes into Server Settings, the secret one stays with the admin
function generateBackupKeys() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    return {
        publicKey: PUBLIC_PREFIX + rawPublic(publicKey).toString('base64url'),
        secretKey: SECRET_PREFIX + privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8.length).toString('base64url'),
    };
}

// Returns an error message when this is not a usable public backup key, else null
function checkPublicKey(text) {
    try {
        publicKeyObject(parse(text, PUBLIC_PREFIX, 'public backup key'));
        return null;
    } catch (err) {
        return err instanceof CipherError ? err.message : 'That is not a usable public backup key.';
    }
}

function derive(secret, otherPublic, ephemeralPublic, recipientPublic) {
    const shared = crypto.diffieHellman({ privateKey: secret, publicKey: otherPublic });
    return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([ephemeralPublic, recipientPublic]), 'stashly backup v1', 32));
}

// A stream to write a backup into: what comes out is the encrypted backup, for the holder of the secret key only
function sealForAdmin(publicKeyText) {
    const recipientRaw = parse(publicKeyText, PUBLIC_PREFIX, 'public backup key');
    const recipient = publicKeyObject(recipientRaw);
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const ephemeralRaw = rawPublic(ephemeral.publicKey);
    const stream = new BlockCipher(derive(ephemeral.privateKey, recipient, ephemeralRaw, recipientRaw)).sealStream();
    stream.push(Buffer.concat([MAGIC, ephemeralRaw]));
    return stream;
}

// Reads an encrypted backup file with the secret key. Fails with a CipherError for a wrong key or a damaged file.
function openBackup(secretKeyText, filePath) {
    const secret = secretKeyObject(parse(secretKeyText, SECRET_PREFIX, 'secret backup key'));
    const head = Buffer.alloc(HEAD);
    const fd = fs.openSync(filePath, 'r');
    try {
        if (fs.readSync(fd, head, 0, HEAD, 0) !== HEAD || !head.subarray(0, MAGIC.length).equals(MAGIC)) {
            throw new CipherError('DAMAGED', 'This is not an encrypted Stashly backup.');
        }
    } finally {
        fs.closeSync(fd);
    }
    const ephemeralRaw = head.subarray(MAGIC.length);
    const recipientRaw = rawPublic(crypto.createPublicKey(secret));
    const key = derive(secret, publicKeyObject(ephemeralRaw), ephemeralRaw, recipientRaw);
    return new BlockCipher(key).openStream(filePath, { base: HEAD });
}

module.exports = { generateBackupKeys, checkPublicKey, sealForAdmin, openBackup, PUBLIC_PREFIX, SECRET_PREFIX };
