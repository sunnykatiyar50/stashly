const $ = id => document.getElementById(id);
const stashInput = $('stash');
const status = $('status');
let server = '';
// Whatever the user tried before being asked for the password, retried once the stash is unlocked
let retry = null;

// A mark on the toolbar button that outlived its time (the background script was stopped before clearing it) goes now
clearBadgeIfDue().catch(() => { /* not this time */ });

// Small line icons (24x24, drawn with the text colour)
const ICONS = {
    copy: ['<rect x="9" y="9" width="13" height="13" rx="2"/>', '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'],
    check: ['<path d="M20 6 9 17l-5-5"/>'],
    external: ['<path d="M15 3h6v6"/>', '<path d="M10 14 21 3"/>', '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'],
    clipboard: ['<rect x="8" y="2" width="8" height="4" rx="1"/>', '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>', '<path d="M12 11v6"/>', '<path d="M9 14h6"/>'],
    paperclip: ['<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'],
    plus: ['<path d="M12 5v14"/>', '<path d="M5 12h14"/>'],
    gear: ['<circle cx="12" cy="12" r="3"/>', '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'],
    list: ['<path d="M8 6h13"/>', '<path d="M8 12h13"/>', '<path d="M8 18h13"/>', '<path d="M3 6h.01"/>', '<path d="M3 12h.01"/>', '<path d="M3 18h.01"/>'],
};
const SVG = 'http://www.w3.org/2000/svg';
function icon(name) {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
        svg.setAttribute(key, value);
    }
    // The shapes are fixed strings above, never page or server data
    const parsed = new DOMParser().parseFromString(`<svg xmlns="${SVG}">${ICONS[name].join('')}</svg>`, 'image/svg+xml');
    svg.append(...parsed.documentElement.childNodes);
    return svg;
}

function show(message, isError = false) {
    status.textContent = message;
    status.className = isError ? 'error' : 'ok';
}

function currentStash() {
    const slug = parseStash(stashInput.value);
    if (!slug) {
        show('Choose a stash first.', true);
        stashInput.focus();
    }
    return slug;
}

// The suggestions under the stash box: the recent ones first, then the rest of your stashes (with their names)
let lastRecent = [];
function fillRecent(recent = lastRecent) {
    lastRecent = recent;
    const options = recent.map(slug => Object.assign(document.createElement('option'), { value: slug }));
    for (const stash of myStashes || []) {
        if (recent.includes(stash.slug)) continue;
        const option = Object.assign(document.createElement('option'), { value: stash.slug });
        if (stash.label && stash.label !== stash.slug) option.label = shortcodes(stash.label);
        options.push(option);
    }
    $('recent').replaceChildren(...options);
}

// ---- Your stashes (the list on the Stashly home page) ----
// Fetched once per popup with the same sign-in cookie as the page. null: not asked yet or could not be read.
let myStashes = null;
let myStashesState = 'idle'; // idle | loading | ready | signed-out | off | error
let myStashesError = '';

async function loadMyStashes() {
    myStashesState = 'loading';
    renderPicker();
    const result = await api(server, '/api/me/stashes');
    if (result.ok && result.data && Array.isArray(result.data.stashes)) {
        myStashes = result.data.stashes;
        myStashesState = 'ready';
        fillRecent();
    } else if (result.status === 401) {
        myStashesState = 'signed-out';
    } else if (result.status === 404) {
        // The server has no user accounts: there is no list to pick from
        myStashesState = 'off';
        $('pick-stash').hidden = true;
        closePicker();
    } else {
        myStashesState = 'error';
        myStashesError = errorText(result);
    }
    renderPicker();
}

// The same sections as the home page: pinned first, then your groups (A to Z), then by what you can do.
// A stash is listed once, in the first section it belongs to. The order you dragged things into on the page is kept
// in that page's own storage, which the extension cannot read.
function pickerSections(stashes) {
    const sections = [];
    const used = new Set();
    const add = (title, list) => {
        const fresh = list.filter(stash => !used.has(stash.slug));
        fresh.forEach(stash => used.add(stash.slug));
        if (fresh.length) sections.push({ title, stashes: fresh });
    };
    add('Pinned', stashes.filter(stash => stash.pinned));
    const groups = [...new Set(stashes.map(stash => stash.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    for (const group of groups) add(group, stashes.filter(stash => stash.group === group));
    add('Created by You', stashes.filter(stash => stash.owned));
    add('Shared: Can Edit', stashes.filter(stash => !stash.needsPassword && stash.role === 'full'));
    add('Shared: View Only', stashes.filter(stash => !stash.needsPassword));
    add('Password Required', stashes);
    return sections;
}

function stashMatches(stash, words) {
    const haystack = `${stash.slug} ${stash.label || ''} ${stash.group || ''}`.toLowerCase();
    return words.every(word => haystack.includes(word));
}

function pickerRow(stash) {
    const row = button('', stash.needsPassword ? 'Needs the password again' : `Open ${stash.slug}`);
    row.className = 'pick';
    row.dataset.slug = stash.slug;
    const name = el('span', 'pick-name', shortcodes(stash.label || stash.slug));
    row.append(name);
    if (stash.label && stash.label !== stash.slug) row.append(el('span', 'pick-slug', stash.slug));
    const facts = [];
    if (stash.needsPassword) facts.push('🔒');
    if (stash.newItems) facts.push(`${stash.newItems} new`);
    if (facts.length) row.append(el('span', 'pick-facts', facts.join(' ')));
    if (stash.slug === parseStash(stashInput.value)) row.classList.add('current');
    row.addEventListener('click', () => pickStash(stash.slug));
    return row;
}

function renderPicker() {
    if ($('picker').hidden) return;
    const info = $('picker-info');
    const list = $('picker-list');
    if (myStashesState === 'loading' || myStashesState === 'idle') {
        list.replaceChildren();
        info.textContent = 'Loading your stashes…';
        return;
    }
    if (myStashesState === 'signed-out') {
        list.replaceChildren();
        const link = button('Sign in to Stashly');
        link.addEventListener('click', () => ext.tabs.create({ url: `${server}/` }));
        info.replaceChildren('Sign in to see your stashes here. ', link);
        return;
    }
    if (myStashesState === 'error') {
        list.replaceChildren();
        info.textContent = myStashesError;
        return;
    }
    const words = $('picker-filter').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matching = (myStashes || []).filter(stash => stashMatches(stash, words));
    list.replaceChildren(...pickerSections(matching).map(({ title, stashes }) => {
        const section = el('div', 'pick-section');
        section.append(el('div', 'pick-title', shortcodes(title)), ...stashes.map(pickerRow));
        return section;
    }));
    if (!myStashes.length) info.textContent = 'No stashes yet. Type a name above to open or make one.';
    else if (!matching.length) info.textContent = 'No stash matches.';
    else info.textContent = '';
}

function openPicker() {
    $('picker').hidden = false;
    $('pick-stash').setAttribute('aria-expanded', 'true');
    $('pick-stash').classList.add('active');
    $('picker-filter').value = '';
    if (myStashesState === 'idle' || myStashesState === 'error' || myStashesState === 'signed-out') loadMyStashes();
    else renderPicker();
    $('picker-filter').focus();
}

function closePicker() {
    $('picker').hidden = true;
    $('pick-stash').setAttribute('aria-expanded', 'false');
    $('pick-stash').classList.remove('active');
}

function pickStash(slug) {
    closePicker();
    stashInput.value = slug;
    openStash();
    ($('note-form').hidden ? $('search') : $('text')).focus();
}

// ---- The add form, hidden under the + button ----
// It opens by itself when a half-typed draft is restored, so nothing typed is ever out of sight.
function setAddForm(open, { focus = true, save = true } = {}) {
    $('note-form').hidden = !open;
    $('toggle-add').setAttribute('aria-expanded', String(open));
    $('toggle-add').classList.toggle('active', open);
    $('toggle-add').title = open ? 'Hide the add form' : 'New note or file';
    if (open) {
        closePicker();
        if (focus) $('text').focus();
    }
    if (save) saveView();
}

// ---- Where the popup was left ----
// A popup is thrown away each time it closes, so what it shows is kept in storage.session: the stash, the search,
// the text being typed and how far the list was scrolled. That storage lives in memory and is cleared when the
// browser closes, so a draft never lands on disk. Passwords and revealed burn-after-reading text are never kept.
const VIEW_KEY = 'popupView';
const viewStore = ext.storage.session;
let restoreScroll = null;
let scrollTimer = null;

async function loadView() {
    try {
        return (viewStore && (await viewStore.get(VIEW_KEY))[VIEW_KEY]) || null;
    } catch {
        return null;
    }
}

function saveView() {
    if (!viewStore) return;
    const view = { stash: stashInput.value, search: $('search').value, draft: $('text').value, scroll: $('notes').scrollTop, adding: !$('note-form').hidden };
    viewStore.set({ [VIEW_KEY]: view }).catch(() => {});
}

// The settings page's choices (common.js has the defaults)
let prefs = { ...PREF_DEFAULTS };

async function init() {
    const settings = await loadSettings();
    prefs = await loadPrefs();
    applyTheme(prefs.theme);
    applySize(prefs.popupSize);
    LIST_LIMIT = prefs.listLimit;
    $('vault-keep-box').checked = prefs.keepVault;
    server = settings.server;
    if (!server) {
        $('setup').hidden = false;
        return;
    }
    $('main').hidden = false;
    fillRecent(settings.recent);
    const view = await loadView();
    if (view) {
        stashInput.value = view.stash || '';
        $('search').value = view.search || '';
        $('text').value = view.draft || '';
        restoreScroll = view.scroll || 0;
        if (view.adding || view.draft) setAddForm(true, { focus: false, save: false });
    } else {
        stashInput.value = settings.recent[0] || '';
    }
    // What the settings say the popup opens on (a half-typed draft still opens the add form)
    if (stashInput.value && prefs.startWith === 'add') setAddForm(true, { focus: false, save: false });
    const adding = !$('note-form').hidden;
    const focus = !stashInput.value ? stashInput : adding && (prefs.startWith === 'add' || !(view && view.search && !view.draft)) ? $('text') : $('search');
    focus.focus();
    // The cursor goes to the end of what was there
    if (focus.value) focus.setSelectionRange(focus.value.length, focus.value.length);
    loadNotes();
    // Your stashes, for the picker and the suggestions. With nothing chosen yet, the picker opens by itself.
    if (!stashInput.value || prefs.startWith === 'picker') openPicker();
    else loadMyStashes();
}

// Every request ends here: a locked stash asks for its password, other errors are shown
async function handle(result, slug, onSuccess, again) {
    if (result.ok) {
        fillRecent(await rememberStash(slug));
        $('unlock-form').hidden = true;
        return onSuccess(result);
    }
    if (result.status === 401 && result.data && result.data.locked) {
        retry = again;
        if (result.data.vault) learnVault(slug, result.data.vault, { locked: true });
        await showUnlock(result.data.vault ? vaultOf(slug) : null);
        return show(result.data.vault ? 'This Vault is locked. Enter its passphrase.' : errorText(result), true);
    }
    // Plain text or a plain file sent to a stash not yet known to be a Vault: the server refuses it, so find out and ask
    if ((result.status === 400 || result.status === 415) && result.data && result.data.vault && !vaultReady(slug) && again) {
        retry = again;
        return findVault(slug);
    }
    if (result.status === 404 && result.data && typeof result.data === 'object') forgetStash(slug);
    show(errorText(result), true);
}

async function showUnlock(vault = null) {
    const form = $('unlock-form');
    form.dataset.vault = vault ? '1' : '';
    $('unlock-hint').textContent = vault ? 'This is a Vault. Enter its passphrase: it never leaves this browser.' : 'This stash has a password.';
    $('password').placeholder = vault ? 'Passphrase' : 'Password';
    $('password').setAttribute('aria-label', vault ? 'Passphrase' : 'Password');
    $('vault-keep').hidden = !vault;
    if (form.hidden) {
        const config = await api(server, '/api/config');
        const options = (config.ok && config.data.sessionOptions) || [];
        $('session').replaceChildren(
            ...options.map(({ key, label }) => Object.assign(document.createElement('option'), { value: key, textContent: label, selected: key === config.data.defaultSession }))
        );
        $('session').hidden = options.length === 0;
        form.hidden = false;
    }
    $('password').focus();
}

async function sendText(text) {
    const slug = currentStash();
    if (!slug) return;
    if (!text.trim()) return show('Type or paste something first.', true);
    show('Adding…');
    const vault = vaultReady(slug);
    const result = vault ? await sendVaultNote(server, slug, vault.key, text) : await sendNote(server, slug, text);
    if (vault && result.ok) vault.items = null;
    await handle(result, slug, () => {
        // Also after a retry that followed the password, so the box only clears once the note is in
        if ($('text').value === text) {
            $('text').value = '';
            saveView();
        }
        show('Added.');
        loadNotes();
    }, () => sendText(text));
}

async function upload(file) {
    const slug = currentStash();
    if (!slug || !file) return;
    show(`Adding ${file.name}…`);
    // A big file goes up in pieces: say how far it got
    const onProgress = done => show(`Adding ${file.name}… ${Math.floor(done * 100)}%`);
    const vault = vaultReady(slug);
    const result = vault ? await vaultUpload(server, slug, vault.key, file, { onProgress }) : await sendFile(server, slug, file, { onProgress });
    if (vault && result.ok) vault.items = null;
    await handle(result, slug, () => {
        show(`Added ${file.name}.`);
        loadNotes();
    }, () => upload(file));
}

$('open-options').addEventListener('click', () => ext.runtime.openOptionsPage());

// Shows the chosen stash's clips in the popup (Open, Enter, or picking a recent stash)
function openStash() {
    $('unlock-form').hidden = true;
    $('search').value = '';
    retry = null;
    show('');
    restoreScroll = null;
    $('notes').scrollTop = 0;
    saveView();
    loadNotes();
}
$('stash-form').addEventListener('submit', event => {
    event.preventDefault();
    if (currentStash()) openStash();
});
stashInput.addEventListener('change', openStash);

$('open-tab').append(icon('external'));
$('open-tab').addEventListener('click', () => {
    const slug = currentStash();
    if (slug) ext.tabs.create({ url: `${server}/s/${encodeURIComponent(slug)}` });
});
$('pick-stash').append(icon('list'));
$('open-settings').append(icon('gear'));
$('open-settings').addEventListener('click', () => ext.runtime.openOptionsPage());
$('pick-stash').addEventListener('click', () => ($('picker').hidden ? openPicker() : closePicker()));
$('picker-filter').addEventListener('input', renderPicker);

// In the picker: Enter opens the first match, the arrow keys move along the list, Escape closes it (not the popup)
const pickRows = () => [...$('picker-list').querySelectorAll('.pick')];
$('picker').addEventListener('keydown', event => {
    const rows = pickRows();
    const at = rows.indexOf(document.activeElement);
    if (event.key === 'Escape') {
        event.preventDefault();
        closePicker();
        stashInput.focus();
    } else if (event.key === 'Enter' && event.target === $('picker-filter')) {
        event.preventDefault();
        if (rows[0]) rows[0].click();
    } else if (event.key === 'ArrowDown' && rows.length) {
        event.preventDefault();
        rows[Math.min(at + 1, rows.length - 1)].focus();
    } else if (event.key === 'ArrowUp' && at >= 0) {
        event.preventDefault();
        (at === 0 ? $('picker-filter') : rows[at - 1]).focus();
    }
});
$('toggle-add').append(icon('plus'));
$('toggle-add').addEventListener('click', () => setAddForm($('note-form').hidden));
// Escape in an empty add box closes the form (not the popup); with text in it, Escape does nothing here
$('text').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('text').value) {
        event.preventDefault();
        setAddForm(false);
        $('toggle-add').focus();
    }
});
$('send-clipboard').append(icon('clipboard'));
$('file-button').prepend(icon('paperclip'));

$('unlock-form').addEventListener('submit', async event => {
    event.preventDefault();
    const slug = currentStash();
    if (!slug) return;
    if ($('unlock-form').dataset.vault && vaultOf(slug)) {
        show('Opening the Vault…');
        const problem = await unlockVault(slug, $('password').value, $('session').value || '24h', $('vault-keep-box').checked);
        if (problem) return show(problem, true);
    } else {
        const json = { password: $('password').value };
        if ($('session').value) json.session = $('session').value;
        const result = await api(server, `${stashPath(slug)}/unlock`, { method: 'POST', json });
        if (!result.ok) return show(errorText(result), true);
    }
    $('password').value = '';
    $('unlock-form').hidden = true;
    show(`Unlocked ${slug}.`);
    const again = retry;
    retry = null;
    if (again) again();
});

$('note-form').addEventListener('submit', event => {
    event.preventDefault();
    sendText($('text').value);
});
// Pasting a picture (a screenshot, or an image copied from a page) into the add box uploads it. Text pastes as usual:
// only a paste that carries files and no text is taken over.
$('text').addEventListener('paste', event => {
    const data = event.clipboardData;
    if (!data || !server) return;
    const files = [...data.files];
    if (!files.length || data.getData('text/plain')) return;
    event.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    // A pasted screenshot is called "image.png" by the browser: give it a name that tells one from another
    const named = files.map((file, i) => (/^image\.\w+$/i.test(file.name) || !file.name
        ? new File([file], `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: file.type })
        : file));
    named.reduce((chain, file) => chain.then(() => upload(file)), Promise.resolve());
});

// Ctrl+Enter (or Cmd+Enter) adds
$('text').addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) $('note-form').requestSubmit();
});

$('send-clipboard').addEventListener('click', async () => {
    // Reading the clipboard needs a permission the extension only asks for the first time it is used
    const granted = await ext.permissions.request({ permissions: ['clipboardRead'] }).catch(() => false);
    if (!granted) return show('Without clipboard access, paste into the box instead.', true);
    let text;
    try {
        text = await navigator.clipboard.readText();
    } catch {
        return show('The clipboard could not be read. Paste into the box instead.', true);
    }
    if (!text) return show('The clipboard has no text.', true);
    sendText(text);
});

$('file').addEventListener('change', event => {
    upload(event.target.files[0]);
    event.target.value = '';
});

// ---- The list of clips ----

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, title) {
    const node = el('button', null, label);
    node.type = 'button';
    if (title) node.title = title;
    return node;
}

// A title's :rocket: shows as 🚀, as on the stash page (see emoji.js). Only the label is converted: the clip's own
// text, its title in the stash, Copy and the search keep what was typed.
const shortcodes = text => (globalThis.StashlyEmoji ? globalThis.StashlyEmoji.shortcodes(text) : text);

function relativeTime(iso) {
    const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const steps = [[60, 'minute'], [24, 'hour'], [7, 'day']];
    let value = Math.floor(seconds / 60);
    for (const [size, unit] of steps) {
        if (value < size) return `${value} ${unit}${value === 1 ? '' : 's'} ago`;
        value = Math.floor(value / size);
    }
    return new Date(iso).toLocaleDateString();
}

function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
}

function copyButton(text) {
    const node = button('', 'Copy');
    node.className = 'icon copy';
    node.setAttribute('aria-label', 'Copy');
    node.append(icon('copy'));
    node.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(text);
            node.replaceChildren(icon('check'));
            node.classList.add('done');
            node.setAttribute('aria-label', 'Copied');
            setTimeout(() => {
                node.replaceChildren(icon('copy'));
                node.classList.remove('done');
                node.setAttribute('aria-label', 'Copy');
            }, 1500);
        } catch {
            show('Could not copy. Select the text and copy it instead.', true);
        }
    });
    return node;
}

// A burn-after-reading note: its text is not in the list. The first click asks, the second reveals it, which
// deletes it on the server for everyone, so the text shown here is the only copy left.
function revealButton(slug, item, row) {
    const node = button('Reveal', 'Shows the note once and deletes it for everyone');
    node.addEventListener('click', async () => {
        if (!node.dataset.armed) {
            node.dataset.armed = '1';
            node.textContent = 'Reveal and delete?';
            return;
        }
        node.disabled = true;
        const result = await api(server, `${stashPath(slug)}/items/${item.id}/reveal`, { method: 'POST' });
        if (!result.ok) {
            if (result.status === 404) row.remove();
            return handle(result, slug, () => {}, null);
        }
        const text = result.data.text;
        row.replaceChildren(el('div', 'note-main'), copyButton(text));
        row.firstChild.append(
            el('div', 'note-title', shortcodes(item.title)),
            el('div', 'note-meta', 'Revealed once · now deleted for everyone'),
            el('pre', 'note-text', text)
        );
    });
    return node;
}

// ---- Reading a note, opening a file ----
// A click on a note's title shows its whole text under it (and hides it again); a file shows a preview when it is an image,
// with Open and Download. The clips shown open stay open when the list is drawn again (after an add, or a search).
const expanded = new Set();
const PREVIEW_IMAGE_BYTES = 10 * 1024 * 1024;
const previews = new Map(); // item key -> object URL of an image preview, freed when the popup closes

const itemKey = (slug, item) => `${slug}#${item.id}`;
const vaultFileOf = (slug, item) => Boolean(item.vaultFile && vaultReady(slug));

// A file's bytes as a Blob: fetched with the sign-in cookie, and opened with the Vault key in a Vault
async function fileBlob(slug, item) {
    let res;
    try {
        res = await fetch(server + item.url, { credentials: 'include' });
    } catch {
        throw new Error(`Cannot reach ${server}.`);
    }
    if (!res.ok) throw new Error(res.status === 401 ? 'The stash is locked again. Open it once more.' : `The server answered ${res.status}.`);
    if (!vaultFileOf(slug, item)) return res.blob();
    return globalThis.StashlyVault.openFile(vaultReady(slug).key, await res.arrayBuffer(), item.fileType);
}

// Saves a Blob under its name, from the popup (the browser's own download, with its usual prompt or folder)
function saveBlob(blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name || 'file';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function downloadFile(slug, item) {
    // A normal file: the server sends it as a download, straight to the browser (nothing big passes through the popup)
    if (!vaultFileOf(slug, item)) return ext.tabs.create({ url: `${server}${item.url}?download=1`, active: false });
    show(`Decrypting ${item.fileName}…`);
    try {
        saveBlob(await fileBlob(slug, item), item.fileName);
        show(`Saved ${item.fileName}.`);
    } catch (err) {
        show(err.message || 'The file could not be opened.', true);
    }
}

function openFile(slug, item) {
    // Images, PDFs, audio, video and text open in the browser; anything else the server sends as a download
    ext.tabs.create({ url: server + item.url });
}

async function showImagePreview(slug, item, holder) {
    const key = itemKey(slug, item);
    holder.replaceChildren(el('p', 'hint', 'Loading the picture…'));
    try {
        if (!previews.has(key)) previews.set(key, URL.createObjectURL(await fileBlob(slug, item)));
        const img = el('img', 'file-preview');
        img.alt = item.fileName || '';
        img.src = previews.get(key);
        holder.replaceChildren(img);
    } catch (err) {
        holder.replaceChildren(el('p', 'hint error', err.message || 'The picture could not be shown.'));
    }
}
window.addEventListener('pagehide', () => previews.forEach(url => URL.revokeObjectURL(url)));

// What shows under a clip once it is opened: the text of a note, or a file's preview and buttons
function clipDetail(slug, item) {
    const detail = el('div', 'note-detail');
    if (item.kind !== 'file') {
        detail.append(el('pre', 'note-text', item.text));
        return detail;
    }
    const actions = el('div', 'row');
    const vaultFile = vaultFileOf(slug, item);
    if (!vaultFile) {
        const open = button('Open', 'Open the file in a new tab');
        open.addEventListener('click', () => openFile(slug, item));
        actions.append(open);
    }
    const save = button('Download', vaultFile ? 'Decrypt and save the file' : 'Save the file');
    save.addEventListener('click', () => downloadFile(slug, item));
    actions.append(save);
    if (item.isImage && item.fileSize <= PREVIEW_IMAGE_BYTES) {
        const holder = el('div', 'preview-holder');
        detail.append(holder);
        showImagePreview(slug, item, holder);
    }
    detail.append(actions);
    return detail;
}

function noteRow(slug, item, role) {
    const row = el('li', 'note');
    const main = el('div', 'note-main');
    const isFile = item.kind === 'file';
    const meta = [
        isFile ? `File · ${formatSize(item.fileSize)}` : '',
        item.pinned ? 'Pinned' : '',
        item.secret ? 'Secret' : '',
        item.burn ? 'Burns after reading' : '',
        relativeTime(item.createdAt),
    ].filter(Boolean);
    if (item.burn && role !== 'full') meta.push('only full access can reveal it');
    const title = el('div', 'note-title', shortcodes(isFile ? item.title || item.fileName : item.title));
    main.append(title, el('div', 'note-meta', meta.join(' · ')));
    row.append(main);
    // A note opens to its text, a file to its preview and buttons. A secret note is copied without being shown, as on
    // the stash page; a burn-after-reading note is revealed only on purpose; a Vault note that did not open has nothing.
    const opens = isFile ? !item.unreadable : !item.burn && !item.secret && !item.unreadable && typeof item.text === 'string';
    if (opens) {
        const key = itemKey(slug, item);
        const toggle = el('button', 'note-toggle');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.title = isFile ? 'Show the file' : 'Show the whole note';
        toggle.append(...main.childNodes);
        main.append(toggle);
        const setOpen = open => {
            toggle.setAttribute('aria-expanded', String(open));
            row.classList.toggle('open', open);
            const old = main.querySelector('.note-detail');
            if (old) old.remove();
            if (open) {
                expanded.add(key);
                main.append(clipDetail(slug, item));
            } else {
                expanded.delete(key);
            }
        };
        toggle.addEventListener('click', () => setOpen(!row.classList.contains('open')));
        if (expanded.has(key)) setOpen(true);
    }
    if (!isFile && !item.burn && !item.unreadable) row.append(copyButton(item.text));
    if (item.burn && role === 'full') row.append(revealButton(slug, item, row));
    return row;
}

let LIST_LIMIT = PREF_DEFAULTS.listLimit; // set from the settings in init()
let listSeq = 0;
let searchTimer = null;

// ---- Vault stashes (see common.js and vault.js) ----
// What the popup knows of the open stash when it is a Vault: its details from the server (`blob`, the wrapped keys, comes
// once the browser may read the stash; before that only `kdf`, how to stretch the passphrase), the opened key, and the
// whole list, opened. The server cannot search or cut what it cannot read, so a Vault is read whole and searched here.
let vault = null;
const VAULT_PAGE = 200;

const vaultOf = slug => (vault && vault.slug === slug ? vault : null);
const vaultReady = slug => (vault && vault.slug === slug && vault.key ? vault : null);

function learnVault(slug, details, { locked = false } = {}) {
    const known = vaultOf(slug);
    const blob = details && details.wrapped ? details : known && known.blob;
    // Other wrapped keys: the stash was made again under the same name, so the key opened before is not its key
    const sameKeys = known && known.blob && blob && known.blob.wrapped === blob.wrapped;
    vault = { slug, kdf: (details && details.kdf) || (known && known.kdf), blob: blob || null, key: sameKeys ? known.key : null, items: null, role: known ? known.role : null, locked };
    return vault;
}

// The key this browser kept for the Vault, if there is one
async function recallKey(v) {
    if (!v.key && v.blob) v.key = await recallVaultKey(server, v.slug, v.blob.wrapped);
    return v.key;
}

// After the server refused plain text or a plain file: asks what the stash is, then opens it or asks for the passphrase
async function findVault(slug) {
    const probe = await probeStash(server, slug);
    if (!probe.vault) return show(probe.error ? errorText(probe.error) : 'This stash could not be read.', true);
    const v = learnVault(slug, probe.vault, { locked: Boolean(probe.locked) });
    if (await recallKey(v)) {
        const again = retry;
        retry = null;
        if (again) again();
        return;
    }
    await showUnlock(v);
    show(v.locked ? 'This Vault is locked. Enter its passphrase.' : 'This is a Vault. Enter its passphrase to add to it.', true);
}

// The passphrase opens the stash key in the popup; only a key made from it goes to the server, and only when the stash
// still needs unlocking there. Resolves to an error message, or null when the Vault is open.
async function unlockVault(slug, passphrase, session, keep) {
    const V = globalThis.StashlyVault;
    const v = vaultOf(slug);
    try {
        let opened = v.blob ? await V.openWithPassphrase(passphrase, v.blob) : null;
        if (v.locked || !v.blob) {
            const authKey = opened ? opened.authKey : await V.authKeyFor(passphrase, v.kdf);
            const result = await api(server, `${stashPath(slug)}/unlock`, { method: 'POST', json: { password: authKey, session } });
            if (!result.ok) return result.status === 401 ? 'That passphrase is not right.' : errorText(result);
            v.locked = false;
        }
        if (!opened) {
            // Now the server sends the wrapped keys
            const probe = await probeStash(server, slug);
            if (!probe.vault || !probe.vault.wrapped) return 'Could not open the Vault.';
            v.blob = probe.vault;
            opened = await V.openWithPassphrase(passphrase, v.blob);
        }
        v.key = opened.stashKey;
        v.items = null;
        if (keep) await keepVaultKey(server, slug, v.key, v.blob.wrapped, session);
        else await forgetVaultKey(server, slug);
        return null;
    } catch (err) {
        return err && err.code === 'WRONG_PASSPHRASE' ? 'That passphrase is not right.' : 'Could not open the Vault.';
    }
}

// Forgets the key on this device; the next open asks for the passphrase again
async function lockVault(slug) {
    const v = vaultOf(slug);
    if (!v) return;
    await forgetVaultKey(server, slug);
    v.key = null;
    v.items = null;
    retry = () => loadNotes();
    $('notes').replaceChildren();
    $('notes-info').textContent = 'Locked on this device.';
    await showUnlock(v);
}

// Every page of a Vault, opened. Resolves to the error result, or null.
async function readVault(v) {
    let items = [];
    for (let offset = 0; ; ) {
        const result = await api(server, `${stashPath(v.slug)}/query`, { method: 'POST', json: { limit: VAULT_PAGE, offset, preview: false } });
        if (!result.ok) return result;
        const page = result.data.items || [];
        v.role = result.data.role;
        items = items.concat(page);
        if (!result.data.hasMore || !page.length) break;
        offset += page.length;
    }
    v.items = await globalThis.StashlyVault.decryptDeep(v.key, items);
    return null;
}

function renderList(slug, { role, total, items }, search, isVault) {
    $('notes').replaceChildren(...items.map(item => noteRow(slug, item, role)));
    let info;
    if (role === 'drop') info = 'This drop-box link can add things but cannot read them.';
    else if (!items.length) info = search ? 'Nothing matches.' : 'No clips yet. Add one above.';
    else if (total > items.length) info = `The newest ${items.length} of ${total}${search ? ' matches' : ''}. Search to find others.`;
    else info = search ? `${total} match${total === 1 ? '' : 'es'}.` : '';
    const line = [info];
    if (isVault) {
        const lock = button('Lock', 'Forget the Vault key on this device');
        lock.className = 'link';
        lock.addEventListener('click', () => lockVault(slug));
        line.unshift('🔐 Vault · ');
        line.push(info ? ' · ' : '', lock);
    }
    $('notes-info').replaceChildren(...line);
    if (restoreScroll !== null) {
        $('notes').scrollTop = restoreScroll;
        restoreScroll = null;
    }
}

// The newest notes of the stash, or those matching the search. The search runs on the server (in the request
// body, so the words stay out of addresses), and only LIST_LIMIT items come back. A Vault is searched here instead.
async function loadNotes() {
    clearTimeout(searchTimer);
    const slug = parseStash(stashInput.value);
    const seq = ++listSeq;
    if (!slug) {
        $('notes').replaceChildren();
        $('notes-info').textContent = 'Enter a stash name and choose Open to see its clips.';
        return;
    }
    const search = $('search').value.trim();
    $('notes-info').textContent = search ? 'Searching…' : 'Loading…';
    if (vaultReady(slug)) return listVault(slug, search, seq);
    const json = { limit: LIST_LIMIT };
    if (search) json.search = search;
    const result = await api(server, `${stashPath(slug)}/query`, { method: 'POST', json });
    // A newer search or another stash has been asked for since
    if (seq !== listSeq) return;
    if (!result.ok) $('notes-info').textContent = '';
    if (result.ok && result.data && result.data.vault) {
        // A Vault this browser may read: open it with the kept key, or ask for the passphrase
        const v = learnVault(slug, result.data.vault);
        if (await recallKey(v)) {
            fillRecent(await rememberStash(slug));
            return seq === listSeq ? listVault(slug, search, seq) : undefined;
        }
        if (seq !== listSeq) return;
        retry = () => loadNotes();
        $('notes').replaceChildren();
        $('notes-info').textContent = 'This Vault is encrypted in the browser.';
        await showUnlock(v);
        return show('Enter the passphrase to open this Vault.', true);
    }
    if (result.ok && vaultOf(slug)) vault = null;
    await handle(result, slug, () => {
        // An older server ignores the limit, so it is applied here too
        const items = (result.data.items || []).slice(0, LIST_LIMIT);
        renderList(slug, { role: result.data.role, total: result.data.total, items }, search, false);
    }, () => loadNotes());
}

async function listVault(slug, search, seq) {
    const v = vaultOf(slug);
    if (!v.items) {
        const failed = await readVault(v);
        if (seq !== listSeq) return;
        if (failed) {
            $('notes-info').textContent = '';
            // The stash needs unlocking on the server again (the sign-in ended); the key is still good
            if (failed.status === 401) v.locked = true;
            return handle(failed, slug, () => {}, () => loadNotes());
        }
    }
    if (seq !== listSeq) return;
    $('unlock-form').hidden = true;
    fillRecent(await rememberStash(slug));
    if (seq !== listSeq) return;
    const page = globalThis.StashlyVault.localQuery(v.items, { search, limit: LIST_LIMIT });
    renderList(slug, { role: v.role, total: page.total, items: page.items }, search, true);
}

stashInput.addEventListener('input', saveView);
$('text').addEventListener('input', saveView);
$('notes').addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(saveView, 100);
});
$('search').addEventListener('input', () => {
    saveView();
    clearTimeout(searchTimer);
    // Waits for a pause in typing, so each key press is not a request
    searchTimer = setTimeout(loadNotes, 300);
});
$('search').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        loadNotes();
    }
});

// Dropping a file anywhere on the popup uploads it
let dragDepth = 0;
document.addEventListener('dragenter', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    dragDepth += 1;
    $('drop-hint').hidden = false;
});
document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('drop-hint').hidden = true;
});
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => {
    event.preventDefault();
    dragDepth = 0;
    $('drop-hint').hidden = true;
    const files = [...event.dataTransfer.files];
    if (!files.length || !server) return;
    // One after another, so the messages follow each other in order
    files.reduce((chain, file) => chain.then(() => upload(file)), Promise.resolve());
});

init();
