// The stash page, part 7 of 11: Options (tabs, rename, delete, password, sessions, keep the last N) and logging out.
// The tag manager (stash-tags-manage.js) and Share with people (stash-people.js) are parts of Options with files of their own.
(function () {
    'use strict';

    var P = window.StashlyPage;
    // From part 1 (already loaded)
    var slug = P.slug;
    var base = P.base;
    var $ = P.$;
    var state = P.state;
    var api = P.api;
    var toast = P.toast;
    var make = P.make;
    var expiryText = P.expiryText;
    var button = P.button;
    var role = P.role;
    var stashContent = P.stashContent;
    var untilText = P.untilText;
    var openDialog = P.openDialog;
    var closeOnBackdrop = P.closeOnBackdrop;

    // Functions that live in the other parts of the page. Called through P when used, so the order the
    // scripts load in does not matter.
    function applyContent() { return P.applyContent.apply(null, arguments); }
    function updateExpiry() { return P.updateExpiry.apply(null, arguments); }
    function load() { return P.load.apply(null, arguments); }
    function gone() { return P.gone.apply(null, arguments); }
    function closeStream() { return P.closeStream.apply(null, arguments); }
    function locked() { return P.locked.apply(null, arguments); }
    function setTabFlag() { return P.setTabFlag.apply(null, arguments); }
    function notificationsReady() { return P.notificationsReady.apply(null, arguments); }

    // ---- keeping the stash longer ----
    // The clock chip in the header, the Extend button (and its place in the phone's three-dot menu) and Options > Expires all
    // open one dialog: pick how long, counted from now. Only lengths that end later than the stash does now are offered, and
    // the server decides who may (the owner; for a guest's stash anyone with full access).
    var extendDialog = $('extendDialog');
    var DATE_FORMAT = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };

    function canExtend() { return Boolean(state.stash && state.stash.canExtend); }

    // The lengths that still end later than the stash does now (it may have been extended elsewhere since the page loaded)
    function choicesNow() {
        var ends = state.stash && state.stash.expiresAt ? new Date(state.stash.expiresAt).getTime() : null;
        return ((state.stash && state.stash.extendChoices) || []).filter(function (choice) {
            return choice.ms === null || ends === null || Date.now() + choice.ms > ends;
        });
    }

    function openExtend() {
        if (!canExtend()) return;
        var choices = choicesNow();
        $('extendError').textContent = '';
        $('extendNow').textContent = state.stash.expiresAt
            ? expiryText(state.stash.expiresAt) + ' (' + new Date(state.stash.expiresAt).toLocaleString(undefined, DATE_FORMAT) + '). Pick a new end time, counted from now.'
            : 'This stash never expires.';
        var list = $('extendChoices');
        list.textContent = '';
        if (!choices.length) {
            var none = document.createElement('p');
            none.className = 'muted';
            none.textContent = 'There is no longer time to choose: this is already the longest.';
            list.appendChild(none);
        }
        choices.forEach(function (choice) {
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'extend-choice' + (choice.restart ? ' restart' : '');
            var name = document.createElement('strong');
            name.textContent = choice.never ? 'Never delete it' : choice.label;
            var when = document.createElement('span');
            when.className = 'muted';
            when.textContent = (choice.never ? 'It stays until someone deletes it' : 'Ends ' + new Date(Date.now() + choice.ms).toLocaleString(undefined, DATE_FORMAT)) + (choice.restart ? ' · restarts its usual length' : '');
            button.appendChild(name);
            button.appendChild(when);
            button.addEventListener('click', function () { extendTo(choice, button); });
            list.appendChild(button);
        });
        // "Never" is an admin setting; without it the list stops at the longest length, so say why there is no such choice
        if (state.stash.expiresAt && !state.stash.neverAllowed) {
            var note = document.createElement('p');
            note.className = 'muted extend-note';
            note.textContent = 'Never is not offered: this server does not allow stashes that never expire. An admin can turn it on in Admin > Server Settings > Stash rules.';
            list.appendChild(note);
        }
        openDialog(extendDialog);
        var first = list.querySelector('button');
        if (first) first.focus();
    }

    function extendTo(choice, trigger) {
        Array.prototype.forEach.call($('extendChoices').querySelectorAll('button'), function (b) { b.disabled = true; });
        api(base + '/extend', { method: 'POST', body: { ttl: choice.key } }).then(function (res) {
            if (res.ok) {
                state.stash.expiresAt = res.body.expiresAt;
                state.stash.canExtend = res.body.canExtend;
                state.stash.extendChoices = res.body.extendChoices;
                extendDialog.close();
                paintExpiryAction();
                updateExpiry();
                // Say clearly that it worked and what it ends now
                toast(res.body.expiresAt
                    ? 'Extended "' + slug + '". ' + expiryText(res.body.expiresAt) + ' (' + new Date(res.body.expiresAt).toLocaleString(undefined, DATE_FORMAT) + ').'
                    : 'Extended "' + slug + '". It no longer expires.');
            } else if (res.status === 401) {
                extendDialog.close();
                locked();
            } else {
                Array.prototype.forEach.call($('extendChoices').querySelectorAll('button'), function (b) { b.disabled = false; });
                $('extendError').textContent = (res.body && res.body.error) || 'Could not extend.';
                // Someone may have extended it already: do not offer what no longer helps
                if (res.status === 409) { trigger.remove(); }
            }
        }).catch(function () {
            Array.prototype.forEach.call($('extendChoices').querySelectorAll('button'), function (b) { b.disabled = false; });
            $('extendError').textContent = 'Could not reach the server.';
        });
    }

    $('extendCancel').addEventListener('click', function () { extendDialog.close(); });
    closeOnBackdrop(extendDialog);
    $('extendButton').addEventListener('click', openExtend);
    // Opened on top of Options, which stays under it: Cancel, Escape or Back come back to Options, and after extending the
    // Expires row there already shows the new time
    $('optExtendButton').addEventListener('click', openExtend);

    // The clock chip becomes the way in when the stash can be extended: easy to find, and it says what it does
    var expiryChip = $('expiryInfo');

    function paintExpiryAction() {
        var on = canExtend();
        expiryChip.classList.toggle('extendable', on);
        if (on) { expiryChip.setAttribute('role', 'button'); expiryChip.tabIndex = 0; } else { expiryChip.removeAttribute('role'); expiryChip.removeAttribute('tabindex'); }
        expiryChip.dataset.tip = on ? 'Press to keep it longer' : 'When this stash is deleted';
        $('extendButton').classList.toggle('hidden', !on);
        paintExpiryRow();
    }

    expiryChip.addEventListener('click', function () { if (canExtend()) openExtend(); });
    expiryChip.addEventListener('keydown', function (event) {
        if ((event.key === 'Enter' || event.key === ' ') && canExtend()) { event.preventDefault(); openExtend(); }
    });

    // Options > General > Expires: when it ends, and the same way to extend it
    function paintExpiryRow() {
        var row = document.querySelector('[data-option="expiry"]');
        var manage = role() === 'full' && Boolean(state.stash && state.stash.canManage);
        row.classList.toggle('hidden', !manage);
        if (!manage) return;
        $('optExpiry').textContent = state.stash.expiresAt
            ? expiryText(state.stash.expiresAt) + ' (' + new Date(state.stash.expiresAt).toLocaleString(undefined, DATE_FORMAT) + ').'
            : 'This stash never expires.';
        $('optExtendButton').classList.toggle('hidden', !canExtend());
    }

    P.paintExpiryAction = paintExpiryAction;

    // Renaming the stash (whoever manages it). The name is a field in Options > General that is always there: change it and
    // press Rename. The address changes, so this page moves to the new one when it is done.
    var renameForm = $('renameForm');

    // Back to the stash's own name, with the button waiting for a change
    function closeRenameForm() {
        $('renameInput').value = slug;
        $('renameError').textContent = '';
        $('renameSave').disabled = true;
    }

    $('renameInput').addEventListener('input', function () {
        $('renameSave').disabled = $('renameInput').value.trim().toLowerCase() === slug || !$('renameInput').value.trim();
        $('renameError').textContent = '';
    });

    renameForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var error = $('renameError');
        error.textContent = '';
        var next = $('renameInput').value.trim().toLowerCase();
        if (!next) { error.textContent = 'A stash name is required.'; return; }
        if (next === slug) { error.textContent = 'That is already the name of this stash.'; return; }
        if (!/^[a-z0-9_-]+$/.test(next)) { error.textContent = 'Use only letters, numbers, dashes and underscores.'; return; }
        $('renameSave').disabled = true;
        api(base + '/rename', { method: 'POST', body: { slug: next } }).then(function (res) {
            $('renameSave').disabled = false;
            if (res.ok) {
                if (window.StashlyRenamed) window.StashlyRenamed(slug, res.body.slug);
                // Move to the new address: the old one no longer exists
                location.replace(res.body.url);
            } else if (res.status === 401) {
                $('optionsDialog').close();
                locked();
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not rename the stash.';
            }
        }).catch(function () { $('renameSave').disabled = false; error.textContent = 'Could not reach the server.'; });
    });

    // The display name (the owner only; empty goes back to showing the stash name)
    var displayNameForm = $('displayNameForm');

    $('displayNameInput').addEventListener('input', function () {
        $('displayNameSave').disabled = $('displayNameInput').value.trim().replace(/\s+/g, ' ') === ((state.stash && state.stash.label) || '');
        $('displayNameError').textContent = '';
    });

    displayNameForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var error = $('displayNameError');
        error.textContent = '';
        $('displayNameSave').disabled = true;
        api(base + '/display-name', { method: 'PUT', body: { name: $('displayNameInput').value } }).then(function (res) {
            if (res.ok) {
                state.stash.label = res.body.label;
                $('displayNameInput').value = res.body.label || '';
                P.paintName();
                toast(res.body.label ? 'Display name saved' : 'Showing the stash name again');
            } else if (res.status === 401) {
                $('optionsDialog').close();
                locked();
            } else {
                $('displayNameSave').disabled = false;
                error.textContent = (res.body && res.body.error) || 'Could not save the display name.';
            }
        }).catch(function () { $('displayNameSave').disabled = false; error.textContent = 'Could not reach the server.'; });
    });

    // Passing ownership on (the owner only). The server checks everything; this asks once more, since only the new owner can
    // undo it. Afterwards the page is loaded again, because it no longer belongs to you.
    var ownerForm = $('ownerForm');

    function closeOwnerForm() {
        ownerForm.classList.add('hidden');
        ownerForm.reset();
        $('ownerError').textContent = '';
        $('ownerToggle').classList.remove('hidden');
    }

    $('ownerToggle').addEventListener('click', function (event) {
        ownerForm.classList.remove('hidden');
        event.currentTarget.classList.add('hidden');
        $('ownerInput').focus();
    });

    $('ownerCancel').addEventListener('click', closeOwnerForm);

    ownerForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var error = $('ownerError');
        error.textContent = '';
        var username = $('ownerInput').value.trim();
        if (!username) { error.textContent = 'Enter the username of the new owner.'; $('ownerInput').focus(); return; }
        if (!window.confirm('Pass "' + slug + '" on to ' + username + '? You will no longer own it, and only they can pass it on again.')) return;
        $('ownerSave').disabled = true;
        api(base + '/owner', { method: 'POST', body: { username: username } }).then(function (res) {
            $('ownerSave').disabled = false;
            if (res.ok) {
                toast('"' + slug + '" now belongs to ' + res.body.owner + '.');
                location.reload();
            } else if (res.status === 401) {
                $('optionsDialog').close();
                locked();
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not pass the stash on.';
                $('ownerInput').focus();
            }
        }).catch(function () { $('ownerSave').disabled = false; error.textContent = 'Could not reach the server.'; });
    });

    // Deleting the stash lives in Options, and needs the stash's name typed in, so it cannot happen by accident
    var deleteForm = $('deleteStashForm');

    function closeDeleteForm() {
        deleteForm.classList.add('hidden');
        deleteForm.reset();
        $('deleteStashConfirm').disabled = true;
        $('deleteStashButton').classList.remove('hidden');
    }

    $('deleteStashSlug').textContent = P.shownName();

    $('deleteStashButton').addEventListener('click', function (event) {
        deleteForm.classList.remove('hidden');
        event.currentTarget.classList.add('hidden');
        $('deleteStashName').focus();
    });

    $('deleteStashCancel').addEventListener('click', closeDeleteForm);

    $('deleteStashName').addEventListener('input', function (event) {
        $('deleteStashConfirm').disabled = event.target.value.trim().toLowerCase() !== P.shownName().toLowerCase();
    });

    deleteForm.addEventListener('submit', function (event) {
        event.preventDefault();
        if ($('deleteStashName').value.trim().toLowerCase() !== P.shownName().toLowerCase()) return;
        $('deleteStashConfirm').disabled = true;
        // Taken now: the live "stash gone" event can reach this page before the answer does, and clears what it knows
        var name = P.shownName();
        api(base, { method: 'DELETE' }).then(function (res) {
            if (res.ok) {
                closeDeleteForm();
                $('optionsDialog').close();
                leaveDeleted(name);
            } else if (res.status === 401) {
                $('optionsDialog').close();
                locked();
            } else {
                $('deleteStashConfirm').disabled = false;
                toast((res.body && res.body.error) || 'Could not delete the stash.', true);
            }
        }).catch(function () { $('deleteStashConfirm').disabled = false; toast('Could not reach the server.', true); });
    });

    // The stash is deleted: this page has nothing left to show, and its address would only say "does not exist". Go to My stashes
    // when someone is signed in (that is where their stashes are), else home, and say what happened there. replace(), so Back does
    // not return to the dead stash. Called right after the Options dialog was closed.
    function leaveDeleted(name) {
        closeStream();
        if (window.StashlyLast) window.StashlyLast.clear(slug);
        if (window.StashlyForget) window.StashlyForget(slug);
        if (window.StashlyUtil) window.StashlyUtil.flash('Deleted "' + name + '"');
        var target = P.signedIn && P.signedIn() ? '/account' : '/';
        var left = false;
        function go() {
            if (left) return;
            left = true;
            location.replace(target);
        }
        // Closing the dialog steps the history back over the entry it added (back.js), and that step would cancel a
        // navigation made at the same moment, leaving this page on the deleted stash. So leave once the step has happened.
        window.addEventListener('popstate', go, { once: true });
        // ...or soon anyway, if no step comes
        setTimeout(go, 800);
    }

    // The button's hint and the Options text say when this browser is signed out
    function updateSessionInfo() {
        var stash = state.stash;
        if (!stash) return;
        var end = stash.hasPassword && stash.sessionEndsAt;
        $('logoutButton').title = end
            ? 'Close this stash and forget its password in this browser. It would lock itself ' + untilText(end) + ' anyway.'
            : 'Close this stash';
        $('sessionInfo').textContent = end ? 'Signed in until ' + new Date(end).toLocaleString() + ' (' + untilText(end) + ').' : '';
        // The sign-in ran out while the page was open: ask for the password again
        if (end && new Date(end).getTime() <= Date.now()) load(true);
    }

    // "Close" clears this browser's sign-in for the stash and goes home. An open stash has nothing to clear: Close just goes home.
    function leaveStash() {
        // Closing a stash is leaving on purpose: the installed app should start at home next time
        if (window.StashlyLast) window.StashlyLast.clear(slug);
        if (!state.stash || !state.stash.hasPassword) { location.href = '/'; return; }
        api(base + '/logout', { method: 'POST' }).then(function () { location.href = '/'; }).catch(function () { location.href = '/'; });
    }

    $('logoutButton').addEventListener('click', leaveStash);

    $('logoutNow').addEventListener('click', leaveStash);

    // Change the stash's password. Whoever knows the current one is the owner, so it is asked for again here.
    var passwordForm = $('changePasswordForm');

    function closePasswordForm() {
        passwordForm.classList.add('hidden');
        passwordForm.reset();
        $('changePasswordError').textContent = '';
        $('changePasswordToggle').classList.remove('hidden');
    }

    function openPasswordForm(toggle) {
        passwordForm.classList.remove('hidden');
        toggle.classList.add('hidden');
        // The owner is signed in to their account, which is proof enough: they need not type the old password
        var owned = Boolean(state.stash && state.stash.owned);
        $('currentPasswordInput').classList.toggle('hidden', owned);
        (owned ? $('newPasswordInput') : $('currentPasswordInput')).focus();
    }

    $('changePasswordToggle').addEventListener('click', function (event) { openPasswordForm(event.currentTarget); });

    $('changePasswordCancel').addEventListener('click', closePasswordForm);

    passwordForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var error = $('changePasswordError');
        error.textContent = '';
        var current = $('currentPasswordInput').value;
        var next = $('newPasswordInput').value;
        var owned = Boolean(state.stash && state.stash.owned);
        if (!owned && !current) { error.textContent = 'Enter the current password.'; $('currentPasswordInput').focus(); return; }
        var minPassword = state.minPassword || 10;
        if (next.length < minPassword) { error.textContent = 'The new password must be at least ' + minPassword + ' characters.'; $('newPasswordInput').focus(); return; }
        if (next !== $('repeatPasswordInput').value) { error.textContent = 'The two new passwords do not match.'; $('repeatPasswordInput').focus(); return; }
        $('changePasswordSave').disabled = true;
        api(base + '/password', { method: 'POST', body: owned ? { newPassword: next } : { currentPassword: current, newPassword: next } }).then(function (res) {
            $('changePasswordSave').disabled = false;
            if (res.ok) {
                state.stash.sessionEndsAt = res.body.sessionEndsAt;
                // A password the owner chose is not an admin's doing any more, so the notice about it goes away
                state.stash.passwordResetAt = null;
                $('resetNotice').classList.add('hidden');
                // The stash had share links; they were cancelled with the old password
                if (state.stash.shareLinks) state.stash.shareLinks = { view: false, drop: false };
                closePasswordForm();
                updateSessionInfo();
                toast('Password changed. Everyone else was signed out.');
            } else if (res.status === 401 && res.body && res.body.field !== 'currentPassword') {
                locked();
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not change the password.';
                if (res.status === 401) { $('currentPasswordInput').select(); }
            }
        }).catch(function () { $('changePasswordSave').disabled = false; error.textContent = 'Could not reach the server.'; });
    });

    var optionsDialog = $('optionsDialog');

    var NOTIFY_HINT = $('notifyHint').textContent;

    // The sizes offered for "Keep only the last". The server's own limit on items per stash is the ceiling, so a size above it
    // is not offered (the admin raises that limit in Settings, and the larger sizes appear). A stash that already keeps some
    // other number still shows it.
    var KEEP_CHOICES = [50, 100, 200, 500, 1000, 2000, 5000];

    function renderOptions() {
        // Start with the delete confirmation closed, so it always has to be asked for again
        closeDeleteForm();
        var protectedStash = Boolean(state.stash && state.stash.hasPassword);
        document.querySelector('[data-option="session"]').classList.toggle('hidden', !protectedStash);
        // The dialog sits outside the page section that carries the role classes, so the rows are hidden here. The stash's own
        // settings (name, expiry, tags, what it holds, keep-last, delete) are for whoever manages it: its owner, or anyone with
        // full access on a guest's stash (the server checks the same rule). Changing the password is for full access.
        var full = role() === 'full';
        var manage = Boolean(full && state.stash && state.stash.canManage);
        ['keep', 'danger', 'rename', 'content', 'filetypes', 'tags'].forEach(function (name) {
            document.querySelector('[data-option="' + name + '"]').classList.toggle('hidden', !manage);
        });
        // Import: anyone with full access, when the stash takes notes. Export: anyone who can read it.
        document.querySelector('[data-option="import"]').classList.toggle('hidden', !(full && stashContent() !== 'files'));
        document.querySelector('[data-option="export"]').classList.toggle('hidden', !(full || role() === 'view'));
        if (P.paintImportExport) P.paintImportExport();
        // Any stash of yours can have a display name
        document.querySelector('[data-option="displayname"]').classList.toggle('hidden', !(manage && state.stash.owned));
        $('displayNameInput').value = (state.stash && state.stash.label) || '';
        $('displayNameSave').disabled = true;
        $('displayNameError').textContent = '';
        paintExpiryRow();
        // Only the owner can pass the stash on (the server checks it too)
        document.querySelector('[data-option="owner"]').classList.toggle('hidden', !(manage && state.stash.owned));
        // Who can open the stash (only me, specific people, the password, anyone): the owner's. The list of people shows with "Specific people".
        var canShare = Boolean(manage && state.stash.owned);
        document.querySelector('[data-option="access"]').classList.toggle('hidden', !canShare);
        state.memberCount = canShare ? (state.memberCount || 0) : 0;
        accessChoice = accessNow();
        if (canShare) P.loadPeople();
        paintAccess();
        // AI assistants (MCP): for whoever manages the stash, on a server that runs the MCP endpoint
        var mcp = state.stash.mcp;
        document.querySelector('[data-option="mcp"]').classList.toggle('hidden', !(manage && mcp && state.stash.mcpEnabled));
        $('mcpToggle').checked = Boolean(mcp && mcp.access);
        $('mcpHideToggle').checked = Boolean(mcp && mcp.hideSensitive);
        $('mcpHideToggle').disabled = !$('mcpToggle').checked;
        closeOwnerForm();
        paintMoveRow(manage);
        P.renderTagManager();
        Array.prototype.forEach.call(document.querySelectorAll('input[name="stashContent"]'), function (input) {
            input.checked = input.value === stashContent();
        });
        restoreFileTypesChoice((state.stash && state.stash.fileTypes) || 'safe');
        closeRenameForm();
        closePasswordForm();
        $('changePasswordToggle').classList.toggle('hidden', role() !== 'full' || Boolean(state.stash && state.stash.owned));
        if (protectedStash) {
            updateSessionInfo();
            var change = $('sessionChange');
            change.textContent = '';
            var keep = make('option', null, 'choose...');
            keep.value = '';
            change.appendChild(keep);
            state.sessionOptions.forEach(function (option) { var el = make('option', null, option.label); el.value = option.key; change.appendChild(el); });
        }
        $('autoCopyInput').checked = state.autoCopy;
        paintDefaultStash();
        paintClipToStash();
        var ready = notificationsReady();
        var denied = ready && Notification.permission === 'denied';
        $('notifyInput').checked = state.notify;
        $('notifyInput').disabled = !ready || denied;
        $('notifyHint').textContent = !ready ? 'Notifications need a secure address (https or localhost), so they are off here.'
            : denied ? 'Notifications are blocked for this site in the browser settings.' : NOTIFY_HINT;
        var current = state.stash && state.stash.keepLast;
        var cap = state.stash && state.stash.limits && state.stash.limits.maxItemsPerStash;
        var choices = KEEP_CHOICES.filter(function (n) { return !cap || n <= cap; });
        if (current && choices.indexOf(current) === -1) { choices.push(current); choices.sort(function (a, b) { return a - b; }); }
        var select = $('keepSelect');
        select.textContent = '';
        var all = make('option', null, 'everything (no limit)');
        all.value = '';
        select.appendChild(all);
        choices.forEach(function (n) { var el = make('option', null, n.toLocaleString() + ' items'); el.value = String(n); select.appendChild(el); });
        select.value = current ? String(current) : '';
        updateOptionSections();
    }

    // ---- the groups: General, Organize, Access, This device, Danger zone ----
    // Down the left on a wide screen, across the top on a phone (the CSS decides), one group at a time. A group is shown only
    // when it has a row for this visitor.
    var navItems = Array.prototype.slice.call(document.querySelectorAll('.opt-nav-item'));
    var sections = Array.prototype.slice.call(document.querySelectorAll('.opt-section'));
    var activeGroup = null;

    function sectionOf(key) { return document.getElementById('optSection-' + key); }

    function hasRows(section) {
        return Array.prototype.some.call(section.querySelectorAll('.share-row'), function (row) { return !row.classList.contains('hidden'); });
    }

    function selectGroup(key, focus) {
        activeGroup = key;
        navItems.forEach(function (item) {
            var on = item.dataset.group === key;
            item.setAttribute('aria-selected', on ? 'true' : 'false');
            item.tabIndex = on ? 0 : -1;
            sectionOf(item.dataset.group).classList.toggle('hidden', !on || !hasRows(sectionOf(item.dataset.group)));
            if (on && focus) item.focus();
        });
        document.getElementById('optScroll').scrollTop = 0;
    }

    // Which groups have anything for this visitor; keeps the one that was open, else the first
    function updateOptionSections() {
        navItems.forEach(function (item) { item.classList.toggle('hidden', !hasRows(sectionOf(item.dataset.group))); });
        var visible = navItems.filter(function (item) { return !item.classList.contains('hidden'); });
        // With a single group there is nothing to choose between
        document.getElementById('optLayout').classList.toggle('single', visible.length < 2);
        var pick = visible.filter(function (item) { return item.dataset.group === activeGroup; })[0] || visible[0];
        if (pick) selectGroup(pick.dataset.group, false);
    }

    navItems.forEach(function (item) {
        item.addEventListener('click', function () { selectGroup(item.dataset.group, false); });
        // Arrow keys move between the groups (up and down down the side, left and right across the top), Home and End go to the ends
        item.addEventListener('keydown', function (event) {
            var visible = navItems.filter(function (other) { return !other.classList.contains('hidden'); });
            var index = visible.indexOf(item);
            var next = null;
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = visible[(index + 1) % visible.length];
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = visible[(index - 1 + visible.length) % visible.length];
            else if (event.key === 'Home') next = visible[0];
            else if (event.key === 'End') next = visible[visible.length - 1];
            if (!next) return;
            event.preventDefault();
            selectGroup(next.dataset.group, true);
        });
    });

    // ---- short hints, the rest in a tooltip ----
    // A hint with data-more shows its short line. The rest is its tooltip (a mouse), and an "i" button next to it opens the
    // same words under it (a touch screen has no hover).
    Array.prototype.forEach.call(document.querySelectorAll('#optionsDialog [data-more]'), function (hint) {
        var more = hint.getAttribute('data-more');
        hint.title = more;
        var line = make('span', 'opt-hintline');
        hint.parentNode.insertBefore(line, hint);
        line.appendChild(hint);
        var info = make('button', 'opt-info', 'i');
        info.type = 'button';
        info.title = more;
        info.setAttribute('aria-label', 'More about this');
        info.setAttribute('aria-expanded', 'false');
        line.appendChild(info);
        var detail = make('span', 'muted opt-detail hidden', more);
        line.parentNode.insertBefore(detail, line.nextSibling);
        info.addEventListener('click', function () {
            var open = detail.classList.toggle('hidden') === false;
            info.setAttribute('aria-expanded', String(open));
        });
    });

    // ---- Options > Organize > Move or copy clips ----

    // Offered to whoever manages the stash and is signed in (a clip can only go to a stash you own, and that needs an account)
    function paintMoveRow(manage) {
        var show = manage && P.signedIn && P.signedIn();
        document.querySelector('[data-option="move"]').classList.toggle('hidden', !show);
    }

    $('optSelectClips').addEventListener('click', function () {
        $('optionsDialog').close();
        if (P.setSelecting) P.setSelecting(true);
    });

    // What the stash can hold
    var CONTENT_WORDS = { all: 'This stash takes notes and files', notes: 'This stash now takes notes only', files: 'This stash now takes files only' };

    Array.prototype.forEach.call(document.querySelectorAll('input[name="stashContent"]'), function (input) {
        input.addEventListener('change', function () {
            if (!input.checked) return;
            var previous = stashContent();
            api(base + '/content', { method: 'PUT', body: { content: input.value } }).then(function (res) {
                if (res.ok) {
                    state.stash.content = res.body.content;
                    applyContent();
                    toast(CONTENT_WORDS[res.body.content]);
                } else {
                    restoreContentChoice(previous);
                    toast((res.body && res.body.error) || 'Could not change that.', true);
                }
            }, function () {
                restoreContentChoice(previous);
                toast('Could not reach the server.', true);
            });
        });
    });

    function restoreContentChoice(value) {
        Array.prototype.forEach.call(document.querySelectorAll('input[name="stashContent"]'), function (input) {
            input.checked = input.value === value;
        });
    }

    // ---- Who can open this stash: one choice instead of a password, a Private switch and a list of people ----
    // Four modes. "Only me" and "Specific people" are both a private stash; the list of people is what tells them apart.
    var ACCESS_WORDS = {
        private: 'Only you can open it, signed in. Nobody else can, even with the password, and it looks like it does not exist. The read-only and drop-box links and everyone following it stop working until you choose another way. Links to single clips keep working.',
        people: 'You and the accounts you add below can open it, signed in, with no password. Nobody else can, and it looks like it does not exist to them. The read-only and drop-box links stop working while it is like this.',
        password: 'Anyone who knows the password can open it, and so can the people you add below (signed in, with no password). This is the way to make read-only and drop-box links (Share links).',
        public: 'Anyone who has the name or its link can open it, with no password. The name is the only lock, so keep it long and hard to guess. The people you add below also have it in their list, signed in, with the access you give them.'
    };
    var accessChoice = 'public';

    // What the stash is now
    function accessNow() {
        var stash = state.stash || {};
        if (stash.private) return state.memberCount > 0 ? 'people' : 'private';
        return stash.hasPassword ? 'password' : 'public';
    }

    function paintAccess() {
        if (!state.stash) return;
        var now = accessNow();
        // The two private modes are one thing on the server: with people in the list it is "Specific people"
        if (state.stash.private && state.memberCount > 0 && accessChoice === 'private') accessChoice = 'people';
        Array.prototype.forEach.call(document.querySelectorAll('input[name="stashAccess"]'), function (input) {
            input.checked = input.value === accessChoice;
        });
        $('accessExplain').textContent = ACCESS_WORDS[accessChoice] || '';
        $('accessPasswordFields').classList.toggle('hidden', accessChoice !== 'password');
        var min = state.minPassword || 10;
        $('accessPasswordHint').textContent = state.stash.hasPassword
            ? 'Leave it empty to keep the current password. A new one signs everyone else out and cancels the share links.'
            : 'At least ' + min + ' characters.';
        $('accessPassword').placeholder = state.stash.hasPassword ? 'New password (optional)' : 'Password';
        var owner = Boolean(state.stash.owned && state.stash.canManage);
        // Sharing with people is not one of the choices: it works with every one of them (the owner can always add people)
        document.querySelector('[data-option="people"]').classList.toggle('hidden', !owner);
        var bothPrivate = (accessChoice === 'people' && now === 'private') || (accessChoice === 'private' && now === 'people');
        var changed = (accessChoice !== now && !bothPrivate) || (accessChoice === 'password' && now === 'password' && $('accessPassword').value.length > 0);
        // From "Only me" to "Specific people" changes nothing on the server: adding someone to the list does it
        $('accessApply').disabled = !changed;
        updateOptionSections();
    }
    P.paintAccess = paintAccess;

    Array.prototype.forEach.call(document.querySelectorAll('input[name="stashAccess"]'), function (input) {
        input.addEventListener('change', function () {
            if (!input.checked) return;
            accessChoice = input.value;
            $('accessError').textContent = '';
            paintAccess();
            if (accessChoice === 'password' && !state.stash.hasPassword) $('accessPassword').focus();
        });
    });
    $('accessPassword').addEventListener('input', paintAccess);

    var ACCESS_DONE = {
        private: 'Only you can open this stash',
        people: 'Only you and the people you add can open this stash',
        password: 'This stash opens with its password',
        'public': 'Anyone with the link can open this stash'
    };

    $('accessApply').addEventListener('click', function () {
        var error = $('accessError');
        error.textContent = '';
        var password = $('accessPassword').value;
        var min = state.minPassword || 10;
        if (accessChoice === 'password' && !state.stash.hasPassword && !password) { error.textContent = 'Choose a password.'; $('accessPassword').focus(); return; }
        if (accessChoice === 'password' && password && password.length < min) {
            error.textContent = 'The password must be at least ' + min + ' characters.';
            $('accessPassword').focus();
            return;
        }
        $('accessApply').disabled = true;
        var body = { mode: accessChoice };
        if (accessChoice === 'password' && password) body.password = password;
        api(base + '/access', { method: 'PUT', body: body }).then(function (res) {
            if (res.ok) {
                state.stash.private = res.body.private;
                state.stash.hasPassword = res.body.hasPassword;
                state.stash.shareLinks = res.body.shareLinks;
                if (res.body.sessionEndsAt) state.stash.sessionEndsAt = res.body.sessionEndsAt;
                $('accessPassword').value = '';
                document.querySelector('[data-option="session"]').classList.toggle('hidden', !state.stash.hasPassword);
                updateSessionInfo();
                paintAccess();
                toast(ACCESS_DONE[accessChoice]);
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not change that.';
                paintAccess();
            }
        }, function () { error.textContent = 'Could not reach the server.'; paintAccess(); });
    });

    // AI assistants: switched on per stash, and whether they are kept from secret and burn-after-reading notes
    function saveMcp() {
        var access = $('mcpToggle').checked;
        var hide = $('mcpHideToggle').checked;
        $('mcpHideToggle').disabled = !access;
        api(base + '/mcp', { method: 'PUT', body: { access: access, hideSensitive: hide } }).then(function (res) {
            if (res.ok) {
                state.stash.mcp = res.body;
                toast(res.body.access ? 'AI assistants can use this stash' : 'AI assistants can no longer use this stash');
            } else {
                $('mcpToggle').checked = Boolean(state.stash.mcp && state.stash.mcp.access);
                $('mcpHideToggle').checked = Boolean(state.stash.mcp && state.stash.mcp.hideSensitive);
                $('mcpHideToggle').disabled = !$('mcpToggle').checked;
                toast((res.body && res.body.error) || 'Could not change that.', true);
            }
        }, function () { toast('Could not reach the server.', true); });
    }
    $('mcpToggle').addEventListener('change', saveMcp);
    $('mcpHideToggle').addEventListener('change', saveMcp);

    // Which files the stash takes
    var FILE_TYPES_WORDS = { safe: 'This stash takes the safe list of files', 'no-programs': 'This stash takes any file except programs', any: 'This stash takes any file' };

    function restoreFileTypesChoice(value) {
        Array.prototype.forEach.call(document.querySelectorAll('input[name="stashFileTypes"]'), function (input) {
            input.checked = input.value === value;
        });
    }

    Array.prototype.forEach.call(document.querySelectorAll('input[name="stashFileTypes"]'), function (input) {
        input.addEventListener('change', function () {
            if (!input.checked) return;
            var previous = (state.stash && state.stash.fileTypes) || 'safe';
            api(base + '/file-types', { method: 'PUT', body: { fileTypes: input.value } }).then(function (res) {
                if (res.ok) {
                    state.stash.fileTypes = res.body.fileTypes;
                    toast(FILE_TYPES_WORDS[res.body.fileTypes]);
                } else {
                    restoreFileTypesChoice(previous);
                    toast((res.body && res.body.error) || 'Could not change that.', true);
                }
            }, function () {
                restoreFileTypesChoice(previous);
                toast('Could not reach the server.', true);
            });
        });
    });

    // Opens Options, on one group when the caller names it ('signin' is the Access group) and it has something for this visitor
    function openOptions(group) {
        renderOptions();
        openDialog(optionsDialog);
        var key = group === 'signin' ? 'access' : group;
        if (key && !navItems.some(function (item) { return item.dataset.group === key && item.classList.contains('hidden'); })) selectGroup(key, false);
    }

    $('optionsButton').addEventListener('click', function () { openOptions(); });

    // A link to a stash's settings (the gear on My stashes) ends in #options, or #options=general / organize / access. Once the
    // stash has loaded, Options opens on it and the address goes back to the stash's own.
    function openOptionsFromAddress() {
        var found = /^#options(?:=([a-z]+))?$/.exec(location.hash);
        if (!found) return;
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* the address keeps it */ }
        // The stash's first batch can arrive while the page is still being read, before back.js is watching dialogs: wait until it is
        // ready, so that Back closes Options instead of leaving the page
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { openOptions(found[1]); });
        else openOptions(found[1]);
    }
    P.openOptionsFromAddress = openOptionsFromAddress;

    // From the notice that an admin chose this stash's password, straight to the form that puts it right
    $('resetNoticePassword').addEventListener('click', function () {
        openOptions('signin');
        var toggle = $('changePasswordToggle');
        if (!toggle.classList.contains('hidden')) openPasswordForm(toggle);
    });

    $('optionsClose').addEventListener('click', function () { optionsDialog.close(); });

    closeOnBackdrop(optionsDialog);

    // "Copy from stash to clipboard": new notes from other devices go to this device's clipboard (this tab only)
    function setAutoCopy(on) {
        state.autoCopy = on;
        setTabFlag('autocopy', on);
        if (!on) state.pendingCopy = null;
        $('autoCopyInput').checked = on;
        toast(on ? 'New notes from other devices will be copied to your clipboard' : 'Copy from stash to clipboard is off');
    }

    $('autoCopyInput').addEventListener('change', function (event) { setAutoCopy(event.target.checked); });

    // "Open this stash when I start Stashly on this device": this stash is where the installed app, or a new tab on the home
    // page, starts. Kept in this browser only (pwa.js StashlyDefault), so each device can have its own, or none.
    function paintDefaultStash() {
        var store = window.StashlyDefault;
        var row = document.querySelector('[data-option="startpage"]');
        // Nothing to keep it with (no storage script, or a stash that is only this link's): the row is not offered
        if (row) row.classList.toggle('hidden', !store);
        if (!store) return;
        var current = store.get();
        $('defaultStashInput').checked = current === slug;
        $('defaultStashHint').textContent = current && current !== slug
            ? 'Now starts on "' + current + '". Tick to use this one.'
            : 'Remembered on this device only.';
    }

    $('defaultStashInput').addEventListener('change', function (event) {
        var store = window.StashlyDefault;
        if (!store) return;
        if (event.target.checked) store.set(slug); else store.clear(slug);
        paintDefaultStash();
        toast(event.target.checked ? 'This device will start on this stash' : 'This device starts on the home page again');
    });

    // "Copy from clipboard to stash": what you copy is added to this stash when you come back to Stashly (this browser). Turning it
    // on makes this the stash your clipboard goes to (one per person); My stashes shows and changes the choice too.
    function paintClipToStash() {
        var C = window.StashlyClipboard;
        var rows = document.querySelectorAll('[data-clip-row]');
        if (!C || !rows.length) return;
        C.status().then(function (now) {
            var show = now.signedIn && now.allowed && role() === 'full';
            Array.prototype.forEach.call(rows, function (row) { row.classList.toggle('hidden', !show); });
            if (!show) return;
            var input = $('clipToStashInput');
            input.disabled = !C.supported();
            input.checked = C.enabled() && now.slug === slug;
            var elsewhere = C.enabled() && now.slug && now.slug !== slug;
            $('clipToStashHint').textContent = !C.supported() ? 'This browser cannot read the clipboard. Chrome, Edge and Safari can, on a secure (https) page.'
                : elsewhere ? 'Saving to ' + (now.label || now.slug) + ' now. Turn it on here to save to this stash instead.'
                : 'Text you copy is saved into this stash.';
        });
    }

    function setClipToStash(on) {
        var C = window.StashlyClipboard;
        if (!C) return Promise.resolve();
        if (!on) {
            C.turnOff();
            toast('Your clipboard is no longer saved here on this device');
            return Promise.resolve();
        }
        return C.turnOn(slug).then(function (result) {
            if (result.error) toast(result.error, true);
            else toast('Text you copy will be saved to ' + ((state.stash && state.stash.label) || slug));
        });
    }

    $('clipToStashInput').addEventListener('change', function (event) {
        var input = event.target;
        input.disabled = true;
        setClipToStash(input.checked).then(function () { paintClipToStash(); });
    });
    window.addEventListener('stashly-clipboard', paintClipToStash);

    P.setAutoCopy = setAutoCopy;
    P.setClipToStash = setClipToStash;

    $('notifyInput').addEventListener('change', function (event) {
        var box = event.target;
        if (!box.checked) { state.notify = false; setTabFlag('notify', false); return; }
        // Asking for permission has to come from a click, which this is
        Promise.resolve(Notification.requestPermission()).then(function (permission) {
            state.notify = permission === 'granted';
            box.checked = state.notify;
            setTabFlag('notify', state.notify);
            if (!state.notify) { toast('Notifications were not allowed', true); renderOptions(); }
        });
    });

    $('sessionChange').addEventListener('change', function (event) {
        var select = event.target;
        if (!select.value) return;
        api(base + '/session', { method: 'POST', body: { session: select.value } }).then(function (res) {
            select.value = '';
            if (res.ok) {
                state.stash.sessionEndsAt = res.body.sessionEndsAt;
                updateSessionInfo();
                toast(res.body.capped
                    ? 'A sign-in lasts at most 30 days, so you will be signed out ' + untilText(res.body.sessionEndsAt) + '. Unlock again to start a new one.'
                    : 'You will be signed out ' + untilText(res.body.sessionEndsAt));
            } else if (res.status === 401) {
                locked();
            } else {
                toast((res.body && res.body.error) || 'Could not change that.', true);
            }
        });
    });

    // Ends every other sign-in to this stash (and sessions opened from share links); this browser stays signed in
    $('signOutOthers').addEventListener('click', function () {
        if (!window.confirm('Sign out every other browser and device from this stash? They will need the password again. Read-only and drop-box links keep working; cancel them under Share links if you need to.')) return;
        var button = $('signOutOthers');
        button.disabled = true;
        api(base + '/sign-out-others', { method: 'POST' }).then(function (res) {
            button.disabled = false;
            if (res.ok) {
                state.stash.sessionEndsAt = res.body.sessionEndsAt;
                updateSessionInfo();
                toast('Every other device was signed out');
            } else if (res.status === 401) {
                locked();
            } else {
                toast((res.body && res.body.error) || 'Could not sign the others out.', true);
            }
        }).catch(function () {
            button.disabled = false;
            toast('Could not reach the server.', true);
        });
    });

    $('keepSelect').addEventListener('change', function (event) {
        var select = event.target;
        var keep = select.value ? Number(select.value) : null;
        var previous = state.stash.keepLast || null;
        var unpinned = state.items.filter(function (item) { return !item.pinned; }).length;
        if (keep && unpinned > keep && !window.confirm('This deletes the oldest unpinned items now, keeping the newest ' + keep + '. Continue?')) {
            select.value = previous ? String(previous) : '';
            return;
        }
        api(base + '/keep-last', { method: 'PUT', body: { keepLast: keep } }).then(function (res) {
            if (res.ok) {
                state.stash.keepLast = keep;
                toast(keep ? 'Keeping the last ' + keep + (res.body.removed ? '. Removed ' + res.body.removed + '.' : '') : 'Keeping everything');
            } else {
                select.value = previous ? String(previous) : '';
                toast((res.body && res.body.error) || 'Could not change that.', true);
            }
        });
    });

    // What the other parts use
    P.closeRenameForm = closeRenameForm;
    P.closeDeleteForm = closeDeleteForm;
    P.updateSessionInfo = updateSessionInfo;
    P.leaveStash = leaveStash;
    P.closePasswordForm = closePasswordForm;
    P.renderOptions = renderOptions;
    P.KEEP_CHOICES = KEEP_CHOICES;
    P.openOptions = openOptions;
    P.updateOptionSections = updateOptionSections;
    P.selectOptionGroup = selectGroup;
    P.restoreContentChoice = restoreContentChoice;
})();
