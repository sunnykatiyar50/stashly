// The home page's actions, for everyone: open a stash (by name or by a link you were given), add a stash (the create form,
// in a popup), and for people who are not signed in the list of stashes opened on this device. The list of a signed-in
// user's stashes is account.js's job.
(function () {
    'use strict';

    var MIN = 4;
    var GENERATED = 12;
    var RECENT_KEY = 'sl_recent_stashes';
    var minOpen = 0; // from the server: the shortest name allowed without a password
    var minPassword = 10; // from the server: the shortest password accepted
    var canCreate = true; // from the server: whether this visitor may create stashes
    var guestRules = { maxTtlLabel: '7 days', safeFilesOnly: true }; // from the server: what a guest stash is held to
    var loginToCreate = false; // creating needs a sign-in, and this visitor is not signed in: Add stash offers the sign-in
    var suggestion = ''; // a random name, shown as the placeholder and used when Create is pressed with the box empty
    var $ = function (id) { return document.getElementById(id); };
    var U = window.StashlyUtil;
    var api = U.api;
    var make = U.make;

    var openInput = $('openInput');
    var openButton = $('openButton');
    var openStatus = $('openStatus');
    var addButton = $('addStashButton');
    var dialog = $('createDialog');
    var slugInput = $('slugInput');
    var passwordInput = $('passwordInput');
    var ttlSelect = $('ttlSelect');
    var createButton = $('createButton');
    var createStatus = $('createStatus');
    var vaultInput = $('vaultInput');
    var slugHint = $('slugHint');
    var accessSelect = $('accessSelect');
    var DEFAULT_HINT = slugHint.textContent;
    var PRIVATE_HINT = 'Only you can open it, signed in. Letters, numbers, - and _.';
    var errors = { open: $('openError'), slug: $('slugError'), password: $('passwordError'), ttl: $('ttlError'), vaultRepeat: $('vaultRepeatError') };

    function say(status, message, isError) {
        status.textContent = message;
        status.classList.toggle('error', Boolean(isError));
    }

    function validateName(value) {
        var slug = value.trim().toLowerCase();
        if (!slug) return 'A stash name is required.';
        if (slug.length < MIN) return 'That name is too short.';
        if (!/^[a-z0-9_-]+$/.test(slug)) return 'Use only letters, numbers, dashes and underscores.';
        return '';
    }

    // ---- who can open it ----

    function signedIn() { return Boolean(window.StashlyAccount && window.StashlyAccount.signedIn()); }

    // 'guest' (no account: the password is optional), or for someone signed in 'private' (the default), 'password' or 'public'.
    // A Vault cannot be private: the passphrase is its lock.
    function accessMode() {
        if (vaultInput.checked) return 'vault';
        return signedIn() ? accessSelect.value : 'guest';
    }

    // The password box shows when it does something: always for a guest, for a Vault, and for "Anyone with the password"
    function paintAccess() {
        var mode = accessMode();
        $('accessField').classList.toggle('hidden', !signedIn() || mode === 'vault');
        var field = passwordInput.closest('.field');
        field.classList.toggle('hidden', mode === 'private' || mode === 'public');
        var optional = field.querySelector('.optional');
        if (optional) optional.classList.toggle('hidden', mode !== 'guest');
    }

    // The notice above Create: how long the stash lasts and who can open it, for the choices made in the form
    function paintNotice() {
        var box = $('createNotice');
        var mode = accessMode();
        var option = ttlSelect.options[ttlSelect.selectedIndex];
        var never = ttlSelect.value === 'never';
        var lasts = !option ? '' : never ? 'It never expires.' : 'It is deleted after ' + option.textContent.toLowerCase() + ', with everything in it.';
        var hasPassword = Boolean(passwordInput.value);
        var lines = [];
        if (mode === 'guest') {
            lines.push(['strong', 'Guest stash. ']);
            lines.push(['span', lasts + ' Guest stashes last at most ' + guestRules.maxTtlLabel + '.']);
            lines.push(['br']);
            lines.push(['span', 'Anyone with its name' + (hasPassword ? ' and password' : '') + ' can open it, change it and delete it.' + (guestRules.safeFilesOnly ? ' Files: common safe types only (images, audio, video, PDF, Office, text and zip).' : '')]);
            lines.push(['br']);
            lines.push(['span', 'Sign in to keep stashes longer, make them private, and own them.']);
        } else if (mode === 'private') {
            lines.push(['strong', 'Private. ']);
            lines.push(['span', 'Only you can open it, signed in. ' + lasts]);
        } else if (mode === 'password') {
            lines.push(['strong', 'Password. ']);
            lines.push(['span', 'Anyone with the name and the password can open and change it. ' + lasts]);
        } else if (mode === 'public') {
            lines.push(['strong', 'Anyone with the link. ']);
            lines.push(['span', 'Whoever has the name or link can open and change it. ' + lasts]);
        } else {
            lines.push(['strong', 'Vault. ']);
            lines.push(['span', 'Anyone with the name and the passphrase can open it. ' + lasts]);
        }
        box.textContent = '';
        lines.forEach(function (line) { box.appendChild(line[0] === 'br' ? document.createElement('br') : make(line[0], null, line[1])); });
        box.classList.toggle('guest', mode === 'guest');
    }

    // ---- the server's rules: who may create, and the choices in the form ----

    // Without a password the name is the only lock. The server refuses a name shorter than minOpen; shorter than a
    // generated name is still easy to guess, so nudge towards a password.
    function updateHint() {
        var length = slugInput.value.trim().length;
        var mode = accessMode();
        var noPassword = mode === 'public' || !passwordInput.value;
        if (mode === 'private') {
            slugHint.textContent = PRIVATE_HINT;
            slugHint.classList.remove('warn');
        } else if (mode === 'password') {
            slugHint.textContent = 'Anyone with the name and the password can open it. Letters, numbers, - and _.';
            slugHint.classList.remove('warn');
        } else if (length && noPassword && minOpen && length < minOpen) {
            slugHint.textContent = 'To create it without a password, the name must be at least ' + minOpen + ' characters. Add a password, or use a longer name.';
            slugHint.classList.add('warn');
        } else if (length && noPassword && length < GENERATED) {
            slugHint.textContent = 'Short names are easy to guess. Add a password if this should stay private.';
            slugHint.classList.add('warn');
        } else {
            slugHint.textContent = DEFAULT_HINT;
            slugHint.classList.remove('warn');
        }
    }

    // When creating is limited (to the admin, or to signed-in users) the Add stash button is switched off and a notice says
    // why. Opening a stash still works. A sign-in on this page can lift the limit, so this runs again after it.
    function applyConfig(body) {
        canCreate = Boolean(body.canCreate);
        minOpen = Number(body.minOpenNameLength) || 0;
        minPassword = Number(body.minPasswordLength) || minPassword;
        $('adminNotice').classList.toggle('hidden', canCreate || body.createRule !== 'admin');
        $('loginNotice').classList.toggle('hidden', canCreate || body.createRule !== 'login');
        if (body.guest) guestRules = body.guest;
        loginToCreate = !canCreate && body.createRule === 'login';
        addButton.disabled = !canCreate && !loginToCreate;
        addButton.title = canCreate ? '' : loginToCreate ? 'Sign in to create a stash' : 'You cannot create stashes on this server';
        // The expiry choices, and the one to start on (it can differ for someone who is signed in)
        var keep = ttlSelect.value;
        ttlSelect.textContent = '';
        body.ttlOptions.forEach(function (option) {
            var el = document.createElement('option');
            el.value = option.key;
            el.textContent = option.label;
            ttlSelect.appendChild(el);
        });
        ttlSelect.value = keep && Array.prototype.some.call(ttlSelect.options, function (o) { return o.value === keep; }) ? keep : body.defaultTtl;
        updateHint();
        paintNotice();
    }

    // The first call reuses the answer the page asked for as it started (shell.js)
    var configReused = false;
    function loadConfig() {
        var request = !configReused && window.StashlyConfig ? window.StashlyConfig() : api('/api/config');
        configReused = true;
        return request.then(function (res) { if (res.ok && res.body) applyConfig(res.body); }).catch(function () { /* keeps what it had */ });
    }

    // ---- opening ----

    // A pasted address or link (it holds /s/NAME) opens as it is, so a #view= or #drop= token survives
    function addressOf(text) {
        var found = /\/s\/[^\s?#]+(?:#\S*)?/.exec(text);
        return found ? found[0] : null;
    }

    function openStash() {
        errors.open.textContent = '';
        say(openStatus, '', false);
        var raw = openInput.value.trim();
        if (!raw) {
            errors.open.textContent = 'Type the name of a stash, or paste a link to one.';
            openInput.focus();
            return;
        }
        var target = addressOf(raw);
        if (target) { window.location.href = target; return; }
        var name = raw.toLowerCase();
        var problem = validateName(name);
        if (problem) {
            errors.open.textContent = problem;
            openInput.focus();
            return;
        }
        openButton.disabled = true;
        openStatus.textContent = 'Looking for it...';
        api('/api/stashes/' + encodeURIComponent(name) + '/exists').then(function (res) {
            openButton.disabled = false;
            openStatus.textContent = '';
            if (res.ok) {
                window.location.href = '/s/' + encodeURIComponent(name);
            } else if (res.status === 404) {
                // Not a stash yet: offer to make it
                if (canCreate) openCreate(name, 'There is no stash called "' + name + '". Create it now?');
                else errors.open.textContent = 'There is no stash called "' + name + '".';
            } else {
                say(openStatus, (res.body && res.body.error) || 'Something went wrong. Try again.', true);
            }
        }).catch(function () {
            openButton.disabled = false;
            say(openStatus, 'Could not reach the server.', true);
        });
    }

    // ---- adding ----

    function suggest() {
        return api('/api/stashes/suggest').then(function (res) {
            if (res.ok) {
                suggestion = res.body.slug;
                slugInput.placeholder = suggestion;
            }
        });
    }

    function clearCreate() {
        ['slug', 'password', 'ttl', 'vaultRepeat'].forEach(function (key) { errors[key].textContent = ''; });
        say(createStatus, '', false);
    }

    function openCreate(name, message) {
        if (!canCreate) return;
        clearCreate();
        slugInput.value = name || '';
        passwordInput.value = '';
        vaultInput.checked = false;
        accessSelect.value = 'private';
        $('vaultRepeatInput').value = '';
        $('createFields').classList.remove('hidden');
        $('vaultCodeBox').classList.add('hidden');
        $('createCancel').classList.remove('hidden');
        createButton.textContent = 'Create';
        createButton.onclick = null;
        paintVaultOption();
        paintAccess();
        updateHint();
        paintNotice();
        if (message) say(createStatus, message, false);
        // A fresh answer: someone who just signed in may start on another expiry, and the limits may have changed
        loadConfig();
        suggest();
        createButton.disabled = false;
        U.openDialog(dialog);
        slugInput.focus();
    }

    // ---- Vault stashes: end-to-end encrypted, made in the browser (vault.js) ----

    function paintVaultOption() {
        var on = vaultInput.checked;
        $('vaultHint').classList.toggle('hidden', !on);
        $('vaultRepeatField').classList.toggle('hidden', !on);
        var field = passwordInput.closest('.field');
        field.querySelector('label').firstChild.textContent = on ? 'Passphrase ' : 'Password ';
        passwordInput.maxLength = on ? 1000 : 200;
    }

    function createVaultStash(name) {
        var V = window.StashlyVault;
        if (!V || !window.crypto || !window.crypto.subtle) {
            say(createStatus, 'A Vault needs a secure connection (https). This page is not on one.', true);
            return;
        }
        if (passwordInput.value.length < V.MIN_PASSPHRASE) {
            errors.password.textContent = 'Use a passphrase of at least ' + V.MIN_PASSPHRASE + ' characters. Several words is easiest to remember.';
            passwordInput.focus();
            return;
        }
        if (passwordInput.value !== $('vaultRepeatInput').value) {
            errors.vaultRepeat.textContent = 'The two passphrases are not the same.';
            $('vaultRepeatInput').focus();
            return;
        }
        createButton.disabled = true;
        createStatus.textContent = 'Making the keys...';
        V.createVault(passwordInput.value).then(function (made) {
            return api('/api/stashes', {
                method: 'POST',
                body: { slug: name, password: made.authKey, ttl: ttlSelect.value, vault: made.vault },
            }).then(function (res) {
                if (!res.ok) throw res;
                showRecoveryCode(made.recoveryCode, res.body.url);
            });
        }).catch(function (res) {
            createButton.disabled = !canCreate;
            createStatus.textContent = '';
            var message = (res && res.body && res.body.error) || (res && res.message) || 'Could not create the Vault. Try again.';
            var field = res && res.body && res.body.field;
            if (field && errors[field]) { errors[field].textContent = message; } else { say(createStatus, message, true); }
        });
    }

    // The recovery code is shown once, and the page does not go on until it has been saved
    function showRecoveryCode(code, url) {
        $('createFields').classList.add('hidden');
        $('vaultCode').textContent = code;
        $('vaultCodeBox').classList.remove('hidden');
        say(createStatus, 'The Vault is created.', false);
        createButton.textContent = 'Open the Vault';
        createButton.disabled = true;
        $('vaultCodeSaved').checked = false;
        $('createCancel').classList.add('hidden');
        createButton.onclick = function (event) {
            event.preventDefault();
            window.location.href = url;
        };
        $('vaultCodeSaved').onchange = function () { createButton.disabled = !this.checked; };
        $('vaultCodeCopy').onclick = function () {
            if (navigator.clipboard) navigator.clipboard.writeText(code).then(function () { say(createStatus, 'Copied. Now keep it somewhere safe.', false); }, function () { /* select it by hand */ });
        };
    }

    function createStash() {
        clearCreate();
        // Empty box: use the random name shown in it
        var name = (slugInput.value.trim() || suggestion).trim();
        var problem = validateName(name);
        if (problem) {
            errors.slug.textContent = problem;
            slugInput.focus();
            return;
        }
        if (vaultInput.checked) { createVaultStash(name); return; }
        var mode = accessMode();
        // Private: the owner's sign-in is the lock, so no password and no minimum name length
        var password = mode === 'guest' || mode === 'password' ? passwordInput.value : '';
        if (mode === 'password' && !password) {
            errors.password.textContent = 'Type a password, or choose who can open it above.';
            passwordInput.focus();
            return;
        }
        if (mode !== 'private' && !password && minOpen && name.length < minOpen) {
            errors.slug.textContent = 'Without a password the name must be at least ' + minOpen + ' characters. Add a password, or use a longer name.';
            slugInput.focus();
            return;
        }
        if (password && password.length < minPassword) {
            errors.password.textContent = 'The password must be at least ' + minPassword + ' characters.';
            passwordInput.focus();
            return;
        }
        createButton.disabled = true;
        createStatus.textContent = 'Creating...';
        api('/api/stashes', {
            method: 'POST',
            body: { slug: name, password: password || undefined, ttl: ttlSelect.value, private: mode === 'private' || undefined },
        }).then(function (res) {
            if (res.ok) {
                window.location.href = res.body.url;
                return;
            }
            createButton.disabled = !canCreate;
            createStatus.textContent = '';
            var message = (res.body && res.body.error) || 'Something went wrong. Try again.';
            var field = res.body && res.body.field;
            if (field && errors[field]) {
                errors[field].textContent = message;
                if (field !== 'slug') passwordInput.focus();
            } else {
                say(createStatus, message, true);
            }
        }).catch(function () {
            createButton.disabled = !canCreate;
            say(createStatus, 'Could not reach the server.', true);
        });
    }

    // ---- the stashes opened on this device (for anyone who is not signed in) ----

    function recent() {
        try {
            var list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
            return Array.isArray(list) ? list.filter(function (name) { return typeof name === 'string' && /^[a-z0-9_-]{4,64}$/.test(name); }) : [];
        } catch (e) { return []; }
    }

    function paintRecent() {
        var list = $('recentList');
        var names = recent();
        list.textContent = '';
        names.forEach(function (name) {
            var li = make('li', 'stash-row card');
            var id = make('div', 'stash-id');
            var link = make('a', 'mono follow-name row-link', name);
            link.href = '/s/' + encodeURIComponent(name);
            link.title = name;
            id.appendChild(link);
            li.appendChild(id);
            list.appendChild(li);
        });
        $('recentCount').textContent = names.length ? String(names.length) : '';
        $('recentEmpty').classList.toggle('hidden', names.length > 0);
    }

    // ---- wiring ----

    $('openForm').addEventListener('submit', function (event) { event.preventDefault(); openStash(); });
    openInput.addEventListener('input', function () { errors.open.textContent = ''; });
    addButton.addEventListener('click', function () {
        if (!canCreate && loginToCreate && window.StashlyAccount) { window.StashlyAccount.openLogin(); return; }
        openCreate('', '');
    });
    $('createForm').addEventListener('submit', function (event) { event.preventDefault(); createStash(); });
    $('createCancel').addEventListener('click', function () { dialog.close(); });
    U.closeOnBackdrop(dialog);
    $('regenerateButton').addEventListener('click', function () {
        suggest().then(function () { slugInput.value = suggestion; updateHint(); });
        slugInput.focus();
    });
    slugInput.addEventListener('input', function () { errors.slug.textContent = ''; updateHint(); });
    passwordInput.addEventListener('input', function () { errors.password.textContent = ''; updateHint(); paintNotice(); });
    vaultInput.addEventListener('change', function () { paintVaultOption(); paintAccess(); updateHint(); paintNotice(); });
    accessSelect.addEventListener('change', function () { errors.password.textContent = ''; paintAccess(); updateHint(); paintNotice(); });
    ttlSelect.addEventListener('change', paintNotice);

    window.StashlyHome = { paintRecent: paintRecent, refresh: loadConfig };

    U.showFlash();
    // shell.js has already asked for the config; reuse that answer once (loadConfig marks it used, so a later refresh, such as
    // the one after signing in, asks the server again instead of reusing the signed-out answer)
    loadConfig();
})();
