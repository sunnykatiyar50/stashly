// Settings is personal (My account, MCP); the server's settings are their own page under Admin: /admin/settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const { makeApp } = require('./helpers/app');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('/settings and /admin/settings are served, and the admin menus link to the second', async () => {
    const ctx = makeApp();
    for (const url of ['/settings', '/admin/settings']) {
        const res = await request(ctx.app).get(url).expect(200);
        assert.match(res.text, /id="settingsFields"/);
    }
    assert.ok(read('src/views/admin-nav.js').includes("href: '/admin/settings'"), 'the menu every page shows');
    assert.ok(read('src/views/admin.html').includes('href="/admin/settings"'), 'the admin page\'s own menu');
    assert.ok(read('src/views/admin.js').includes("location.replace('/admin/settings')"), 'the old #/settings address');
});

test('the personal page has My account and MCP tabs, and the server page has the server groups', () => {
    const script = read('src/views/settings.js');
    assert.ok(script.includes("location.pathname === '/admin/settings'"));
    assert.ok(script.includes("var MCP_TAB = 'MCP'"));
    // The server's tab for the stashes is called Stash rules, so it is not mistaken for Admin > Stashes
    const groups = new Set([...read('src/utils/settings.js').matchAll(/group: '([^']+)'/g)].map(m => m[1]));
    assert.ok(groups.has('Stash rules'));
    assert.ok(!groups.has('Stashes'));
    // The tokens live in their own section, not inside the account forms
    const html = read('src/views/settings.html');
    assert.ok(html.indexOf('id="mcpSection"') > html.indexOf('id="passwordSection"'));
    assert.ok(html.includes('id="stateNotAdmin"'));
});

test('the two "who can create stashes" settings sit together, and each setting shows a short line with the full text as a tooltip', () => {
    const keys = [...read('src/utils/settings.js').matchAll(/^    (\w+): \{\r?\n        group: 'Stash rules'/gm)].map(m => m[1]);
    assert.equal(keys.indexOf('requireAdminToCreate') - keys.indexOf('requireLoginToCreate'), 1, 'signed-in first, then admin, side by side');
    const script = read('src/views/settings.js');
    assert.ok(script.includes('function shortHelp('));
    assert.ok(script.includes('label.title = field.help'), 'the full help is the tooltip');
    assert.ok(script.includes("info.setAttribute('aria-label', 'More about '"), 'and an "i" opens it on a touch screen');
});
