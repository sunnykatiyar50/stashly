// The stash page, part of the Vault: what makes a Vault stash work in the browser (see vault.js for the encryption itself).
// It sits between the page and the server (P.vaultWrap, called by api() in stash-core.js): notes are sealed on their way out and
// opened on their way in, and the list is searched and sorted here, because the server only holds ciphertext.
// A normal stash goes through untouched.
(function () {
    'use strict';

    var P = window.StashlyPage;
    var V = window.StashlyVault;
    var base = P.base;
    var slug = P.slug;
    var $ = P.$;
    var MAX_PAGE = 200;
    // How long the key is kept on this device: as long as the person chose to stay signed in (the same choices as the server's)
    var HOUR = 60 * 60 * 1000;
    var REMEMBER = { '30m': HOUR / 2, '2h': 2 * HOUR, '12h': 12 * HOUR, '24h': 24 * HOUR, '7d': 168 * HOUR, '30d': 720 * HOUR };

    var key = null;   // the stash key once opened: a CryptoKey that page code can use but not read out
    var info = null;  // { kdf } as the server told us: when set, this stash is a vault
    var blob = null;  // the full vault details (wrapped keys), once the server has sent them to a signed-in visitor
    var cache = null; // { first, items }: the whole list, opened, in the server's order

    // ---- the key kept on this device (off unless asked): a non-extractable key in IndexedDB, with an end time ----

    function db() {
        return new Promise(function (resolve, reject) {
            if (!window.indexedDB) return reject(new Error('no storage'));
            var request = indexedDB.open('stashly-vault', 1);
            request.onupgradeneeded = function () { request.result.createObjectStore('keys', { keyPath: 'slug' }); };
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error); };
        });
    }

    function stored(mode, run) {
        return db().then(function (d) {
            return new Promise(function (resolve, reject) {
                var tx = d.transaction('keys', mode);
                var out = run(tx.objectStore('keys'));
                tx.oncomplete = function () { d.close(); resolve(out && out.result); };
                tx.onerror = tx.onabort = function () { d.close(); reject(tx.error); };
            });
        });
    }

    function remember(stashKey, wrapped, session) {
        var ms = REMEMBER[session] || REMEMBER['24h'];
        return stored('readwrite', function (s) { return s.put({ slug: slug, key: stashKey, wrapped: wrapped, until: Date.now() + ms }); }).catch(function () { /* not kept */ });
    }

    function forgetStored() {
        return stored('readwrite', function (s) { return s.delete(slug); }).catch(function () { /* nothing kept */ });
    }

    // The kept key, when it is still in date and belongs to this very vault (a stash made again under the same name has other keys)
    function recall(vault) {
        return stored('readonly', function (s) { return s.get(slug); }).then(function (row) {
            if (row && row.key && row.wrapped === vault.wrapped && row.until > Date.now()) return row.key;
            if (row) forgetStored();
            return null;
        }, function () { return null; });
    }

    function forget() {
        key = null;
        cache = null;
        openedFiles = {};
        openedThumbs = {};
        return forgetStored();
    }

    // What is kept of the server's answer before unlocking: how to stretch the passphrase, and the recovery code's salt
    function publicOf(vault) {
        return { kdf: vault.kdf, recovery: vault.recovery ? { salt: vault.recovery.salt } : null };
    }

    // ---- the lock screen ----

    function locked401() {
        return { ok: false, status: 401, body: { error: 'This stash is locked. Enter the passphrase.', locked: true, vault: info } };
    }

    function paintLock() {
        var vault = Boolean(info);
        $('unlockForm').classList.toggle('vault-lock', vault);
        $('unlockHeading').textContent = vault ? 'This Vault is locked' : 'This stash is locked';
        $('unlockHelp').textContent = vault ? 'Enter its passphrase to open it. The passphrase never leaves this browser.' : 'Enter the password to open it.';
        $('unlockLabel').textContent = vault ? 'Passphrase' : 'Password';
        $('unlockInput').maxLength = vault ? 1000 : 200;
        $('unlockRemember').classList.toggle('hidden', !vault);
        $('vaultForgot').classList.toggle('hidden', !(vault && info.recovery));
        if (!vault) $('vaultRecover').classList.add('hidden');
    }

    // After the server accepts the stash's key: finds the wrapped keys if they are not yet known, and opens them
    function unlock(passphrase, session, keep) {
        var opened = blob
            ? V.openWithPassphrase(passphrase, blob).then(function (o) { return { authKey: o.authKey, key: o.stashKey }; })
            : V.authKeyFor(passphrase, info.kdf).then(function (authKey) { return { authKey: authKey, key: null }; });
        return opened.then(function (o) {
            return P.rawApi(base + '/unlock', { method: 'POST', body: { password: o.authKey, session: session } }).then(function (res) {
                if (!res.ok) return res;
                if (o.key) return { res: res, key: o.key };
                // Now signed in, so the server will send the wrapped keys
                return P.rawApi(base + '/query', { method: 'POST', body: { tz: String(new Date().getTimezoneOffset()), limit: 1, offset: 0, preview: false } }).then(function (q) {
                    if (!q.ok || !q.body || !q.body.vault) return { ok: false, status: q.status, body: { error: 'Could not open the vault.' } };
                    blob = q.body.vault;
                    return V.openWithPassphrase(passphrase, blob).then(function (again) { return { res: res, key: again.stashKey }; });
                });
            });
        }).then(function (done) {
            if (!done.key) return done; // the server said no: its answer, as it is
            key = done.key;
            cache = null;
            if (keep) remember(key, blob.wrapped, session);
            return done.res;
        }, function (err) {
            return { ok: false, status: 400, body: { error: err && err.code === 'WRONG_PASSPHRASE' ? 'That passphrase is not right.' : 'Could not open the vault.' } };
        });
    }

    // A forgotten passphrase: the recovery code proves itself, opens the stash key, and a new passphrase wraps it again
    function recover(code, passphrase, session) {
        var salt = info.recovery.salt;
        var step = function (body) { return P.rawApi(base + '/vault/recover', { method: 'POST', body: body }); };
        return V.recoveryAuthKey(code, salt).then(function (proof) {
            return step({ recoveryKey: proof }).then(function (res) {
                if (!res.ok) return res;
                return V.recoverVault(code, salt, res.body.recovery.wrapped, passphrase).then(function (made) {
                    return step({ recoveryKey: proof, password: made.authKey, vault: { kdf: made.kdf, wrapped: made.wrapped }, session: session }).then(function (done) {
                        if (!done.ok) return done;
                        key = made.stashKey;
                        cache = null;
                        blob = null;
                        info = { kdf: made.kdf, recovery: info.recovery };
                        return done;
                    });
                });
            });
        }).then(null, function (err) {
            return { ok: false, status: 400, body: { error: err && err.code ? err.message : 'Could not recover the vault.' } };
        });
    }

    $('vaultForgot').addEventListener('click', function () {
        $('vaultRecover').classList.toggle('hidden');
        if (!$('vaultRecover').classList.contains('hidden')) $('recoveryInput').focus();
    });

    $('recoverButton').addEventListener('click', function () {
        var error = $('recoverError');
        error.textContent = '';
        var code = $('recoveryInput').value.trim();
        var passphrase = $('recoveryNew').value;
        if (!code) { error.textContent = 'Enter the recovery code.'; return; }
        if (passphrase.length < V.MIN_PASSPHRASE) { error.textContent = 'Use a new passphrase of at least ' + V.MIN_PASSPHRASE + ' characters.'; return; }
        $('recoverButton').disabled = true;
        recover(code, passphrase, $('sessionSelect').value).then(function (res) {
            $('recoverButton').disabled = false;
            if (res.ok) {
                $('recoveryInput').value = '';
                $('recoveryNew').value = '';
                $('vaultRecover').classList.add('hidden');
                P.load();
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not recover the vault.';
            }
        });
    });

    // ---- reading ----

    // Every page of the list, opened. A vault stash is read whole: the server cannot search, sort or cut what it cannot read.
    function fetchAll(tz, send) {
        var items = [];
        var first = null;
        function step(offset) {
            return send(base + '/query', { method: 'POST', body: { tz: tz, preview: false, limit: MAX_PAGE, offset: offset } }).then(function (res) {
                if (!res.ok) return { error: res };
                if (!first) first = res.body;
                items = items.concat(res.body.items);
                if (res.body.hasMore && res.body.items.length) return step(offset + res.body.items.length);
                return { first: first, items: items };
            });
        }
        return step(0).then(function (out) {
            if (out.error) return out;
            return V.decryptDeep(key, out.items).then(function (opened) { return { first: out.first, items: opened }; });
        });
    }

    function inDates(item, q) {
        var made = new Date(item.createdAt).getTime();
        if (q.startDate && made < P.localDayStart(q.startDate)) return false;
        if (q.endDate && made >= P.localDayStart(q.endDate) + 86400000) return false;
        return true;
    }

    function answer(q) {
        var wanted = cache.items.filter(function (item) { return inDates(item, q); });
        var page = V.localQuery(wanted, { search: q.search, sort: q.sort, dir: q.dir, offset: q.offset, limit: q.limit });
        // the tags in use, counted here (the server cannot read them)
        return { ok: true, status: 200, body: Object.assign({}, cache.first, page, { tags: V.tagCounts(cache.items) }) };
    }

    function list(q, send) {
        // The first page of any listing reads the stash again (a refresh, a new search, a reconnect); later pages come from what was read
        if (cache && Number(q.offset) > 0) return Promise.resolve(answer(q));
        return fetchAll(String(q.tz || new Date().getTimezoneOffset()), send).then(function (out) {
            if (out.error) return lostAccess(out.error);
            cache = out;
            return answer(q);
        });
    }

    function lostAccess(res) {
        if (res.status === 401) {
            key = null;
            cache = null;
            if (res.body && res.body.vault) info = res.body.vault;
        }
        return res;
    }

    // ---- tags: sealed inside the vault, so renaming, removing and adding to many notes are done here, one note at a time ----

    // Runs change(item) on every note (or only those in \`only\`): it returns { tags } to save, { full: true }, or null to leave the note.
    // Resolves { items (opened), full, missing }.
    function retag(change, only, send) {
        return fetchAll(String(new Date().getTimezoneOffset()), send).then(function (out) {
            if (out.error) return { error: out.error };
            var result = { items: [], full: [], missing: [] };
            var chain = Promise.resolve();
            out.items.forEach(function (item) {
                if (only && only.indexOf(item.id) < 0) return;
                var next = change(item);
                if (!next) return;
                if (next.full) { result.full.push(item.id); return; }
                chain = chain.then(function () {
                    return V.sealTags(key, next.tags).then(function (sealed) {
                        return send(base + '/items/' + item.id + '/tags', { method: 'PUT', body: { sealedTags: sealed } });
                    }).then(function (res) {
                        if (!res.ok) { result.missing.push(item.id); return null; }
                        return V.decryptDeep(key, res.body).then(function (opened) { result.items.push(opened); });
                    });
                });
            });
            return chain.then(function () { cache = null; return result; });
        });
    }

    function recount(send) {
        return fetchAll(String(new Date().getTimezoneOffset()), send).then(function (out) {
            if (out.error) return [];
            cache = out;
            return V.tagCounts(out.items);
        });
    }

    function renameTag(body, send) {
        var from = V.cleanTag(body.from || '');
        var to = V.cleanTag(body.to || '');
        if (!from) return Promise.resolve({ ok: false, status: 400, body: { error: 'A tag can only have letters, numbers, - and _ (up to 24 characters).', field: 'from' } });
        if (!to) return Promise.resolve({ ok: false, status: 400, body: { error: 'A tag can only have letters, numbers, - and _ (up to 24 characters).', field: 'to' } });
        if (from === to) return Promise.resolve({ ok: false, status: 400, body: { error: 'That is already its name.', field: 'to' } });
        return retag(function (item) {
            var tags = item.tags || [];
            if (tags.indexOf(from) < 0) return null;
            var next = [];
            tags.forEach(function (t) { var n = t === from ? to : t; if (next.indexOf(n) < 0) next.push(n); });
            return { tags: next };
        }, null, send).then(function (r) {
            if (r.error) return lostAccess(r.error);
            if (!r.items.length) return { ok: false, status: 404, body: { error: 'No clip has that tag.', field: 'from' } };
            return recount(send).then(function (tags) { return { ok: true, status: 200, body: { changed: r.items.length, tags: tags } }; });
        });
    }

    function deleteTag(name, send) {
        var tag = V.cleanTag(name);
        if (!tag) return Promise.resolve({ ok: false, status: 400, body: { error: 'A tag can only have letters, numbers, - and _ (up to 24 characters).' } });
        return retag(function (item) {
            var tags = item.tags || [];
            return tags.indexOf(tag) < 0 ? null : { tags: tags.filter(function (t) { return t !== tag; }) };
        }, null, send).then(function (r) {
            if (r.error) return lostAccess(r.error);
            if (!r.items.length) return { ok: false, status: 404, body: { error: 'No clip has that tag.' } };
            return recount(send).then(function (tags) { return { ok: true, status: 200, body: { changed: r.items.length, tags: tags } }; });
        });
    }

    // Select mode: one tag added to, or removed from, the ticked notes
    function bulkTag(body, send) {
        var tag = V.cleanTag(body.tag || '');
        if (!tag) return Promise.resolve({ ok: false, status: 400, body: { error: 'A tag can only have letters, numbers, - and _ (up to 24 characters).', field: 'tag' } });
        var add = body.action === 'tag';
        var ids = body.ids || [];
        return retag(function (item) {
            var tags = item.tags || [];
            if (add) {
                if (tags.indexOf(tag) >= 0) return null;
                return tags.length >= V.MAX_TAGS ? { full: true } : { tags: tags.concat(tag) };
            }
            return tags.indexOf(tag) < 0 ? null : { tags: tags.filter(function (t) { return t !== tag; }) };
        }, ids, send).then(function (r) {
            if (r.error) return lostAccess(r.error);
            return { ok: true, status: 200, body: { items: r.items, missing: r.missing, full: r.full } };
        });
    }

    // ---- files: sealed on the server, opened here and shown from memory ----

    var openedFiles = {}; // item id -> promise of { blob, url }
    var openedThumbs = {}; // item id -> promise of a blob URL

    function download(url) {
        return fetch(url, { credentials: 'same-origin' }).then(function (res) {
            if (!res.ok) throw new Error('download');
            return res.arrayBuffer();
        });
    }

    function openedFile(item) {
        if (!openedFiles[item.id]) {
            var source = item.vaultUrl || item.url;
            openedFiles[item.id] = download(source).then(function (buffer) { return V.openFile(key, buffer, item.fileType); }).then(function (blob) {
                return { blob: blob, url: URL.createObjectURL(blob) };
            });
            openedFiles[item.id].catch(function () { delete openedFiles[item.id]; });
        }
        return openedFiles[item.id];
    }

    // Makes item.url the opened file (what the detail view and its downloads use)
    P.vaultOpenFile = function (item) {
        item.vaultUrl = item.vaultUrl || item.url;
        return openedFile(item).then(function (opened) {
            item.url = opened.url;
            item.vaultReady = true;
            return item;
        });
    };
    P.vaultFileBlob = function (item) { return openedFile(item).then(function (opened) { return opened.blob; }); };
    P.vaultThumb = function (item) {
        if (!openedThumbs[item.id]) {
            openedThumbs[item.id] = download(item.thumbUrl).then(function (buffer) { return V.openThumb(key, buffer); }).then(function (blob) { return URL.createObjectURL(blob); });
            openedThumbs[item.id].catch(function () { delete openedThumbs[item.id]; });
        }
        return openedThumbs[item.id];
    };
    P.vaultPrepare = function (file, name, title) { return key === null ? null : V.prepareUpload(key, file, name, title); };
    P.vaultSealBlob = function (blob) { return V.sealFile(key, blob); };
    P.vaultOpenItem = function (item) { return V.decryptDeep(key, item); };

    // ---- export: the notes opened here and saved as a file the importer reads ----

    // Opens every file and zips them with the notes. A file that does not open is counted by missed() and left out.
    function exportFiles(files, json, missed) {
        var used = {};
        var entries = [{ name: 'notes.json', blob: json }];
        function safeName(item) {
            var base = String(item.fileName || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
            var name = 'files/' + base;
            for (var n = 2; used[name.toLowerCase()]; n++) name = 'files/' + n + '-' + base;
            used[name.toLowerCase()] = true;
            return name;
        }
        function next(i, count) {
            if (i >= files.length) return V.zipStore(entries).then(function (blob) { return { blob: blob, name: slug + '-vault-export.zip', files: count }; });
            return openedFile(files[i]).then(function (opened) {
                entries.push({ name: safeName(files[i]), blob: opened.blob });
                return next(i + 1, count + 1);
            }, function () { missed(); return next(i + 1, count); });
        }
        return next(0, 0);
    }

    $('exportVault').addEventListener('click', function () {
        var error = $('exportVaultError');
        error.textContent = '';
        if (key === null) { error.textContent = 'Unlock the Vault first.'; return; }
        if (!window.confirm('This saves every note and file as plain, unencrypted data. Anyone who gets what it saves can read it. Continue?')) return;
        fetchAll(String(new Date().getTimezoneOffset()), P.rawApi).then(function (out) {
            if (out.error) { error.textContent = 'Could not read the Vault.'; return; }
            var skipped = 0;
            var items = [];
            var files = [];
            // oldest first, so importing keeps the order
            out.items.slice().reverse().forEach(function (item) {
                if (item.kind === 'file' && !item.unreadable && item.vaultFile) { files.push(item); return; }
                if (item.kind !== 'note' || item.unreadable || typeof item.text !== 'string') { skipped++; return; }
                var row = { text: item.text, createdAt: item.createdAt };
                if (item.hasTitle) row.title = item.title;
                if (item.tags && item.tags.length) row.tags = item.tags;
                if (item.pinned) row.pinned = true;
                items.push(row);
            });
            var json = new Blob([JSON.stringify({ items: items }, null, 2) + '\n'], { type: 'application/json' });
            // Files make it a zip: notes.json (what the importer reads) and a files folder, each file opened and named as it was
            var made = files.length ? exportFiles(files, json, function () { skipped++; }) : Promise.resolve({ blob: json, name: slug + '-vault-export.json' });
            return made.then(function (result) {
                var link = document.createElement('a');
                link.href = URL.createObjectURL(result.blob);
                link.download = result.name;
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
                var count = function (n, what) { return n + ' ' + what + (n === 1 ? '' : 's'); };
                P.toast('Exported ' + count(items.length, 'note') + (result.files ? ' and ' + count(result.files, 'file') : '') + (skipped ? ' (' + skipped + ' could not be read and were left out)' : ''));
            });
        }).catch(function () { error.textContent = 'Could not read the Vault.'; });
    });

    // ---- the layer itself ----

    function wrap(path, options, send) {
        if (path.indexOf(base) !== 0 || !V) return send(path, options);
        var sub = path.slice(base.length).split('?')[0];
        if (sub === '/unlock' || sub === '/events') return send(path, options);
        var method = options.method || 'GET';

        if (key === null) {
            return send(path, options).then(function (res) {
                if (res.status === 401 && res.body && res.body.vault) {
                    info = publicOf(res.body.vault);
                    return res;
                }
                // Signed in already (the cookie is still good) but this page has no key: use the kept one, or ask
                if (res.ok && res.body && res.body.vault && res.body.vault.v === 1) {
                    info = publicOf(res.body.vault);
                    blob = res.body.vault;
                    return recall(blob).then(function (kept) {
                        if (!kept) return locked401();
                        key = kept;
                        return wrap(path, options, send);
                    });
                }
                return res;
            });
        }

        if (method === 'POST' && sub === '/query') return list(options.body || {}, send);
        if (method === 'POST' && sub === '/tags/rename') return renameTag(options.body || {}, send);
        if (method === 'DELETE' && /^\/tags\/[^/]+$/.test(sub)) return deleteTag(decodeURIComponent(sub.slice(6)), send);
        if (method === 'POST' && sub === '/items/bulk' && options.body && (options.body.action === 'tag' || options.body.action === 'untag')) return bulkTag(options.body, send);

        return V.encryptRequest(key, method, sub, options.body).then(function (body) {
            return send(path, Object.assign({}, options, { body: body }));
        }).then(function (res) {
            if (res.status === 401) return lostAccess(res);
            if (!res.ok || !res.body || typeof res.body !== 'object') return res;
            return V.decryptDeep(key, res.body).then(function (body) { return Object.assign({}, res, { body: body }); });
        });
    }

    // A live event's data, opened (null when it is not readable at all)
    function openEvent(text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
        return V.decryptDeep(key, data);
    }

    // ---- what the page shows ----

    function paintStash(stash) {
        var vault = Boolean(stash && stash.vault);
        document.body.classList.toggle('vault-stash', vault);
        var chip = $('vaultChip');
        if (chip) chip.classList.toggle('hidden', !vault);
    }

    $('logoutButton').addEventListener('click', function () { forget(); });

    P.vaultWrap = wrap;
    P.vaultActive = function () { return key !== null; };
    P.vaultKnown = function () { return info !== null; };
    P.vaultUnlock = unlock;
    P.vaultOpenEvent = openEvent;
    P.vaultPaintLock = paintLock;
    P.vaultPaintStash = paintStash;
})();
