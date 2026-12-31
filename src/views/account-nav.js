// Who is signed in, and Sign out, at the very bottom of the left menu (below the theme switch and the version) of every page that has one. A visitor who is not
// signed in sees a "Guest" chip that links to the sign-in page; nothing is drawn when the server has accounts off. The pages that sign people in or out call
// StashlyAccountNav.refresh() so the block appears or goes away without a reload.
(function () {
    'use strict';

    var footer = document.querySelector('.sidebar-footer');
    if (!footer || typeof fetch !== 'function') return;

    var KEY = 'sl_account_nav';
    var block = null;

    // The Settings gear, drawn with DOM calls (no markup parsing)
    function gearIcon() {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        var circle = document.createElementNS(ns, 'circle');
        circle.setAttribute('cx', '12');
        circle.setAttribute('cy', '12');
        circle.setAttribute('r', '3');
        svg.appendChild(circle);
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z');
        svg.appendChild(path);
        return svg;
    }

    var ICON = '<svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>';

    // What to show for a user: the display name (or the username) and the role. The username (when it is not the name already)
    // is not on the card: it is in the tooltip of the name and picture.
    function describe(user) {
        var name = user.displayName || user.username;
        var role = user.role === 'admin' ? 'Admin' : 'User';
        return { name: name, handle: user.displayName ? '@' + user.username : '', sub: role };
    }

    // The last person seen is drawn at once, so the block does not pop in after the page; the server's answer confirms
    // it or takes it away
    function remembered() {
        try {
            var value = JSON.parse(localStorage.getItem(KEY) || 'null');
            return value && typeof value.name === 'string' ? value : null;
        } catch (e) {
            return null;
        }
    }
    function remember(info) {
        try {
            if (info) localStorage.setItem(KEY, JSON.stringify(info));
            else localStorage.removeItem(KEY);
        } catch (e) { /* not remembered */ }
    }

    function build() {
        var group = document.createElement('div');
        group.className = 'nav-account';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', 'Account');

        var who = document.createElement('div');
        who.className = 'nav-user';
        var avatar = document.createElement('span');
        avatar.className = 'nav-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        var text = document.createElement('span');
        text.className = 'nav-user-text label';
        var name = document.createElement('span');
        name.className = 'nav-user-name';
        var sub = document.createElement('span');
        sub.className = 'nav-user-sub';
        text.appendChild(name);
        text.appendChild(sub);
        who.appendChild(avatar);
        who.appendChild(text);

        var out = document.createElement('button');
        out.type = 'button';
        out.id = 'signOutButton';
        // An icon at the right end of the name row (the word is its tooltip and its accessible name)
        out.className = 'nav-signout';
        out.title = 'Sign out';
        out.setAttribute('aria-label', 'Sign out');
        var holder = document.createElement('span');
        holder.innerHTML = ICON; // constant markup from this file only
        out.appendChild(holder.firstChild);
        out.addEventListener('click', signOut);
        who.appendChild(out);

        // Your own details and settings, on every page: its own link at the top of the footer, lit while Settings is open
        var settings = document.createElement('a');
        settings.id = 'settingsLink';
        settings.className = 'nav-link' + (location.pathname === '/settings' ? ' active' : '');
        settings.href = '/settings';
        settings.title = 'User Settings';
        if (location.pathname === '/settings') settings.setAttribute('aria-current', 'page');
        settings.appendChild(gearIcon());
        var settingsLabel = document.createElement('span');
        settingsLabel.className = 'label';
        settingsLabel.textContent = 'User Settings';
        settings.appendChild(settingsLabel);

        group.appendChild(who);
        group._settings = settings;
        group._parts = { who: who, avatar: avatar, name: name, sub: sub };
        return group;
    }

    function paint(info) {
        if (!block) {
            block = build();
            // Footer, top to bottom: Settings, the theme switch (CSS order), the card with the name and its sign-out icon,
            // then the version
            footer.appendChild(block._settings);
            footer.appendChild(block);
            document.body.classList.add('has-account-nav');
        }
        var parts = block._parts;
        parts.name.textContent = info.name;
        parts.sub.textContent = info.sub;
        parts.avatar.textContent = Array.from(info.name)[0] || '?';
        parts.who.title = 'Signed in as ' + info.name + (info.handle ? ' ' + info.handle : '') + (info.sub ? ' (' + info.sub + ')' : '');
    }

    // ---- pinned stashes: quick links under the main menu, on every page ----
    // Drawn with DOM calls (no markup parsing)
    function pinIcon() {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        ['M12 17v5', 'M9 3h6l-1 7 4 3v2H6v-2l4-3z'].forEach(function (d) {
            var path = document.createElementNS(ns, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
        });
        return svg;
    }
    // The two-letter mark a pinned stash shows in the narrow menu: the first letter of its first two words
    // ("Work Notes" is WN), or the first two letters of a single word ("budget" is BU)
    function initialsOf(name) {
        var words = String(name || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if (!words.length) return '?';
        var chars = words.length > 1 ? [Array.from(words[0])[0], Array.from(words[1])[0]] : Array.from(words[0]).slice(0, 2);
        return chars.join('').toUpperCase();
    }
    // The narrow menu has no room for names, and the browser's own tooltip is slow and easy to miss, so a name shows next
    // to the pointer or the focused link at once
    var tip = null;
    function showTip(link) {
        if (!document.body.classList.contains('sidebar-collapsed') || !link.dataset.tip) return;
        if (!tip) {
            tip = document.createElement('div');
            tip.className = 'nav-tip';
            tip.setAttribute('role', 'tooltip');
            document.body.appendChild(tip);
        }
        link.removeAttribute('title'); // not twice
        tip.textContent = link.dataset.tip;
        var box = link.getBoundingClientRect();
        tip.style.left = Math.round(box.right + 8) + 'px';
        tip.style.top = Math.round(box.top + box.height / 2) + 'px';
        tip.classList.add('show');
    }
    function hideTip(link) {
        if (tip) tip.classList.remove('show');
        if (link && link.dataset.tip) link.title = link.dataset.tip;
    }
    var pinBox = null;
    var PINS_KEY = 'sl_pinned_slugs';
    var here = location.pathname.split('/')[1] === 's' ? decodeURIComponent(location.pathname.split('/')[2] || '').toLowerCase() : '';

    // The stash page lists the open stash in the menu too. When it is one of the pinned ones, the Pinned list already
    // shows it (as the current one), so this second entry is hidden instead of showing the same stash twice.
    function setOpenStashVisible(visible) {
        var open = document.getElementById('thisStashLink');
        if (open) open.classList.toggle('hidden', !visible);
    }
    // The pinned names seen last time, so the open stash's entry is right on first paint (the server's answer confirms)
    function rememberedPins() {
        try {
            var list = JSON.parse(localStorage.getItem(PINS_KEY) || '[]');
            return Array.isArray(list) ? list : [];
        } catch (e) { return []; }
    }
    function rememberPins(slugs) {
        try { localStorage.setItem(PINS_KEY, JSON.stringify(slugs)); } catch (e) { /* not remembered */ }
    }
    // The names to show for pinned stashes that have one besides their own, by stash name
    var LABELS_KEY = PINS_KEY + '_labels';
    function rememberedLabels() {
        try { return JSON.parse(localStorage.getItem(LABELS_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function rememberLabels(stashes) {
        var map = {};
        stashes.forEach(function (s) { if (s.label) map[s.slug] = s.label; });
        try { localStorage.setItem(LABELS_KEY, JSON.stringify(map)); } catch (e) { /* not remembered */ }
    }
    if (here && rememberedPins().indexOf(here) !== -1) setOpenStashVisible(false);

    function drawPins(stashes) {
        var nav = document.querySelector('.sidebar-nav');
        if (!nav) return;
        var pinned = stashes.filter(function (s) { return s.pinned && !s.needsPassword; });
        rememberPins(pinned.map(function (s) { return s.slug; }));
        rememberLabels(pinned);
        // On a phone the menu is closed, so a dot on its button says a pinned stash has something new
        document.body.classList.toggle('pins-new', pinned.some(function (s) { return s.newItems > 0; }));
        setOpenStashVisible(!(here && pinned.some(function (s) { return s.slug === here; })));
        if (!pinned.length) { if (pinBox) { pinBox.remove(); pinBox = null; } return; }
        if (!pinBox) {
            pinBox = document.createElement('div');
            pinBox.className = 'nav-pins';
            pinBox.setAttribute('role', 'group');
            pinBox.setAttribute('aria-label', 'Pinned stashes');
            // Menu order: Home, My stashes, Pinned, the open stash (stash page only), then Admin (admin-nav.js appends its
            // section last, so this is right whichever script finishes first)
            nav.insertBefore(pinBox, nav.querySelector('#thisStashLink, .nav-section, .nav-section-label'));
        }
        pinBox.textContent = '';
        var heading = document.createElement('div');
        heading.className = 'nav-pins-title label';
        heading.textContent = 'Pinned';
        pinBox.appendChild(heading);
        pinned.forEach(function (stash) {
            var link = document.createElement('a');
            link.className = 'nav-link nav-pin' + (stash.slug === here ? ' active' : '');
            link.href = '/s/' + encodeURIComponent(stash.slug);
            link.title = (stash.label ? stash.label + ' (' + stash.slug + ')' : stash.slug) + (stash.newItems ? ' (' + stash.newItems + ' new)' : '');
            link.dataset.tip = link.title;
            link.setAttribute('aria-label', link.title);
            link.addEventListener('mouseenter', function () { showTip(link); });
            link.addEventListener('focus', function () { showTip(link); });
            link.addEventListener('mouseleave', function () { hideTip(link); });
            link.addEventListener('blur', function () { hideTip(link); });
            link.appendChild(pinIcon());
            var mark = document.createElement('span');
            mark.className = 'nav-pin-mark';
            mark.setAttribute('aria-hidden', 'true');
            mark.textContent = initialsOf(stash.label || stash.slug);
            link.appendChild(mark);
            var label = document.createElement('span');
            label.className = 'label';
            label.textContent = stash.label || stash.slug;
            link.appendChild(label);
            if (stash.newItems > 0) {
                var badge = document.createElement('span');
                badge.className = 'nav-badge label';
                badge.textContent = String(stash.newItems);
                link.appendChild(badge);
            }
            pinBox.appendChild(link);
        });
    }

    // The stash list asked for while the page starts is shared: the menu (below) and the Home page's list each take it once, so
    // the server builds it once instead of two or three times. Anything asked for later (after a pin, say) is a new request.
    var startList = null;
    var startListTakers = {};
    function startupStashes(who) {
        if (!startList || startListTakers[who]) return null;
        startListTakers[who] = true;
        return startList;
    }
    function startStashesRequest() {
        if (!startList) {
            startList = window.StashlyUtil.api('/api/me/stashes');
            startList.catch(function () { /* each taker handles failure */ });
            // Forgotten after a few seconds, so a taker that comes late asks again
            setTimeout(function () { startList = null; }, 4000);
        }
        return startList;
    }

    function refreshPins() {
        return (startupStashes('nav') || window.StashlyUtil.api('/api/me/stashes'))
            .then(function (res) { return res.ok ? res.body : null; })
            .then(function (body) { if (body && body.stashes) drawPins(body.stashes); else drawPins([]); })
            .catch(function () { /* keeps what it shows */ });
    }

    // A visitor who is not signed in (on a server that has accounts) sees a "Guest" chip where the account card is. It is a
    // link to the sign-in page.
    var guestBlock = null;
    function paintGuest() {
        if (guestBlock) return;
        guestBlock = document.createElement('a');
        guestBlock.className = 'nav-account nav-guest';
        guestBlock.href = '/account#signin';
        guestBlock.title = 'You are using Stashly as a guest. Sign in to keep your stashes together.';
        var avatar = document.createElement('span');
        avatar.className = 'nav-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = 'G';
        var text = document.createElement('span');
        text.className = 'nav-user-text label';
        var name = document.createElement('span');
        name.className = 'nav-user-name';
        name.textContent = 'Guest';
        var sub = document.createElement('span');
        sub.className = 'nav-user-sub';
        sub.textContent = 'Sign In';
        text.appendChild(name);
        text.appendChild(sub);
        var row = document.createElement('span');
        row.className = 'nav-user';
        row.appendChild(avatar);
        row.appendChild(text);
        guestBlock.appendChild(row);
        footer.appendChild(guestBlock);
    }
    function clearGuest() {
        if (guestBlock) guestBlock.remove();
        guestBlock = null;
    }

    function clear() {
        if (pinBox) { pinBox.remove(); pinBox = null; }
        rememberPins([]);
        setOpenStashVisible(true);
        document.body.classList.remove('pins-new');
        if (block) { block._settings.remove(); block.remove(); }
        block = null;
        document.body.classList.remove('has-account-nav');
    }

    // Who is signed in: { ok, status, body }. The first answer is shared with the stash page's own script
    // (StashlyAccountNav.firstMe), so the page does not ask the server the same thing twice while it starts.
    function getMe() {
        return window.StashlyUtil.api('/api/me');
    }
    var firstMe = null;

    function refresh() {
        var request = firstMe;
        firstMe = null; // only the very first call reuses the page-start request; later ones (after sign in or out) ask again
        return (request || getMe())
            .then(function (res) { return res.body; })
            .then(function (body) {
                if (body && body.enabled && body.user) {
                    clearGuest();
                    if (window.StashlyActivityLink) window.StashlyActivityLink('user', true);
                    // The colour picked on another device follows the account
                    if (window.StashlyAccent) window.StashlyAccent.set(body.accent || 'blue');
                    var info = describe(body.user);
                    remember(info);
                    paint(info);
                    refreshPins();
                } else {
                    remember(null);
                    clear();
                    if (window.StashlyActivityLink) window.StashlyActivityLink('user', false);
                    if (body && body.enabled) paintGuest(); else clearGuest();
                }
            })
            .catch(function () { /* keeps what it shows */ });
    }

    // Ends the account session, and also clears the old admin-password cookie (scripts may have set one in this browser),
    // so nothing is left signed in. The page then reloads, so everything on it that depended on who you were (My stashes,
    // the Admin section, Follow) is drawn for a guest.
    // What the server cannot clear after a sign-out: the Vault keys kept on this device, and other open tabs, which still
    // show what they had unlocked until they load again
    function forgetUnlocked() {
        var forgotten = new Promise(function (resolve) {
            try {
                var request = indexedDB.deleteDatabase('stashly-vault');
                request.onsuccess = request.onerror = request.onblocked = function () { resolve(); };
            } catch (e) { resolve(); }
        });
        return forgotten.then(function () {
            // A shared computer goes back to the usual colour
            if (window.StashlyAccent) window.StashlyAccent.set('blue');
            try { localStorage.setItem('sl_signed_out', String(Date.now())); } catch (e) { /* other tabs are not told */ }
        });
    }
    window.StashlyForgetUnlocked = forgetUnlocked;

    window.addEventListener('storage', function (event) {
        if (event.key === 'sl_signed_out' && event.newValue) location.reload();
    });

    function signOut(event) {
        var button = event.currentTarget;
        button.disabled = true;
        function post(path) {
            return fetch(path, { method: 'POST', credentials: 'same-origin' }).catch(function () { return null; });
        }
        Promise.all([post('/api/auth/logout'), post('/api/admin/logout')]).then(forgetUnlocked).then(function () {
            remember(null);
            try {
                localStorage.setItem('sl_signed_in', '0');
                localStorage.setItem('sl_admin_nav', '0');
            } catch (e) { /* not remembered */ }
            location.reload();
        });
    }

    // Started now, and used by the first refresh() below
    firstMe = getMe();
    var shared = firstMe;
    // Taken once by the Home page's own start, so it does not ask who is signed in a second time
    var onceMe = shared;
    window.StashlyAccountNav = {
        refresh: refresh,
        refreshPins: refreshPins,
        firstMe: function () { return shared; },
        meOnce: function () { var request = onceMe; onceMe = null; return request; },
        stashesOnce: function () { return startupStashes('page'); },
    };
    var known = remembered();
    if (known) {
        // Signed in last time: the stash list is asked for now, alongside the question of who is signed in, instead of after it
        startStashesRequest();
        paint(known);
        // The pinned stashes seen last time are drawn at once too, so the menu does not grow after the page appears;
        // the server's answer (with the new-item counts) replaces them a moment later
        var pins = rememberedPins();
        var labels = rememberedLabels();
        if (pins.length) drawPins(pins.map(function (slug) { return { slug: slug, label: labels[slug] || null, pinned: true }; }));
    }
    refresh();
})();
