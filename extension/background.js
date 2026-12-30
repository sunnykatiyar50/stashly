// The context menu: "Send to Stashly" for selected text, a link or the page, into one of the recent stashes.
// Chrome runs this as a service worker (common.js is imported here); Firefox loads both files as background scripts.
if (typeof importScripts === 'function' && typeof ext === 'undefined') importScripts('vault.js', 'common.js');

const ROOT = 'stashly-send';
const CONTEXTS = ['selection', 'link', 'page'];

// One item when there is a single recent stash (or the settings say to always use the last one), otherwise a submenu
// with one entry per stash. Nothing when the settings turn the menu off.
async function buildMenu() {
    await ext.contextMenus.removeAll();
    const { recent } = await loadSettings();
    const { contextMenu, menuTarget } = await loadPrefs();
    if (!contextMenu) return;
    if (recent.length <= 1 || menuTarget === 'last') {
        ext.contextMenus.create({ id: ROOT, title: recent.length ? `Send to Stashly (${recent[0]})` : 'Send to Stashly', contexts: CONTEXTS });
        return;
    }
    ext.contextMenus.create({ id: ROOT, title: 'Send to Stashly', contexts: CONTEXTS });
    for (const slug of recent) {
        ext.contextMenus.create({ id: `${ROOT}:${slug}`, parentId: ROOT, title: slug, contexts: CONTEXTS });
    }
}

// Builds run one after another: two quick changes to the recent list would otherwise interleave (both clear the menu,
// then both add the same ids, and the second add fails)
let menuBuild = Promise.resolve();
function rebuildMenu() {
    menuBuild = menuBuild.then(buildMenu).catch(err => console.error('Stashly: could not build the menu:', err));
    return menuBuild;
}

// A short mark on the toolbar button: OK, or "!" with the reason in the button's tooltip. It is cleared by a timer, but
// the browser may stop this background script before the timer fires, so when it is cleared is saved too and checked
// whenever the script starts again (and by the popup when it opens).
async function flash(ok, message) {
    const ms = ok ? 2500 : 8000;
    await ext.storage.local.set({ badgeClearAt: Date.now() + ms });
    await ext.action.setBadgeBackgroundColor({ color: ok ? '#16a34a' : '#dc2626' });
    await ext.action.setBadgeText({ text: ok ? 'OK' : '!' });
    await ext.action.setTitle({ title: message });
    setTimeout(clearBadgeIfDue, ms + 50);
}

ext.runtime.onInstalled.addListener(rebuildMenu);
ext.runtime.onStartup.addListener(rebuildMenu);
ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.recent || changes.prefs)) rebuildMenu();
});
// Started again after being stopped: a mark that outlived its time goes now
clearBadgeIfDue().catch(() => { /* tried again next time */ });

async function sendFromMenu(info) {
    const id = String(info.menuItemId);
    if (!id.startsWith(ROOT)) return;
    const { server, recent } = await loadSettings();
    const slug = id.includes(':') ? id.slice(ROOT.length + 1) : recent[0];
    if (!server) return flash(false, 'Set your Stashly server in the extension options first.');
    if (!slug) return flash(false, 'Open the Stashly popup and choose a stash first.');

    // The selection wins, then the link, then the page itself
    const text = info.selectionText || info.linkUrl || info.pageUrl;
    if (!text) return;
    // A Vault takes only sealed text: with the key kept by the popup it is sealed here, without it nothing is sent
    const probe = await probeStash(server, slug);
    if (probe.locked && probe.vault) return flash(false, `${slug} is a locked Vault. Open the popup to unlock it.`);
    let result;
    if (probe.vault) {
        const key = await recallVaultKey(server, slug, probe.vault.wrapped);
        if (!key) return flash(false, `${slug} is a Vault. Open it in the popup first, with "Keep it open" ticked.`);
        result = await sendVaultNote(server, slug, key, text);
    } else {
        result = await sendNote(server, slug, text);
    }
    if (result.ok) {
        await rememberStash(slug);
        return flash(true, `Sent to ${slug}`);
    }
    const reason = result.status === 401 ? `${slug} is locked. Open the popup to unlock it.` : errorText(result);
    return flash(false, reason);
}
ext.contextMenus.onClicked.addListener(sendFromMenu);
