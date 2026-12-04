// Registers the service worker, which is what lets a phone install Stashly and offer it in the share sheet.
// Also remembers the stashes you open, so the share page can suggest them.
(function () {
    'use strict';

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        navigator.serviceWorker.register('/sw.js').catch(function () { /* the site works without it */ });
    }

    // The stash the installed app should reopen when it is launched (see launch.js). Only the name is kept.
    window.StashlyLast = {
        set: function (slug) { try { localStorage.setItem('sl_last_stash', slug); } catch (e) { /* not remembered */ } },
        // Forget it, but only if it is this stash (another tab may have moved on to a different one)
        clear: function (slug) {
            try { if (localStorage.getItem('sl_last_stash') === slug) localStorage.removeItem('sl_last_stash'); } catch (e) { /* nothing to forget */ }
        },
    };

    // The stash this device opens when Stashly is started (the installed app, or a new tab on the home page). It is the person's
    // own choice, for this browser only: another device keeps its own, and nothing is sent to the server. Only the name is kept.
    window.StashlyDefault = {
        get: function () { try { return localStorage.getItem('sl_default_stash') || ''; } catch (e) { return ''; } },
        set: function (slug) { try { localStorage.setItem('sl_default_stash', slug); } catch (e) { /* not remembered */ } },
        // Only if it is this stash (the choice may have moved on in another tab)
        clear: function (slug) {
            try { if (localStorage.getItem('sl_default_stash') === slug) localStorage.removeItem('sl_default_stash'); } catch (e) { /* nothing to forget */ }
        },
    };

    // Any Stashly page opened in this tab means the tab has already started: the home page then opens as itself, so Home in the
    // menu, and Back from the default stash, never bounce straight to it again (see launch.js).
    try { sessionStorage.setItem('sl_started', '1'); } catch (e) { /* the tab may not keep it */ }

    // A stash was renamed: carry the old name over in the suggestions and in the "reopen last stash" memory
    window.StashlyRenamed = function (oldSlug, newSlug) {
        try {
            if (localStorage.getItem('sl_default_stash') === oldSlug) localStorage.setItem('sl_default_stash', newSlug);
        } catch (e) { /* not remembered */ }
        try {
            var list = JSON.parse(localStorage.getItem('sl_recent_stashes') || '[]');
            if (!Array.isArray(list)) list = [];
            list = list.filter(function (name) { return name !== oldSlug && name !== newSlug; });
            list.unshift(newSlug);
            localStorage.setItem('sl_recent_stashes', JSON.stringify(list.slice(0, 8)));
            if (localStorage.getItem('sl_last_stash') === oldSlug) localStorage.setItem('sl_last_stash', newSlug);
        } catch (e) { /* not remembered */ }
    };

    // A stash is gone (deleted or expired): drop it from the share page's suggestions
    window.StashlyForget = function (slug) {
        // A default that no longer exists would only open a page saying so
        window.StashlyDefault.clear(slug);
        try {
            var list = JSON.parse(localStorage.getItem('sl_recent_stashes') || '[]');
            if (!Array.isArray(list)) return;
            localStorage.setItem('sl_recent_stashes', JSON.stringify(list.filter(function (name) { return name !== slug; })));
        } catch (e) { /* nothing to forget */ }
    };

    // Called by the stash page once a stash has opened. Only the name is kept, never a password or content.
    window.StashlyRemember = function (slug) {
        try {
            var list = JSON.parse(localStorage.getItem('sl_recent_stashes') || '[]');
            if (!Array.isArray(list)) list = [];
            list = list.filter(function (name) { return name !== slug; });
            list.unshift(slug);
            localStorage.setItem('sl_recent_stashes', JSON.stringify(list.slice(0, 8)));
        } catch (e) { /* not remembered */ }
    };
})();
