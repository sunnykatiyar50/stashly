// The extension's settings (extension/common.js): bad or old values fall back to the defaults, and the pages that use
// them load what they need.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// common.js is a plain browser script: run it with a fake extension storage and <html> element
function loadCommon() {
    const store = {};
    const html = { dataset: {} };
    const chrome = {
        storage: { local: { get: async keys => Object.fromEntries([].concat(keys).filter(k => k in store).map(k => [k, store[k]])), set: async o => Object.assign(store, o) } },
    };
    const context = vm.createContext({ chrome, document: { documentElement: html }, URL, console });
    vm.runInContext(read('extension/common.js'), context);
    return { context, store, html };
}

test('settings keep only known choices and fall back to the defaults', () => {
    const { context } = loadCommon();
    const clean = vm.runInContext('cleanPrefs', context);
    const defaults = vm.runInContext('PREF_DEFAULTS', context);
    assert.deepEqual({ ...clean(null) }, { ...defaults });
    assert.deepEqual({ ...clean('nonsense') }, { ...defaults });
    const mixed = clean({ theme: 'dark', listLimit: 7, startWith: 'add', contextMenu: 'yes', keepVault: false, extra: 1 });
    assert.equal(mixed.theme, 'dark');
    assert.equal(mixed.listLimit, defaults.listLimit);
    assert.equal(mixed.startWith, 'add');
    assert.equal(mixed.contextMenu, true);
    assert.equal(mixed.keepVault, false);
    assert.equal(mixed.extra, undefined);
});

test('saving a setting keeps the others, and the recent list follows its length setting', async () => {
    const { context, store } = loadCommon();
    await vm.runInContext('savePrefs({ theme: "light" })', context);
    await vm.runInContext('savePrefs({ recentLimit: 3 })', context);
    assert.equal(store.prefs.theme, 'light');
    assert.equal(store.prefs.recentLimit, 3);
    for (const slug of ['a', 'b', 'c', 'd']) await vm.runInContext(`rememberStash(${JSON.stringify(slug)})`, context);
    assert.deepEqual([...store.recent], ['d', 'c', 'b']);
});

test('the popup size is set on <html> for compact and large, and removed for normal', () => {
    const { context, html } = loadCommon();
    const apply = vm.runInContext('applySize', context);
    apply('large');
    assert.equal(html.dataset.size, 'large');
    apply('normal');
    assert.equal(html.dataset.size, undefined);
    assert.equal(vm.runInContext('cleanPrefs({ popupSize: "huge" }).popupSize', context), 'normal');
    const css = read('extension/ui.css');
    assert.match(css, /:root\[data-size="compact"\]/);
    assert.match(css, /:root\[data-size="large"\]/);
    // Browsers cap a popup at 800 px wide
    const large = css.match(/:root\[data-size="large"\] \{[^}]*--popup-width: (\d+)px/);
    assert.ok(large && Number(large[1]) <= 800);
});

test('the theme is set on <html> for light and dark, and removed for auto', () => {
    const { context, html } = loadCommon();
    const apply = vm.runInContext('applyTheme', context);
    apply('dark');
    assert.equal(html.dataset.theme, 'dark');
    apply('auto');
    assert.equal(html.dataset.theme, undefined);
    // The stylesheet has a rule for each
    const css = read('extension/ui.css');
    assert.match(css, /:root\[data-theme="dark"\]/);
    assert.match(css, /:root:not\(\[data-theme\]\)/);
});

test('the settings page exports no secrets and the popup opens it', () => {
    const options = read('extension/options.js');
    // The export holds the server, the recent stashes and the settings, nothing else
    assert.match(options, /const file = \{ kind: EXPORT_KIND, version: 1, exportedAt: [^,]+, server, recent, prefs \};/);
    assert.match(read('extension/popup.html'), /id="open-settings"/);
    assert.match(read('extension/popup.js'), /\$\('open-settings'\)\.addEventListener\('click', \(\) => ext\.runtime\.openOptionsPage\(\)\)/);
});
