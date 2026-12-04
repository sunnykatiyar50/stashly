// Restore stashes (home page): choose a zip made by Export, see what is in it, say per stash what to do (create it, add into the
// one that exists, make a copy under another name, or skip), then restore. The zip is sent to POST /api/me/restore; the choices go
// to POST /api/me/restore/:id (restoreController.js).
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var button = $('restoreButton');
    var dialog = $('restoreDialog');
    if (!button || !dialog || typeof fetch !== 'function') return;

    var pick = $('restoreFile');
    var list = $('restoreList');
    var status = $('restoreStatus');
    var notice = $('restoreNotice');
    var submit = $('restoreGo');
    var form = $('restoreForm');
    var cancel = $('restoreCancel');
    var upload = null; // the answer of the first step
    var rows = [];
    var reloadOnClose = false;

    function say(message, isError) {
        status.textContent = message;
        status.classList.toggle('error', Boolean(isError));
    }

    function reply(res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
    }

    function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

    // Lets the server drop the waiting upload at once (it would go by itself after a while)
    function release() {
        if (upload) fetch('/api/me/restore/' + encodeURIComponent(upload.id), { method: 'DELETE' }).catch(function () {});
        upload = null;
    }

    function reset() {
        upload = null;
        rows = [];
        reloadOnClose = false;
        list.textContent = '';
        notice.textContent = '';
        pick.value = '';
        pick.disabled = false;
        pick.parentNode.classList.remove('hidden');
        submit.classList.add('hidden');
        submit.disabled = true;
        cancel.textContent = 'Cancel';
        say('', false);
    }

    function open() {
        reset();
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function close() {
        release();
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        if (reloadOnClose) location.reload();
    }

    function option(value, text) {
        var el = document.createElement('option');
        el.value = value;
        el.textContent = text;
        return el;
    }

    function describe(stash) {
        var parts = [plural(stash.notes, 'note'), plural(stash.files, 'file')];
        if (stash.skippedBurn) parts.push(plural(stash.skippedBurn, 'burn note') + ' not in the backup');
        return parts.join(', ');
    }

    function count() {
        var n = rows.filter(function (r) { return r.box.checked; }).length;
        submit.disabled = n === 0;
        submit.textContent = n === 0 ? 'Restore' : 'Restore ' + n + (n === 1 ? ' stash' : ' stashes');
    }

    // One row: a tick, the name and what it holds, and (when the name is not free) what to do about it
    function row(stash) {
        var wrap = document.createElement('div');
        wrap.className = 'restore-row';
        var head = document.createElement('label');
        head.className = 'export-row';
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = true;
        var name = document.createElement('span');
        name.className = 'export-name';
        name.textContent = stash.slug;
        name.title = stash.slug;
        var what = document.createElement('span');
        what.className = 'muted export-who';
        what.textContent = describe(stash);
        head.appendChild(box);
        head.appendChild(name);
        head.appendChild(what);
        wrap.appendChild(head);

        var entry = { stash: stash, box: box, action: null, copyName: null };
        if (stash.taken) {
            var more = document.createElement('div');
            more.className = 'restore-more';
            var why = document.createElement('span');
            why.className = 'muted';
            why.textContent = stash.invalid ? 'This name cannot be used here.' : stash.exists ? 'A stash with this name exists.' : 'This name is taken.';
            var action = document.createElement('select');
            action.setAttribute('aria-label', 'What to do with ' + stash.slug);
            if (stash.canAdd) action.appendChild(option('add', 'Add what is missing to it'));
            action.appendChild(option('copy', 'Restore as a copy named'));
            var copyName = document.createElement('input');
            copyName.type = 'text';
            copyName.value = stash.suggestion;
            copyName.maxLength = 64;
            copyName.autocomplete = 'off';
            copyName.spellcheck = false;
            copyName.setAttribute('aria-label', 'Name for the copy');
            var sync = function () { copyName.classList.toggle('hidden', action.value !== 'copy'); };
            action.addEventListener('change', sync);
            sync();
            more.appendChild(why);
            more.appendChild(action);
            more.appendChild(copyName);
            wrap.appendChild(more);
            box.addEventListener('change', function () { more.classList.toggle('hidden', !box.checked); });
            entry.action = action;
            entry.copyName = copyName;
        }
        box.addEventListener('change', count);
        entry.element = wrap;
        return entry;
    }

    function choices() {
        return rows.map(function (r) {
            if (!r.box.checked) return { key: r.stash.key, action: 'skip' };
            if (!r.stash.taken) return { key: r.stash.key, action: 'create' };
            if (r.action.value === 'add') return { key: r.stash.key, action: 'add' };
            return { key: r.stash.key, action: 'copy', name: r.copyName.value.trim() };
        });
    }

    function show(answer) {
        upload = answer;
        pick.parentNode.classList.add('hidden');
        answer.stashes.forEach(function (stash) {
            var entry = row(stash);
            rows.push(entry);
            list.appendChild(entry.element);
        });
        var lines = [];
        if (answer.canCreate === false) lines.push('You cannot create new stashes here, so only adding into your own is possible.');
        lines.push('Restored stashes are private to you' + (answer.expiry ? ' and expire after ' + answer.expiry + ' like any new stash' : '') + '.');
        notice.textContent = lines.join(' ');
        submit.classList.remove('hidden');
        count();
        say('This stays ready for ' + answer.keepMinutes + ' minutes.', false);
    }

    pick.addEventListener('change', function () {
        var file = pick.files && pick.files[0];
        if (!file) return;
        pick.disabled = true;
        say('Reading ' + file.name + '...', false);
        fetch('/api/me/restore', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file }).then(reply).then(function (answer) {
            if (!answer.ok) {
                pick.disabled = false;
                pick.value = '';
                return say(answer.body.error || 'Could not read that file.', true);
            }
            say('', false);
            show(answer.body);
        }).catch(function () {
            pick.disabled = false;
            say('Could not reach the server.', true);
        });
    });

    function result(r) {
        var line = document.createElement('div');
        line.className = 'restore-result';
        var strong = document.createElement('strong');
        strong.textContent = r.error ? r.from : r.slug;
        line.appendChild(strong);
        if (r.error) {
            line.appendChild(document.createTextNode(' - failed: ' + r.error));
            line.classList.add('error');
            return line;
        }
        var text = ' - ' + (r.created ? 'created, ' : '') + plural(r.notes, 'note') + ' and ' + plural(r.files, 'file') + ' restored';
        var s = r.skipped || {};
        var left = [];
        if (s.already) left.push(s.already + ' already there');
        if (s.tooLong) left.push(s.tooLong + ' too long');
        if (s.full) left.push(s.full + ' over the stash limit');
        if (s.tooBig) left.push(s.tooBig + ' too big');
        if (s.refused) left.push(s.refused + ' not allowed here');
        if (s.empty) left.push(s.empty + ' empty');
        if (s.missing) left.push(s.missing + ' missing from the zip');
        if (left.length) text += ' (left out: ' + left.join(', ') + ')';
        line.appendChild(document.createTextNode(text));
        return line;
    }

    form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!upload || submit.disabled) return;
        submit.disabled = true;
        say('Restoring...', false);
        fetch('/api/me/restore/' + encodeURIComponent(upload.id), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stashes: choices() }),
        }).then(reply).then(function (answer) {
            if (!answer.ok) {
                submit.disabled = false;
                if (answer.status === 404) upload = null;
                return say(answer.body.error || 'Could not restore.', true);
            }
            upload = null; // the server has let it go
            list.textContent = '';
            notice.textContent = '';
            submit.classList.add('hidden');
            var results = answer.body.results || [];
            say(results.length ? 'Done.' : 'Nothing was restored.', false);
            results.forEach(function (r) { list.appendChild(result(r)); });
            cancel.textContent = 'Close';
            reloadOnClose = results.some(function (r) { return !r.error; });
        }).catch(function () {
            submit.disabled = false;
            say('Could not reach the server.', true);
        });
    });

    button.addEventListener('click', open);
    cancel.addEventListener('click', close);
    // Escape closes the dialog without going through close()
    dialog.addEventListener('cancel', release);
})();
