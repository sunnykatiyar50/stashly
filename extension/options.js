// The settings page: the server, how the popup and the right-click menu behave, Vault keys, the shortcut, and a file
// to move all of it to another browser. Everything but the server is saved as soon as it is changed.
const $ = id => document.getElementById(id);
const status = $('status');
const SHORTCUT = '_execute_action';
let statusTimer = null;

function show(message, isError = false) {
    clearTimeout(statusTimer);
    status.textContent = message;
    status.className = isError ? 'error' : 'ok';
    if (!isError) statusTimer = setTimeout(() => { status.textContent = ''; }, 4000);
}

// ---- Server ----

// Asks for access to the server's host. Must run inside the click: browsers only show the prompt in answer to the user,
// and Firefox refuses the request outright otherwise, so access that is already there still counts.
async function saveServer() {
    const server = normalizeServer($('server').value);
    if (!server) return show('Enter the full address, starting with http:// or https://', true);
    $('server').value = server;
    const origins = [hostPattern(server)];
    const granted = await ext.permissions.request({ origins }).catch(() => ext.permissions.contains({ origins }));
    if (!granted) return show(`Without access to ${server} the extension cannot send anything.`, true);
    const { server: old } = await loadSettings();
    if (old && hostPattern(old) !== hostPattern(server)) await ext.permissions.remove({ origins: [hostPattern(old)] }).catch(() => {});
    await ext.storage.local.set({ server });
    show(`Saved. The extension can now reach ${server}.`);
    testServer();
}

// Checks it is really a Stashly server, and who is signed in there
async function testServer() {
    const state = $('server-state');
    const { server } = await loadSettings();
    $('sign-in').hidden = true;
    if (!server) {
        state.textContent = 'No server set yet.';
        state.className = 'hint state';
        return;
    }
    state.textContent = `Checking ${server}…`;
    state.className = 'hint state';
    const config = await api(server, '/api/config');
    if (!config.ok || !config.data || !Array.isArray(config.data.sessionOptions)) {
        state.textContent = `${server} does not answer like a Stashly server (${errorText(config)}).`;
        state.className = 'hint state error';
        return;
    }
    const version = config.data.version ? `Stashly ${config.data.version}` : 'Stashly';
    const me = await api(server, '/api/me');
    let who = '';
    if (me.ok && me.data && me.data.enabled === false) who = 'this server has no user accounts';
    else if (me.ok && me.data && me.data.user) who = `signed in as ${me.data.user.displayName || me.data.user.username}`;
    else {
        who = 'not signed in (your stash list needs it)';
        $('sign-in').hidden = false;
    }
    state.textContent = `✓ Connected to ${version} · ${who}`;
    state.className = 'hint state ok';
}

$('server-form').addEventListener('submit', event => {
    event.preventDefault();
    saveServer();
});
$('test-server').addEventListener('click', testServer);
$('sign-in').addEventListener('click', async () => {
    const { server } = await loadSettings();
    if (server) ext.tabs.create({ url: `${server}/` });
});

// ---- Settings that save as they change ----

function fillPrefs(prefs) {
    for (const radio of document.querySelectorAll('input[name="theme"]')) radio.checked = radio.value === prefs.theme;
    for (const radio of document.querySelectorAll('input[name="popupSize"]')) radio.checked = radio.value === prefs.popupSize;
    for (const field of document.querySelectorAll('[data-pref]')) {
        const value = prefs[field.dataset.pref];
        if (field.type === 'checkbox') field.checked = value;
        else field.value = String(value);
    }
    $('menuTarget').disabled = !prefs.contextMenu;
    applyTheme(prefs.theme);
}

async function changePref(name, value, message) {
    const prefs = await savePrefs({ [name]: value });
    fillPrefs(prefs);
    show(message || 'Saved.');
}

document.querySelectorAll('input[name="theme"]').forEach(radio => {
    radio.addEventListener('change', () => changePref('theme', radio.value, 'Theme saved.'));
});
document.querySelectorAll('input[name="popupSize"]').forEach(radio => {
    radio.addEventListener('change', () => changePref('popupSize', radio.value, `Popup size: ${radio.parentElement.textContent.trim()}.`));
});
document.querySelectorAll('[data-pref]').forEach(field => {
    field.addEventListener('change', () => {
        const value = field.type === 'checkbox' ? field.checked : 'number' in field.dataset ? Number(field.value) : field.value;
        changePref(field.dataset.pref, value);
    });
});

$('clear-recent').addEventListener('click', async () => {
    await ext.storage.local.set({ recent: [] });
    show('Recent stashes cleared.');
});

// ---- Vault keys ----

async function showVaultCount() {
    const count = await countVaultKeys();
    $('vault-count').textContent = count ? `${count} Vault key${count === 1 ? '' : 's'} kept in this browser.` : 'No Vault keys kept.';
    $('forget-vaults').disabled = !count;
}

$('forget-vaults').addEventListener('click', async () => {
    await forgetAllVaultKeys();
    showVaultCount();
    show('Every Vault key was forgotten. Each Vault asks for its passphrase again.');
});

// ---- Keyboard shortcut ----
// Firefox lets an extension set its own shortcut (commands.update); Chrome and Edge only on their shortcuts page.

const canSetShortcut = Boolean(ext.commands && typeof ext.commands.update === 'function');

async function showShortcut() {
    let command = null;
    try {
        command = (await ext.commands.getAll()).find(c => c.name === SHORTCUT) || null;
    } catch {
        // no commands API: leave the hint
    }
    $('shortcut-now').textContent = (command && command.shortcut) || 'not set';
    $('shortcut-edit').hidden = !canSetShortcut;
    $('shortcut-page').hidden = canSetShortcut;
    $('shortcut-hint').textContent = canSetShortcut
        ? 'Use Ctrl, Alt or (on a Mac) Command with a letter, number or function key, e.g. Alt+Shift+S or Ctrl+Shift+Y.'
        : 'Chrome and Edge only let you change it on their own shortcuts page.';
}

// A key press in the box -> "Alt+Shift+S", in the form commands.update takes
function shortcutFrom(event) {
    const parts = [];
    if (event.ctrlKey) parts.push(navigator.platform.startsWith('Mac') ? 'MacCtrl' : 'Ctrl');
    if (event.metaKey) parts.push('Command');
    if (event.altKey) parts.push('Alt');
    if (event.shiftKey) parts.push('Shift');
    const key = event.key.length === 1 ? event.key.toUpperCase() : /^F\d{1,2}$/.test(event.key) ? event.key : null;
    if (!key || /^(Control|Alt|Shift|Meta)$/.test(event.key)) return null;
    return [...parts, key].join('+');
}

$('shortcut').addEventListener('keydown', event => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    const combo = shortcutFrom(event);
    if (combo) $('shortcut').value = combo;
});
$('shortcut-save').addEventListener('click', async () => {
    const shortcut = $('shortcut').value.trim();
    if (!shortcut) return show('Press the keys you want in the box first.', true);
    try {
        await ext.commands.update({ name: SHORTCUT, shortcut });
        $('shortcut').value = '';
        show(`The popup now opens with ${shortcut}.`);
    } catch (err) {
        show(`${shortcut} cannot be used: ${err.message || 'the browser refused it'}. Add Ctrl or Alt, or try another key.`, true);
    }
    showShortcut();
});
$('shortcut-reset').addEventListener('click', async () => {
    try {
        await ext.commands.reset(SHORTCUT);
        show('The shortcut is back to its default.');
    } catch {
        show('The shortcut could not be reset.', true);
    }
    showShortcut();
});
$('shortcut-page').addEventListener('click', () => {
    const edge = navigator.userAgent.includes('Edg/');
    ext.tabs.create({ url: edge ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' });
});

// ---- Import, export, reset ----

const EXPORT_KIND = 'stashly-extension-settings';

$('export').addEventListener('click', async () => {
    const { server, recent } = await loadSettings();
    const prefs = await loadPrefs();
    const file = { kind: EXPORT_KIND, version: 1, exportedAt: new Date().toISOString(), server, recent, prefs };
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + '\n'], { type: 'application/json' }));
    link.download = 'stashly-extension-settings.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    show('Settings exported.');
});

$('import-file').addEventListener('change', async event => {
    const chosen = event.target.files[0];
    event.target.value = '';
    if (!chosen) return;
    let data;
    try {
        data = JSON.parse(await chosen.text());
    } catch {
        return show('That file is not a settings file (it is not JSON).', true);
    }
    if (!data || data.kind !== EXPORT_KIND) return show('That file is not a Stashly extension settings file.', true);
    const prefs = await savePrefs(cleanPrefs(data.prefs));
    const recent = Array.isArray(data.recent) ? data.recent.filter(s => typeof s === 'string' && s && s.length <= 200).map(parseStash).slice(0, prefs.recentLimit) : [];
    await ext.storage.local.set({ recent });
    fillPrefs(prefs);
    // The server needs its permission, which the browser only asks for after a click: it is put in the box to save
    const server = normalizeServer(data.server);
    const { server: current } = await loadSettings();
    if (server && server !== current) {
        $('server').value = server;
        $('server').focus();
        return show(`Settings imported. Choose Save under Server to use ${server}.`);
    }
    show('Settings imported.');
});

$('reset').addEventListener('click', async () => {
    if (!confirm('Put every setting back to its default? The server and the Vault keys are kept.')) return;
    await ext.storage.local.set({ prefs: { ...PREF_DEFAULTS } });
    fillPrefs({ ...PREF_DEFAULTS });
    show('Settings are back to their defaults.');
});

// ---- Start ----

(async () => {
    const { server } = await loadSettings();
    $('server').value = server;
    fillPrefs(await loadPrefs());
    $('version').textContent = ext.runtime.getManifest().version;
    showShortcut();
    showVaultCount();
    testServer();
})();
