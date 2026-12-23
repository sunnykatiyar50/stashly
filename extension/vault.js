// Vault stashes: the encryption half that runs in the browser (the server's half is src/utils/vault.js).
//
// The server never sees a Vault stash's passphrase, its key or any note text. Everything here uses WebCrypto and nothing else.
//
//   passphrase --PBKDF2-SHA256 (600000 rounds, random public salt)--> master
//   master --HKDF "auth"--> a key the page sends as the stash's password (the server hashes it like any password)
//   master --HKDF "kek"---> wraps the stash key (AES-GCM). The recovery code wraps the same stash key a second way.
//   stash key (random AES-256-GCM) seals every note title and text as `v1.<base64url(iv | ciphertext | tag)>`
//
// This file loads in the page (window.StashlyVault) and in Node (the tests).
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(globalThis);
    else root.StashlyVault = factory(root);
})(typeof window !== 'undefined' ? window : globalThis, function (g) {
    'use strict';

    var subtle = g.crypto.subtle;
    var ITERATIONS = 600000;
    var MIN_PASSPHRASE = 12;
    var ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    var SEALED = /^v1\.[A-Za-z0-9_-]{38,}$/;
    var enc = new TextEncoder();
    var dec = new TextDecoder();

    function VaultError(code, message) {
        var err = new Error(message);
        err.name = 'VaultError';
        err.code = code;
        return err;
    }

    // ---- bytes ----

    function b64(bytes) {
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return g.btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function unb64(text) {
        var s = g.atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
        var out = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
    }

    function random(n) { return g.crypto.getRandomValues(new Uint8Array(n)); }

    function join(a, b) {
        var out = new Uint8Array(a.length + b.length);
        out.set(a, 0);
        out.set(b, a.length);
        return out;
    }

    // ---- keys ----

    // The same passphrase must give the same key on every device: composed and compatibility-equivalent forms count as one
    function passphraseBytes(passphrase) { return enc.encode(String(passphrase).normalize('NFKC')); }

    function hkdfKey(material, salt, info, usages) {
        return subtle.importKey('raw', material, 'HKDF', false, ['deriveBits', 'deriveKey']).then(function (base) {
            return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: salt, info: enc.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, usages);
        });
    }

    // passphrase + the stash's public settings -> { authKey: what the page sends as the password, kek: wraps the stash key }
    function stretch(passphrase, salt, iterations) {
        return subtle.importKey('raw', passphraseBytes(passphrase), 'PBKDF2', false, ['deriveBits']).then(function (base) {
            return subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: iterations }, base, 256);
        }).then(function (bits) {
            var master = new Uint8Array(bits);
            return subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']).then(function (base) {
                return subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('stashly vault auth v1') }, base, 256);
            }).then(function (auth) {
                return hkdfKey(master, new Uint8Array(0), 'stashly vault kek v1', ['wrapKey', 'unwrapKey']).then(function (kek) {
                    return { authKey: b64(new Uint8Array(auth)), kek: kek };
                });
            });
        });
    }

    function normaliseCode(code) { return String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, ''); }

    function recoveryKek(code, salt) {
        return hkdfKey(enc.encode(normaliseCode(code)), salt, 'stashly vault recovery v1', ['wrapKey', 'unwrapKey']);
    }

    // What the recovery code proves itself with (the server keeps a hash of it, like a password). Made apart from the key that
    // wraps the stash key, so knowing it opens nothing.
    function recoveryAuthKey(code, salt) {
        return subtle.importKey('raw', enc.encode(normaliseCode(code)), 'HKDF', false, ['deriveBits']).then(function (base) {
            return subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt, info: enc.encode('stashly vault recovery auth v1') }, base, 256);
        }).then(function (bits) { return b64(new Uint8Array(bits)); });
    }

    // 160 random bits as 32 letters and digits in groups of four: AAAA-BBBB-...
    function newRecoveryCode() {
        var bytes = random(20);
        var bits = 0, value = 0, out = '';
        for (var i = 0; i < bytes.length; i++) {
            value = (value << 8) | bytes[i];
            bits += 8;
            while (bits >= 5) {
                out += ALPHABET[(value >>> (bits - 5)) & 31];
                bits -= 5;
            }
            value &= (1 << bits) - 1;
        }
        return out.match(/.{4}/g).join('-');
    }

    var WRAP_AAD = enc.encode('stashly vault wrap v1');

    function wrap(kek, stashKey) {
        var iv = random(12);
        return subtle.wrapKey('raw', stashKey, kek, { name: 'AES-GCM', iv: iv, additionalData: WRAP_AAD }).then(function (wrapped) {
            return b64(join(iv, new Uint8Array(wrapped)));
        });
    }

    // The stash key from a wrapped copy. The key that comes out cannot be exported again: page code can use it, not read it.
    // (extractable only for the moment a recovery wraps it again under a new passphrase)
    function unwrap(kek, wrapped, extractable) {
        var raw = unb64(wrapped);
        return subtle.unwrapKey('raw', raw.slice(12), kek, { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: WRAP_AAD },
            { name: 'AES-GCM' }, Boolean(extractable), ['encrypt', 'decrypt']);
    }

    // Makes a new vault from a passphrase: the details the server stores (vault), what to send as the password (authKey),
    // the stash key to use now, and the recovery code to show once. Nothing here has been sent anywhere.
    function createVault(passphrase) {
        if (String(passphrase || '').length < MIN_PASSPHRASE) return Promise.reject(VaultError('SHORT', 'Use a passphrase of at least ' + MIN_PASSPHRASE + ' characters.'));
        var salt = random(16);
        var recoverySalt = random(16);
        var code = newRecoveryCode();
        var made = {};
        return Promise.all([
            stretch(passphrase, salt, ITERATIONS),
            subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']),
            recoveryKek(code, recoverySalt),
            recoveryAuthKey(code, recoverySalt),
        ]).then(function (parts) {
            made.authKey = parts[0].authKey;
            made.recoveryAuth = parts[3];
            return Promise.all([wrap(parts[0].kek, parts[1]), wrap(parts[2], parts[1]), parts[0].kek]);
        }).then(function (wrapped) {
            made.vault = {
                v: 1,
                kdf: { alg: 'PBKDF2-SHA256', iter: ITERATIONS, salt: b64(salt) },
                wrapped: wrapped[0],
                // authKey goes to the server once, at creation, to be hashed; it is never sent back
                recovery: { salt: b64(recoverySalt), wrapped: wrapped[1], authKey: made.recoveryAuth },
            };
            made.recoveryCode = code;
            return unwrap(wrapped[2], wrapped[0]);
        }).then(function (stashKey) {
            made.stashKey = stashKey;
            return made;
        });
    }

    // Opens a vault with the passphrase: { authKey, stashKey }. A wrong passphrase gives WRONG_PASSPHRASE.
    function openWithPassphrase(passphrase, vault) {
        return stretch(passphrase, unb64(vault.kdf.salt), vault.kdf.iter).then(function (keys) {
            return unwrap(keys.kek, vault.wrapped).then(function (stashKey) {
                return { authKey: keys.authKey, stashKey: stashKey };
            }, function () { throw VaultError('WRONG_PASSPHRASE', 'That passphrase is not right.'); });
        });
    }

    // Only the key to send as the password, for the lock screen before the vault details are available
    function authKeyFor(passphrase, kdf) {
        return stretch(passphrase, unb64(kdf.salt), kdf.iter).then(function (keys) { return keys.authKey; });
    }

    function openWithRecovery(code, vault) {
        return recoveryKek(code, unb64(vault.recovery.salt)).then(function (kek) {
            return unwrap(kek, vault.recovery.wrapped);
        }).then(null, function () { throw VaultError('WRONG_RECOVERY', 'That recovery code is not right.'); });
    }

    // A forgotten passphrase: the recovery code opens the stash key, a new passphrase wraps it again.
    // Returns { authKey, kdf, wrapped, stashKey } (the new password to send, the new key settings, and the key to use now).
    function recoverVault(code, recoverySalt, recoveryWrapped, newPassphrase) {
        if (String(newPassphrase || '').length < MIN_PASSPHRASE) return Promise.reject(VaultError('SHORT', 'Use a passphrase of at least ' + MIN_PASSPHRASE + ' characters.'));
        var salt = random(16);
        return recoveryKek(code, unb64(recoverySalt)).then(function (kek) {
            return unwrap(kek, recoveryWrapped, true);
        }).then(null, function () { throw VaultError('WRONG_RECOVERY', 'That recovery code is not right.'); }).then(function (extractable) {
            return stretch(newPassphrase, salt, ITERATIONS).then(function (keys) {
                return wrap(keys.kek, extractable).then(function (wrapped) {
                    return unwrap(keys.kek, wrapped).then(function (stashKey) {
                        return { authKey: keys.authKey, kdf: { alg: 'PBKDF2-SHA256', iter: ITERATIONS, salt: b64(salt) }, wrapped: wrapped, stashKey: stashKey };
                    });
                });
            });
        });
    }

    // ---- sealing text ----

    function aad(field) { return enc.encode('stashly vault v1 ' + field); }

    function seal(stashKey, field, text) {
        var iv = random(12);
        return subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad(field) }, stashKey, enc.encode(String(text))).then(function (ct) {
            return 'v1.' + b64(join(iv, new Uint8Array(ct)));
        });
    }

    function open(stashKey, field, sealed) {
        var raw = unb64(sealed.slice(3));
        return subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: aad(field) }, stashKey, raw.slice(12)).then(function (plain) {
            return dec.decode(plain);
        });
    }

    var isSealed = function (value) { return typeof value === 'string' && SEALED.test(value); };

    // ---- files: sealed in 64 KiB blocks ----
    //
    //   "STF1" | iv (12) | the file's own key sealed by the stash key (32 + 16) | nonce prefix (8) | block, block, ...
    //
    // Every file has a key of its own. A block is AES-GCM with that key, its nonce is the prefix plus the block's number, and the last
    // block says so in what it authenticates, so a file cut short, blocks moved around or blocks of another file never open.

    var BLOCK = 65536;
    var GCM_TAG = 16;
    var FILE_HEAD = 4 + 12 + 48 + 8;
    var FILE_MAGIC = [0x53, 0x54, 0x46, 0x31];
    var FILEKEY_AAD = enc.encode('stashly vault filekey v1');

    function blockAad(last) { return enc.encode(last ? 'stashly vault file v1 last' : 'stashly vault file v1'); }

    function blockIv(prefix, number) {
        var iv = new Uint8Array(12);
        iv.set(prefix, 0);
        new DataView(iv.buffer).setUint32(8, number, false);
        return iv;
    }

    // blob (a File or Blob) -> Promise of a Blob in the format above
    function sealFile(stashKey, blob) {
        var fileKeyRaw = random(32);
        var prefix = random(8);
        var wrapIv = random(12);
        return Promise.all([
            subtle.importKey('raw', fileKeyRaw, { name: 'AES-GCM' }, false, ['encrypt']),
            subtle.encrypt({ name: 'AES-GCM', iv: wrapIv, additionalData: FILEKEY_AAD }, stashKey, fileKeyRaw),
        ]).then(function (parts) {
            var fileKey = parts[0];
            var head = new Uint8Array(FILE_HEAD);
            head.set(FILE_MAGIC, 0);
            head.set(wrapIv, 4);
            head.set(new Uint8Array(parts[1]), 16);
            head.set(prefix, 64);
            var total = blob.size;
            var count = Math.max(1, Math.ceil(total / BLOCK));
            var out = [head];
            function step(i) {
                if (i >= count) return Promise.resolve(new Blob(out, { type: 'application/octet-stream' }));
                return blob.slice(i * BLOCK, Math.min(total, (i + 1) * BLOCK)).arrayBuffer().then(function (plain) {
                    return subtle.encrypt({ name: 'AES-GCM', iv: blockIv(prefix, i), additionalData: blockAad(i === count - 1) }, fileKey, plain);
                }).then(function (sealed) {
                    out.push(sealed);
                    return step(i + 1);
                });
            }
            return step(0);
        });
    }

    // What a file may be shown as once opened. The page never lets a Vault file be displayed as a web page, an SVG or anything
    // else a browser would run: those open as plain bytes (a download).
    function safeType(type) {
        var t = String(type || '').toLowerCase().split(';')[0].trim();
        if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(t) || /^(audio|video)\/[a-z0-9.+-]+$/.test(t) || t === 'application/pdf') return t;
        if (/^text\//.test(t)) return 'text/plain';
        return 'application/octet-stream';
    }

    // ArrayBuffer of a sealed file -> Promise of a Blob of its bytes (typed `type`). A wrong key, a damaged or cut-short file is BAD_FILE.
    function openFile(stashKey, buffer, type) {
        var bad = function () { return VaultError('BAD_FILE', 'This file could not be decrypted.'); };
        var bytes = new Uint8Array(buffer);
        if (bytes.length < FILE_HEAD + GCM_TAG || FILE_MAGIC.some(function (b, i) { return bytes[i] !== b; })) return Promise.reject(bad());
        var prefix = bytes.slice(64, 72);
        return subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(4, 16), additionalData: FILEKEY_AAD }, stashKey, bytes.slice(16, 64)).then(function (raw) {
            return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
        }).then(function (fileKey) {
            var body = bytes.length - FILE_HEAD;
            var count = Math.ceil(body / (BLOCK + GCM_TAG));
            var out = [];
            function step(i) {
                if (i >= count) return Promise.resolve(new Blob(out, { type: safeType(type) }));
                var start = FILE_HEAD + i * (BLOCK + GCM_TAG);
                var end = Math.min(bytes.length, start + BLOCK + GCM_TAG);
                return subtle.decrypt({ name: 'AES-GCM', iv: blockIv(prefix, i), additionalData: blockAad(i === count - 1) }, fileKey, bytes.slice(start, end)).then(function (plain) {
                    out.push(plain);
                    return step(i + 1);
                });
            }
            return step(0);
        }).then(null, function () { throw bad(); });
    }

    // A thumbnail is sealed like a file; what it shows is told by its first bytes (the page makes WebP, or JPEG)
    function openThumb(stashKey, buffer) {
        return openFile(stashKey, buffer, 'image/jpeg').then(function (blob) {
            return blob.slice(0, 12).arrayBuffer().then(function (head) {
                var h = new Uint8Array(head);
                var webp = h[0] === 0x52 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x46 && h[8] === 0x57;
                var png = h[0] === 0x89 && h[1] === 0x50;
                return blob.slice(0, blob.size, webp ? 'image/webp' : png ? 'image/png' : 'image/jpeg');
            });
        });
    }

    // A file chosen on the page -> what is sent: the sealed bytes (as a File, so the uploader treats it like any other), the file's
    // sealed name and type, and the sealed title if there is one.
    function prepareUpload(stashKey, file, name, title) {
        var meta = JSON.stringify({ name: name, type: file.type || 'application/octet-stream', size: file.size });
        return Promise.all([
            sealFile(stashKey, file),
            seal(stashKey, 'filemeta', meta),
            title && tidy(title) ? seal(stashKey, 'title', tidy(title)) : Promise.resolve(''),
        ]).then(function (parts) {
            return { file: new File([parts[0]], 'vault-' + b64(random(6)), { type: 'application/octet-stream' }), name: parts[1], title: parts[2] };
        });
    }

    // ---- a zip of opened files, for the export (stored, not compressed: the point is a readable copy) ----

    var CRC_TABLE = null;
    function crc32(bytes) {
        if (!CRC_TABLE) {
            CRC_TABLE = new Uint32Array(256);
            for (var n = 0; n < 256; n++) {
                var c = n;
                for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
                CRC_TABLE[n] = c >>> 0;
            }
        }
        var crc = 0xFFFFFFFF;
        for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    // entries: [{ name, blob }] -> Promise of a zip Blob. Names are UTF-8; each file must be under 4 GB.
    function zipStore(entries, when) {
        var date = when || new Date();
        var dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
        var dosDate = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
        var parts = [];
        var central = [];
        var offset = 0;
        function next(i) {
            if (i >= entries.length) {
                var size = central.reduce(function (sum, p) { return sum + p.length; }, 0);
                var end = new Uint8Array(22);
                var ev = new DataView(end.buffer);
                ev.setUint32(0, 0x06054b50, true);
                ev.setUint16(8, entries.length, true);
                ev.setUint16(10, entries.length, true);
                ev.setUint32(12, size, true);
                ev.setUint32(16, offset, true);
                return Promise.resolve(new Blob(parts.concat(central, [end]), { type: 'application/zip' }));
            }
            var entry = entries[i];
            var name = enc.encode(entry.name);
            return entry.blob.arrayBuffer().then(function (buffer) {
                var data = new Uint8Array(buffer);
                var crc = crc32(data);
                var local = new Uint8Array(30 + name.length);
                var lv = new DataView(local.buffer);
                lv.setUint32(0, 0x04034b50, true);
                lv.setUint16(4, 20, true);
                lv.setUint16(6, 0x0800, true);
                lv.setUint16(10, dosTime, true);
                lv.setUint16(12, dosDate, true);
                lv.setUint32(14, crc, true);
                lv.setUint32(18, data.length, true);
                lv.setUint32(22, data.length, true);
                lv.setUint16(26, name.length, true);
                local.set(name, 30);
                var head = new Uint8Array(46 + name.length);
                var hv = new DataView(head.buffer);
                hv.setUint32(0, 0x02014b50, true);
                hv.setUint16(4, 20, true);
                hv.setUint16(6, 20, true);
                hv.setUint16(8, 0x0800, true);
                hv.setUint16(12, dosTime, true);
                hv.setUint16(14, dosDate, true);
                hv.setUint32(16, crc, true);
                hv.setUint32(20, data.length, true);
                hv.setUint32(24, data.length, true);
                hv.setUint16(28, name.length, true);
                hv.setUint32(42, offset, true);
                head.set(name, 46);
                central.push(head);
                parts.push(local, entry.blob);
                offset += local.length + data.length;
                return next(i + 1);
            });
        }
        return next(0);
    }

    // ---- tags: a short list of words kept inside the vault, sealed as one text ----

    var MAX_TAGS = 8;
    var MAX_TAG = 24;
    var TAG_WORD = /^[\p{L}\p{N}_-]+$/u;

    // The same rule as the server's for a normal stash: lowercase, no leading #, letters, numbers, - and _, up to 24 characters. '' when not valid.
    function cleanTag(raw) {
        var value = String(raw).trim().replace(/^#+/, '').toLowerCase();
        return value && Array.from(value).length <= MAX_TAG && TAG_WORD.test(value) ? value : '';
    }

    function parseList(text) {
        try {
            var list = JSON.parse(text);
            return Array.isArray(list) ? list.filter(function (t) { return typeof t === 'string'; }) : [];
        } catch (e) { return []; }
    }

    // [] is stored as nothing at all
    function sealTags(stashKey, tags) {
        var clean = [];
        tags.forEach(function (t) { var c = cleanTag(t); if (c && clean.indexOf(c) < 0) clean.push(c); });
        if (!clean.length) return Promise.resolve(null);
        return seal(stashKey, 'tags', JSON.stringify(clean.slice(0, MAX_TAGS)));
    }

    // [{ name, count }] for the notes given, the most used first (like the server's own list)
    function tagCounts(items) {
        var counts = {};
        items.forEach(function (item) { (item.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; }); });
        return Object.keys(counts).map(function (name) { return { name: name, count: counts[name] }; }).sort(function (a, b) {
            return b.count - a.count || compareText(a.name, b.name);
        });
    }

    // ---- items ----

    var AUTO_CHARS = 40;
    var tidy = function (text) { return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(); };

    // The title shown when nobody gave one (the same rule the server uses for a normal stash)
    function deriveTitle(text) {
        var words = tidy(text || '');
        var bare = words.replace(/^(?:#{1,6}|>|[-*+])\s+/, '');
        if (bare) words = bare;
        var chars = Array.from(words);
        return chars.length <= AUTO_CHARS ? words : chars.slice(0, AUTO_CHARS).join('').replace(/\s+$/, '') + '…';
    }

    var UNREADABLE = 'This note could not be decrypted.';

    // A note as the server sent it (ciphertext) -> a note the page can show. A note that does not open is shown as such
    // and marked, never as garbage.
    function decryptItem(stashKey, item) {
        var work = [];
        var out = Object.assign({}, item);
        if (isSealed(item.text)) work.push(open(stashKey, 'text', item.text).then(function (t) { out.text = t; }));
        if (item.hasTitle && isSealed(item.title)) work.push(open(stashKey, 'title', item.title).then(function (t) { out.title = t; }));
        if (isSealed(item.sealedTags)) work.push(open(stashKey, 'tags', item.sealedTags).then(function (t) { out.tags = parseList(t); }));
        if (!work.length) return Promise.resolve(item);
        return Promise.all(work).then(function () {
            if (!item.hasTitle) out.title = deriveTitle(out.text);
            return out;
        }, function () {
            out.text = UNREADABLE;
            out.title = UNREADABLE;
            out.unreadable = true;
            return out;
        });
    }

    // A file as the server sent it (its name and type sealed, its title sealed if it has one) -> a file the page can show. The bytes stay
    // sealed until the file is opened (see stash-vault.js).
    function decryptFileItem(stashKey, item) {
        var out = Object.assign({}, item, { vaultFile: true });
        var work = [open(stashKey, 'filemeta', item.fileName).then(function (text) {
            var meta = JSON.parse(text);
            out.fileName = String(meta.name || 'file');
            out.fileType = safeType(meta.type);
            out.fileSize = Number(meta.size) || 0;
            out.isImage = /^image\//.test(out.fileType);
        })];
        if (item.hasTitle && isSealed(item.title)) work.push(open(stashKey, 'title', item.title).then(function (t) { out.title = t; }));
        if (isSealed(item.sealedTags)) work.push(open(stashKey, 'tags', item.sealedTags).then(function (t) { out.tags = parseList(t); }));
        return Promise.all(work).then(function () {
            if (!item.hasTitle) out.title = out.fileName;
            return out;
        }, function () {
            out.fileName = 'Unreadable file';
            out.title = UNREADABLE;
            out.fileType = 'application/octet-stream';
            out.isImage = false;
            out.unreadable = true;
            return out;
        });
    }

    // Opens every note anywhere inside a response or a live event (a list, one item, a restored batch...)
    function decryptDeep(stashKey, value) {
        if (Array.isArray(value)) return Promise.all(value.map(function (v) { return decryptDeep(stashKey, v); }));
        if (!value || typeof value !== 'object') return Promise.resolve(value);
        if (value.kind === 'note' && (isSealed(value.text) || isSealed(value.title) || isSealed(value.sealedTags))) return decryptItem(stashKey, value);
        if (value.kind === 'file' && isSealed(value.fileName)) return decryptFileItem(stashKey, value);
        var keys = Object.keys(value);
        return Promise.all(keys.map(function (k) { return decryptDeep(stashKey, value[k]); })).then(function (parts) {
            var out = {};
            keys.forEach(function (k, i) { out[k] = parts[i]; });
            return out;
        });
    }

    // The body of a request that carries a note's text or title -> the same with them sealed. Anything else is left alone.
    // An import's clips ({ text, title, tags, pinned, createdAt }) sealed one by one: the text, the title, and the tags as one sealed list.
    // A clip with no text is left out here, like the server does for a normal stash.
    function sealImport(stashKey, body) {
        var fitTag = function (raw) {
            if (typeof raw !== 'string') return '';
            var value = raw.trim().replace(/^#+/, '').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '');
            return Array.from(value).slice(0, MAX_TAG).join('').replace(/-+$/g, '');
        };
        return Promise.all(body.items.map(function (item) {
            var text = item && typeof item.text === 'string' ? item.text.replace(/\r\n?/g, '\n') : '';
            if (!text.trim()) return null;
            var title = item.title ? tidy(Array.from(String(item.title)).slice(0, 150).join('')) : '';
            var tags = (Array.isArray(item.tags) ? item.tags : []).map(fitTag).filter(Boolean);
            return Promise.all([seal(stashKey, 'text', text), title ? seal(stashKey, 'title', title) : null, sealTags(stashKey, tags)]).then(function (parts) {
                var out = { text: parts[0], pinned: item.pinned === true, createdAt: item.createdAt };
                if (parts[1]) out.title = parts[1];
                if (parts[2]) out.sealedTags = parts[2];
                return out;
            });
        })).then(function (items) { return Object.assign({}, body, { items: items.filter(Boolean) }); });
    }

    function encryptRequest(stashKey, method, path, body) {
        // A note's tags go as one sealed list, and the server never sees a name
        if (method === 'PUT' && /\/items\/\d+\/tags$/.test(path) && body && Array.isArray(body.tags)) return sealTags(stashKey, body.tags).then(function (sealed) { return { sealedTags: sealed }; });
        if (method === 'POST' && /\/import$/.test(path) && body && Array.isArray(body.items)) return sealImport(stashKey, body);
        var writesNote = (method === 'POST' && /\/notes$/.test(path)) || (method === 'PUT' && /\/items\/\d+$/.test(path));
        if (!writesNote || !body || typeof body !== 'object') return Promise.resolve(body);
        var out = Object.assign({}, body);
        var work = [];
        if (typeof body.text === 'string' && body.text) work.push(seal(stashKey, 'text', body.text).then(function (s) { out.text = s; }));
        if (typeof body.title === 'string' && tidy(body.title)) work.push(seal(stashKey, 'title', tidy(body.title)).then(function (s) { out.title = s; }));
        return Promise.all(work).then(function () { return out; });
    }

    // ---- listing: the server cannot search or sort what it cannot read, so the page does ----

    function nameOf(item) {
        var first = String(item.text || '').split('\n')[0];
        return String(item.title || first || '').toLowerCase();
    }

    function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

    // `items` are decrypted, in the server's order (pinned first, then the saved order). q: { search, sort, dir, offset, limit }.
    // Returns { items, total, hasMore } like the server's listing.
    function localQuery(items, q) {
        q = q || {};
        var list = items.slice();
        // "#work" words in the search are tags, as on the server; the tag chips come as q.tag
        var wanted = [].concat(q.tag || []);
        var plain = [];
        String(q.search || '').split(/\s+/).filter(Boolean).forEach(function (word) {
            var tag = word.charAt(0) === '#' && word.length > 1 ? cleanTag(word) : '';
            if (tag) { if (wanted.indexOf(tag) < 0) wanted.push(tag); } else plain.push(word);
        });
        if (wanted.length) list = list.filter(function (item) { return wanted.every(function (t) { return (item.tags || []).indexOf(t) >= 0; }); });
        var words = plain.join(' ').toLowerCase();
        if (words) {
            list = list.filter(function (item) {
                return String(item.title || '').toLowerCase().indexOf(words) >= 0 || String(item.text || '').toLowerCase().indexOf(words) >= 0;
            });
        }
        var by = q.sort;
        if (by === 'name' || by === 'added' || by === 'modified' || by === 'tags') {
            var asc = (q.dir || (by === 'added' || by === 'modified' ? 'desc' : 'asc')) === 'asc';
            var firstTag = function (i) { var t = (i.tags || []).slice().sort(); return t.length ? t[0] : null; };
            var keyOf = by === 'name' ? nameOf : by === 'added' ? function (i) { return i.createdAt; } : by === 'tags' ? firstTag : function (i) { return i.editedAt || i.createdAt; };
            list.sort(function (a, b) {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
                var x = keyOf(a), y = keyOf(b);
                // a note with no tag comes after the tagged ones, whichever way the list runs
                if (x === null || y === null) { if (x !== y) return x === null ? 1 : -1; } else {
                    var c = compareText(x, y);
                    if (c) return asc ? c : -c;
                }
                return (b.order - a.order) || (b.id - a.id);
            });
        }
        var offset = Math.max(0, Number(q.offset) || 0);
        var limit = Number(q.limit) > 0 ? Number(q.limit) : list.length;
        var page = list.slice(offset, offset + limit);
        return { items: page, total: list.length, hasMore: offset + page.length < list.length };
    }

    return {
        ITERATIONS: ITERATIONS,
        MIN_PASSPHRASE: MIN_PASSPHRASE,
        VaultError: VaultError,
        createVault: createVault,
        openWithPassphrase: openWithPassphrase,
        openWithRecovery: openWithRecovery,
        recoveryAuthKey: function (code, salt) { return recoveryAuthKey(code, unb64(salt)); },
        recoverVault: recoverVault,
        authKeyFor: authKeyFor,
        newRecoveryCode: newRecoveryCode,
        seal: seal,
        open: open,
        isSealed: isSealed,
        deriveTitle: deriveTitle,
        decryptItem: decryptItem,
        decryptDeep: decryptDeep,
        encryptRequest: encryptRequest,
        localQuery: localQuery,
        sealFile: sealFile,
        openFile: openFile,
        openThumb: openThumb,
        prepareUpload: prepareUpload,
        zipStore: zipStore,
        crc32: crc32,
        safeType: safeType,
        cleanTag: cleanTag,
        tagCounts: tagCounts,
        sealTags: sealTags,
        MAX_TAGS: MAX_TAGS,
        b64: b64,
        unb64: unb64,
    };
});
