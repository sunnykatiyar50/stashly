// The account page: the one sign-in for everyone (users and the server's admin), where followed stashes are watched in one place
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var states = { loading: $('stateLoading'), disabled: $('stateDisabled'), login: $('stateLogin'), reset: $('stateReset'), account: $('viewAccount') };
    var me = null;
    var refreshTimer = null;
    var REFRESH_MS = 20000;

    // ---- helpers ----

    var U = window.StashlyUtil;
    var api = U.api;
    var toast = U.toast;
    var make = U.make;
    var relativeTime = U.relativeTime;
    var expiryText = U.expiryText;
    var openDialog = U.openDialog;
    var closeOnBackdrop = U.closeOnBackdrop;

    // The page is the home page: the same top for everyone, then the sign-in (when accounts are on and nobody is signed in),
    // the lists of a signed-in user, or, for guests, the stashes opened on this device
    // What the page looked like last time, kept in this tab only (sessionStorage; it goes when the tab closes, and signing out
    // replaces it), so moving between pages paints the page at once instead of "Loading..." and then the lists popping in.
    // The server is still asked every time, and its answer replaces this.
    var SNAP_KEY = 'sl_home_snapshot';
    function saveSnapshot(snap) {
        try { sessionStorage.setItem(SNAP_KEY, JSON.stringify(snap)); } catch (e) { /* not kept */ }
    }
    function readSnapshot() {
        try {
            var snap = JSON.parse(sessionStorage.getItem(SNAP_KEY) || 'null');
            return snap && typeof snap.kind === 'string' ? snap : null;
        } catch (e) { return null; }
    }

    function show(name) {
        if (name === 'login' || name === 'disabled') saveSnapshot({ kind: name });
        Object.keys(states).forEach(function (key) { states[key].classList.toggle('hidden', key !== name); });
        var signedIn = name === 'account';
        $('homeTitle').textContent = signedIn ? 'My Stashes' : 'Stashly';
        document.title = signedIn ? 'My stashes · Stashly' : 'Stashly';
        ['whoInfo', 'roleChip', 'logoutButton', 'exportButton', 'restoreButton'].forEach(function (id) { $(id).classList.toggle('hidden', !signedIn); });
        $('signInButton').classList.toggle('hidden', name !== 'login');
        if (name !== 'login' && loginDialog.open) loginDialog.close();
        var guest = name === 'disabled' || name === 'login';
        $('recentGroup').classList.toggle('hidden', !guest);
        if (guest && window.StashlyHome) window.StashlyHome.paintRecent();
    }

    // ---- the sign-in dialog, opened from the header's Sign in button (and by /account#signin or ?next=/admin) ----

    var loginDialog = $('loginDialog');
    function openLogin(focusPassword) {
        $('loginError').textContent = '';
        if (!loginDialog.open) openDialog(loginDialog);
        $(focusPassword ? 'loginPassword' : 'loginUsername').focus();
    }
    $('signInButton').addEventListener('click', function () { openLogin(); });
    $('loginCancel').addEventListener('click', function () { loginDialog.close(); });
    closeOnBackdrop(loginDialog);
    Array.prototype.forEach.call(document.querySelectorAll('.signin-link'), function (link) {
        link.addEventListener('click', function () { openLogin(); });
    });

    // Asked for by the address: #signin (the menu's Guest link from other pages), or ?next=/admin (the admin area's Sign in)
    function wantsLogin() {
        if (location.hash === '#signin') {
            history.replaceState(null, '', location.pathname + location.search);
            return true;
        }
        return Boolean(nextTarget(location.search));
    }
    // Already on this page: the Guest link only changes the address's #
    window.addEventListener('hashchange', function () { if (!me && wantsLogin() && !states.login.classList.contains('hidden')) openLogin(); });

    // For the create form (home-actions.js): a signed-in user's new stash starts private, and a guest who may not create is
    // offered the sign-in instead
    window.StashlyAccount = { signedIn: function () { return Boolean(me); }, openLogin: function () { openLogin(); } };

    // Static markup from this file (never from the server)
    var LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';

    // ---- sign in and out ----

    // Where to go after signing in: only the admin area, and only when the address says exactly next=/admin. Anything else
    // (another path, a full address, "//evil.example", a look-alike such as /admin/x) is ignored, so the page can never
    // be used to send someone to another site.
    function nextTarget(search) {
        var match = /[?&]next=([^&#]*)/.exec(search || '');
        var value = '';
        try { value = match ? decodeURIComponent(match[1]) : ''; } catch (err) { value = ''; }
        return value === '/admin' ? '/admin' : '';
    }

    $('loginForm').addEventListener('submit', function (event) {
        event.preventDefault();
        var error = $('loginError');
        error.textContent = '';
        var username = $('loginUsername').value.trim();
        var password = $('loginPassword').value;
        if (!username || !password) { error.textContent = 'Enter your username and password.'; return; }
        $('loginButton').disabled = true;
        api('/api/auth/login', { method: 'POST', body: { username: username, password: password } }).then(function (res) {
            $('loginButton').disabled = false;
            if (res.ok) {
                $('loginPassword').value = '';
                start(true);
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not sign in.';
                $('loginPassword').select();
            }
        }).catch(function () {
            $('loginButton').disabled = false;
            error.textContent = 'Could not reach the server.';
        });
    });

    $('logoutButton').addEventListener('click', function () {
        api('/api/auth/logout', { method: 'POST' }).then(function () {
            if (window.StashlyForgetUnlocked) window.StashlyForgetUnlocked();
            me = null;
            stopRefresh();
            show('login');
            if (window.StashlyHome) window.StashlyHome.refresh();
        });
    });

    function sessionEnded() {
        me = null;
        stopRefresh();
        show('login');
        if (window.StashlyHome) window.StashlyHome.refresh();
        toast('Your session ended. Sign in again.', true);
    }

    // ---- the list of followed stashes ----

    // Each load is numbered, so an answer that comes back after a newer one was asked for is thrown away
    var listSeq = 0;
    var listRequest = null;
    var listRetry = null;
    // The list as last drawn, and whether the admin allows "Copy from clipboard to stash" (the rows offer it only then)
    var lastStashes = [];
    var clipboardAllowed = false;

    function loadList() {
        var mine = ++listSeq;
        // The first load can take the request the page's start already sent (account-nav.js)
        var nav = window.StashlyAccountNav;
        var early = nav && nav.stashesOnce ? nav.stashesOnce() : null;
        listRequest = (early || api('/api/me/stashes')).then(function (res) {
            if (mine !== listSeq) return null;
            if (res.status === 401) return sessionEnded();
            if (!res.ok) return null;
            // Drawing the rows again would pull the open "..." menu away from its button: wait until it is closed
            if (U.isMenuOpen()) {
                if (!listRetry) listRetry = setTimeout(function () { listRetry = null; loadList(); }, 1000);
                return null;
            }
            // The same answer as what is on the page (the common case for the 20-second refresh): leave the rows alone, so the page
            // does not redraw for nothing. It is redrawn at least once a minute, so "5 min left" and "3 h ago" keep moving.
            if (listKeyOf(res.body.stashes) !== listKey || Date.now() - listDrawnAt > LIST_REDRAW_MS) {
                renderList(res.body.stashes);
                if (me) saveSnapshot({ kind: 'account', me: me, stashes: res.body.stashes });
            }
            $('refreshInfo').textContent = 'Updated ' + new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '. Refreshes by itself while this page is open.';
            return null;
        }).catch(function () { /* the next refresh tries again */ }).then(function () {
            if (mine === listSeq) listRequest = null;
        });
        return listRequest;
    }

    // The timer and coming back to the tab: one request is enough when one is already on its way (coming back fires both
    // focus and visibilitychange). A change made on this page (pin, unfollow) asks again with loadList().
    function refreshList() {
        // Not while a "..." menu is open: the rows must stay as they are under it
        if (U.isMenuOpen()) return Promise.resolve();
        return listRequest || loadList();
    }

    // How the stashes are ordered inside each list: the server's order (pinned, then latest activity), or by name, by when
    // they were added to your list, or by their last activity. Kept on this device only. Pinned stashes stay on top.
    var SORT_KEY = 'stashly.stashSort';
    var SORT_ICON = ['M7 4v16', 'M3 16l4 4 4-4', 'M17 20V4', 'M13 8l4-4 4 4'];
    var SORT_CHOICES = [
        ['default', 'Pinned, then latest activity'], null,
        ['name-asc', 'Name, A to Z'], ['name-desc', 'Name, Z to A'], null,
        ['added-desc', 'Date added, newest first'], ['added-asc', 'Date added, oldest first'], null,
        ['activity-desc', 'Last activity, newest first'], ['activity-asc', 'Last activity, oldest first'],
    ];
    var stashSort = 'default';
    try {
        var savedSort = localStorage.getItem(SORT_KEY);
        if (SORT_CHOICES.some(function (entry) { return entry && entry[0] === savedSort; })) stashSort = savedSort;
    } catch (e) { /* storage may be blocked */ }

    function sortKeyOf(stash, by) {
        if (by === 'name') return String(stash.label || stash.slug).toLowerCase();
        if (by === 'added') return stash.addedAt || '';
        // A stash with nothing in it yet counts from when it was added
        return stash.latestAt || stash.addedAt || '';
    }

    // A new list in the chosen order (the one given is left as it is). Array.sort keeps equal ones in their given order.
    function sortStashes(stashes) {
        if (stashSort === 'default') return stashes;
        var parts = stashSort.split('-');
        var by = parts[0];
        var sign = parts[1] === 'asc' ? 1 : -1;
        return stashes.slice().sort(function (a, b) {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            var x = sortKeyOf(a, by);
            var y = sortKeyOf(b, by);
            return x === y ? 0 : x < y ? -sign : sign;
        });
    }

    // One small icon button, in the heading row of the first list that is showing ("Created by You" for most people). It
    // opens the choices, with the current one ticked, and is lit when something other than the usual order is chosen.
    var sortButton = U.menuButton(function () {
        return SORT_CHOICES.map(function (entry) {
            return entry && { label: entry[1], checked: entry[0] === stashSort, onClick: function () { chooseSort(entry[0]); } };
        });
    }, 'Sort the stashes', { icon: SORT_ICON, className: 'sort-button' });

    function chooseSort(choice) {
        stashSort = choice;
        try {
            if (stashSort === 'default') localStorage.removeItem(SORT_KEY); else localStorage.setItem(SORT_KEY, stashSort);
        } catch (e) { /* storage may be blocked */ }
        renderList(lastStashes);
    }

    // Puts the button in the first visible list's heading (nothing to sort with fewer than two stashes)
    function placeSortButton(stashes) {
        var heading = document.querySelector('#groupSections .group-title') || orderedSectionIds().map(function (id) { return $(id); })
            .filter(function (group) { return !group.classList.contains('hidden'); })
            .map(function (group) { return group.querySelector('.group-title'); })[0];
        var had = document.activeElement === sortButton;
        if (!heading || stashes.length < 2) { if (sortButton.parentNode) sortButton.remove(); return; }
        if (sortButton.parentNode !== heading) heading.appendChild(sortButton);
        sortButton.classList.toggle('active', stashSort !== 'default');
        var current = SORT_CHOICES.filter(function (entry) { return entry && entry[0] === stashSort; })[0];
        sortButton.title = 'Sort: ' + current[1];
        if (had) sortButton.focus();
    }

    // The stashes you own, then the ones you follow: two lists (each hidden when empty), pinned first in each
    // What the rows were drawn from: the list, and the settings that change how a row looks
    var LIST_REDRAW_MS = 60000;
    var listKey = '';
    var listDrawnAt = 0;
    function listKeyOf(stashes) {
        return JSON.stringify([stashes, clipboardAllowed, mcpRunning, stashSort]);
    }

    function renderList(stashes) {
        lastStashes = stashes;
        listKey = listKeyOf(stashes);
        listDrawnAt = Date.now();
        // The rows are built again, so the button that had the keyboard focus gets it back in its new row
        var focused = focusedControl();
        // By what you can do: the ones you own come first, then the ones you can edit, the read-only ones, and last the ones
        // whose password or link changed
        // The stashes you filed under a group are shown in that group; the rest stay in the lists by role
        renderGroups(stashes.filter(function (stash) { return stash.group; }));
        var rest = stashes.filter(function (stash) { return !stash.group; });
        fillGroup('owned', sortStashes(rest.filter(function (stash) { return stash.owned; })));
        fillGroup('edit', sortStashes(rest.filter(function (stash) { return !stash.owned && !stash.needsPassword && stash.role === 'full'; })));
        fillGroup('view', sortStashes(rest.filter(function (stash) { return !stash.owned && !stash.needsPassword && stash.role === 'view'; })));
        fillGroup('locked', sortStashes(rest.filter(function (stash) { return !stash.owned && stash.needsPassword; })));
        $('followEmpty').classList.toggle('hidden', stashes.length > 0);
        placeSortButton(stashes);
        renderStats(stashes);
        if (focused) restoreFocus(focused);
    }

    // The four tiles above the lists, worked out from the same list: what you own, what is in the stashes you can open, what
    // is new since you last looked, and what ends within a day (when nothing does, the one that ends next, and when).
    var DAY = 24 * 60 * 60 * 1000;

    function renderStats(stashes) {
        var panel = $('userStats');
        panel.classList.toggle('hidden', stashes.length === 0);
        if (!stashes.length) return;
        var open = stashes.filter(function (stash) { return !stash.needsPassword; });
        var owned = stashes.filter(function (stash) { return stash.owned; }).length;
        var items = 0, files = 0, fresh = 0, freshIn = 0, soon = [], next = null;
        open.forEach(function (stash) {
            items += stash.items || 0;
            files += stash.files || 0;
            if (stash.newItems) { fresh += stash.newItems; freshIn++; }
            if (stash.expiresAt) {
                var left = new Date(stash.expiresAt).getTime() - Date.now();
                if (left > 0 && left <= DAY) soon.push(stash);
                if (left > 0 && (!next || new Date(stash.expiresAt) < new Date(next.expiresAt))) next = stash;
            }
        });
        var shared = stashes.length - owned;
        $('uStashes').textContent = owned;
        $('uStashesSub').textContent = shared ? shared + ' more you follow or share' : 'No shared ones yet';
        $('uItems').textContent = items;
        $('uItemsSub').textContent = files + (files === 1 ? ' file' : ' files') + ' in ' + open.length + (open.length === 1 ? ' stash' : ' stashes');
        $('uNew').textContent = fresh;
        $('uNewSub').textContent = fresh ? 'in ' + freshIn + (freshIn === 1 ? ' stash' : ' stashes') : 'Nothing new';
        if (soon.length) {
            // Something ends within a day: how many, and which is first
            soon.sort(function (a, b) { return new Date(a.expiresAt) - new Date(b.expiresAt); });
            $('uExpiringLabel').textContent = 'Expiring soon';
            $('uExpiring').textContent = soon.length;
            $('uExpiringSub').textContent = 'next: ' + (soon[0].label || soon[0].slug) + ', ' + U.expiryText(soon[0].expiresAt, { prefix: 'in ' });
        } else if (next) {
            // Nothing today (most of the time): show the one that ends next, and how long it has
            $('uExpiringLabel').textContent = 'Next to expire';
            $('uExpiring').textContent = U.expiryText(next.expiresAt, { prefix: '' });
            $('uExpiringSub').textContent = next.label || next.slug;
        } else {
            $('uExpiringLabel').textContent = 'Expiring soon';
            $('uExpiring').textContent = '0';
            $('uExpiringSub').textContent = 'Nothing is set to expire';
        }
        panel.querySelector('[data-tone="green"]').classList.toggle('lit', fresh > 0);
        panel.querySelector('[data-tone="amber"]').classList.toggle('lit', soon.length > 0);
    }

    // Which row and which of its controls has the focus, if it is in the list: { slug, action }
    function focusedControl() {
        var el = document.activeElement;
        var row = el && el.closest ? el.closest('.stash-row') : null;
        if (!row || !el.dataset.action) return null;
        return { slug: row.dataset.slug, action: el.dataset.action };
    }

    function restoreFocus(focused) {
        var rows = document.querySelectorAll('.stash-row');
        for (var i = 0; i < rows.length; i++) {
            if (rows[i].dataset.slug !== focused.slug) continue;
            var control = rows[i].querySelector('[data-action="' + focused.action + '"]');
            // The same control, or (when it is gone, say Pin became Enter password) the row's first one
            (control || rows[i].querySelector('[data-action]') || rows[i]).focus();
            return;
        }
    }

    // ---- groups: names you give to sets of stashes (Work, Personal...), each shown as a section that folds ----

    var CLOSED_KEY = 'stashly.closedGroups';
    var FOLDER_ICON = ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'];
    var FOLDER_OFF_ICON = FOLDER_ICON.concat(['M9 14h6']);
    var RENAME_ICON = ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'];
    var closedGroups = (function () {
        try {
            var saved = JSON.parse(localStorage.getItem(CLOSED_KEY) || '{}');
            return saved && typeof saved === 'object' ? saved : {};
        } catch (e) { return {}; }
    })();

    function rememberClosed() {
        try { localStorage.setItem(CLOSED_KEY, JSON.stringify(closedGroups)); } catch (e) { /* not remembered */ }
    }

    // The four default sections (created by you, shared to edit, shared read only, password required) can be dragged into any
    // order too. Their order is kept in this browser, like the groups'; the sections stay where they are on the page, in that order.
    var SECTION_KEY = 'stashly.sectionOrder';
    var SECTION_IDS = ['ownedGroup', 'editGroup', 'viewGroup', 'lockedGroup'];
    var sectionOrder = (function () {
        try {
            var saved = JSON.parse(localStorage.getItem(SECTION_KEY) || '[]');
            return Array.isArray(saved) ? saved.filter(function (id) { return SECTION_IDS.indexOf(id) !== -1; }) : [];
        } catch (e) { return []; }
    })();
    var draggedSection = null;

    function orderedSectionIds() {
        return SECTION_IDS.slice().sort(function (a, b) {
            var ia = sectionOrder.indexOf(a);
            var ib = sectionOrder.indexOf(b);
            if (ia < 0 && ib < 0) return SECTION_IDS.indexOf(a) - SECTION_IDS.indexOf(b);
            if (ia < 0) return 1;
            if (ib < 0) return -1;
            return ia - ib;
        });
    }

    // Moves the sections into their order, just before the "Nothing here yet" box so they keep their place on the page
    function applySectionOrder() {
        var parent = $('ownedGroup').parentNode;
        var anchor = $('followEmpty');
        orderedSectionIds().forEach(function (id) { parent.insertBefore($(id), anchor); });
    }

    function placeSection(id, targetId, after) {
        var ids = orderedSectionIds().filter(function (other) { return other !== id; });
        var at = ids.indexOf(targetId);
        if (at < 0) return;
        ids.splice(at + (after ? 1 : 0), 0, id);
        sectionOrder = ids;
        try { localStorage.setItem(SECTION_KEY, JSON.stringify(sectionOrder)); } catch (e) { /* not remembered */ }
        applySectionOrder();
        placeSortButton(lastStashes);
    }

    SECTION_IDS.forEach(function (id) {
        var section = $(id);
        var heading = section.querySelector('.group-title');
        heading.draggable = true;
        heading.title = 'Drag to move this section';
        heading.addEventListener('dragstart', function (event) {
            draggedSection = id;
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', id);
            section.classList.add('dragging');
        });
        heading.addEventListener('dragend', function () { draggedSection = null; clearDropMarks(); });
        section.addEventListener('dragover', function (event) {
            if (!draggedSection || draggedSection === id) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            var rect = section.getBoundingClientRect();
            var after = event.clientY > rect.top + rect.height / 2;
            section.classList.toggle('drop-before', !after);
            section.classList.toggle('drop-after', after);
        });
        section.addEventListener('dragleave', function (event) {
            if (!section.contains(event.relatedTarget)) section.classList.remove('drop-before', 'drop-after');
        });
        section.addEventListener('drop', function (event) {
            if (!draggedSection || draggedSection === id) return;
            event.preventDefault();
            var rect = section.getBoundingClientRect();
            var after = event.clientY > rect.top + rect.height / 2;
            var from = draggedSection;
            draggedSection = null;
            clearDropMarks();
            placeSection(from, id, after);
        });
    });
    applySectionOrder();

    function groupNames(stashes) {
        var names = [];
        stashes.forEach(function (stash) { if (stash.group && names.indexOf(stash.group) === -1) names.push(stash.group); });
        return names.sort(function (a, b) { a = a.toLowerCase(); b = b.toLowerCase(); return a < b ? -1 : a > b ? 1 : 0; });
    }

    // The order the groups are dragged into (names, first to last), kept in this browser like the open and closed ones. A group
    // not in it yet comes after those, A to Z. Renaming a group keeps its place; a group that is gone is simply not shown.
    var ORDER_KEY = 'stashly.groupOrder';
    var UP_ICON = ['M12 19V5', 'M6 11l6-6 6 6'];
    var DOWN_ICON = ['M12 5v14', 'M6 13l6 6 6-6'];
    var groupOrder = (function () {
        try {
            var saved = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]');
            return Array.isArray(saved) ? saved.filter(function (name) { return typeof name === 'string'; }) : [];
        } catch (e) { return []; }
    })();
    var lastGrouped = [];
    var draggedGroup = null;

    function rememberOrder() {
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(groupOrder)); } catch (e) { /* not remembered */ }
    }

    function orderedGroupNames(grouped) {
        // Array.sort keeps the A-to-Z order of names that are not in the saved order (both come back as 0)
        return groupNames(grouped).sort(function (a, b) {
            var ia = groupOrder.indexOf(a);
            var ib = groupOrder.indexOf(b);
            if (ia < 0 && ib < 0) return 0;
            if (ia < 0) return 1;
            if (ib < 0) return -1;
            return ia - ib;
        });
    }

    // Puts a group just before or just after another one, saves the order and draws the groups again
    function placeGroup(name, targetName, after) {
        var names = orderedGroupNames(lastGrouped).filter(function (other) { return other !== name; });
        var at = names.indexOf(targetName);
        if (at < 0 || name === targetName) return;
        names.splice(at + (after ? 1 : 0), 0, name);
        groupOrder = names;
        rememberOrder();
        renderGroups(lastGrouped);
    }

    function renameInOrder(from, to) {
        groupOrder = groupOrder.map(function (name) { return name === from ? to : name; })
            .filter(function (name, i, all) { return all.indexOf(name) === i; });
        rememberOrder();
    }

    function clearDropMarks() {
        Array.prototype.forEach.call(document.querySelectorAll('.stash-group.dragging, .stash-group.drop-before, .stash-group.drop-after'), function (el) {
            el.classList.remove('dragging', 'drop-before', 'drop-after');
        });
    }

    function renderGroups(grouped) {
        lastGrouped = grouped;
        var box = $('groupSections');
        box.textContent = '';
        var names = orderedGroupNames(grouped);
        names.forEach(function (name, index) {
            var members = sortStashes(grouped.filter(function (stash) { return stash.group === name; }));
            var section = make('section', 'stash-group');
            var heading = make('h2', 'group-title');
            heading.draggable = true;
            heading.title = 'Drag to move this group, or use its menu';
            var toggle = make('button', 'group-toggle');
            toggle.type = 'button';
            toggle.appendChild(make('span', null, name));
            toggle.appendChild(make('span', 'group-count', String(members.length)));
            heading.appendChild(toggle);
            // Moving by menu, for keyboard and touch users (dragging needs a mouse)
            var menu = [];
            if (index > 0) menu.push({ label: 'Move up', icon: UP_ICON, ariaLabel: 'Move the group ' + name + ' up', onClick: function () { placeGroup(name, names[index - 1], false); } });
            if (index < names.length - 1) menu.push({ label: 'Move down', icon: DOWN_ICON, ariaLabel: 'Move the group ' + name + ' down', onClick: function () { placeGroup(name, names[index + 1], true); } });
            menu.push({ label: 'Rename group', icon: RENAME_ICON, onClick: function () { openGroupDialog({ rename: name }); } });
            menu.push({ label: 'Ungroup all', icon: FOLDER_OFF_ICON, ariaLabel: 'Take every stash out of ' + name, onClick: function () { ungroup(name); } });
            heading.appendChild(U.menuButton(menu, 'Options for the group ' + name, { className: 'group-menu' }));

            heading.addEventListener('dragstart', function (event) {
                draggedGroup = name;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', name);
                section.classList.add('dragging');
            });
            heading.addEventListener('dragend', function () { draggedGroup = null; clearDropMarks(); });
            section.addEventListener('dragover', function (event) {
                if (!draggedGroup || draggedGroup === name) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                var rect = section.getBoundingClientRect();
                var after = event.clientY > rect.top + rect.height / 2;
                section.classList.toggle('drop-before', !after);
                section.classList.toggle('drop-after', after);
            });
            section.addEventListener('dragleave', function (event) {
                if (!section.contains(event.relatedTarget)) section.classList.remove('drop-before', 'drop-after');
            });
            section.addEventListener('drop', function (event) {
                if (!draggedGroup || draggedGroup === name) return;
                event.preventDefault();
                var rect = section.getBoundingClientRect();
                var after = event.clientY > rect.top + rect.height / 2;
                var dragged = draggedGroup;
                draggedGroup = null;
                clearDropMarks();
                placeGroup(dragged, name, after);
            });
            var list = make('ul', 'follow-list');
            list.setAttribute('aria-label', name);
            members.forEach(function (stash) { list.appendChild(buildRow(stash)); });
            var paint = function () {
                var closed = Boolean(closedGroups[name]);
                toggle.setAttribute('aria-expanded', String(!closed));
                list.classList.toggle('hidden', closed);
            };
            toggle.addEventListener('click', function () {
                if (closedGroups[name]) delete closedGroups[name]; else closedGroups[name] = true;
                rememberClosed();
                paint();
            });
            paint();
            section.appendChild(heading);
            section.appendChild(list);
            box.appendChild(section);
        });
    }

    var groupDialog = $('groupDialog');
    var groupTarget = null; // { stash } to file a stash, or { rename } to rename a group

    function openGroupDialog(target) {
        groupTarget = target;
        var stash = target.stash;
        $('groupTitle').textContent = target.rename ? 'Rename Group' : 'Move to a Group';
        $('groupIntro').textContent = target.rename
            ? 'Every stash in "' + target.rename + '" moves to the new name. Using the name of another group joins the two.'
            : 'Pick a group, or type a new name. "' + (stash.label || stash.slug) + '" is shown under it on this page.';
        $('groupName').value = target.rename || (stash && stash.group) || '';
        $('groupError').textContent = '';
        $('groupRemove').classList.toggle('hidden', !(stash && stash.group));
        // The groups you have, to pick from (the stash's own is marked); a name typed below that is not one of them makes a new group
        var names = target.rename ? [] : groupNames(lastStashes);
        var choices = $('groupChoices');
        choices.textContent = '';
        choices.classList.toggle('hidden', !names.length);
        names.forEach(function (name) {
            var choice = make('button', 'group-choice', name);
            choice.type = 'button';
            choice.dataset.group = name;
            choice.addEventListener('click', function () {
                $('groupName').value = name;
                $('groupError').textContent = '';
                paintGroupChoice();
            });
            choices.appendChild(choice);
        });
        $('groupNameLabel').textContent = names.length ? 'Or a new group' : 'Group name';
        paintGroupChoice();
        openDialog(groupDialog);
        $('groupName').focus();
        $('groupName').select();
    }

    // Marks the group whose name is in the box, and says when the name will make a new group
    function paintGroupChoice() {
        var typed = $('groupName').value.trim();
        var known = false;
        Array.prototype.forEach.call($('groupChoices').children, function (choice) {
            var on = choice.dataset.group.toLowerCase() === typed.toLowerCase();
            choice.setAttribute('aria-pressed', String(on));
            if (on) known = true;
        });
        var moving = groupTarget && !groupTarget.rename;
        $('groupHint').textContent = moving && typed && !known ? 'A new group "' + typed + '" will be made.' : '';
        $('groupSave').textContent = moving && typed && !known ? 'Create and move' : 'Save';
    }
    $('groupName').addEventListener('input', paintGroupChoice);

    // ---- Rename: the display name shown in the lists and the sidebar; the stash's own name (its address) stays ----
    var renameDialog = $('renameStashDialog');
    var renameTarget = null;
    function openRenameDialog(stash) {
        renameTarget = stash;
        $('renameStashIntro').textContent = 'The name shown for "' + stash.slug + '" in your lists and the sidebar. Its address and links stay the same. Leave it empty to show the stash name.';
        $('renameStashName').value = stash.label || '';
        $('renameStashName').placeholder = stash.slug;
        $('renameStashError').textContent = '';
        openDialog(renameDialog);
        $('renameStashName').focus();
        $('renameStashName').select();
    }
    closeOnBackdrop(renameDialog);
    $('renameStashCancel').addEventListener('click', function () { renameDialog.close(); });
    $('renameStashForm').addEventListener('submit', function (event) {
        event.preventDefault();
        if (!renameTarget) return;
        $('renameStashSave').disabled = true;
        api('/api/stashes/' + encodeURIComponent(renameTarget.slug) + '/display-name', { method: 'PUT', body: { name: $('renameStashName').value } }).then(function (res) {
            $('renameStashSave').disabled = false;
            if (res.status === 401) { renameDialog.close(); return sessionEnded(); }
            if (!res.ok) { $('renameStashError').textContent = (res.body && res.body.error) || 'Could not rename the stash.'; return null; }
            renameDialog.close();
            toast(res.body && res.body.label ? 'Renamed to "' + res.body.label + '"' : 'Showing the stash name again');
            loadList();
            if (window.StashlyAccountNav) window.StashlyAccountNav.refreshPins();
            return null;
        }).catch(function () {
            $('renameStashSave').disabled = false;
            $('renameStashError').textContent = 'Could not reach the server.';
        });
    });

    function sendGroup(path, body, done) {
        $('groupSave').disabled = true;
        $('groupRemove').disabled = true;
        api(path, { method: 'PUT', body: body }).then(function (res) {
            $('groupSave').disabled = false;
            $('groupRemove').disabled = false;
            if (res.status === 401) { groupDialog.close(); return sessionEnded(); }
            if (!res.ok) { $('groupError').textContent = (res.body && res.body.error) || 'Could not change that.'; return null; }
            groupDialog.close();
            if (done) toast(done);
            loadList();
            return null;
        }).catch(function () {
            $('groupSave').disabled = false;
            $('groupRemove').disabled = false;
            $('groupError').textContent = 'Could not reach the server.';
        });
    }

    $('groupCancel').addEventListener('click', function () { groupDialog.close(); });
    closeOnBackdrop(groupDialog);
    $('groupRemove').addEventListener('click', function () {
        if (groupTarget && groupTarget.stash) sendGroup('/api/me/stashes/' + encodeURIComponent(groupTarget.stash.slug) + '/group', { group: null }, 'Taken out of its group');
    });
    $('groupForm').addEventListener('submit', function (event) {
        event.preventDefault();
        if (!groupTarget) return;
        var name = $('groupName').value.trim();
        if (groupTarget.rename) {
            if (!name) { $('groupError').textContent = 'Give the group a name.'; return; }
            renameInOrder(groupTarget.rename, name);
            sendGroup('/api/me/groups', { from: groupTarget.rename, to: name }, 'Group renamed');
        } else {
            sendGroup('/api/me/stashes/' + encodeURIComponent(groupTarget.stash.slug) + '/group', { group: name || null }, name ? 'Moved to "' + name + '"' : 'Taken out of its group');
        }
    });

    function ungroup(name) {
        api('/api/me/groups', { method: 'PUT', body: { from: name } }).then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (!res.ok) { toast((res.body && res.body.error) || 'Could not change that.', true); return null; }
            toast('The group "' + name + '" is gone. Its stashes are still in your list.');
            loadList();
            return null;
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    function fillGroup(name, stashes) {
        var list = $(name + 'List');
        list.textContent = '';
        stashes.forEach(function (stash) { list.appendChild(buildRow(stash, name === 'owned')); });
        $(name + 'Group').classList.toggle('hidden', stashes.length === 0);
        $(name + 'Count').textContent = stashes.length ? String(stashes.length) : '';
    }

    // Constant markup from this file only
    var CLIPBOARD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>';
    var CLIPBOARD_PATHS = ['M15 2H9a1 1 0 0 0-1 1v2c0 .6.4 1 1 1h6c.6 0 1-.4 1-1V3c0-.6-.4-1-1-1Z', 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2', 'M16 4h2a2 2 0 0 1 2 2v2', 'M11 14h10', 'm17 10 4 4-4 4']; // the clipboard with an arrow going out: to the stash
    var AI_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15v4"/><path d="M17 17h4"/></svg>';
    var PIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3h6l-1 7 4 3v2H6v-2l4-3z"/></svg>';

    // One compact row: the name (it opens the stash), its tags, a line of facts, and the "..." menu with everything else
    function buildRow(stash, hideOwner) {
        var li = make('li', 'stash-row card' + (stash.needsPassword ? ' stale' : ''));
        li.dataset.slug = stash.slug;

        // A stash with a display name is shown by it (its own name stays small beside it)
        var shown = stash.label || stash.slug;
        var id = make('div', 'stash-id');
        var nameClass = stash.label ? 'follow-name' : 'mono follow-name';
        if (stash.needsPassword) {
            // Opening it would only ask for the password: Enter password (below) is the way back in
            var plain = make('span', nameClass, shown);
            plain.title = stash.slug;
            id.appendChild(plain);
        } else {
            // The name opens the stash. Its click area covers the whole row (CSS), so a tap anywhere on it opens it too.
            var open = make('a', nameClass + ' row-link', shown);
            open.href = '/s/' + encodeURIComponent(stash.slug);
            open.dataset.action = 'open';
            // Only the display name is shown; the stash's own name appears on hover
            open.title = stash.slug;
            id.appendChild(open);
        }
        // After the name: small icons for what is special about the stash (the words are in their tooltips), so a row stays light
        if (stash.needsPassword) {
            id.appendChild(make('span', 'chip warn', 'Needs the password'));
        } else {
            // The heading already says "Created by You"; the Owner chip is for a group of your own, where the stashes are mixed
            if (stash.owned && !hideOwner) id.appendChild(make('span', 'chip owner-chip', 'Owner'));
            // The group says what you can do; a stash shared with you by name says so
            if (stash.shared && !stash.owned) id.appendChild(make('span', 'chip', 'Shared with you'));
            var slot = function (chip) { if (chip) id.appendChild(chip); };
            var iconChip = function (className, icon, label) {
                var chip = make('span', 'chip ' + className);
                // The tooltip shows at once on hover (stash-row in styles.css); the browser's own title one is slow
                chip.dataset.tip = label;
                chip.setAttribute('role', 'img');
                chip.setAttribute('aria-label', label);
                chip.innerHTML = icon;
                return chip;
            };
            // Pinning lives in the "..." menu, so a pinned stash says so here
            slot(stash.pinned ? iconChip('pinned-chip', PIN_ICON, 'Pinned to the sidebar') : null);
            slot(stash.hasPassword ? iconChip('lock-chip', LOCK_ICON, 'Password protected') : null);
            // The stash your copied text is saved to wears a clipboard icon (green); its tooltip says whether this browser is saving to it
            var clipText = clipboardText(stash);
            slot(clipText ? iconChip('clip-chip' + (savingHere(stash) ? ' on' : ''), CLIPBOARD_ICON, clipText) : null);
            // A stash of yours that AI assistants may use says so
            slot(mcpRunning && stash.owned && stash.mcpAccess ? iconChip('ai-chip', AI_ICON, 'AI assistants (MCP) can use this stash') : null);
            slot(stash.newItems > 0 ? make('span', 'chip new-chip', stash.newItems + ' new') : null);
        }
        li.appendChild(id);

        var sub = make('div', 'stash-meta muted');
        if (stash.needsPassword) {
            sub.textContent = 'Its password or link changed. Enter the password to follow it again.';
        } else {
            sub.textContent = stash.items + (stash.items === 1 ? ' item' : ' items') + (stash.files ? ' (' + stash.files + (stash.files === 1 ? ' file' : ' files') + ')' : '') +
                ' · ' + (stash.latestAt ? 'last ' + relativeTime(stash.latestAt) : 'no activity yet') + ' · ' + expiryText(stash.expiresAt);
        }
        li.appendChild(sub);

        var actions = make('div', 'row-actions');
        if (stash.needsPassword) {
            var again = make('button', 'primary small', 'Enter password');
            again.type = 'button';
            again.dataset.action = 'password';
            again.addEventListener('click', function () { openRefollow(stash); });
            actions.appendChild(again);
        }
        var menu = U.menuButton(rowMenu(stash), 'More actions for ' + shown);
        menu.dataset.action = 'menu';
        actions.appendChild(menu);
        li.appendChild(actions);
        return li;
    }

    // Whether your clipboard can be saved into this stash: one you own or can edit
    function canTakeClipboard(stash) {
        return !stash.needsPassword && (stash.owned || stash.role === 'full');
    }

    // Saving here from this browser right now: it is the stash your clipboard goes to, and this browser has it on
    function savingHere(stash) {
        var C = window.StashlyClipboard;
        return Boolean(C && stash.clipboardTarget && C.enabled());
    }

    // What the clipboard icon of the stash your clipboard goes to says on hover. It says whether this browser is saving to it,
    // because the stash is chosen once for the account but each browser turns saving on for itself.
    function clipboardText(stash) {
        var C = window.StashlyClipboard;
        if (!C || !clipboardAllowed || !stash.clipboardTarget || !canTakeClipboard(stash)) return null;
        var text = savingHere(stash) ? 'Saving your copied text here'
            : !C.supported() ? 'Your copied text is saved here · this browser cannot read it'
            : 'Your copied text is saved here · off in this browser';
        return text;
    }

    // Everything you can do with a stash besides opening it. Settings is only for a stash you own; Unfollow only for one
    // someone else made (your own stay in your list).
    function rowMenu(stash) {
        var shown = stash.label || stash.slug;
        var items = [];
        if (stash.owned) {
            items.push({ label: 'Stash Settings', icon: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'], ariaLabel: 'Stash Settings for ' + shown, onClick: function () { location.href = '/s/' + encodeURIComponent(stash.slug) + '#options'; } });
        }
        // The name shown in your lists (the owner's); the stash's own name, its address, stays
        if (stash.owned && !stash.needsPassword) {
            items.push({ label: 'Rename', icon: RENAME_ICON, ariaLabel: 'Rename ' + shown, onClick: function () { openRenameDialog(stash); } });
        }
        if (!stash.needsPassword) {
            items.push({
                label: stash.pinned ? 'Unpin from sidebar' : 'Pin to sidebar',
                icon: ['M12 17v5', 'M9 3h6l-1 7 4 3v2H6v-2l4-3z'].concat(stash.pinned ? ['M3 3l18 18'] : []),
                ariaLabel: (stash.pinned ? 'Unpin ' : 'Pin ') + shown + (stash.pinned ? ' from the sidebar' : ' to the sidebar'),
                onClick: function () { pinStash(stash, !stash.pinned); },
            });
        }
        items.push({
            label: stash.group ? 'Change group' : 'Move to group',
            icon: FOLDER_ICON,
            ariaLabel: (stash.group ? 'Change the group of ' : 'Move to a group: ') + shown,
            onClick: function () { openGroupDialog({ stash: stash }); },
        });
        // AI assistants (MCP): switched on or off for a stash you own, when this server runs MCP
        if (mcpRunning && stash.owned && !stash.needsPassword) {
            items.push({
                label: stash.mcpAccess ? 'Stop AI assistants using this' : 'Let AI assistants use this',
                icon: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z'],
                ariaLabel: (stash.mcpAccess ? 'Stop AI assistants using ' : 'Let AI assistants use ') + shown,
                onClick: function () { setStashMcp(stash, !stash.mcpAccess); },
            });
        }
        if (clipboardAllowed && canTakeClipboard(stash)) {
            items.push(savingHere(stash)
                ? { label: 'Stop copying from clipboard to this stash', icon: CLIPBOARD_PATHS.concat(['M3 3l18 18']), onClick: function () { stopSavingClipboard(stash); } }
                : { label: 'Copy from clipboard to stash', icon: CLIPBOARD_PATHS, onClick: function () { saveClipboardHere(stash); } });
        }
        if (!stash.owned) {
            if (items.length) items.push(null);
            items.push({ label: 'Unfollow', icon: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M17 8h6'], danger: true, ariaLabel: 'Unfollow ' + shown, onClick: function () { unfollowStash(stash); } });
        }
        return items;
    }

    // Switches a stash of yours on or off for AI assistants. Switching on keeps its secret and burn-after-reading notes from them
    // unless its Options say otherwise (the stash's own choice is not touched here).
    function setStashMcp(stash, access) {
        api('/api/stashes/' + encodeURIComponent(stash.slug) + '/mcp', { method: 'PUT', body: { access: access } }).then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (!res.ok) { toast((res.body && res.body.error) || 'Could not change that.', true); return null; }
            toast(access ? 'AI assistants can use "' + (stash.label || stash.slug) + '"' : 'AI assistants can no longer use "' + (stash.label || stash.slug) + '"');
            loadList();
            return null;
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    // Whether the server runs MCP: only then does a stash's menu offer "Let AI assistants use this". (The option that new stashes
    // start switched on is in Settings > MCP.)
    var mcpRunning = false;
    function loadMcpDefault() {
        api('/api/me/mcp-default').then(function (res) {
            if (!res.ok) return null;
            mcpRunning = Boolean(res.body.running);
            if (lastStashes.length && !U.isMenuOpen()) renderList(lastStashes);
            return null;
        }).catch(function () { /* the menu item stays hidden */ });
    }

    function pinStash(stash, pinned) {
        api('/api/me/stashes/' + encodeURIComponent(stash.slug) + '/pin', { method: pinned ? 'PUT' : 'DELETE' }).then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (!res.ok) { toast((res.body && res.body.error) || 'Could not change that.', true); return null; }
            loadList();
            if (window.StashlyAccountNav) window.StashlyAccountNav.refreshPins();
            return null;
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    function unfollowStash(stash) {
        api('/api/me/stashes/' + encodeURIComponent(stash.slug), { method: 'DELETE' }).then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (res.ok) { toast('Stopped following "' + stash.slug + '". The stash itself is untouched.'); loadList(); if (window.StashlyAccountNav) window.StashlyAccountNav.refreshPins(); }
            else toast('Could not unfollow.', true);
            return null;
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    // Following again after the password (or the link) changed
    var refollowDialog = $('refollowDialog');
    var refollowTarget = null;

    function openRefollow(stash) {
        refollowTarget = stash;
        $('refollowIntro').textContent = 'Enter the current password of "' + stash.slug + '" to follow it again. It is checked once and not stored.';
        $('refollowPassword').value = '';
        $('refollowError').textContent = '';
        openDialog(refollowDialog);
        $('refollowPassword').focus();
    }

    $('refollowCancel').addEventListener('click', function () { refollowDialog.close(); });
    closeOnBackdrop(refollowDialog);
    $('refollowForm').addEventListener('submit', function (event) {
        event.preventDefault();
        var password = $('refollowPassword').value;
        if (!password) { $('refollowError').textContent = 'Enter the password.'; return; }
        $('refollowSave').disabled = true;
        api('/api/me/stashes', { method: 'POST', body: { slug: refollowTarget.slug, password: password } }).then(function (res) {
            $('refollowSave').disabled = false;
            if (res.status === 401 && res.body && res.body.signedIn === false) { refollowDialog.close(); return sessionEnded(); }
            if (res.ok) {
                $('refollowPassword').value = '';
                refollowDialog.close();
                toast('Following "' + refollowTarget.slug + '" again');
                loadList();
            } else {
                $('refollowError').textContent = (res.body && res.body.error) || 'Could not follow the stash.';
            }
            return null;
        }).catch(function () {
            $('refollowSave').disabled = false;
            $('refollowError').textContent = 'Could not reach the server.';
        });
    });

    // ---- forgot password, and the link from the email ----

    // The link from a reset email is /account#reset=TOKEN. The token stays in the fragment (never sent to a server), and is
    // taken out of the address bar and the history at once.
    var resetToken = (/^#reset=([\w.-]{1,300})$/.exec(location.hash) || [])[1] || '';
    if (resetToken) history.replaceState(null, '', location.pathname + location.search);

    var forgotDialog = $('forgotDialog');
    $('forgotLink').addEventListener('click', function () {
        $('forgotIdentifier').value = $('loginUsername').value;
        loginDialog.close();
        $('forgotError').textContent = '';
        $('forgotDone').textContent = '';
        openDialog(forgotDialog);
        $('forgotIdentifier').focus();
    });
    $('forgotCancel').addEventListener('click', function () { forgotDialog.close(); });
    closeOnBackdrop(forgotDialog);
    $('forgotForm').addEventListener('submit', function (event) {
        event.preventDefault();
        $('forgotError').textContent = '';
        $('forgotDone').textContent = '';
        var identifier = $('forgotIdentifier').value.trim();
        if (!identifier) { $('forgotError').textContent = 'Enter your username or email address.'; return; }
        $('forgotSend').disabled = true;
        api('/api/auth/forgot', { method: 'POST', body: { identifier: identifier } }).then(function (res) {
            $('forgotSend').disabled = false;
            // The same words whether or not an account matched
            if (res.ok) $('forgotDone').textContent = 'If an account matches, a link is on its way. It works for an hour. Check your spam folder too.';
            else $('forgotError').textContent = (res.body && res.body.error) || 'Could not send the link.';
        }).catch(function () {
            $('forgotSend').disabled = false;
            $('forgotError').textContent = 'Could not reach the server.';
        });
    });

    $('resetBack').addEventListener('click', function () { resetToken = ''; show('login'); openLogin(); });
    $('resetForm').addEventListener('submit', function (event) {
        event.preventDefault();
        $('resetError').textContent = '';
        var password = $('resetPassword').value;
        if (!password) { $('resetError').textContent = 'Enter a new password.'; return; }
        $('resetButton').disabled = true;
        api('/api/auth/reset', { method: 'POST', body: { token: resetToken, password: password } }).then(function (res) {
            $('resetButton').disabled = false;
            $('resetPassword').value = '';
            if (res.ok) {
                resetToken = '';
                show('login');
                openLogin(true);
                toast('Password changed. Sign in with the new one.');
            } else {
                $('resetError').textContent = (res.body && res.body.error) || 'Could not set the password.';
            }
        }).catch(function () {
            $('resetButton').disabled = false;
            $('resetError').textContent = 'Could not reach the server.';
        });
    });

    // ---- keeping the list fresh ----

    // Every 20 seconds while this tab is in front, once more when it comes back, and not at all while it is hidden
    function startRefresh() {
        stopRefresh();
        if (document.hidden) return;
        refreshTimer = setInterval(refreshList, REFRESH_MS);
    }

    function stopRefresh() {
        clearInterval(refreshTimer);
        refreshTimer = null;
    }

    // Signed out and the sign-in message is showing: the page may have been open before someone signed in (in another tab or
    // window), so look again when the page is looked at. If they are signed in now, the page starts again as their account.
    function recheckSignIn() {
        if (me || document.hidden || states.login.classList.contains('hidden')) return;
        api('/api/me').then(function (res) {
            if (res.ok && res.body && res.body.user) start(true);
        }).catch(function () { /* still signed out, or no answer: the message stays */ });
    }

    document.addEventListener('visibilitychange', function () {
        if (!me) { if (!document.hidden) recheckSignIn(); return; }
        if (document.hidden) stopRefresh();
        else { refreshList(); startRefresh(); }
    });
    window.addEventListener('focus', function () { if (me && !document.hidden) refreshList(); else recheckSignIn(); });

    // ---- start ----

    // justSignedIn: this call follows the sign-in form, so a next=/admin in the address is followed (an admin only; a
    // plain user stays here, and the admin page tells them it is not for them)
    // The left menu adds (or drops) the Admin section for whoever is signed in now, without a reload
    function refreshAdminNav() {
        if (window.StashlyAdminNav) window.StashlyAdminNav.refresh();
        if (window.StashlyAccountNav) window.StashlyAccountNav.refresh();
    }

    // ---- Copy from clipboard to stash: a menu item on each stash you can add to (clipboard.js does the saving) ----

    // Whether the admin allows it. The rows offer the item and show the note only then.
    function paintClipboard() {
        var C = window.StashlyClipboard;
        if (!C) return;
        C.status().then(function (now) {
            var before = clipboardAllowed;
            clipboardAllowed = now.allowed;
            if (before !== clipboardAllowed && lastStashes.length && !U.isMenuOpen()) renderList(lastStashes);
        });
    }

    // Makes this the stash your clipboard goes to and turns saving on in this browser. It runs from the menu click, which is
    // when the browser may ask for permission to read the clipboard.
    function saveClipboardHere(stash) {
        var C = window.StashlyClipboard;
        var name = stash.label || stash.slug;
        if (!C.supported()) {
            // This browser cannot read the clipboard, but it can still choose where your other browsers save it
            C.setTarget(stash.slug).then(function (result) {
                if (result.error) return toast(result.error, true);
                toast('Your other browsers will save your clipboard to ' + name + '. This one cannot read the clipboard (Chrome, Edge and Safari can).');
                return null;
            });
            return;
        }
        C.turnOn(stash.slug).then(function (result) {
            if (result.error) return toast(result.error, true);
            toast('Text you copy will be saved to ' + name + ' when you come back to Stashly (this browser)');
            return null;
        });
    }

    // Turns saving off in this browser. The stash stays the one your clipboard goes to, so your other browsers carry on.
    function stopSavingClipboard(stash) {
        window.StashlyClipboard.turnOff();
        toast('Your clipboard is no longer saved to ' + (stash.label || stash.slug) + ' from this browser');
    }

    // Something changed (saving turned on or off, another stash chosen): the rows follow
    window.addEventListener('stashly-clipboard', function () { paintClipboard(); loadList(); });

    // The signed-in header: who it is and the role chip
    function paintMe(user) {
        $('whoInfo').textContent = user.displayName ? user.displayName + ' (' + user.username + ')' : user.username;
        $('roleChip').textContent = user.role === 'admin' ? 'Admin' : 'User';
    }

    function start(justSignedIn) {
        // Paint from the last visit while the server answers (not when someone has just signed in, or is resetting a password)
        var snap = !justSignedIn && !resetToken ? readSnapshot() : null;
        if (snap && snap.kind === 'account' && snap.me && Array.isArray(snap.stashes)) {
            me = snap.me;
            paintMe(me);
            show('account');
            renderList(snap.stashes);
        } else if (snap && (snap.kind === 'login' || snap.kind === 'disabled')) {
            show(snap.kind);
        }
        // The menu already asked who is signed in as the page started: reuse that answer for the page's own first start
        var nav = window.StashlyAccountNav;
        var shared = !justSignedIn && !resetToken && nav && nav.meOnce ? nav.meOnce() : null;
        (shared || api('/api/me')).then(function (res) {
            if (!res.ok) return toast('Could not reach the server.', true);
            if (!res.body.enabled) return show('disabled');
            $('forgotLink').classList.toggle('hidden', !res.body.resetByEmail);
            if (resetToken && !res.body.user) { show('reset'); $('resetPassword').focus(); return null; }
            if (!res.body.user) { me = null; if (justSignedIn) refreshAdminNav(); show('login'); if (wantsLogin()) openLogin(); return null; }
            me = res.body.user;
            if (justSignedIn && me.role === 'admin' && nextTarget(location.search)) { location.href = nextTarget(location.search); return null; }
            paintMe(me);
            // The menu has worked out the Admin section and the account card from the same answer as the page started
            if (justSignedIn) refreshAdminNav();
            show('account');
            U.showFlash();
            if (window.StashlyHome) window.StashlyHome.refresh();
            paintClipboard();
            loadMcpDefault();
            loadList();
            startRefresh();
            return null;
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    start();
})();
