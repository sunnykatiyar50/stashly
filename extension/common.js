// Shared by the popup, the options page and the background script.
// Firefox has `browser`; Chrome's `chrome` returns promises in Manifest V3, so either works the same way here.
const ext = globalThis.browser || globalThis.chrome;

const RECENT_LIMIT = 5;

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
    const next = [slug, ...recent.filter(s => s !== slug)].slice(0, RECENT_LIMIT);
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
function sendFile(server, slug, file, { onProgress, retryDelayMs = 1000 } = {}) {
    if (file.size > CHUNKED_ABOVE) return sendInPieces(server, slug, file, { onProgress, retryDelayMs });
    return api(server, `${stashPath(slug)}/files`, {
        method: 'POST',
        body: file,
        headers: { 'X-File-Name': encodeURIComponent(file.name), 'Content-Type': file.type || 'application/octet-stream' },
    });
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Start the upload (the server checks the name, size and quotas before any byte is sent), send each piece at the offset
// the server expects, then complete it. A piece that fails is tried again after asking the server where the upload
// stands; one that keeps failing cancels the upload, so nothing is left half done on the server.
async function sendInPieces(server, slug, file, { onProgress, retryDelayMs }) {
    const started = await api(server, `${stashPath(slug)}/uploads`, { method: 'POST', json: { name: file.name, size: file.size } });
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
