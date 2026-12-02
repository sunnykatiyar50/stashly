// The page an AI app sends you to (OAuth): it checks what the app asked for, signs you in when you are not, and asks whether to let
// the app use your account. Nothing is put on the page as markup: every word from the app is set as text.
(function () {
    'use strict';

    var QUERY_KEYS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];
    var query = new URLSearchParams(location.search);
    var request = {};
    QUERY_KEYS.forEach(function (key) { if (query.has(key)) request[key] = query.get(key); });

    function $(id) { return document.getElementById(id); }

    function show(id) {
        ['stateLoading', 'stateError', 'stateLogin', 'stateConsent'].forEach(function (name) {
            $(name).classList.toggle('hidden', name !== id);
        });
    }

    function fail(message) {
        $('errorText').textContent = message;
        show('stateError');
    }

    // { ok, status, body }, whatever the server answered
    function call(url, options) {
        return fetch(url, options).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
        });
    }

    function post(url, data) {
        return call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    }

    function setApp(name) {
        Array.prototype.forEach.call(document.querySelectorAll('.oauth-app'), function (node) { node.textContent = name; });
    }

    function consent(user) {
        $('consentUser').textContent = user.displayName || user.username;
        $('consentError').textContent = '';
        show('stateConsent');
    }

    function buttons(disabled) {
        $('allowButton').disabled = disabled;
        $('denyButton').disabled = disabled;
    }

    function decide(approve) {
        buttons(true);
        var data = { approve: approve };
        Object.keys(request).forEach(function (key) { data[key] = request[key]; });
        post('/oauth/decision', data).then(function (answer) {
            if (answer.ok && answer.body.redirect) {
                location.href = answer.body.redirect;
                return;
            }
            buttons(false);
            if (answer.status === 401) return start();
            $('consentError').textContent = answer.body.error_description || answer.body.error || 'Something went wrong. Try again.';
        }).catch(function () {
            buttons(false);
            $('consentError').textContent = 'Could not reach the server.';
        });
    }

    // Signed in already: ask. Not signed in: the sign-in form first.
    function start() {
        call('/api/me').then(function (me) {
            if (!me.ok || !me.body.enabled) return fail('Accounts are not enabled on this server, so there is nobody to sign in as.');
            if (me.body.user) return consent(me.body.user);
            show('stateLogin');
            $('loginUsername').focus();
        }).catch(function () { fail('Could not reach the server.'); });
    }

    $('loginForm').addEventListener('submit', function (event) {
        event.preventDefault();
        $('loginError').textContent = '';
        $('loginButton').disabled = true;
        post('/api/auth/login', { username: $('loginUsername').value, password: $('loginPassword').value }).then(function (answer) {
            $('loginButton').disabled = false;
            if (!answer.ok) {
                $('loginError').textContent = answer.body.error || 'Could not sign in.';
                return;
            }
            $('loginPassword').value = '';
            consent(answer.body.user);
        }).catch(function () {
            $('loginButton').disabled = false;
            $('loginError').textContent = 'Could not reach the server.';
        });
    });
    $('allowButton').addEventListener('click', function () { decide(true); });
    $('denyButton').addEventListener('click', function () { decide(false); });

    var params = new URLSearchParams();
    ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method'].forEach(function (key) {
        if (request[key] !== undefined) params.set(key, request[key]);
    });
    call('/oauth/request?' + params.toString()).then(function (answer) {
        if (!answer.ok) return fail(answer.body.error_description || 'This request is not valid. Start again from the app.');
        setApp(answer.body.client.name);
        $('consentHost').textContent = answer.body.returnsTo;
        start();
    }).catch(function () { fail('Could not reach the server.'); });
})();
