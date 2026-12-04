const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');
// launch.js also works as a CommonJS module, so its decision can be tested here
const { target, KEY } = require('../src/views/launch.js');

const storageWith = value => ({ getItem: key => (key === KEY ? value : null) });

test('a launch from the installed app opens the last stash', () => {
    assert.equal(target('?source=pwa', storageWith('my-stash-name')), 'my-stash-name');
    assert.equal(target('?source=pwa&x=1', storageWith('abcd')), 'abcd');
    assert.equal(target('?x=1&source=pwa', storageWith('abcd')), 'abcd');
});

test('an ordinary visit to the home page is never redirected', () => {
    for (const search of ['', '?', '?source=web', '?source=pwa2', '?resource=pwa', '?x=source=pwa']) {
        assert.equal(target(search, storageWith('my-stash-name')), null, search);
    }
});

test('nothing is opened when there is no last stash, or storage cannot be read', () => {
    assert.equal(target('?source=pwa', storageWith(null)), null);
    assert.equal(target('?source=pwa', { getItem() { throw new Error('blocked'); } }), null);
    assert.equal(target('?source=pwa', undefined), null);
});

test('only a well-formed stash name is ever followed', () => {
    for (const bad of ['', 'abc', 'has space', 'UPPER', '../admin', 'a/b', 'javascript:alert(1)', 'x'.repeat(65), '//evil.com', '<script>']) {
        assert.equal(target('?source=pwa', storageWith(bad)), null, bad);
    }
    assert.equal(target('?source=pwa', storageWith('ok_name-1')), 'ok_name-1');
    assert.equal(target('?source=pwa', storageWith('x'.repeat(64))), 'x'.repeat(64));
});

test('the installed app starts through the launch address, and the home page loads the redirect first', async () => {
    const { app } = makeApp();
    const manifest = JSON.parse((await request(app).get('/manifest.webmanifest').expect(200)).text);
    assert.equal(manifest.start_url, '/?source=pwa');
    assert.ok(manifest.start_url.startsWith(manifest.scope));

    // The launch address is the home page, and launch.js comes before the page's own scripts (in the head)
    // (the asset addresses carry ?v=<hash>; dropped here, the check is about the address)
    const page = (await request(app).get('/?source=pwa').expect(200)).text.replace(/\?v=[0-9a-f]+"/g, '"');
    const head = page.slice(0, page.indexOf('</head>'));
    assert.match(head, /<script src="\/launch\.js"><\/script>/);
    const js = await request(app).get('/launch.js').expect(200);
    assert.match(js.headers['content-type'], /javascript/);
});

test('the stash page remembers the last stash, and forgets it on logout, exit or when it is gone', async () => {
    const { app } = makeApp();
    const html = (await request(app).get('/s/anything').expect(200)).text.replace(/\?v=[0-9a-f]+"/g, '"');
    assert.match(html, /<script src="\/pwa\.js"><\/script>/);
    const pwa = (await request(app).get('/pwa.js').expect(200)).text;
    assert.match(pwa, /sl_last_stash/);
    // The page's own script comes in several parts (stash-core.js ... stash.js); check them all
    const parts = [...html.matchAll(/<script src="(\/stash[\w-]*\.js)"><\/script>/g)].map(match => match[1]);
    assert.ok(parts.length > 1 && parts[parts.length - 1] === '/stash.js', 'stash.js starts the page, so it loads last');
    let stash = '';
    for (const part of parts) stash += (await request(app).get(part).expect(200)).text + '\n';
    assert.match(stash, /StashlyLast\.set\(slug\)/);
    assert.match(stash, /StashlyLast\.clear\(slug\)/);
});

// ---- a default stash for this device ----

const { DEFAULT_KEY, STARTED_KEY } = require('../src/views/launch.js');
const stores = ({ last = null, preferred = null, started = false } = {}) => ({
    local: { getItem: key => (key === KEY ? last : key === DEFAULT_KEY ? preferred : null) },
    session: { getItem: key => (key === STARTED_KEY && started ? '1' : null) },
});

test('the installed app opens the default stash, ahead of the last one', () => {
    const { local, session } = stores({ last: 'last-stash', preferred: 'my-default' });
    assert.equal(target('?source=pwa', local, session), 'my-default');
    assert.equal(target('?source=pwa', stores({ last: 'last-stash' }).local), 'last-stash');
});

test('a new tab on the home page opens the default stash, once', () => {
    const fresh = stores({ preferred: 'my-default' });
    assert.equal(target('', fresh.local, fresh.session), 'my-default');
    // The tab has shown a Stashly page already (Home in the menu, Back): the home page is shown as it is
    const started = stores({ preferred: 'my-default', started: true });
    assert.equal(target('', started.local, started.session), null);
});

test('an ordinary visit is never redirected without a default, or without a session to tell whether the tab has started', () => {
    const noDefault = stores({ last: 'last-stash' });
    assert.equal(target('', noDefault.local, noDefault.session), null);
    assert.equal(target('', stores({ preferred: 'my-default' }).local), null);
    assert.equal(target('', stores({ preferred: 'my-default' }).local, { getItem() { throw new Error('blocked'); } }), 'my-default');
});

test('a default that is not a well-formed stash name is ignored, and the last stash is used instead', () => {
    for (const bad of ['', 'abc', 'UPPER', '../admin', '//evil.com', 'a b c d', '<script>', 'x'.repeat(65)]) {
        const { local, session } = stores({ last: 'last-stash', preferred: bad });
        assert.equal(target('', local, session), null, bad);
        assert.equal(target('?source=pwa', local, session), 'last-stash', bad);
    }
});

test('the home page redirects only from its own address, never from My stashes (/account), which is the same page', async () => {
    const js = require('node:fs').readFileSync(require.resolve('../src/views/launch.js'), 'utf8');
    assert.match(js, /pathname === '\/'/);
    assert.match(js, /home \? target\(/);
});

test('the stash page offers "open this stash when I start Stashly", and the default follows a rename and goes when the stash does', async () => {
    const { app } = makeApp();
    const html = (await request(app).get('/s/anything').expect(200)).text;
    assert.match(html, /data-option="startpage"/);
    assert.match(html, /id="defaultStashInput"/);
    const pwa = (await request(app).get('/pwa.js').expect(200)).text;
    assert.match(pwa, /sl_default_stash/);
    // Run pwa.js against a small fake browser to see the three things happen
    const values = {};
    const local = { getItem: k => (k in values ? values[k] : null), setItem: (k, v) => { values[k] = String(v); }, removeItem: k => { delete values[k]; } };
    const session = {};
    const window = { };
    new Function('window', 'localStorage', 'sessionStorage', 'navigator', 'location', pwa)(window, local, { setItem: (k, v) => { session[k] = v; } }, {}, { protocol: 'http:', hostname: 'x' });
    assert.equal(session.sl_started, '1', 'any Stashly page marks the tab as started');
    window.StashlyDefault.set('first-stash');
    assert.equal(window.StashlyDefault.get(), 'first-stash');
    window.StashlyRenamed('first-stash', 'second-stash');
    assert.equal(window.StashlyDefault.get(), 'second-stash');
    window.StashlyDefault.clear('other-stash');
    assert.equal(window.StashlyDefault.get(), 'second-stash', 'only the stash that is the default can clear it');
    window.StashlyForget('second-stash');
    assert.equal(window.StashlyDefault.get(), '', 'a deleted or expired stash is no longer the default');
});
