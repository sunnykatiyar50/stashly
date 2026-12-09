// The home page is My stashes: the same top for everyone (title, Add stash at the right, the Open box), then the sign-in, the
// signed-in user's lists, or the stashes opened on this device. The create form is a popup. The old separate home page is gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const views = path.join(__dirname, '..', 'src', 'views');
const view = name => fs.readFileSync(path.join(views, name), 'utf8');
const tag = (html, id) => (html.match(new RegExp(`<[^>]+id="${id}"[^>]*>`)) || [''])[0];

test('the home page, /index.html and /account are all the My stashes page; the old home page files are gone', async () => {
    const { app } = makeApp({ adminPassword: 'admin-pass-123' });
    const home = (await request(app).get('/').expect(200)).text;
    for (const url of ['/index.html', '/account']) assert.equal((await request(app).get(url).expect(200)).text, home, url);
    assert.match(home, /src="\/home-actions\.js/);
    assert.match(home, /src="\/account\.js/);
    assert.ok(!fs.existsSync(path.join(views, 'index.html')) && !fs.existsSync(path.join(views, 'home.js')));
    // The menu has one entry for it: Home
    assert.match(home, /<a href="\/" class="nav-link active" title="Home" aria-current="page"/);
    assert.doesNotMatch(home, /title="My stashes"/);
});

test('every state has the same top: the title, Add stash at the top right, and the Open box', () => {
    const html = view('account.html');
    const top = html.slice(html.indexOf('class="view home-top"'), html.indexOf('id="stateLoading"'));
    assert.ok(top.includes('id="homeTitle"') && top.includes('id="whoInfo"') && top.includes('id="roleChip"'));
    // Add stash is the last thing in the header's actions, so it sits at the right
    assert.match(top, /id="logoutButton"[\s\S]*id="addStashButton"/);
    assert.match(tag(html, 'addStashButton'), /aria-haspopup="dialog"/);
    // The Open box takes a name or a pasted link, in one field
    assert.match(tag(html, 'openInput'), /type="text"/);
    assert.match(tag(html, 'openButton'), /type="submit"/);
    assert.match(tag(html, 'openError'), /role="alert"/);
    assert.ok(top.includes('id="openForm"') && !top.includes('id="passwordInput"'), 'opening asks for nothing else');
    // The signed-in view no longer has a header of its own
    const account = html.slice(html.indexOf('id="viewAccount"'), html.indexOf('id="userStats"'));
    assert.ok(!account.includes('<h1'));
});

test('Add stash opens the create form in a popup, with the same fields as before', () => {
    const html = view('account.html');
    const dialog = html.slice(html.indexOf('<dialog id="createDialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="createDialog"')));
    assert.ok(dialog.length > 100);
    for (const id of ['slugInput', 'regenerateButton', 'passwordInput', 'ttlSelect', 'createButton', 'createCancel', 'createStatus']) assert.ok(dialog.includes(`id="${id}"`), id);
    assert.match(tag(html, 'passwordInput'), /type="password"/);
    assert.match(tag(html, 'createButton'), /type="submit"/);
    for (const id of ['slugError', 'passwordError']) assert.match(tag(html, id), /role="alert"/);
    // Password and "Delete after" share a row, name first
    assert.ok(dialog.indexOf('id="passwordInput"') < dialog.indexOf('id="ttlSelect"') && dialog.includes('class="field-row"'));
    // The home page itself holds no create form any more
    assert.ok(html.indexOf('id="createForm"') > html.indexOf('<dialog id="createDialog"'));
});

test('a name that exists opens; one that does not offers to create it; creating can be switched off', () => {
    const script = view('home-actions.js');
    assert.ok(script.includes("'/exists'"));
    assert.ok(script.includes("window.location.href = '/s/' + encodeURIComponent(name)"));
    // Not a stash yet: the Add stash popup opens with that name filled in
    assert.match(script, /There is no stash called "' \+ name \+ '"\. Create it now\?/);
    assert.ok(script.includes('openCreate(name,'));
    // Create with the box empty uses the random name shown in it
    assert.ok(script.includes('|| suggestion'));
    // Someone who may not create gets the Add stash button switched off with a notice, and can still open
    assert.ok(script.includes('addButton.disabled = !canCreate'));
    assert.ok(script.includes("$('adminNotice').classList.toggle") && script.includes("$('loginNotice').classList.toggle"));
    // A pasted link keeps its #view= / #drop= token
    assert.ok(script.includes('addressOf('));
    // The expiry starts on the server's default for this person (30 days when signed in), asked again each time it opens
    assert.ok(script.includes('body.defaultTtl'));
    assert.match(script, /function openCreate[\s\S]*loadConfig\(\);/);
});

test('people who are not signed in see the stashes opened on this device; no accounts means no sign-in card', () => {
    const js = view('account.js');
    assert.match(js, /var guest = name === 'disabled' \|\| name === 'login';/);
    assert.ok(js.includes("window.StashlyHome.paintRecent()"));
    const html = view('account.html');
    assert.ok(html.includes('id="recentGroup"') && html.includes('id="recentList"'));
    // Accounts are off: nothing to sign in to, so the old "Accounts are not enabled" card is not shown
    assert.doesNotMatch(html, /Accounts are not enabled/);
    const script = view('home-actions.js');
    assert.ok(script.includes("var RECENT_KEY = 'sl_recent_stashes';"));
    assert.doesNotMatch(script, /innerHTML/);
    // A signed-in user with nothing yet sees a short guide
    assert.ok(html.includes('id="followEmpty"') && html.includes('Nothing here yet'));
});

test('the installed app still opens the last stash when launched, and the Docs link is in the menu', () => {
    const html = view('account.html');
    assert.ok(html.indexOf('src="/launch.js"') > -1 && html.indexOf('src="/launch.js"') < html.indexOf('</head>'));
    assert.ok(html.includes('src="/pwa.js"'));
    assert.ok(view('shell.js').includes('addDocsLink();'));
});

test('the Open box lines up with the lists under it: same side space and widest width', () => {
    const css = view('styles.css');
    assert.match(css, /\.home-top \{[^}]*padding: 28px clamp\(16px, 4vw, 56px\) 0;/);
    assert.match(css, /\.home-top > \*, #recentGroup > \* \{ width: 100%; max-width: 1100px; margin-inline: auto; \}/);
    assert.match(css, /#viewAccount > \* \{ width: 100%; max-width: 1100px; margin-inline: auto; \}/);
});

test('the home page paints from the last visit (this tab only) while the server answers, so it does not go blank and fill in', () => {
    const js = view('account.js');
    assert.ok(js.includes("var SNAP_KEY = 'sl_home_snapshot';") && js.includes('sessionStorage'));
    // read before the request, replaced by the answer, and signing out leaves a sign-in snapshot (no stash names)
    assert.ok(js.indexOf('var snap = !justSignedIn && !resetToken ? readSnapshot() : null;') < js.indexOf("(shared || api('/api/me')).then"));
    assert.ok(js.includes("if (name === 'login' || name === 'disabled') saveSnapshot({ kind: name });"));
    assert.ok(js.includes("saveSnapshot({ kind: 'account', me: me, stashes: res.body.stashes })"));
});

test('the 20-second refresh leaves the rows alone when the list has not changed, but redraws them at least once a minute', () => {
    const js = view('account.js');
    assert.match(js, /listKeyOf\(res\.body\.stashes\) !== listKey \|\| Date\.now\(\) - listDrawnAt > LIST_REDRAW_MS/);
    assert.match(js, /var LIST_REDRAW_MS = 60000;/);
    // The key covers what changes how a row looks besides the list itself
    assert.match(js, /JSON\.stringify\(\[stashes, clipboardAllowed, mcpRunning, stashSort\]\)/);
});

test('Home groups stashes into folding sections and every menu entry on a stash has an icon', () => {
    const js = view('account.js');
    const html = view('account.html');
    assert.match(html, /id="groupSections"/);
    assert.match(html, /id="groupDialog"/);
    assert.match(js, /renderGroups\(stashes\.filter/);
    assert.match(js, /label: stash\.group \? 'Change group' : 'Move to group'/);
    // Each entry of the stash's "..." menu is drawn with an icon (common.js draws item.icon in front of the label)
    const menu = js.slice(js.indexOf('function rowMenu(stash)'), js.indexOf('function setStashMcp'));
    assert.equal((menu.match(/icon:/g) || []).length, 7);
    assert.match(view('common.js'), /entry\.insertBefore\(entryIcon\(item\), entry\.firstChild\)/);
});

test('Home does not ask for the same thing twice while it starts', () => {
    const nav = view('account-nav.js');
    const home = view('account.js');
    // The menu starts the stash list (when signed in last time) and the Home list takes that request; the first "who am I" is shared too
    assert.match(nav, /startStashesRequest\(\)/);
    assert.match(nav, /stashesOnce: function/);
    assert.match(home, /nav\.stashesOnce\(\)/);
    assert.match(home, /nav\.meOnce\(\)/);
    // The Admin section and account card were already worked out by the menu, so only a sign-in asks it to redo them
    assert.match(home, /if \(justSignedIn\) refreshAdminNav\(\)/);
});
