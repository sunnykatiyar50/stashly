// The browser extension in a real browser: Chrome for Testing with the extension loaded, against a real Stashly server.
// It runs what a mock page cannot: the service worker (importScripts, the right-click handler, its IndexedDB), the popup
// as an extension page with its own origin, and reading a picture inside a web page.
//
//   npm run test:e2e
//
// The first run downloads Chrome for Testing (about 150 MB) into .cache/ (ignored by git). Not part of `npm test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { install, resolveBuildId, computeExecutablePath, detectBrowserPlatform, Browser } = require('@puppeteer/browsers');
const puppeteer = require('puppeteer-core');
const V = require('../../src/views/vault');
const { makeApp } = require('../helpers/app');

const root = path.join(__dirname, '..', '..');
const cacheDir = path.join(root, '.cache', 'chrome-for-testing');
const PASS = 'extension e2e passphrase';
// A real 1 x 1 picture, so the popup's preview can draw it
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let browser;
let worker;
let extId;
let server; // http://127.0.0.1:<port> of the Stashly server
let imageSite; // a second site with a picture it only lets its own pages read
const closers = [];

const listen = handler => new Promise(resolve => {
    const srv = http.createServer(handler).listen(0, '127.0.0.1', () => {
        closers.push(() => new Promise(done => srv.close(done)));
        resolve(`http://127.0.0.1:${srv.address().port}`);
    });
});

async function chromePath() {
    const platform = detectBrowserPlatform();
    const buildId = await resolveBuildId(Browser.CHROME, platform, 'stable');
    await install({ browser: Browser.CHROME, buildId, cacheDir });
    return computeExecutablePath({ browser: Browser.CHROME, buildId, cacheDir });
}

// The Chromium build of the extension, as scripts/build-extension.js makes it, plus access to the test servers' host
// (a person grants that on the settings page, which needs a click on the browser's own prompt)
function testExtension() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stashly-ext-'));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.cpSync(path.join(root, 'extension'), dir, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    delete manifest.background.scripts;
    delete manifest.browser_specific_settings;
    manifest.host_permissions = ['http://127.0.0.1/*'];
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return dir;
}

const api = (p, init = {}) => fetch(server + p, init).then(async res => ({ status: res.status, body: await res.json().catch(() => null) }));
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const items = slug => api(`/api/stashes/${slug}/query`, json('POST', { limit: 100 })).then(r => r.body.items);

async function openPopup() {
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extId}/popup.html`);
    await page.waitForFunction(() => !document.getElementById('main').hidden || !document.getElementById('setup').hidden);
    return page;
}

// Opens a stash in the popup and waits for its list
async function openStash(page, slug) {
    await page.evaluate(s => {
        closePicker();
        document.getElementById('stash').value = s;
        openStash();
    }, slug);
    await page.waitForFunction(() => !/Loading|Searching/.test(document.getElementById('notes-info').textContent));
}

test.before(async () => {
    const ctx = makeApp();
    server = await listen(ctx.app);
    // Hotlink protection, as many sites have: the picture is refused to anything but the site's own pages
    imageSite = await listen((req, res) => {
        if (req.url === '/pic.png') {
            if (req.headers.origin) {
                res.writeHead(403);
                return res.end();
            }
            res.writeHead(200, { 'Content-Type': 'image/png' });
            return res.end(PNG);
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!doctype html><title>pictures</title><img id="pic" src="/pic.png">');
    });
    const dir = testExtension();
    browser = await puppeteer.launch({
        executablePath: await chromePath(),
        headless: true,
        pipe: true,
        enableExtensions: [dir],
        args: ['--no-first-run', '--no-default-browser-check'],
    });
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('/background.js'));
    worker = await target.worker();
    extId = new URL(target.url()).host;
    await worker.evaluate(s => chrome.storage.local.set({ server: s, recent: [] }), server);
});

test.after(async () => {
    if (browser) await browser.close();
    for (const close of closers.reverse()) await close();
});

test('the popup reads a long note in full, and adds one from the + form', async () => {
    const slug = 'e2e-plain';
    await api('/api/stashes', json('POST', { slug }));
    const long = 'first line\n' + 'word '.repeat(500) + '\nlast line';
    await api(`/api/stashes/${slug}/notes`, json('POST', { text: long }));
    const page = await openPopup();
    await openStash(page, slug);
    await page.click('.note-toggle');
    const shown = await page.$eval('.note-detail .note-text', node => node.textContent);
    assert.equal(shown, long);
    // + opens the form; Ctrl+Enter adds
    await page.click('#toggle-add');
    await page.type('#text', 'typed in a real popup');
    await page.keyboard.down('Control');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => document.getElementById('status').textContent === 'Added.');
    assert.ok((await items(slug)).some(item => item.text === 'typed in a real popup'));
    await page.close();
});

test('a pasted picture is uploaded, previewed and opened', async () => {
    const slug = 'e2e-plain';
    const page = await openPopup();
    await openStash(page, slug);
    await page.click('#toggle-add');
    await page.evaluate(bytes => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
        document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...PNG]);
    await page.waitForFunction(() => /^Added pasted-.*\.png\.$/.test(document.getElementById('status').textContent));
    const file = (await items(slug)).find(item => item.kind === 'file');
    assert.match(file.fileName, /^pasted-[\d-]+\.png$/);
    // The preview: fetched with the extension's access to the server, and drawn
    await page.waitForSelector('.note-toggle');
    const toggles = await page.$$('.note-toggle');
    await toggles[0].click();
    await page.waitForFunction(() => { const img = document.querySelector('.file-preview'); return img && img.complete && img.naturalWidth === 1; });
    // Open: the file in a new tab, from the server
    const opened = browser.waitForTarget(t => t.url().startsWith(`${server}/api/stashes/${slug}/files/`));
    await page.evaluate(() => [...document.querySelectorAll('.note-detail button')].find(b => b.textContent === 'Open').click());
    assert.ok(await opened);
    await page.close();
});

test('right-clicking a picture sends the file, read inside the page when the site refuses everyone else', async () => {
    const slug = 'e2e-pictures';
    await api('/api/stashes', json('POST', { slug }));
    const site = await browser.newPage();
    await site.goto(`${imageSite}/`);
    const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url: `${url}/` }))[0].id, imageSite);
    await worker.evaluate((s, src, id, url) => sendFromMenu({ menuItemId: `stashly-send:${s}`, mediaType: 'image', srcUrl: src, frameId: 0, pageUrl: url }, { id }), slug, `${imageSite}/pic.png`, tabId, imageSite);
    const title = await worker.evaluate(() => chrome.action.getTitle({}));
    assert.equal(title, `Sent the picture to ${slug}`);
    const [file] = await items(slug);
    assert.equal(file.kind, 'file');
    assert.equal(file.fileName, 'pic.png');
    assert.equal(file.fileSize, PNG.length);
    // A picture that cannot be read at all: its address is sent instead
    await worker.evaluate((s, src, id) => sendFromMenu({ menuItemId: `stashly-send:${s}`, mediaType: 'image', srcUrl: src, frameId: 0 }, { id }), slug, `${imageSite}/missing.png`, tabId);
    assert.ok((await items(slug)).some(item => item.text === `${imageSite}/missing.png`));
    await site.close();
});

test('a Vault: unlocked in the popup, its key kept in the extension, used again by the next popup and by the service worker', async () => {
    const slug = 'e2e-vault';
    const made = await V.createVault(PASS);
    await api('/api/stashes', json('POST', { slug, password: made.authKey, vault: made.vault }));
    let page = await openPopup();
    await openStash(page, slug);
    await page.waitForFunction(() => !document.getElementById('unlock-form').hidden && document.getElementById('password').placeholder === 'Passphrase');
    await page.type('#password', PASS);
    await page.evaluate(() => document.getElementById('unlock-form').requestSubmit());
    await page.waitForFunction(() => document.getElementById('notes-info').textContent.includes('Vault'), { timeout: 30000 });
    await page.click('#toggle-add');
    await page.type('#text', 'vault note from a real popup');
    await page.click('#add');
    await page.waitForFunction(() => document.getElementById('status').textContent === 'Added.');
    // A pasted picture is sealed too, and the preview decrypts it
    await page.evaluate(bytes => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
        document.getElementById('text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...PNG]);
    await page.waitForFunction(() => /^Added pasted-/.test(document.getElementById('status').textContent));
    await page.close();

    // The next popup opens it with the kept key: no passphrase
    page = await openPopup();
    await openStash(page, slug);
    assert.equal(await page.$eval('#unlock-form', form => form.hidden), true);
    const titles = await page.$$eval('.note-title', nodes => nodes.map(n => n.textContent));
    assert.ok(titles.includes('vault note from a real popup'));
    const toggles = await page.$$('.note-toggle');
    await toggles[0].click();
    await page.waitForFunction(() => { const img = document.querySelector('.file-preview'); return img && img.complete && img.naturalWidth === 1; });
    await page.close();

    // The service worker reads the same key from IndexedDB and seals what it sends
    await worker.evaluate(s => sendFromMenu({ menuItemId: `stashly-send:${s}`, selectionText: 'sent by the service worker' }), slug);
    assert.equal(await worker.evaluate(() => chrome.action.getTitle({})), `Sent to ${slug}`);
    // The server holds only ciphertext (the list needs the stash unlocked: read it with the key made from the passphrase)
    const agentCookie = await fetch(`${server}/api/stashes/${slug}/unlock`, json('POST', { password: made.authKey, session: '24h' })).then(r => r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '));
    const listing = await fetch(`${server}/api/stashes/${slug}/query`, { ...json('POST', { limit: 100, preview: false }), headers: { 'Content-Type': 'application/json', Cookie: agentCookie } }).then(r => r.text());
    assert.ok(!listing.includes('vault note') && !listing.includes('service worker') && !listing.includes('pasted-'));
    assert.equal(JSON.parse(listing).items.length, 3);
});

test('the settings page: theme and popup size reach the popup, and the shortcut button opens Chrome\'s shortcuts page', async () => {
    const options = await browser.newPage();
    await options.goto(`chrome-extension://${extId}/options.html`);
    await options.waitForFunction(() => document.getElementById('server-state').textContent.startsWith('✓'));
    await options.click('input[name="theme"][value="dark"]');
    await options.click('input[name="popupSize"][value="large"]');
    await options.waitForFunction(() => /Popup size/.test(document.getElementById('status').textContent));
    const shortcuts = browser.waitForTarget(t => t.url().startsWith('chrome://extensions/shortcuts'));
    await options.click('#shortcut-page');
    assert.ok(await shortcuts);
    const page = await openPopup();
    const look = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, width: document.body.getBoundingClientRect().width }));
    assert.deepEqual(look, { theme: 'dark', width: 520 });
    await page.close();
    await options.close();
});
