// "Copy from clipboard to stash": saves what you copy to a stash you choose (one per person). A page cannot watch the clipboard
// in the background: a browser lets it read the clipboard only while it is open and in focus. So this checks when you come
// back to Stashly (the tab or the installed app gets focus) and adds the text on the clipboard if it is new. Text only.
// Off until it is turned on for this device (account page or a stash's Options), because the clipboard often holds things
// like passwords. The other direction, "Copy from stash to clipboard", is a separate per-tab option (stash-live.js).
(function () {
    'use strict';

    var ON_KEY = 'sl_clip_on';
    // The last text seen on the clipboard, so the same text is never saved twice (and text Stashly copied itself is skipped)
    var LAST_KEY = 'sl_clip_last';

    function get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
    function set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* not remembered */ } }
    function remove(key) { try { localStorage.removeItem(key); } catch (e) { /* nothing to forget */ } }

    // Can this browser read the clipboard at all? (Needs a secure page; Firefox does not offer it to web pages.)
    function supported() {
        return Boolean(navigator.clipboard && typeof navigator.clipboard.readText === 'function' && window.isSecureContext);
    }

    function enabled() { return get(ON_KEY) === '1' && supported(); }

    var toast = window.StashlyUtil.toast;

    function send(path, method, body) {
        return window.StashlyUtil.api(path, { method: method, body: body });
    }

    // Tells the page (a stash's options, its menu, the account card) that something changed here
    function changed() {
        try { window.dispatchEvent(new CustomEvent('stashly-clipboard')); } catch (e) { /* an old browser: nothing repaints */ }
    }

    // What the server says: { signedIn, allowed, slug, label } (slug = the stash your copied text goes to, or null)
    function status() {
        return send('/api/me/clipboard', 'GET').then(function (res) {
            if (res.status === 401 || res.status === 404) return { signedIn: false, allowed: false, slug: null, label: null };
            var body = res.body || {};
            return { signedIn: Boolean(res.ok), allowed: body.enabled !== false, slug: body.slug || null, label: body.label || null };
        }, function () { return { signedIn: false, allowed: false, slug: null, label: null }; });
    }

    // Picks the stash copied text goes to (null picks none). Resolves to { slug, label } or { error }.
    function setTarget(slug) {
        return send('/api/me/clipboard', 'PUT', { slug: slug || null }).then(function (res) {
            if (!res.ok) return { error: (res.body && res.body.error) || 'Could not choose that stash.' };
            changed();
            return { slug: res.body.slug || null, label: res.body.label || null };
        });
    }

    // "Chrome Windows": which browser and system saved a note. It becomes the note's tag (chrome-windows), so the clips can be
    // filtered by device. Nothing else about the device is sent.
    function deviceName() {
        var ua = navigator.userAgent || '';
        var browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung' : /Firefox\//.test(ua) ? 'Firefox'
            : /Chrome\//.test(ua) || /CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
        var os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
            : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
        return (browser + ' ' + os).trim();
    }

    // The server saves it to the chosen stash unless it repeats the newest note there
    function saveNote(text) {
        return send('/api/me/clipboard/notes', 'POST', { text: text, device: deviceName() });
    }

    var busy = false;
    var toldNoStash = false;

    // Reads the clipboard and saves it when it holds new text. Quiet when there is nothing to do.
    function capture() {
        if (busy || !enabled() || document.visibilityState === 'hidden') return Promise.resolve();
        busy = true;
        return navigator.clipboard.readText().then(function (text) {
            var previous = get(LAST_KEY);
            if (!text || !text.trim() || text === previous) return null;
            set(LAST_KEY, text);
            return saveNote(text).then(function (res) {
                // Another device already saved this same text: nothing to say
                if (res.ok && res.body && res.body.duplicate) return;
                if (res.ok) toast('Saved to ' + ((res.body && (res.body.label || res.body.slug)) || 'your stash'));
                else if (res.status === 401) set(LAST_KEY, previous || ''); // signed out: save it once signed in again
                else if (res.status === 403) { remove(ON_KEY); changed(); } // the admin turned it off
                else if (res.status === 409) {
                    // No stash chosen (or it is gone): say so once, and save this text when one is chosen
                    set(LAST_KEY, previous || '');
                    if (!toldNoStash) { toldNoStash = true; toast('Pick a stash for your clipboard: "Copy from clipboard to stash" in its menu on My stashes.', true); }
                }
                else if (res.status === 413) toast((res.body && res.body.error) || 'That text is too long to save', true);
                else if (res.body && res.body.error) toast(res.body.error, true);
            });
        }).catch(function () { /* the browser did not allow reading it right now: try again at the next focus */ })
            .then(function () { busy = false; });
    }

    // Turns it on for this device, copying to the stash named (or the one already chosen). Must run from a click, because
    // that is when the browser may ask for permission to read the clipboard. What is on the clipboard now is not saved:
    // only what is copied from now on. Resolves to { slug, label } or { error }.
    function turnOn(slug) {
        if (!supported()) return Promise.resolve({ error: 'This browser cannot let Stashly read the clipboard.' });
        return navigator.clipboard.readText().then(function (text) {
            var chosen = slug ? setTarget(slug) : status().then(function (now) { return now.slug ? now : { error: 'Choose a stash first.' }; });
            return chosen.then(function (made) {
                if (made.error) return { error: made.error };
                set(LAST_KEY, text || '');
                set(ON_KEY, '1');
                toldNoStash = false;
                changed();
                return { slug: made.slug, label: made.label };
            });
        }, function () {
            return { error: 'Stashly needs permission to read the clipboard. Allow it in the browser and try again.' };
        });
    }

    function turnOff() { remove(ON_KEY); changed(); }

    window.StashlyClipboard = {
        supported: supported,
        enabled: enabled,
        status: status,
        setTarget: setTarget,
        turnOn: turnOn,
        turnOff: turnOff,
        capture: capture,
    };

    // When Stashly comes back into view or focus
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') capture(); });
    window.addEventListener('focus', capture);
    if (document.visibilityState === 'visible') setTimeout(capture, 600);
})();
