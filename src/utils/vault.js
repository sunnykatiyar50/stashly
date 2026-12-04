// Vault stashes (the server's side of them). A Vault stash is encrypted in the browser: the server never sees its
// passphrase, its key or any note text. All it holds is
//   - the "vault" blob: how the passphrase is stretched (public: salt and iteration count), and the stash key wrapped twice,
//     once by the passphrase and once by the recovery code. Only someone with one of those can open the wrapped keys.
//   - the "password" of the stash, which is not the passphrase but a key derived from it with a different label (the page
//     makes it). The server hashes it like any password, so the existing unlock, cookie and lockout rules apply.
//   - titles and texts that are ciphertext. They are opaque strings here.
// See src/views/vault.js for the other half.
const URLSAFE = /^[A-Za-z0-9_-]+$/;
const SALT_LENGTH = 22; // 16 bytes in base64url
// The key made from the passphrase that stands in for the stash password: 32 bytes in base64url
const AUTH_LENGTH = 43;
const MIN_ITERATIONS = 100000;
const MAX_ITERATIONS = 5000000;

const isUrlsafe = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max && URLSAFE.test(value);

// Checks the blob a page sends when it creates a Vault stash. Returns { error } or { value } (the object to store).
function parseVault(input) {
    const bad = message => ({ error: message });
    if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('The vault details are missing.');
    if (input.v !== 1) return bad('This vault format is not supported.');
    const kdf = input.kdf;
    if (!kdf || kdf.alg !== 'PBKDF2-SHA256' || !Number.isInteger(kdf.iter) || kdf.iter < MIN_ITERATIONS || kdf.iter > MAX_ITERATIONS || !isUrlsafe(kdf.salt, SALT_LENGTH, SALT_LENGTH)) {
        return bad('The vault key settings are not valid.');
    }
    if (!isUrlsafe(input.wrapped, 40, 200)) return bad('The vault key is not valid.');
    const recovery = input.recovery;
    if (!recovery || !isUrlsafe(recovery.wrapped, 40, 200) || !isUrlsafe(recovery.salt, SALT_LENGTH, SALT_LENGTH) || !isUrlsafe(recovery.authKey, AUTH_LENGTH, AUTH_LENGTH)) return bad('The vault recovery key is not valid.');
    return {
        // What the recovery code proves with: the server keeps only a hash of it, as it does a password
        recoveryAuthKey: recovery.authKey,
        value: {
            v: 1,
            kdf: { alg: 'PBKDF2-SHA256', iter: kdf.iter, salt: kdf.salt },
            wrapped: input.wrapped,
            recovery: { salt: recovery.salt, wrapped: recovery.wrapped },
        },
    };
}

// A new passphrase's part of a vault (after a recovery): { error } or { kdf, wrapped }
function parseRewrap(input) {
    const parsed = parseVault({ ...input, v: 1, recovery: { salt: 'A'.repeat(SALT_LENGTH), wrapped: 'A'.repeat(40), authKey: 'A'.repeat(AUTH_LENGTH) } });
    if (parsed.error) return { error: parsed.error };
    return { kdf: parsed.value.kdf, wrapped: parsed.value.wrapped };
}

// The stash's vault blob as stored (it includes the hash of the recovery key), or null for a normal stash
function vaultOf(stash) {
    if (!stash || !stash.vault) return null;
    try {
        const parsed = JSON.parse(stash.vault);
        return parsed && parsed.v === 1 ? parsed : null;
    } catch {
        return null;
    }
}

// What a signed-in visitor gets: the stored blob without the hash of the recovery key
function vaultView(stash) {
    const vault = vaultOf(stash);
    if (!vault) return null;
    return { ...vault, recovery: { salt: vault.recovery.salt, wrapped: vault.recovery.wrapped } };
}

// What anyone may see before unlocking: how to stretch the passphrase, and the salt for the recovery code. Nothing that opens anything.
function vaultPublic(stash) {
    const vault = vaultOf(stash);
    return vault ? { kdf: vault.kdf, recovery: { salt: vault.recovery.salt } } : null;
}

const isAuthKey = value => isUrlsafe(value, AUTH_LENGTH, AUTH_LENGTH);

// ---- sealed texts and encrypted files ----
// A sealed text is what the page makes of a title, a note, a file's name or a tag list: `v1.<base64url>`. The server cannot open it; it only
// checks the shape, so a page that forgot to encrypt cannot store plain text in a Vault by mistake.
const SEALED = /^v1\.[A-Za-z0-9_-]{38,}$/;
const isSealed = (value, max) => typeof value === 'string' && value.length <= max && SEALED.test(value);

// A title in a Vault: nothing, or one sealed text (longer than a plain title can be: sealing adds about a third)
function parseSealedTitle(raw) {
    if (raw === undefined || raw === null || raw === '') return { value: null };
    if (!isSealed(raw, 700)) return { error: 'The title of a Vault note or file is sent sealed.' };
    return { value: raw };
}

// A file in a Vault starts with this (see src/views/vault.js): the server checks it is there, never what it hides
const FILE_MAGIC = Buffer.from('STF1');
const hasFileMagic = bytes => Buffer.isBuffer(bytes) && bytes.length >= FILE_MAGIC.length && bytes.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC);

module.exports = { parseVault, parseRewrap, vaultOf, vaultView, vaultPublic, isAuthKey, isSealed, parseSealedTitle, hasFileMagic };
