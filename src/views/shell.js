// The sidebar: collapse to icons and remember it, and show which release is running at the bottom of it
(function () {
    'use strict';

    var KEY = 'sl_sidebar_collapsed';
    var VERSION_KEY = 'sl_version';

    // One request for the server's public config, shared with the page script that needs it (home-actions.js), started as soon
    // as this script runs instead of after the page has drawn. Resolves to { ok, status, body }.
    var configRequest = null;
    function getConfig() {
        if (!configRequest) {
            configRequest = fetch('/api/config', { credentials: 'same-origin' }).then(function (res) {
                return res.json().catch(function () { return null; }).then(function (body) {
                    return { ok: res.ok, status: res.status, body: body };
                });
            });
        }
        return configRequest;
    }
    window.StashlyConfig = getConfig;
    if (typeof fetch === 'function') getConfig().catch(function () { /* each user of it handles failure */ });

    function read() {
        try {
            return localStorage.getItem(KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    // On a phone the sidebar is a slide-over menu, always shown in full, so "collapsed" only applies on a wide screen
    var phone = window.matchMedia('(max-width: 760px)');

    function apply(collapsed) {
        document.body.classList.toggle('sidebar-collapsed', collapsed && !phone.matches);
        var button = document.getElementById('collapseButton');
        if (button) {
            button.setAttribute('aria-expanded', String(!collapsed));
            button.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
            button.setAttribute('aria-label', button.title);
        }
    }

    // Which release is running (the server says so in /api/config), in the footer of the menu below the account card, with a
    // "What's new" link to the release notes. The last version seen is drawn at once, so it does not pop in after the
    // page; the server's answer replaces it (a new release shows up on the next load).
    function showVersion() {
        var footer = document.querySelector('.sidebar-footer');
        if (!footer || typeof fetch !== 'function') return;
        var link = document.createElement('a');
        link.className = 'version-btn label';
        link.href = 'https://github.com/sunnykatiyar50/stashly/releases';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        var text = document.createElement('span');
        text.className = 'app-version';
        var hint = document.createElement('span');
        hint.className = 'version-hint';
        hint.textContent = "What's new";
        link.appendChild(text);
        link.appendChild(hint);
        function paint(version) {
            text.textContent = 'v' + version;
            link.title = 'Stashly ' + version + ': see what is new in this release';
            if (!link.parentNode) footer.appendChild(link);
        }
        try {
            var remembered = localStorage.getItem(VERSION_KEY);
            if (remembered) paint(remembered);
        } catch (e) { /* nothing remembered */ }
        getConfig().then(function (res) {
            if (!res.ok || !res.body || !res.body.version) return;
            paint(res.body.version);
            try { localStorage.setItem(VERSION_KEY, res.body.version); } catch (e) { /* not remembered */ }
        }).catch(function () { /* no version label this time */ });
    }

    // The Activity link, just above Docs, for someone signed in (account-nav.js says so) or an admin (admin-nav.js). What was
    // true last time is drawn at once, so it does not pop in after the page.
    var ACTIVITY_KEY = 'sl_activity_nav';
    var activityFor = {};

    function drawActivityLink(on) {
        var box = document.querySelector('.sidebar-docs');
        var link = document.getElementById('activityNavLink');
        if (!on) { if (link) link.remove(); return; }
        if (!box || link) return;
        var here = location.pathname === '/activity';
        link = document.createElement('a');
        link.id = 'activityNavLink';
        link.className = 'nav-link' + (here ? ' active' : '');
        link.href = '/activity';
        link.title = 'Activity';
        if (here) link.setAttribute('aria-current', 'page');
        // Constant markup from this file only
        link.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>';
        var label = document.createElement('span');
        label.className = 'label';
        label.textContent = 'Activity';
        link.appendChild(label);
        box.insertBefore(link, box.firstChild);
    }

    window.StashlyActivityLink = function (who, on) {
        activityFor[who] = on;
        var show = Boolean(activityFor.user || activityFor.admin);
        drawActivityLink(show);
        try { localStorage.setItem(ACTIVITY_KEY, show ? '1' : '0'); } catch (e) { /* not remembered */ }
    };

    // A Docs link in the menu of every page, low in the menu, above the line that starts the footer (Settings, theme). It has a small arrow: pressing it opens
    // and closes the list of the docs pages under it (open on the Docs page, closed elsewhere, and remembered once you choose).
    var DOCS_PAGES = [['start', 'Getting started'], ['features', 'Features'], ['api', 'API and scripts'], ['mcp', 'AI assistants (MCP)']];
    function addDocsLink() {
        var footer = document.querySelector('.sidebar-footer');
        if (!footer || document.getElementById('docsNavLink')) return;
        var onDocs = location.pathname === '/docs';
        var link = document.createElement('a');
        link.id = 'docsNavLink';
        link.className = 'nav-link has-sub' + (onDocs ? ' active' : '');
        link.href = '/docs';
        link.title = 'Docs';
        if (onDocs) link.setAttribute('aria-current', 'page');
        link.setAttribute('aria-controls', 'docsTabs');
        link.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
        var label = document.createElement('span');
        label.className = 'label';
        label.textContent = 'Docs';
        link.appendChild(label);

        var tabs = document.createElement('ul');
        tabs.id = 'docsTabs';
        tabs.className = 'nav-sub';
        tabs.setAttribute('aria-label', 'Docs pages');
        DOCS_PAGES.forEach(function (page) {
            var li = document.createElement('li');
            var a = document.createElement('a');
            a.href = '/docs#' + page[0];
            a.dataset.doc = page[0];
            a.textContent = page[1];
            li.appendChild(a);
            tabs.appendChild(li);
        });
        var box = document.createElement('div');
        box.className = 'sidebar-docs';
        box.appendChild(link);
        box.appendChild(tabs);
        footer.parentNode.insertBefore(box, footer);

        var KEY = 'sl_docs_menu';
        var open = onDocs;
        try {
            var saved = localStorage.getItem(KEY);
            if (saved) open = saved === 'open';
        } catch (e) { /* not remembered */ }
        function set(on) {
            tabs.classList.toggle('hidden', !on);
            link.classList.toggle('collapsed', !on);
            link.setAttribute('aria-expanded', on ? 'true' : 'false');
        }
        set(open);
        link.addEventListener('click', function (event) {
            event.preventDefault();
            open = !open;
            set(open);
            try { localStorage.setItem(KEY, open ? 'open' : 'closed'); } catch (e) { /* not remembered */ }
        });
    }
    addDocsLink();
    try { drawActivityLink(localStorage.getItem(ACTIVITY_KEY) === '1'); } catch (e) { /* drawn when the server answers */ }

    // The phone's slide-over menu: the menu button opens it; the dimmed page, Esc, or choosing a link closes it
    function setupDrawer() {
        var button = document.querySelector('.drawer-button');
        var sidebar = document.getElementById('sidebar');
        if (!button || !sidebar) return;
        function set(open) {
            // Back closes the menu (back.js)
            if (window.StashlyBack) { if (open) window.StashlyBack.push('drawer', function () { set(false); }); else window.StashlyBack.release('drawer'); }
            document.body.classList.toggle('drawer-open', open);
            button.setAttribute('aria-expanded', String(open));
            button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
            if (open) {
                var first = sidebar.querySelector('a, button');
                if (first) first.focus();
            } else if (document.activeElement && sidebar.contains(document.activeElement)) {
                button.focus();
            }
        }
        button.addEventListener('click', function () { set(!document.body.classList.contains('drawer-open')); });
        var backdrop = document.querySelector('.drawer-backdrop');
        if (backdrop) backdrop.addEventListener('click', function () { set(false); });
        sidebar.addEventListener('click', function (event) {
            if (event.target.closest && event.target.closest('a[href]')) set(false);
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && document.body.classList.contains('drawer-open')) set(false);
        });
        // Back to a wide screen, or back to the page from the browser's cache: never leave the menu open
        function closeIfWide() { if (!phone.matches) set(false); }
        if (phone.addEventListener) phone.addEventListener('change', closeIfWide); else phone.addListener(closeIfWide);
        window.addEventListener('pageshow', function () { set(false); });
    }

    document.addEventListener('DOMContentLoaded', function () {
        apply(read());
        var onPhoneChange = function () { apply(read()); };
        if (phone.addEventListener) phone.addEventListener('change', onPhoneChange); else phone.addListener(onPhoneChange);
        setupDrawer();
        showVersion();
        var button = document.getElementById('collapseButton');
        if (!button) return;
        button.addEventListener('click', function () {
            var collapsed = !document.body.classList.contains('sidebar-collapsed');
            try {
                localStorage.setItem(KEY, collapsed ? '1' : '0');
            } catch (e) {
                // not remembered
            }
            apply(collapsed);
        });
    });
})();
