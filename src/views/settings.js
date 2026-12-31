// Two pages share this script. Settings (/settings) is personal and the same for everyone: My account (your name, username, email
// and password) and MCP (the tokens that let an AI assistant act as you). Server Settings (/admin/settings, admins only, under the
// Admin menu) holds how the server behaves, one tab per group (Limits, Security, Email, ...), saved with their own buttons.
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var states = { loading: $('stateLoading'), disabled: $('stateDisabled'), login: $('stateLogin'), notAdmin: $('stateNotAdmin'), settings: $('viewSettings') };
    var SERVER_PAGE = location.pathname === '/admin/settings';
    var me = null;

    var api = window.StashlyUtil.api;
    var toast = window.StashlyUtil.toast;

    function show(name) {
        Object.keys(states).forEach(function (key) { states[key].classList.toggle('hidden', key !== name); });
    }

    function sessionEnded() {
        me = null;
        fields = [];
        show('login');
        toast('Your session ended. Sign in again.', true);
    }

    // ---- your details ----

    var profileErrors = { displayName: $('profileNameError'), username: $('profileUsernameError'), email: $('profileEmailError'), currentPassword: $('profilePasswordError') };

    function clearProfileErrors() {
        Object.keys(profileErrors).forEach(function (key) { profileErrors[key].textContent = ''; });
    }

    function fillProfile() {
        $('profileName').value = me.displayName || '';
        $('profileUsername').value = me.username;
        $('profileEmail').value = me.email || '';
        $('profilePassword').value = '';
        syncPasswordField();
        $('whoInfo').textContent = me.displayName ? me.displayName + ' (' + me.username + ')' : me.username;
        $('roleChip').textContent = me.role === 'admin' ? 'Admin' : 'User';
    }

    // The current password is only asked for when the username or the email is being changed
    function sensitiveChange() {
        return $('profileUsername').value.trim().toLowerCase() !== me.username || $('profileEmail').value.trim().toLowerCase() !== (me.email || '');
    }
    function syncPasswordField() {
        $('profilePasswordField').classList.toggle('hidden', !sensitiveChange());
    }
    $('profileUsername').addEventListener('input', syncPasswordField);
    $('profileEmail').addEventListener('input', syncPasswordField);

    $('profileForm').addEventListener('submit', function (event) {
        event.preventDefault();
        clearProfileErrors();
        // Only what changed is sent, so saving never touches a field nobody edited
        var body = {};
        var name = $('profileName').value.trim();
        var username = $('profileUsername').value.trim();
        var email = $('profileEmail').value.trim();
        if (name !== (me.displayName || '')) body.displayName = name;
        if (username.toLowerCase() !== me.username) body.username = username;
        if (email.toLowerCase() !== (me.email || '')) body.email = email;
        if (!Object.keys(body).length) { toast('Nothing to save.'); return; }
        if (body.username !== undefined || body.email !== undefined) {
            if (!$('profilePassword').value) { profileErrors.currentPassword.textContent = 'Enter your current password.'; return; }
            body.currentPassword = $('profilePassword').value;
        }
        $('profileSave').disabled = true;
        api('/api/me', { method: 'PATCH', body: body }).then(function (res) {
            $('profileSave').disabled = false;
            $('profilePassword').value = '';
            if (res.status === 401 && res.body && res.body.signedIn === false) return sessionEnded();
            if (res.ok) {
                me = res.body.user;
                fillProfile();
                // The left menu shows the name, so it follows the change without a reload
                if (window.StashlyAccountNav) window.StashlyAccountNav.refresh();
                toast('Details saved.');
            } else {
                var line = res.body && profileErrors[res.body.field];
                (line || profileErrors.currentPassword).textContent = (res.body && res.body.error) || 'Could not save the details.';
            }
            return null;
        }).catch(function () {
            $('profileSave').disabled = false;
            profileErrors.currentPassword.textContent = 'Could not reach the server.';
        });
    });

    // ---- theme colour ----

    // Applied at once, then kept with the account; put back if the server does not take it
    window.StashlyAccent.list.forEach(function (accent) {
        var label = document.createElement('label');
        label.className = 'accent-choice';
        var input = document.createElement('input');
        input.type = 'radio';
        input.name = 'accent';
        input.value = accent[0];
        input.checked = window.StashlyAccent.get() === accent[0];
        var dot = document.createElement('span');
        dot.className = 'accent-dot';
        dot.style.background = accent[2];
        label.appendChild(input);
        label.appendChild(dot);
        label.appendChild(document.createTextNode(accent[1]));
        $('accentChoices').appendChild(label);
    });
    function markAccent() {
        var chosen = $('accentChoices').querySelector('input[value="' + window.StashlyAccent.get() + '"]');
        if (chosen) chosen.checked = true;
    }
    $('accentChoices').addEventListener('change', function (event) {
        var before = window.StashlyAccent.get();
        var chosen = event.target.value;
        function undo(message) {
            window.StashlyAccent.set(before);
            markAccent();
            toast(message, true);
        }
        window.StashlyAccent.set(chosen);
        api('/api/me/accent', { method: 'PUT', body: { accent: chosen } }).then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (!res.ok) undo((res.body && res.body.error) || 'Could not save the colour.');
            return null;
        }).catch(function () { undo('Could not reach the server.'); });
    });

    // ---- password ----

    $('passwordForm').addEventListener('submit', function (event) {
        event.preventDefault();
        $('currentPasswordError').textContent = '';
        $('newPasswordError').textContent = '';
        var current = $('currentPassword').value;
        var next = $('newPassword').value;
        if (!current) { $('currentPasswordError').textContent = 'Enter your current password.'; return; }
        if (!next) { $('newPasswordError').textContent = 'Enter a new password.'; return; }
        $('passwordSave').disabled = true;
        api('/api/me/password', { method: 'POST', body: { currentPassword: current, newPassword: next } }).then(function (res) {
            $('passwordSave').disabled = false;
            if (res.status === 401 && res.body && res.body.signedIn === false) return sessionEnded();
            if (res.ok) {
                // Nothing stays in the form
                $('currentPassword').value = '';
                $('newPassword').value = '';
                toast('Password changed. Your other browsers were signed out.');
            } else {
                var target = res.body && res.body.field === 'newPassword' ? 'newPasswordError' : 'currentPasswordError';
                $(target).textContent = (res.body && res.body.error) || 'Could not change the password.';
            }
            return null;
        }).catch(function () {
            $('passwordSave').disabled = false;
            $('currentPasswordError').textContent = 'Could not reach the server.';
        });
    });

    // ---- server settings (admins only): one tab per group the server gives each field ----

    var fields = [];

    function loadSettings() {
        return api('/api/admin/settings').then(function (res) {
            if (res.status === 401 || res.status === 403) { fields = []; return renderSettings(); }
            if (!res.ok) { toast('Could not load the server settings.', true); return renderSettings(); }
            fields = res.body.fields;
            renderSettings();
        });
    }

    // The settings are shown in tabs, one per group the server gives each field. The open tab is remembered.
    var TAB_KEY = SERVER_PAGE ? 'sl_admin_settings_tab' : 'sl_settings_tab';
    var activeGroup = null;
    var ACCOUNT_TAB = 'My account';
    var MCP_TAB = 'Access tokens'; // yours on the personal page, everyone's on the server's (its MCP switch has its own tab)
    var mcpRunning = false;
    var narrow = window.matchMedia('(max-width: 760px)');

    function savedGroup() {
        try { return localStorage.getItem(TAB_KEY); } catch (e) { return null; }
    }

    function rememberGroup(name) {
        try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* not remembered */ }
    }

    function settingGroups() {
        var groups = [];
        var byName = {};
        fields.forEach(function (field) {
            var name = field.group || 'Other';
            if (!byName[name]) {
                byName[name] = { name: name, id: 'settings-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), fields: [] };
                groups.push(byName[name]);
            }
            byName[name].fields.push(field);
        });
        return groups;
    }

    function groupOf(key) {
        var field = fields.filter(function (f) { return f.key === key; })[0];
        return field ? (field.group || 'Other') : null;
    }

    function settingTabs() {
        return Array.prototype.slice.call($('settingsFields').querySelectorAll('[role="tab"]'));
    }

    function selectGroup(name, focus) {
        settingTabs().forEach(function (tab) {
            var selected = tab.dataset.group === name;
            tab.setAttribute('aria-selected', selected ? 'true' : 'false');
            tab.tabIndex = selected ? 0 : -1;
            $(tab.getAttribute('aria-controls')).hidden = !selected;
            if (selected && focus) tab.focus();
        });
        activeGroup = name;
        rememberGroup(name);
        // Save and Reset belong to the server settings; the personal tabs have their own buttons
        $('settingsActions').classList.toggle('hidden', !SERVER_PAGE || name === MCP_TAB);
    }

    function setTabOrientation() {
        var list = $('settingsFields').querySelector('[role="tablist"]');
        if (list) list.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
    }
    if (narrow.addEventListener) narrow.addEventListener('change', setTabOrientation);

    // Arrow keys move between tabs (either direction, so it works for side and top tabs), Home and End jump
    function onTabKey(event) {
        var tabs = settingTabs();
        var index = tabs.indexOf(event.target);
        if (index === -1) return;
        var next = null;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        selectGroup(tabs[next].dataset.group, true);
    }

    // Icons for the settings tabs, by group name
    var GROUP_ICONS = {
        'My account': '<svg viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
        Limits: '<svg viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
        Security: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
        Files: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="14 3 14 9 20 9"/></svg>',
        'Stash rules': '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>',
        'Rate limits': '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
        Email: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/></svg>',
        'Access tokens': '<svg viewBox="0 0 24 24"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 21 2m-5 5 3 3m-6-1 3 3"/></svg>',
        MCP: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="6" rx="1"/><rect x="4" y="14" width="16" height="6" rx="1"/><line x1="8" y1="7" x2="8.01" y2="7"/><line x1="8" y1="17" x2="8.01" y2="17"/></svg>',
        other: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9"/></svg>'
    };

    function renderSettings() {
        var host = $('settingsFields');
        // My account waits outside the tabs while they are rebuilt, so what was typed in it is kept
        $('accountStash').appendChild($('accountContent'));
        $('accountContent').appendChild($('mcpSection'));
        host.textContent = '';
        var groups = SERVER_PAGE ? settingGroups() : [{ name: ACCOUNT_TAB, id: 'settings-my-account', fields: [] }];
        if (!SERVER_PAGE && mcpRunning) groups.push({ name: MCP_TAB, id: 'settings-mcp', fields: [] });
        if (!groups.length) return;
        var names = groups.map(function (group) { return group.name; });
        if (names.indexOf(activeGroup) === -1) activeGroup = savedGroup();
        if (names.indexOf(activeGroup) === -1) activeGroup = names[0];

        var layout = document.createElement('div');
        // With only one tab there is nothing to switch between, so no tab list is shown
        layout.className = 'settings-layout' + (groups.length === 1 ? ' single' : '');
        var list = document.createElement('div');
        list.className = 'settings-tabs';
        list.setAttribute('role', 'tablist');
        list.setAttribute('aria-label', 'Settings categories');
        list.addEventListener('keydown', onTabKey);
        layout.appendChild(list);
        host.appendChild(layout);

        // Everyone's tokens have a tab of their own beside the MCP switch
        var tokensHost = null;
        if (SERVER_PAGE && names.indexOf('MCP') !== -1) {
            tokensHost = document.createElement('div');
            tokensHost.className = 'activity';
            groups.push({ name: MCP_TAB, id: 'settings-tokens', fields: [] });
            names.push(MCP_TAB);
        }

        groups.forEach(function (group) {
            var tab = document.createElement('button');
            tab.type = 'button';
            tab.className = 'settings-tab';
            tab.id = group.id + '-tab';
            tab.dataset.group = group.name;
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-controls', group.id + '-panel');
            // An icon for the group (static markup from this file, never from the server)
            var icon = document.createElement('span');
            icon.className = 'settings-tab-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.innerHTML = GROUP_ICONS[group.name] || GROUP_ICONS.other;
            tab.appendChild(icon);
            var name = document.createElement('span');
            name.className = 'settings-tab-name';
            name.textContent = group.name;
            var flag = document.createElement('span');
            flag.className = 'settings-tab-flag';
            flag.title = 'Has a problem to fix';
            var flagText = document.createElement('span');
            flagText.className = 'offscreen';
            flagText.textContent = ', has a problem to fix';
            flag.appendChild(flagText);
            tab.appendChild(name);
            tab.appendChild(flag);
            tab.addEventListener('click', function () { selectGroup(group.name, false); });
            list.appendChild(tab);

            var panel = document.createElement('div');
            panel.className = 'settings-panel';
            panel.id = group.id + '-panel';
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-labelledby', tab.id);
            panel.tabIndex = 0;
            layout.appendChild(panel);
            if (!SERVER_PAGE && group.name === ACCOUNT_TAB) panel.appendChild($('accountContent'));
            if (!SERVER_PAGE && group.name === MCP_TAB) panel.appendChild($('mcpSection'));
            group.fields.forEach(function (field) { panel.appendChild(settingRow(field)); });
            if (SERVER_PAGE && group.name === 'Email') panel.appendChild(emailTestBox());
            if (SERVER_PAGE && group.name === 'MCP') panel.appendChild(mcpBox(tokensHost));
            if (SERVER_PAGE && group.name === MCP_TAB) panel.appendChild(tokensHost);
        });
        setTabOrientation();
        selectGroup(activeGroup, false);
    }

    // The access tokens as a compact table. `showUser` is the admin's list of everyone's; `revoke(token, button)` asks and does it
    function tokenTable(tokens, showUser, revoke) {
        function cell(row, text, tag) {
            var node = document.createElement(tag || 'td');
            node.textContent = text;
            row.appendChild(node);
            return node;
        }
        var when = function (iso) { return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
        var scroll = document.createElement('div');
        scroll.className = 'activity-scroll';
        var table = document.createElement('table');
        table.className = 'activity-table token-table';
        var head = table.createTHead().insertRow();
        ['Name', showUser ? 'User' : 'Type', 'Token', 'Created', 'Last used', ''].forEach(function (name) { cell(head, name, 'th'); });
        var body = table.createTBody();
        tokens.forEach(function (token) {
            var row = body.insertRow();
            cell(row, token.name);
            // For your own: an app you approved on the sign-in page (ChatGPT, Claude on the web...), or one you made by hand
            cell(row, showUser ? token.user : token.app ? 'Signed-in app' : 'Manual');
            cell(row, '…' + (token.last4 || ''));
            cell(row, when(token.createdAt));
            cell(row, token.lastUsedAt ? when(token.lastUsedAt) : 'Never');
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'danger-ghost small';
            button.textContent = 'Revoke';
            button.addEventListener('click', function () { revoke(token, button); });
            cell(row, '').appendChild(button);
        });
        scroll.appendChild(table);
        return scroll;
    }

    // The MCP tab: where the endpoint is, whether it is running (it starts with the server, so turning it on needs a restart), and
    // the tokens users made (revoked here when needed)
    // (everyone's tokens go into `tokensHost`, the Access tokens tab)
    function mcpBox(tokensHost) {
        var box = document.createElement('div');
        box.className = 'email-test mcp-box';
        var title = document.createElement('h3');
        title.textContent = 'Connect an AI assistant';
        var status = document.createElement('p');
        status.className = 'form-status';
        status.setAttribute('role', 'status');
        var detail = document.createElement('div');
        detail.className = 'mcp-detail';
        box.appendChild(title);
        box.appendChild(status);
        box.appendChild(detail);

        function el(tag, className, text) {
            var node = document.createElement(tag);
            if (className) node.className = className;
            if (text !== undefined) node.textContent = text;
            return node;
        }

        function copy(text, trigger) {
            var done = function (ok) {
                var label = trigger.textContent;
                trigger.textContent = ok ? 'Copied' : 'Select and copy by hand';
                setTimeout(function () { trigger.textContent = label; }, 1500);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
            else done(false);
        }

        function readonlyRow(value, label) {
            var row = el('div', 'input-row');
            var input = el('input', 'wide-input');
            input.type = 'text';
            input.readOnly = true;
            input.value = value;
            input.setAttribute('aria-label', label);
            input.addEventListener('focus', function () { input.select(); });
            var button = el('button', 'ghost', 'Copy');
            button.type = 'button';
            button.addEventListener('click', function () { copy(value, button); });
            row.appendChild(input);
            row.appendChild(button);
            return row;
        }

        function draw(state) {
            detail.textContent = '';
            var url = location.origin + state.path;
            // Saved on, running on: good. Saved differently from what is running: a restart is what is missing.
            if (state.enabled && state.running) status.textContent = 'The MCP server is running.';
            else if (state.enabled && !state.running) status.textContent = 'The MCP server is switched on, but it starts with the server: restart Stashly to start it.';
            else if (!state.enabled && state.running) status.textContent = 'The MCP server is still running. It stops when Stashly is restarted.';
            else status.textContent = 'The MCP server is off. Turn on "Enable the MCP server" above, save, and restart Stashly.';
            status.classList.toggle('error', state.enabled !== state.running);

            detail.appendChild(el('strong', null, 'Address'));
            detail.appendChild(readonlyRow(url, 'MCP address'));

            detail.appendChild(el('small', 'field-hint', 'People connect their assistants under User Settings > Access tokens. Everyone\'s tokens are listed in the Access tokens tab here.'));

            tokensHost.textContent = '';
            tokensHost.appendChild(el('h3', null, 'All users\' access tokens'));
            tokensHost.appendChild(el('p', 'muted', 'For AI assistants (MCP). Revoking one signs that assistant out at once; only a hash of each token is kept.'));
            if (!state.tokens.length) {
                tokensHost.appendChild(el('p', 'muted', 'No tokens yet.'));
                return;
            }
            tokensHost.appendChild(tokenTable(state.tokens, true, function (token, revoke) {
                if (!window.confirm('Revoke "' + token.name + '" (' + token.user + ')? Assistants using it stop working at once.')) return;
                revoke.disabled = true;
                api('/api/admin/mcp/tokens/' + token.id, { method: 'DELETE' }).then(function (res) {
                    if (res.status === 401 || res.status === 403) return adminEnded();
                    if (res.ok) draw(res.body); else revoke.disabled = false;
                    return null;
                }).catch(function () { revoke.disabled = false; toast('Could not reach the server.', true); });
            }));
        }

        api('/api/admin/mcp').then(function (res) {
            if (res.status === 401 || res.status === 403) return adminEnded();
            if (res.ok) draw(res.body); else status.textContent = 'Could not load the MCP status.';
            return null;
        }).catch(function () { status.textContent = 'Could not reach the server.'; });
        return box;
    }

    // "Send a test email": uses the settings as they are saved, and shows what the mail server said when it fails
    function emailTestBox() {
        var box = document.createElement('div');
        box.className = 'email-test';
        var title = document.createElement('h3');
        title.textContent = 'Send a test email';
        var hint = document.createElement('small');
        hint.className = 'field-hint';
        hint.textContent = 'Save your changes first: the test uses what is saved.';
        var row = document.createElement('div');
        row.className = 'input-row';
        var input = document.createElement('input');
        input.type = 'email';
        input.id = 'testEmailTo';
        input.autocomplete = 'email';
        input.placeholder = 'you@example.com';
        input.setAttribute('aria-label', 'Send the test email to');
        var button = document.createElement('button');
        button.type = 'button';
        button.id = 'testEmailButton';
        button.className = 'ghost';
        button.textContent = 'Send test';
        var result = document.createElement('p');
        result.id = 'testEmailResult';
        result.className = 'form-status';
        result.setAttribute('role', 'status');
        row.appendChild(input);
        row.appendChild(button);
        box.appendChild(title);
        box.appendChild(hint);
        box.appendChild(row);
        box.appendChild(result);
        button.addEventListener('click', function () {
            result.classList.remove('error');
            var to = input.value.trim();
            if (!to) { result.textContent = 'Enter the address to send the test to.'; result.classList.add('error'); input.focus(); return; }
            button.disabled = true;
            result.textContent = 'Sending...';
            api('/api/admin/email/test', { method: 'POST', body: { to: to } }).then(function (res) {
                button.disabled = false;
                if (res.status === 401 || res.status === 403) return adminEnded();
                if (res.ok) {
                    result.textContent = 'Sent to ' + to + '. Check that inbox (and the spam folder).';
                } else {
                    var body = res.body || {};
                    result.textContent = (body.error || 'The test email could not be sent.') + (body.detail ? ' The mail server said: ' + body.detail : '');
                    result.classList.add('error');
                }
                return null;
            }).catch(function () {
                button.disabled = false;
                result.textContent = 'Could not reach the server.';
                result.classList.add('error');
            });
        });
        return box;
    }

    // The first sentence of a setting's help, cut to a line; the rest is the tooltip
    function shortHelp(text) {
        var found = /^(.+?[.!?])(\s|$)/.exec(text);
        var line = found ? found[1] : text;
        if (line.length > 100) {
            // Cut at a comma or an opening bracket when there is one in the first part, else at a word
            var cut = Math.max(line.lastIndexOf(', ', 96), line.lastIndexOf(' (', 96));
            if (cut < 50) cut = line.lastIndexOf(' ', 96);
            line = line.slice(0, cut).replace(/[,;:]$/, '') + '\u2026';
        }
        return line;
    }

    function settingRow(field) {
        var row = document.createElement('div');
        row.className = 'settings-row';

        var text = document.createElement('div');
        text.className = 'settings-text';
        var label = document.createElement('label');
        label.htmlFor = 'setting-' + field.key;
        label.textContent = field.label;
        var help = document.createElement('small');
        help.className = 'field-hint';
        var shortLine = shortHelp(field.help);
        help.textContent = shortLine;
        text.appendChild(label);
        if (shortLine === field.help) {
            text.appendChild(help);
        } else {
            // Hovering the name or the line shows everything; the "i" opens the same words under the line (a touch screen has no hover)
            label.title = field.help;
            help.title = field.help;
            var line = document.createElement('span');
            line.className = 'opt-hintline';
            var info = document.createElement('button');
            info.type = 'button';
            info.className = 'opt-info';
            info.textContent = 'i';
            info.title = field.help;
            info.setAttribute('aria-label', 'More about ' + field.label);
            info.setAttribute('aria-expanded', 'false');
            line.appendChild(help);
            line.appendChild(info);
            var detail = document.createElement('small');
            detail.className = 'field-hint opt-detail hidden';
            detail.textContent = field.help;
            info.addEventListener('click', function () {
                var open = detail.classList.toggle('hidden') === false;
                info.setAttribute('aria-expanded', String(open));
            });
            text.appendChild(line);
            text.appendChild(detail);
        }

        var control = document.createElement('div');
        control.className = 'settings-control';
        var input = document.createElement(field.type === 'choice' ? 'select' : 'input');
        input.id = 'setting-' + field.key;
        input.dataset.key = field.key;
        // The inputs sit in tabs next to My account's own forms, so they join the server form by its id
        input.setAttribute('form', 'settingsForm');
        if (field.type === 'choice') {
            field.options.forEach(function (option) {
                var el = document.createElement('option');
                el.value = option.value;
                el.textContent = option.label;
                if (option.value === field.value) el.selected = true;
                input.appendChild(el);
            });
        } else if (field.type === 'bool') {
            input.type = 'checkbox';
            input.checked = Boolean(field.value);
        } else if (field.type === 'text' || field.type === 'email' || field.type === 'url' || field.type === 'secret') {
            input.type = field.type === 'secret' ? 'password' : field.type === 'text' ? 'text' : field.type;
            input.maxLength = field.maxLength || 255;
            input.autocomplete = field.type === 'secret' ? 'new-password' : 'off';
            input.spellcheck = false;
            input.className = 'wide-input';
            if (field.type === 'secret') {
                // Never filled in: the server does not send it back
                input.placeholder = field.isSet ? 'A password is saved. Type to replace it.' : 'Not set';
            } else {
                input.value = field.value || '';
                if (field.placeholder) input.placeholder = field.placeholder;
            }
        } else {
            input.type = 'number';
            input.min = field.min;
            input.max = field.max;
            input.step = 1;
            input.value = field.value;
        }
        control.appendChild(input);
        if (field.unit) {
            var unit = document.createElement('span');
            unit.className = 'muted';
            unit.textContent = field.unit;
            control.appendChild(unit);
        }
        var note = document.createElement('small');
        note.className = 'field-hint';
        var defaultText = field.default;
        if (field.type === 'bool') defaultText = field.default ? 'on' : 'off';
        if (field.type === 'choice') {
            defaultText = field.options.filter(function (option) { return option.value === field.default; })[0].label;
        }
        note.textContent = 'Default: ' + defaultText;
        if (field.type === 'secret') {
            // A secret has no default to show; say whether one is saved, and let it be removed
            note.textContent = field.isSet ? 'A password is saved.' : 'No password is saved.';
            control.appendChild(note);
            if (field.isSet) {
                var clear = document.createElement('label');
                clear.className = 'opt inline-check';
                var box = document.createElement('input');
                box.type = 'checkbox';
                box.id = 'clear-' + field.key;
                box.setAttribute('form', 'settingsForm');
                clear.appendChild(box);
                clear.appendChild(document.createTextNode('Remove the saved password when I save'));
                control.appendChild(clear);
            }
        } else {
            if (field.type === 'text' || field.type === 'email' || field.type === 'url') note.textContent = field.default ? 'Default: ' + field.default : 'Default: empty';
            control.appendChild(note);
        }

        var error = document.createElement('small');
        error.className = 'field-error';
        error.id = 'error-' + field.key;
        error.setAttribute('role', 'alert');
        control.appendChild(error);

        row.appendChild(text);
        row.appendChild(control);
        return row;
    }

    function collectSettings() {
        var values = {};
        fields.forEach(function (field) {
            var input = $('setting-' + field.key);
            if (field.type === 'choice') values[field.key] = input.value;
            else if (field.type === 'text' || field.type === 'email' || field.type === 'url') values[field.key] = input.value;
            else if (field.type === 'secret') {
                var removing = $('clear-' + field.key);
                if (input.value) values[field.key] = input.value;
                else if (removing && removing.checked) values[field.key] = null;
                // empty and not removing: leave the saved one alone (the key is not sent)
            } else values[field.key] = field.type === 'bool' ? input.checked : (input.value === '' ? NaN : Number(input.value));
        });
        return values;
    }

    // Puts each error next to its field and flags the tabs that have one. When the open tab has none,
    // the first tab with a problem is opened, so an error is never left out of sight.
    function showSettingErrors(errors) {
        var status = $('settingsStatus');
        var flagged = {};
        fields.forEach(function (field) {
            var message = errors[field.key] || '';
            $('error-' + field.key).textContent = message;
            var input = $('setting-' + field.key);
            if (message) input.setAttribute('aria-invalid', 'true');
            else input.removeAttribute('aria-invalid');
            if (message) flagged[field.group || 'Other'] = true;
        });
        Object.keys(errors).forEach(function (key) {
            if (!groupOf(key)) { status.textContent = errors[key]; status.classList.add('error'); }
        });
        var tabs = settingTabs();
        tabs.forEach(function (tab) { tab.classList.toggle('has-error', Boolean(flagged[tab.dataset.group])); });
        if (!flagged[activeGroup]) {
            var first = tabs.filter(function (tab) { return flagged[tab.dataset.group]; })[0];
            if (first) selectGroup(first.dataset.group, false);
        }
        var firstInvalid = $('settingsFields').querySelector('.settings-panel:not([hidden]) [aria-invalid="true"]');
        if (firstInvalid) firstInvalid.focus();
    }

    $('settingsForm').addEventListener('submit', function (event) {
        event.preventDefault();
        var status = $('settingsStatus');
        status.textContent = '';
        status.classList.remove('error');
        showSettingErrors({});
        var values = collectSettings();
        for (var key in values) {
            if (typeof values[key] === 'number' && !isFinite(values[key])) {
                var invalid = {};
                invalid[key] = 'Enter a whole number.';
                showSettingErrors(invalid);
                return;
            }
        }
        $('saveSettingsButton').disabled = true;
        api('/api/admin/settings', { method: 'PUT', body: { values: values } }).then(function (res) {
            $('saveSettingsButton').disabled = false;
            if (res.status === 401 || res.status === 403) return adminEnded();
            if (res.ok) {
                fields = res.body.fields;
                renderSettings();
                toast('Settings saved');
            } else if (res.body && res.body.errors) {
                showSettingErrors(res.body.errors);
            } else {
                status.textContent = (res.body && res.body.error) || 'Could not save.';
                status.classList.add('error');
            }
        }).catch(function () {
            $('saveSettingsButton').disabled = false;
            toast('Could not reach the server.', true);
        });
    });

    $('resetSettingsButton').addEventListener('click', function () {
        if (!window.confirm('Put every server setting back to the server\'s default values?')) return;
        api('/api/admin/settings/reset', { method: 'POST' }).then(function (res) {
            if (res.status === 401 || res.status === 403) return adminEnded();
            if (res.ok) {
                fields = res.body.fields;
                renderSettings();
                toast('Settings reset to defaults');
            } else {
                toast('Could not reset.', true);
            }
        });
    });

    // An admin session that ended while the page was open: the server settings go
    function adminEnded() {
        fields = [];
        show('notAdmin');
        toast('Your admin session ended. Sign in again to change the server settings.', true);
    }

    // ---- your AI assistant tokens ----
    // Each token has a name (where it is used) and shows its last four characters. The token itself is shown once, when it is made.

    var mcpPath = '/mcp';
    var mcpFresh = null; // the token just made, until the page is left

    function clientSnippet(kind, token) {
        var url = location.origin + mcpPath;
        var key = token || '<your token>';
        if (kind === 'claude') {
            return { note: 'Run this in a terminal.', text: 'claude mcp add --transport http stashly ' + url + ' --header "Authorization: Bearer ' + key + '"' };
        }
        if (kind === 'codex') {
            return { note: 'Put the token in an environment variable, then run (or add the same to ~/.codex/config.toml as [mcp_servers.stashly] with url and bearer_token_env_var).',
                text: 'export STASHLY_TOKEN=' + key + '\ncodex mcp add stashly --url ' + url + ' --bearer-token-env-var STASHLY_TOKEN' };
        }
        if (kind === 'opencode') {
            return { note: 'Add this to opencode.json (opencode.ai/config.json). The token is read from an environment variable, so the file holds no secret.',
                text: 'export STASHLY_TOKEN=' + key + '\n\n' + JSON.stringify({ '$schema': 'https://opencode.ai/config.json', mcp: { stashly: { type: 'remote', url: url, oauth: false, headers: { Authorization: 'Bearer {env:STASHLY_TOKEN}' } } } }, null, 2) };
        }
        if (kind === 'vscode') {
            return { note: 'Add this to .vscode/mcp.json in a workspace (or to your user mcp.json).',
                text: JSON.stringify({ servers: { stashly: { type: 'http', url: url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2) };
        }
        if (kind === 'antigravity') {
            return { note: 'Add this to mcp_config.json (Antigravity > MCP servers > Manage MCP servers > View raw config).',
                text: JSON.stringify({ mcpServers: { stashly: { serverUrl: url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2) };
        }
        if (kind === 'cursor') {
            return { note: 'Add this to ~/.cursor/mcp.json (or .cursor/mcp.json in a project). The token is read from an environment variable, so set STASHLY_TOKEN before starting Cursor.',
                text: 'export STASHLY_TOKEN=' + key + '\n\n' + JSON.stringify({ mcpServers: { stashly: { url: url, headers: { Authorization: 'Bearer ${env:STASHLY_TOKEN}' } } } }, null, 2) };
        }
        if (kind === 'gemini') {
            return { note: 'Run this in a terminal. It saves to the current project; add -s user right after "add" to save it for every project (~/.gemini/settings.json).',
                text: 'gemini mcp add --transport http --header "Authorization: Bearer ' + key + '" stashly ' + url };
        }
        if (kind === 'windsurf') {
            return { note: 'Add this to ~/.codeium/windsurf/mcp_config.json (Windsurf > Cascade > MCP servers > View raw config).',
                text: JSON.stringify({ mcpServers: { stashly: { serverUrl: url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2) };
        }
        if (kind === 'zed') {
            return { note: 'Add this to Zed\'s settings.json (command palette: "zed: open settings").',
                text: JSON.stringify({ context_servers: { stashly: { url: url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2) };
        }
        if (kind === 'cline') {
            return { note: 'Add this to cline_mcp_settings.json (Cline > MCP Servers > Configure).',
                text: JSON.stringify({ mcpServers: { stashly: { type: 'streamableHttp', url: url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2) };
        }
        return { note: 'For a client that starts a program (Claude Desktop). Needs Node 22 and the file bin/stashly-mcp.js from Stashly; replace the path. The token is passed on to this server, which decides what it may do.',
            text: JSON.stringify({ mcpServers: { stashly: { command: 'node', args: ['/path/to/stashly/bin/stashly-mcp.js'], env: { STASHLY_URL: location.origin, STASHLY_TOKEN: key } } } }, null, 2) };
    }

    function paintSnippet() {
        var picked = clientSnippet($('mcpClient').value, mcpFresh);
        $('mcpClientNote').setAttribute('data-tip', picked.note);
        $('mcpSnippet').textContent = picked.text;
    }

    function paintTokens(state) {
        mcpPath = state.path || '/mcp';
        $('mcpSection').classList.toggle('hidden', !state.running);
        // The MCP tab only exists while the server runs the endpoint
        if (!SERVER_PAGE && Boolean(state.running) !== mcpRunning) { mcpRunning = Boolean(state.running); renderSettings(); }
        var list = $('mcpTokenList');
        list.textContent = '';
        $('mcpTokenCount').textContent = state.tokens.length ? state.tokens.length + (state.max ? ' of ' + state.max : '') + ' in use' : 'You have no tokens yet.';
        if (state.tokens.length) {
            list.appendChild(tokenTable(state.tokens, false, function (token, revoke) {
                if (!window.confirm('Revoke "' + token.name + '"? ' + (token.app ? 'It is signed out at once and has to be approved again.' : 'Assistants using it stop working at once.'))) return;
                revoke.disabled = true;
                api('/api/me/mcp-tokens/' + token.id, { method: 'DELETE' }).then(function (res) {
                    if (res.status === 401) return sessionEnded();
                    if (res.ok) { toast('Token revoked'); return loadTokens(); }
                    revoke.disabled = false;
                    toast((res.body && res.body.error) || 'Could not revoke it.', true);
                    return null;
                }).catch(function () { revoke.disabled = false; toast('Could not reach the server.', true); });
            }));
        }
        // The connect box shows once there is a token to connect with; right after one is made it carries the token itself
        $('mcpConnect').classList.toggle('hidden', !state.tokens.length && !mcpFresh);
        if (mcpFresh) $('mcpConnect').open = true;
        $('mcpFresh').classList.toggle('hidden', !mcpFresh);
        if (mcpFresh) $('mcpFreshToken').value = mcpFresh;
        $('mcpFreshNote').textContent = mcpFresh ? 'These include your new token.' : 'Replace <your token> with one you made.';
        paintSnippet();
    }

    function loadTokens() {
        return api('/api/me/mcp-tokens').then(function (res) {
            if (res.status === 401) return sessionEnded();
            if (res.ok) paintTokens(res.body);
            return null;
        }).catch(function () { /* the section stays as it was */ });
    }

    // New stashes start switched on for AI assistants
    function loadMcpDefault() {
        api('/api/me/mcp-default').then(function (res) {
            if (res.ok) $('mcpDefaultToggle').checked = Boolean(res.body.enabled);
        }).catch(function () { /* the box stays as it was */ });
    }
    $('mcpDefaultToggle').addEventListener('change', function () {
        var box = $('mcpDefaultToggle');
        var wanted = box.checked;
        api('/api/me/mcp-default', { method: 'PUT', body: { enabled: wanted } }).then(function (res) {
            if (res.ok) toast(wanted ? 'New stashes you make can be used by AI assistants' : 'New stashes you make are off for AI assistants');
            else { box.checked = !wanted; toast((res.body && res.body.error) || 'Could not change that.', true); }
        }, function () { box.checked = !wanted; toast('Could not reach the server.', true); });
    });

    $('mcpClient').addEventListener('change', paintSnippet);
    $('mcpFreshCopy').addEventListener('click', function () {
        var button = $('mcpFreshCopy');
        var input = $('mcpFreshToken');
        var done = function (ok) { button.textContent = ok ? 'Copied' : 'Press Ctrl+C'; setTimeout(function () { button.textContent = 'Copy token'; }, 1500); };
        input.focus(); input.select();
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(function () { done(true); }, function () { done(false); });
        else done(false);
    });
    $('mcpCopy').addEventListener('click', function () {
        var button = $('mcpCopy');
        var text = $('mcpSnippet').textContent;
        var done = function (ok) { button.textContent = ok ? 'Copied' : 'Select and copy by hand'; setTimeout(function () { button.textContent = 'Copy command'; }, 1500); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
        else done(false);
    });
    $('mcpTokenForm').addEventListener('submit', function (event) {
        event.preventDefault();
        $('mcpTokenError').textContent = '';
        var name = $('mcpTokenName').value.trim();
        if (!name) { $('mcpTokenError').textContent = 'Name the token after where it is used.'; return; }
        $('mcpTokenMake').disabled = true;
        api('/api/me/mcp-tokens', { method: 'POST', body: { name: name } }).then(function (res) {
            $('mcpTokenMake').disabled = false;
            if (res.status === 401) return sessionEnded();
            if (!res.ok) { $('mcpTokenError').textContent = (res.body && res.body.error) || 'Could not make the token.'; return null; }
            mcpFresh = res.body.token;
            $('mcpTokenName').value = '';
            return loadTokens();
        }).catch(function () { $('mcpTokenMake').disabled = false; $('mcpTokenError').textContent = 'Could not reach the server.'; });
    });

    // ---- start ----

    api('/api/me').then(function (res) {
        if (!res.ok) return toast('Could not reach the server.', true);
        if (!res.body.enabled) return show('disabled');
        if (!res.body.user) return show('login');
        me = res.body.user;
        fillProfile();
        // The environment's admin account cannot change its details here
        var managed = Boolean(me.managed);
        $('managedNote').classList.toggle('hidden', !managed);
        $('profileSection').classList.toggle('hidden', managed);
        $('passwordSection').classList.toggle('hidden', managed);
        if (SERVER_PAGE) {
            // How the server behaves: admins only
            document.title = 'Server Settings · Stashly';
            $('pageTitle').textContent = 'Server Settings';
            if (me.role !== 'admin') return show('notAdmin');
            show('settings');
            return loadSettings();
        }
        show('settings');
        renderSettings();
        loadTokens();
        loadMcpDefault();
        return null;
    }).catch(function () { toast('Could not reach the server.', true); });
})();
