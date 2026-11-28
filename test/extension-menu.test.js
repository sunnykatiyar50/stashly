// The extension's background script: menu rebuilds never overlap, and the toolbar mark is cleared even when the script was
// stopped before its timer fired. Run with a fake browser API that, like Chrome, refuses a menu id that already exists.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'extension', name), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function fakeBrowser({ recent = [], stored = {} } = {}) {
    const store = { recent, ...stored };
    const listeners = { installed: [], startup: [], changed: [], clicked: [] };
    const ids = new Set();
    const errors = [];
    const badge = { text: 'old', title: 'old' };
    const browser = {
        storage: {
            local: {
                get: async keys => Object.fromEntries([].concat(keys).filter(k => k in store).map(k => [k, store[k]])),
                set: async values => { Object.assign(store, values); },
                remove: async key => { delete store[key]; },
            },
            onChanged: { addListener: fn => listeners.changed.push(fn) },
        },
        contextMenus: {
            // As in the browser: the menu is cleared when asked, and the answer comes later, so two rebuilds started together
            // would both clear first and then both add
            removeAll: () => { ids.clear(); return tick(); },
            create: item => {
                if (ids.has(item.id)) { errors.push(item.id); throw new Error(`Cannot create item with duplicate id ${item.id}`); }
                ids.add(item.id);
            },
            onClicked: { addListener: fn => listeners.clicked.push(fn) },
        },
        action: {
            setBadgeText: async ({ text }) => { badge.text = text; },
            setTitle: async ({ title }) => { badge.title = title; },
            setBadgeBackgroundColor: async () => {},
        },
        runtime: {
            onInstalled: { addListener: fn => listeners.installed.push(fn) },
            onStartup: { addListener: fn => listeners.startup.push(fn) },
        },
    };
    return { browser, store, listeners, ids, errors, badge };
}

function run(fake) {
    const context = vm.createContext({ browser: fake.browser, setTimeout, console: { error: () => {} }, URL, fetch: async () => { throw new Error('no network'); } });
    vm.runInContext(read('common.js'), context);
    vm.runInContext(read('background.js'), context);
    return context;
}

test('two quick changes to the recent stashes rebuild the menu one after the other, with no duplicate ids', async () => {
    const fake = fakeBrowser({ recent: ['one', 'two'] });
    run(fake);
    fake.store.recent = ['three', 'one', 'two'];
    for (const fn of fake.listeners.changed) fn({ recent: {} }, 'local');
    for (const fn of fake.listeners.changed) fn({ recent: {} }, 'local');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(fake.errors, []);
    assert.deepEqual([...fake.ids].sort(), ['stashly-send', 'stashly-send:one', 'stashly-send:three', 'stashly-send:two']);
});

test('a toolbar mark whose time is up is cleared when the background script starts again', async () => {
    const due = fakeBrowser({ stored: { badgeClearAt: Date.now() - 1000 } });
    run(due);
    await tick();
    assert.deepEqual(due.badge, { text: '', title: 'Stashly' });
    assert.equal('badgeClearAt' in due.store, false);

    // Still within its time: left alone
    const fresh = fakeBrowser({ stored: { badgeClearAt: Date.now() + 60000 } });
    run(fresh);
    await tick();
    assert.equal(fresh.badge.text, 'old');
});
