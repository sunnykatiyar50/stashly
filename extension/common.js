// Shared by the popup, the options page and the background script.
// Firefox has `browser`; Chrome's `chrome` returns promises in Manifest V3, so either works the same way here.
const ext = globalThis.browser || globalThis.chrome;

// ---- Settings (the options page writes them, everything else reads them) ----
// Kept in storage.local as `prefs`, next to `server` and `recent`. A setting that is missing or not one of its choices
// falls back to its default, so an old or hand-edited copy never breaks the popup.
const PREF_CHOICES = {
    theme: ['auto', 'light', 'dark'],
    popupSize: ['compact', 'normal', 'large'],
    listLimit: [10, 20, 50, 100],
    recentLimit: [3, 5, 10],
    startWith: ['clips', 'add', 'picker'],
    contextMenu: [true, false],
    menuTarget: ['ask', 'last'],
    keepVault: [true, false],
};
const PREF_DEFAULTS = { theme: 'auto', popupSize: 'normal', listLimit: 20, recentLimit: 5, startWith: 'clips', contextMenu: true, menuTarget: 'ask', keepVault: true };

function cleanPrefs(raw) {
    const prefs = { ...PREF_DEFAULTS };
    if (raw && typeof raw === 'object') {
        for (const [name, choices] of Object.entries(PREF_CHOICES)) if (choices.includes(raw[name])) prefs[name] = raw[name];
    }
    return prefs;
}

async function loadPrefs() {
    const { prefs } = await ext.storage.local.get('prefs');
    return cleanPrefs(prefs);
}

async function savePrefs(changes) {
    const next = cleanPrefs({ ...(await loadPrefs()), ...changes });
    await ext.storage.local.set({ prefs: next });
    return next;
}

// Compact, normal or large (ui.css reads data-size on <html>)
function applySize(size) {
    if (size === 'compact' || size === 'large') document.documentElement.dataset.size = size;
    else delete document.documentElement.dataset.size;
}

// Light, dark, or whatever the system uses (ui.css reads data-theme on <html>)
function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
}

// Clears the mark on the toolbar button once its time is up (the background script sets it; see flash() there)
async function clearBadgeIfDue() {
    const { badgeClearAt } = await ext.storage.local.get('badgeClearAt');
    if (!badgeClearAt || badgeClearAt > Date.now()) return;
    await ext.storage.local.remove('badgeClearAt');
    await ext.action.setBadgeText({ text: '' });
    await ext.action.setTitle({ title: 'Stashly' });
}

// The saved settings: the server's origin and the stashes used most recently (newest first)
async function loadSettings() {
    const { server = '', recent = [] } = await ext.storage.local.get(['server', 'recent']);
    return { server, recent };
}

// "https://stash.example.com/some/path" -> "https://stash.example.com". Only http(s) is accepted.
function normalizeServer(input) {
    let url;
    try {
        url = new URL(String(input || '').trim());
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
}

// The host permission for a server. It leaves the port out: Firefox shows a pattern with a port as granted but
// matches nothing with it (bugzilla 1362809), so it covers that host on any port.
function hostPattern(server) {
    const url = new URL(server);
    return `${url.protocol}//${url.hostname}/*`;
}

// Accepts a stash name, "/s/name" or a full stash link, and returns the name
function parseStash(input) {
    const value = String(input || '').trim();
    const match = value.match(/\/s\/([^/?#]+)/);
    const slug = match ? decodeURIComponent(match[1]) : value;
    return slug.toLowerCase();
}

// Puts the stash first in the recent list
async function rememberStash(slug) {
    const { recent } = await loadSettings();
    const { recentLimit } = await loadPrefs();
    const next = [slug, ...recent.filter(s => s !== slug)].slice(0, recentLimit);
    await ext.storage.local.set({ recent: next });
    return next;
}

async function forgetStash(slug) {
    const { recent } = await loadSettings();
    await ext.storage.local.set({ recent: recent.filter(s => s !== slug) });
}

// Calls the Stashly API. The browser adds the stash's sign-in cookie itself (credentials: 'include').
// Resolves to { ok, status, data } where data is the parsed JSON or the text; never throws on an HTTP error.
async function api(server, path, { method = 'GET', json, body, headers = {} } = {}) {
    const init = { method, credentials: 'include', headers: { ...headers } };
    if (json !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(json);
    } else if (body !== undefined) {
        init.body = body;
    }
    let res;
    try {
        res = await fetch(server + path, init);
    } catch {
        return { ok: false, status: 0, data: { error: `Cannot reach ${server}.` } };
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await res.json().catch(() => null) : await res.text();
    return { ok: res.ok, status: res.status, data };
}

const stashPath = slug => `/api/stashes/${encodeURIComponent(slug)}`;

function errorText(result) {
    if (result.data && typeof result.data === 'object' && result.data.error) return result.data.error;
    if (result.status === 0) return 'Cannot reach the server.';
    return `The server answered ${result.status}.`;
}

function sendNote(server, slug, text) {
    return api(server, `${stashPath(slug)}/notes`, { method: 'POST', json: { text } });
}

// Files bigger than this go up in pieces (a resumable upload, the same as the web page), so a proxy that limits how big
// one request may be does not refuse them, and a dropped connection costs one piece, not the whole file
const CHUNKED_ABOVE = 8 * 1024 * 1024;
const CHUNK_SIZE = 4 * 1024 * 1024;
const CHUNK_RETRIES = 3;

// Sends a file. Resolves to { ok, status, data } like api(). onProgress(fraction) is called as pieces of a big file arrive.
// name and title replace the file's own name and add a title: a Vault file sends both sealed (see vaultUpload()).
function sendFile(server, slug, file, { onProgress, retryDelayMs = 1000, name = file.name, title = '' } = {}) {
    if (file.size > CHUNKED_ABOVE) return sendInPieces(server, slug, file, { onProgress, retryDelayMs, name, title });
    const headers = { 'X-File-Name': encodeURIComponent(name), 'Content-Type': file.type || 'application/octet-stream' };
    if (title) headers['X-Title'] = encodeURIComponent(title);
    return api(server, `${stashPath(slug)}/files`, { method: 'POST', body: file, headers });
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Start the upload (the server checks the name, size and quotas before any byte is sent), send each piece at the offset
// the server expects, then complete it. A piece that fails is tried again after asking the server where the upload
// stands; one that keeps failing cancels the upload, so nothing is left half done on the server.
async function sendInPieces(server, slug, file, { onProgress, retryDelayMs, name, title }) {
    const started = await api(server, `${stashPath(slug)}/uploads`, { method: 'POST', json: { name, size: file.size, ...(title ? { title } : {}) } });
    if (!started.ok) return started;
    const url = `${stashPath(slug)}/uploads/${encodeURIComponent(started.data.id)}`;
    const piece = Math.min(CHUNK_SIZE, started.data.chunkSize || CHUNK_SIZE);
    let offset = started.data.offset || 0;
    let failures = 0;
    const giveUp = async result => {
        await api(server, url, { method: 'DELETE' });
        return result;
    };
    while (offset < file.size) {
        if (onProgress) onProgress(offset / file.size);
        const sent = await api(server, url, {
            method: 'PATCH',
            body: file.slice(offset, offset + piece),
            headers: { 'Upload-Offset': String(offset), 'Content-Type': 'application/octet-stream' },
        });
        const where = sent.data && typeof sent.data === 'object' && Number.isInteger(sent.data.offset) ? sent.data.offset : null;
        if (sent.ok && where !== null) {
            offset = where;
            failures = 0;
            continue;
        }
        // Not where the server is (a piece got through but its answer was lost): carry on from where it says
        if (sent.status === 409 && where !== null && !sent.data.busy) {
            offset = where;
            continue;
        }
        // Locked, refused or too big: trying again would not help
        const mayPass = sent.status === 0 || sent.status === 409 || sent.status === 429 || sent.status >= 500;
        if (!mayPass || ++failures > CHUNK_RETRIES) return giveUp(sent);
        await pause(retryDelayMs * 2 ** (failures - 1));
        const status = await api(server, url);
        if (status.ok && status.data && Number.isInteger(status.data.offset)) offset = status.data.offset;
    }
    if (onProgress) onProgress(1);
    for (let tries = 0; ; tries++) {
        const done = await api(server, `${url}/complete`, { method: 'POST' });
        if (done.ok || tries >= CHUNK_RETRIES || !(done.status === 0 || done.status >= 500)) return done.ok ? done : giveUp(done);
        await pause(retryDelayMs * 2 ** tries);
    }
}

// ---- Vault stashes ----
// A Vault's notes and files are encrypted in the browser (vault.js, the same file as the stash page's src/views/vault.js;
// test/extension-vault.test.js keeps them identical). The passphrase never leaves the popup. The stash key it opens is a
// non-extractable CryptoKey: like the stash page, it is kept in this extension's IndexedDB for as long as the person chose
// to stay signed in (unless they untick "Keep it open"), so the next popup and the context menu can use it.
// Nothing can read the key out, but anyone using this browser profile can use it until it ends.

const VAULT_HOUR = 60 * 60 * 1000;
const VAULT_KEEP = { '30m': VAULT_HOUR / 2, '2h': 2 * VAULT_HOUR, '12h': 12 * VAULT_HOUR, '24h': 24 * VAULT_HOUR, '7d': 168 * VAULT_HOUR, '30d': 720 * VAULT_HOUR };
const vaultKeyId = (server, slug) => `${server}|${slug}`;

function vaultDb() {
    return new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) return reject(new Error('no storage'));
        const request = indexedDB.open('stashly-vault', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys', { keyPath: 'id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function vaultStore(mode, run) {
    const db = await vaultDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('keys', mode);
        const request = run(tx.objectStore('keys'));
        tx.oncomplete = () => {
            db.close();
            resolve(request && request.result);
        };
        tx.onerror = tx.onabort = () => {
            db.close();
            reject(tx.error);
        };
    });
}

function keepVaultKey(server, slug, key, wrapped, session) {
    const until = Date.now() + (VAULT_KEEP[session] || VAULT_KEEP['24h']);
    return vaultStore('readwrite', store => store.put({ id: vaultKeyId(server, slug), key, wrapped, until })).catch(() => { /* not kept */ });
}

function forgetVaultKey(server, slug) {
    return vaultStore('readwrite', store => store.delete(vaultKeyId(server, slug))).catch(() => { /* nothing kept */ });
}

// The kept key, when it is still in date and belongs to this very vault (a stash made again under the same name has
// other keys, told apart by the wrapped key the server sends)
async function recallVaultKey(server, slug, wrapped) {
    let row = null;
    try {
        row = await vaultStore('readonly', store => store.get(vaultKeyId(server, slug)));
    } catch {
        return null;
    }
    if (row && row.key && row.wrapped === wrapped && row.until > Date.now()) return row.key;
    if (row) forgetVaultKey(server, slug);
    return null;
}

// Asks the server what the stash is: { vault } with the full vault details when it is a Vault this browser may read
// (signed in or unlocked), { locked, vault } when it needs its password or passphrase first, {} for a normal stash.
async function probeStash(server, slug) {
    const result = await api(server, `${stashPath(slug)}/query`, { method: 'POST', json: { limit: 1, offset: 0, preview: false } });
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    if (result.ok) return data.vault ? { vault: data.vault } : {};
    if (result.status === 401 && data.locked) return { locked: true, vault: data.vault || null };
    return { error: result };
}

// A note's text, sealed with the stash key
function sendVaultNote(server, slug, key, text) {
    return globalThis.StashlyVault.encryptRequest(key, 'POST', '/notes', { text })
        .then(json => api(server, `${stashPath(slug)}/notes`, { method: 'POST', json }));
}

// A file sealed in blocks, with its name and type sealed too
async function vaultUpload(server, slug, key, file, options = {}) {
    const prepared = await globalThis.StashlyVault.prepareUpload(key, file, file.name, '');
    return sendFile(server, slug, prepared.file, { ...options, name: prepared.name, title: prepared.title });
}

// How many Vault keys this browser keeps (still in date), and forgetting them all (the settings page)
async function countVaultKeys() {
    try {
        const rows = await vaultStore('readonly', store => store.getAll());
        return (rows || []).filter(row => row.until > Date.now()).length;
    } catch {
        return 0;
    }
}

function forgetAllVaultKeys() {
    return vaultStore('readwrite', store => store.clear()).catch(() => { /* nothing kept */ });
}
