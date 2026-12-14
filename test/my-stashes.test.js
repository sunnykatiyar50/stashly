// My stashes: two lists (the stashes you own, the ones you follow) in compact, wide rows, with a settings gear on each stash you own that
// opens the stash on its Options. Also: the Options side list is left-aligned, and Extend from Options opens on top of Options.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const page = async (ctx, url) => (await request(ctx.app).get(url).expect(200)).text;

test('the page has four lists by what you can do, with counts, and the empty message for none', async () => {
    const html = await page(makeApp({ adminPassword: 'admin-pass-123' }), '/account');
    assert.match(html, /<section id="ownedGroup" class="stash-group hidden"[^>]*>\s*<h2 id="ownedTitle" class="group-title">Created by You <span id="ownedCount"/);
    assert.match(html, /<ul id="ownedList" class="follow-list"/);
    assert.match(html, /<section id="editGroup" class="stash-group hidden"[^>]*>\s*<h2 id="editTitle" class="group-title">Shared: Can Edit <span id="editCount"/);
    assert.match(html, /<section id="viewGroup" class="stash-group hidden"[^>]*>\s*<h2 id="viewTitle" class="group-title">Shared: View Only <span id="viewCount"/);
    assert.match(html, /<section id="lockedGroup" class="stash-group hidden"[^>]*>\s*<h2 id="lockedTitle" class="group-title">Password Required <span id="lockedCount"/);
    for (const name of ['edit', 'view', 'locked']) assert.match(html, new RegExp(`<ul id="${name}List" class="follow-list"`));
    // The stashes you own first, then what you can edit, the read-only ones, and the ones that need the password again
    const order = ['ownedGroup', 'editGroup', 'viewGroup', 'lockedGroup', 'followEmpty'].map(id => html.indexOf(`id="${id}"`));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('stashes are listed by what you can do; the name opens the stash, and Settings, Pin and Unfollow are in its "..." menu', async () => {
    const js = await page(makeApp({ adminPassword: 'admin-pass-123' }), '/account.js');
    assert.match(js, /fillGroup\('owned', sortStashes\(rest\.filter\(function \(stash\) \{ return stash\.owned; \}\)\)\)/);
    assert.match(js, /fillGroup\('edit', [^\n]*stash\.role === 'full'/);
    assert.match(js, /fillGroup\('view', [^\n]*stash\.role === 'view'/);
    assert.match(js, /fillGroup\('locked', [^\n]*stash\.needsPassword/);
    assert.match(js, /\$\(name \+ 'Group'\)\.classList\.toggle\('hidden', stashes\.length === 0\)/);
    // The name is the link that opens the stash (no separate Open button); a stash that needs the password is not a link
    assert.match(js, /var open = make\('a', nameClass \+ ' row-link', shown\);\s*open\.href = '\/s\/' \+ encodeURIComponent\(stash\.slug\);/);
    assert.doesNotMatch(js, /'Open'\)/);
    // Settings opens the stash on its Options, only for a stash you own
    assert.match(js, /if \(stash\.owned\) \{\s*items\.push\(\{ label: 'Stash Settings', icon: \[[^\]]*\], ariaLabel: 'Stash Settings for ' \+ shown, onClick: function \(\) \{ location\.href = '\/s\/' \+ encodeURIComponent\(stash\.slug\) \+ '#options'; \} \}\);/);
    // The green Owner tag stays; Unfollow (red) only for stashes someone else made, after a divider
    // The Owner chip is left out of the "Created by You" group (the heading says it), and kept in a group of your own
    assert.match(js, /if \(stash\.owned && !hideOwner\) id\.appendChild\(make\('span', 'chip owner-chip', 'Owner'\)\)/);
    assert.match(js, /buildRow\(stash, name === 'owned'\)/);
    assert.match(js, /if \(!stash\.owned\) \{\s*if \(items\.length\) items\.push\(null\);\s*items\.push\(\{ label: 'Unfollow', icon: \[[^\]]*\], danger: true/);
    // Pinning says which way it will go, and a pinned stash wears a Pinned tag
    assert.match(js, /U\.menuButton\(rowMenu\(stash\), 'More actions for ' \+ shown\)/);
    assert.match(js, /label: stash\.pinned \? 'Unpin from sidebar' : 'Pin to sidebar'/);
    assert.match(js, /slot\(stash\.pinned \? iconChip\('pinned-chip', PIN_ICON, 'Pinned to the sidebar'\) : null\)/);
    assert.doesNotMatch(js, /pin-button|GEAR_ICON/);
    // The name's click area covers the row, with the menu above it
    const css = await page(makeApp(), '/styles.css');
    assert.match(css, /\.row-link::after \{ content: ""; position: absolute; inset: 0;/);
    assert.match(css, /\.stash-row \.row-actions \{ position: relative; z-index: 1; \}/);
});

test('"Copy from clipboard to stash" is a menu item on each stash, like the switch in its Options, and the row says where it saves', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const js = await page(ctx, '/account.js');
    // Offered only when the admin allows the feature, and only for a stash you can add to
    assert.match(js, /if \(clipboardAllowed && canTakeClipboard\(stash\)\) \{/);
    assert.match(js, /return !stash\.needsPassword && \(stash\.owned \|\| stash\.role === 'full'\);/);
    // One switch per stash for this browser: on makes it the stash and turns saving on; off turns this browser off only
    assert.match(js, /\{ label: 'Stop copying from clipboard to this stash', icon: CLIPBOARD_PATHS\.concat\(\[[^\]]*\]\), onClick: function \(\) \{ stopSavingClipboard\(stash\); \} \}/);
    assert.match(js, /\{ label: 'Copy from clipboard to stash', icon: CLIPBOARD_PATHS, onClick: function \(\) \{ saveClipboardHere\(stash\); \} \}/);
    assert.match(js, /C\.turnOn\(stash\.slug\)/);
    assert.match(js, /function stopSavingClipboard\(stash\) \{\s*window\.StashlyClipboard\.turnOff\(\);/);
    // A browser that cannot read the clipboard can still choose where the others save it
    assert.match(js, /if \(!C\.supported\(\)\) \{[\s\S]*?C\.setTarget\(stash\.slug\)/);
    // The stash it saves to says so on its clipboard icon (hover), and whether this browser is saving
    assert.match(js, /var text = savingHere\(stash\) \? 'Saving your copied text here'/);
    assert.match(js, /: 'Your copied text is saved here · off in this browser';/);
    assert.match(js, /window\.addEventListener\('stashly-clipboard', function \(\) \{ paintClipboard\(\); loadList\(\); \}\)/);
    // The list is left alone while a menu is open, so the rows do not move under it
    assert.match(js, /if \(U\.isMenuOpen\(\)\) return Promise\.resolve\(\);/);

    // No separate card on the page any more
    const html = await page(ctx, '/account');
    assert.doesNotMatch(html, /clipboardCard|clipboardToggle|clipboardStash/);
    const css = await page(ctx, '/styles.css');
    // The words are a tooltip now, not a line under the name
    assert.doesNotMatch(css, /\.stash-note/);
    assert.doesNotMatch(js, /stash-note/);
});

test('a signed-in user sees which of their stashes is the clipboard default in the list', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const admin = request.agent(ctx.app);
    await admin.post('/api/auth/login').send({ username: 'admin', password: 'admin-pass-123' }).expect(200);
    await admin.post('/api/stashes').send({ slug: 'first-clipboard-stash' }).expect(201);
    await admin.post('/api/stashes').send({ slug: 'second-clipboard-stash' }).expect(201);
    const flags = async () => Object.fromEntries((await admin.get('/api/me/stashes').expect(200)).body.stashes.map(s => [s.slug, s.clipboardTarget]));
    assert.deepEqual(await flags(), { 'first-clipboard-stash': false, 'second-clipboard-stash': false });
    await admin.put('/api/me/clipboard').send({ slug: 'second-clipboard-stash' }).expect(200);
    assert.deepEqual(await flags(), { 'first-clipboard-stash': false, 'second-clipboard-stash': true });
    // Choosing another moves it; choosing none clears it
    await admin.put('/api/me/clipboard').send({ slug: 'first-clipboard-stash' }).expect(200);
    assert.deepEqual(await flags(), { 'first-clipboard-stash': true, 'second-clipboard-stash': false });
    await admin.put('/api/me/clipboard').send({ slug: null }).expect(200);
    assert.deepEqual(await flags(), { 'first-clipboard-stash': false, 'second-clipboard-stash': false });
});

test('the rows are one wide compact line, and two lines on a phone', async () => {
    const css = await page(makeApp(), '/styles.css');
    assert.match(css, /#viewAccount > \* \{ width: 100%; max-width: 1100px; margin-inline: auto; \}/);
    // Two lines: the name and chips, then the facts under it; the note about copied text and the buttons on the right
    // Small green icons after the name; the facts under them, or in a column of their own from 900px
    assert.match(css, /\.stash-row \.chip\[data-tip\] \{[^}]*background: var\(--success-soft\); color: var\(--success\);/);
    assert.match(css, /\.stash-row \{ display: grid; grid-template-columns: minmax\(0, 1fr\) auto; grid-template-areas: "id actions" "meta actions";[^}]*padding: 8px 14px; min-height: 48px; \}/);
    assert.match(css, /@media \(min-width: 900px\) \{\s*\.stash-row \{ grid-template-columns: minmax\(0, 1\.2fr\) minmax\(0, 1fr\) auto; grid-template-areas: "id meta actions";/);
    assert.match(css, /\.stash-meta \{ grid-area: meta;/);
    // The old roomy cards are gone
    assert.doesNotMatch(css, /#viewAccount \.follow-item \{ padding: 18px 22px/);
    const phone = css.slice(css.indexOf('.stash-row { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "id actions" "meta meta";'));
    assert.match(phone, /grid-template-areas: "id actions" "meta meta";/);
    assert.match(css, /\.group-title \{[^}]*text-transform: uppercase/);
});

test('a stash opens on its Options for #options (or #options=group), once it has loaded and the page is ready, and the address is cleaned', async () => {
    const ctx = makeApp();
    const options = await page(ctx, '/stash-options.js');
    assert.match(options, /\/\^#options\(\?:=\(\[a-z\]\+\)\)\?\$\/\.exec\(location\.hash\)/);
    assert.match(options, /history\.replaceState\(null, '', location\.pathname \+ location\.search\)/);
    // After the first load, and not before back.js is watching dialogs (so Back closes Options instead of leaving the page)
    assert.match(options, /document\.readyState === 'loading'\) document\.addEventListener\('DOMContentLoaded', function \(\) \{ openOptions\(found\[1\]\); \}\)/);
    const load = await page(ctx, '/stash-load.js');
    assert.match(load, /if \(P\.openOptionsFromAddress\) P\.openOptionsFromAddress\(\);/);
    // #options is not a share link, so the page's own first batch of clips is still used
    assert.match(load, /!\/\^#options\(=\[a-z\]\+\)\?\$\/\.test\(location\.hash\)/);
});

test('the Options side list starts at the left: icon and label are not centred', async () => {
    const css = await page(makeApp(), '/styles.css');
    assert.match(css, /\.opt-nav-item \{ display: flex; align-items: center; justify-content: flex-start; gap: 10px; width: 100%;/);
});

test('Extend in Options opens on top of Options, so Cancel comes back to it', async () => {
    const options = await page(makeApp(), '/stash-options.js');
    assert.match(options, /\$\('optExtendButton'\)\.addEventListener\('click', openExtend\);/);
    assert.doesNotMatch(options, /\$\('optionsDialog'\)\.close\(\);\s*openExtend\(\)/);
});

test('the Options dialog keeps one size whichever group is open: fixed width and a fixed content height, changing only with the window', async () => {
    const css = await page(makeApp(), '/styles.css');
    assert.match(css, /#optionsDialog \{ width: min\(780px, calc\(100vw - 24px\)\); \}/);
    // A fixed height, not a minimum and maximum that the content moves between
    assert.match(css, /\.opt-scroll \{ min-width: 0; height: min\(62vh, 480px\); overflow-y: auto;/);
    assert.doesNotMatch(css, /\.opt-scroll \{[^}]*(?:min|max)-height/);
    // The same on a phone
    assert.match(css, /\.opt-scroll \{ height: min\(64vh, 520px\); \}/);
});

test('the stash your clipboard is saved to wears a clipboard icon, green while this browser is saving to it', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const js = await page(ctx, '/account.js');
    assert.match(js, /var CLIPBOARD_ICON = '<svg/);
    assert.match(js, /iconChip\('clip-chip' \+ \(savingHere\(stash\) \? ' on' : ''\), CLIPBOARD_ICON, clipText\)/);
    const css = await page(ctx, '/styles.css');
    assert.match(css, /\.chip\.clip-chip\.on \{ background: var\(--success-soft\); color: var\(--success\); \}/);
});

test('the Expiring soon tile shows the stash that ends next, and its time, when nothing ends within a day', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const js = await page(ctx, '/account.js');
    const html = await page(ctx, '/account');
    assert.ok(html.includes('id="uExpiringLabel"'));
    assert.match(js, /\$\('uExpiringLabel'\)\.textContent = 'Next to expire';/);
    assert.match(js, /\$\('uExpiring'\)\.textContent = U\.expiryText\(next\.expiresAt, \{ prefix: '' \}\);/);
    assert.match(js, /\$\('uExpiringSub'\)\.textContent = next\.label \|\| next\.slug;/);
    // With stashes ending within a day it is still the count, and the amber glow only then
    assert.match(js, /\$\('uExpiring'\)\.textContent = soon\.length;/);
    assert.match(js, /toggle\('lit', soon\.length > 0\)/);
});

test('the owner can rename a stash (its display name) from the "..." menu on Home', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const js = await page(ctx, '/account.js');
    const html = await page(ctx, '/account');
    assert.ok(html.includes('id="renameStashDialog"') && html.includes('id="renameStashForm"') && html.includes('id="renameStashName"'));
    assert.match(js, /if \(stash\.owned && !stash\.needsPassword\) \{\s*items\.push\(\{ label: 'Rename', icon: RENAME_ICON,/);
    assert.match(js, /\/display-name', \{ method: 'PUT', body: \{ name: \$\('renameStashName'\)\.value \} \}/);
    assert.match(js, /StashlyAccountNav\.refreshPins\(\);/);
});
