// The context menu: "Send to Stashly" for selected text, a link or the page, into one of the recent stashes.
// Chrome runs this as a service worker (common.js is imported here); Firefox loads both files as background scripts.
if (typeof importScripts === 'function' && typeof ext === 'undefined') importScripts('vault.js', 'common.js');

const ROOT = 'stashly-send';
const CONTEXTS = ['selection', 'link', 'image', 'page'];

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

// ---- Pictures (right-click an image) ----
const IMAGE_LIMIT = 25 * 1024 * 1024;

// A picture's bytes. First fetched from here: that works for data: pictures and for sites that allow it. Most sites only
// let their own pages read their pictures, so then it is read inside the page (the right-click gives this extension that
// one tab, nothing more), and handed back as a data: URL. Null when neither works.
async function fetchImage(src, tab, frameId) {
    const asImage = blob => (blob && blob.size && blob.size <= IMAGE_LIMIT && /^image\//.test(blob.type) ? blob : null);
    try {
        const res = await fetch(src, { credentials: 'omit' });
        if (res.ok) {
            const blob = asImage(await res.blob());
            if (blob) return blob;
        }
    } catch {
        // not allowed from here: try inside the page
    }
    if (!tab || !ext.scripting) return null;
    try {
        const [answer] = await ext.scripting.executeScript({
            target: { tabId: tab.id, frameIds: [frameId || 0] },
            args: [src, IMAGE_LIMIT],
            func: async (url, limit) => {
                const res = await fetch(url);
                if (!res.ok) return null;
                const blob = await res.blob();
                if (blob.size > limit) return null;
                return new Promise(resolve => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => resolve(null);
                    reader.readAsDataURL(blob);
                });
            },
        });
        if (!answer || typeof answer.result !== 'string' || !answer.result.startsWith('data:image/')) return null;
        return asImage(await (await fetch(answer.result)).blob());
    } catch {
        return null;
    }
}

// "https://site/a/b/photo.jpg?x=1" -> "photo.jpg"; a data: picture or a name without an extension gets one from its type
function imageName(src, type) {
    const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
    let base = '';
    try {
        const url = new URL(src);
        if (url.protocol !== 'data:') base = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    } catch {
        // keep the made-up name
    }
    base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
    if (!base) return `image-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}`;
    return /\.\w{2,5}$/.test(base) ? base : `${base}.${ext}`;
}

// ---- The menu ----

async function sendFromMenu(info, tab) {
    const id = String(info.menuItemId);
    if (!id.startsWith(ROOT)) return;
    const { server, recent } = await loadSettings();
    const slug = id.includes(':') ? id.slice(ROOT.length + 1) : recent[0];
    if (!server) return flash(false, 'Set your Stashly server in the extension options first.');
    if (!slug) return flash(false, 'Open the Stashly popup and choose a stash first.');

    // A picture goes as a file; otherwise the selection wins, then the link, then the page itself
    const picture = info.mediaType === 'image' && info.srcUrl && !info.selectionText ? info.srcUrl : null;
    const text = info.selectionText || info.linkUrl || info.pageUrl;
    if (!picture && !text) return;
    // A Vault takes only sealed text and files: with the key kept by the popup they are sealed here, without it nothing is sent
    const probe = await probeStash(server, slug);
    if (probe.locked && probe.vault) return flash(false, `${slug} is a locked Vault. Open the popup to unlock it.`);
    let key = null;
    if (probe.vault) {
        key = await recallVaultKey(server, slug, probe.vault.wrapped);
        if (!key) return flash(false, `${slug} is a Vault. Open it in the popup first, with "Keep it open" ticked.`);
    }
    let result;
    let sent = `Sent to ${slug}`;
    if (picture) {
        const blob = await fetchImage(picture, tab, info.frameId);
        if (blob) {
            const file = new File([blob], imageName(picture, blob.type), { type: blob.type });
            result = key ? await vaultUpload(server, slug, key, file) : await sendFile(server, slug, file);
            sent = `Sent the picture to ${slug}`;
        } else {
            // The site does not let the picture be read: its address is sent, so nothing is lost
            result = key ? await sendVaultNote(server, slug, key, picture) : await sendNote(server, slug, picture);
            sent = `The picture could not be downloaded, so its address was sent to ${slug}`;
        }
    } else {
        result = key ? await sendVaultNote(server, slug, key, text) : await sendNote(server, slug, text);
    }
    if (result.ok) {
        await rememberStash(slug);
        return flash(true, sent);
    }
    const reason = result.status === 401 ? `${slug} is locked. Open the popup to unlock it.` : errorText(result);
    return flash(false, reason);
}
ext.contextMenus.onClicked.addListener(sendFromMenu);
