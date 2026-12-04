// Runs first on the home page (it is in the <head>), and sends the person straight to a stash, before the home page has
// drawn anything:
//  - When the installed app is launched from its icon, the manifest's start address carries ?source=pwa. The stash set as
//    this device's default (Options > This device) opens, or when none is set, the stash they had open last time.
//  - On an ordinary visit to the home page (a new tab, a bookmark, the address typed in), the default stash opens, but only
//    when there is one, and only the first time in this tab: coming back to the home page from a stash (the menu, Back)
//    always shows the home page, so the default can never trap anyone.
// With no default and no launch, the home page is never redirected.
(function () {
    'use strict';

    var KEY = 'sl_last_stash';
    var DEFAULT_KEY = 'sl_default_stash';
    var STARTED_KEY = 'sl_started';
    var LAUNCH = /(?:^|[?&])source=pwa(?:&|$)/;

    function read(store, key) {
        try { return store.getItem(key); } catch (e) { return null; }
    }

    // Only a well-formed stash name is ever followed
    function valid(name) {
        return typeof name === 'string' && /^[a-z0-9_-]{4,64}$/.test(name) ? name : null;
    }

    // The stash to open for this address, or null. storage is a localStorage-like object; session (optional) is a
    // sessionStorage-like one, which says whether this tab has already shown a Stashly page.
    function target(search, storage, session) {
        if (!storage) return null;
        var preferred = valid(read(storage, DEFAULT_KEY));
        if (LAUNCH.test(String(search || ''))) return preferred || valid(read(storage, KEY));
        if (!preferred || !session) return null;
        return read(session, STARTED_KEY) ? null : preferred;
    }

    var api = { target: target, KEY: KEY, DEFAULT_KEY: DEFAULT_KEY, STARTED_KEY: STARTED_KEY };

    if (typeof window !== 'undefined' && window.location) {
        var slug = null;
        var session = null;
        try { session = window.sessionStorage; } catch (e) { session = null; }
        // The same page is also My stashes (/account): that address is a way to ask for the list, so it never redirects
        var home = window.location.pathname === '/' || window.location.pathname === '/index.html';
        try { slug = home ? target(window.location.search, window.localStorage, session) : null; } catch (e) { slug = null; }
        // This tab has started now, whether or not it is sent anywhere
        try { if (session) session.setItem(STARTED_KEY, '1'); } catch (e) { /* the tab may not keep it */ }
        if (slug) {
            window.location.replace('/s/' + slug);
        } else if (LAUNCH.test(window.location.search) && window.history && window.history.replaceState) {
            // Nothing to go back to: stay on the home page, with a clean address
            window.history.replaceState(null, '', window.location.pathname);
        }
    }

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
