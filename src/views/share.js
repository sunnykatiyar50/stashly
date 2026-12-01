// The page the phone's share sheet opens: what was shared fills a note (and lists any files), you tick one or more stashes,
// Send adds it to each. What was shared stays on the page afterwards, so it can go to another stash too.
(function () {
    'use strict';

    var RECENT_KEY = 'sl_recent_stashes';
    var $ = function (id) { return document.getElementById(id); };
    var U = window.StashlyUtil;

    function readRecent() {
        try {
            var list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
            return Array.isArray(list) ? list.filter(function (name) { return typeof name === 'string'; }) : [];
        } catch (e) {
            return [];
        }
    }

    function remember(slug) {
        try {
            var list = readRecent().filter(function (name) { return name !== slug; });
            list.unshift(slug);
            localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
        } catch (e) { /* not remembered */ }
    }

    // What the share sheet handed over reaches this page in one of two ways. Installed, the service worker (sw.js) keeps the
    // title, text, link and files in IndexedDB and sends the page here with ?received=1. Otherwise (the plain form POST, or
    // an older install) the server hands the text over in the fragment (#); very old installs used the query string. Either
    // way the address is cleaned at once, so it is not kept in the browser's history.
    var received = new URLSearchParams(location.search).get('received') === '1';
    var params = new URLSearchParams(location.hash.length > 1 ? location.hash.slice(1) : received ? '' : location.search);
    if (location.hash || location.search) {
        try { history.replaceState(null, '', '/share'); } catch (e) { /* the address keeps it; nothing else changes */ }
    }

    // Android usually puts the link in "text" and sometimes repeats it in "url"; share only one copy of it
    function compose(title, text, url) {
        title = (title || '').trim();
        text = (text || '').trim();
        url = (url || '').trim();
        var body = text;
        if (url && text.indexOf(url) === -1) body = body ? body + '\n' + url : url;
        // A title that only repeats the start of the text adds nothing
        if (title && body.indexOf(title) === 0) title = '';
        return { title: title.slice(0, 150), body: body };
    }

    // ---- shared files, kept by the service worker ----

    // A share older than this is not offered any more (it was never picked up)
    var FRESH_MS = 60 * 60 * 1000;
    var files = []; // the shared File objects. They stay after sending, so they can go to another stash too.

    // Reads the pending share and removes it, so it is offered once. Resolves to the record, or null.
    function takePending() {
        return new Promise(function (resolve) {
            if (!window.indexedDB) return resolve(null);
            var open = indexedDB.open('stashly-share', 1);
            open.onupgradeneeded = function () { open.result.createObjectStore('pending'); };
            open.onerror = function () { resolve(null); };
            open.onsuccess = function () {
                var db = open.result;
                var record = null;
                var tx;
                try { tx = db.transaction('pending', 'readwrite'); } catch (e) { db.close(); return resolve(null); }
                var store = tx.objectStore('pending');
                var get = store.get('latest');
                get.onsuccess = function () { record = get.result || null; store.delete('latest'); };
                tx.oncomplete = function () { db.close(); resolve(record && Date.now() - record.time < FRESH_MS ? record : null); };
                tx.onerror = tx.onabort = function () { db.close(); resolve(null); };
            };
        });
    }

    function drawFiles() {
        var list = $('shareFiles');
        list.textContent = '';
        $('shareFilesField').classList.toggle('hidden', !files.length);
        files.forEach(function (file, index) {
            var item = U.make('li', 'share-file');
            var name = U.make('span', 'share-file-name', file.name || 'file');
            name.title = file.name || 'file';
            var remove = U.make('button', 'ghost small', 'Remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Remove ' + (file.name || 'file'));
            remove.addEventListener('click', function () { files.splice(index, 1); drawFiles(); });
            item.appendChild(name);
            item.appendChild(U.make('span', 'muted', U.formatSize(file.size)));
            item.appendChild(remove);
            list.appendChild(item);
        });
    }

    // ---- where it goes: one or more stashes ----

    // { slug, label, checked, sent }. Recent stashes on this device first, then your own when signed in.
    var targets = [];

    function findTarget(slug) {
        return targets.filter(function (target) { return target.slug === slug; })[0] || null;
    }

    function addTarget(slug, label, checked) {
        var existing = findTarget(slug);
        if (existing) {
            if (checked) existing.checked = true;
            if (label && !existing.label) existing.label = label;
            return existing;
        }
        var target = { slug: slug, label: label || '', checked: Boolean(checked), sent: false };
        targets.push(target);
        return target;
    }

    function chosen() {
        return targets.filter(function (target) { return target.checked; });
    }

    function drawTargets() {
        var list = $('shareTargets');
        list.textContent = '';
        targets.forEach(function (target) {
            var item = U.make('li', 'share-target');
            var label = document.createElement('label');
            var box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = target.checked;
            box.value = target.slug;
            box.addEventListener('change', function () {
                target.checked = box.checked;
                updateSendLabel();
            });
            label.appendChild(box);
            var shownName = U.make('span', target.label ? 'share-target-name' : 'share-target-name mono', target.label || target.slug);
            // Only the display name is shown; the stash's own name appears on hover
            shownName.title = target.slug;
            label.appendChild(shownName);
            if (target.sent) label.appendChild(U.make('span', 'chip share-sent-chip', 'Sent'));
            item.appendChild(label);
            list.appendChild(item);
        });
        $('shareTargets').classList.toggle('hidden', !targets.length);
        updateSendLabel();
    }

    function updateSendLabel() {
        var count = chosen().length;
        $('shareSend').textContent = count > 1 ? 'Send to ' + count + ' stashes' : 'Send';
    }

    // What is typed in "another stash" becomes a ticked row
    function addTyped() {
        var slug = $('shareStash').value.trim().toLowerCase();
        if (!slug) return null;
        var target = addTarget(slug, '', true);
        $('shareStash').value = '';
        drawTargets();
        return target;
    }

    $('shareAdd').addEventListener('click', function () {
        if (!addTyped()) $('shareStash').focus();
    });
    $('shareStash').addEventListener('keydown', function (event) {
        // Enter adds the stash to the list instead of sending
        if (event.key === 'Enter') { event.preventDefault(); addTyped(); }
    });

    // ---- what was shared ----

    var first = compose(params.get('title'), params.get('text'), params.get('url'));
    $('shareTitle').value = first.title;
    $('shareText').value = first.body;

    var recent = readRecent();
    recent.forEach(function (name, index) {
        // The stash used most recently starts ticked
        addTarget(name, '', index === 0);
        var option = document.createElement('option');
        option.value = name;
        $('recentStashes').appendChild(option);
    });
    drawTargets();
    (first.body ? $('shareSend') : $('shareText')).focus();

    // Signed in: the stashes you can add to are offered too (shown by their display name, like your Clipboard stash)
    U.api('/api/me/stashes').then(function (res) {
        if (!res.ok || !res.body || !Array.isArray(res.body.stashes)) return;
        res.body.stashes.forEach(function (stash) {
            if (stash.needsPassword || stash.role !== 'full') return;
            addTarget(stash.slug, stash.label || '', !targets.length);
        });
        drawTargets();
    }).catch(function () { /* not signed in, or offline: the recent stashes are enough */ });

    if (received) {
        takePending().then(function (record) {
            if (!record) return;
            var shared = compose(record.title, record.text, record.url);
            $('shareTitle').value = shared.title;
            $('shareText').value = shared.body;
            files = Array.isArray(record.files) ? record.files.filter(function (file) { return file && file.size > 0; }) : [];
            drawFiles();
            $('shareSend').focus();
        });
    }

    function fail(message) {
        $('shareError').textContent = message || '';
    }

    // ---- sending ----

    // What has reached each stash so far ({ note, files: [File] }), so trying again sends only what is missing and a note
    // never arrives twice. A stash that got everything is forgotten here: ticking it again sends it all again.
    var delivered = {};

    function describe(note, count) {
        var parts = [];
        if (note) parts.push('the note');
        if (count) parts.push(count === 1 ? '1 file' : count + ' files');
        return parts.join(' and ');
    }

    function lockedMessage() {
        return 'This stash is locked. Open it and enter the password once, then share again.';
    }

    // Sends the note, then the files, to one stash. Resolves to { slug, ok, what, error, locked }.
    function sendTo(target, note) {
        var slug = target.slug;
        var path = '/api/stashes/' + encodeURIComponent(slug);
        var state = delivered[slug] || (delivered[slug] = { note: false, files: [] });
        var title = $('shareTitle').value.trim();
        var wantNote = Boolean(note.trim());

        var noteStep = !wantNote || state.note ? Promise.resolve(null) : U.api(path + '/notes', { method: 'POST', body: { title: title, text: note } }).then(function (res) {
            if (res.ok) { state.note = true; return null; }
            if (res.status === 401) return { error: lockedMessage(), locked: true };
            if (res.status === 404) return { error: 'There is no stash called "' + slug + '" (it may have expired).' };
            return { error: (res.body && res.body.error) || 'Could not send the note.' };
        }, function () {
            return { error: 'Could not reach the server.' };
        });

        return noteStep.then(function (problem) {
            if (problem) return { slug: slug, ok: false, error: problem.error, locked: problem.locked };
            var waiting = files.filter(function (file) { return state.files.indexOf(file) === -1; });
            if (!waiting.length) return finished();
            // A title goes with a single file when there is no note to carry it
            var extra = waiting.length === 1 && !wantNote && title ? { title: title } : undefined;
            return uploadFiles(target, path, waiting, extra, state).then(function (outcome) {
                if (outcome.locked) return { slug: slug, ok: false, error: lockedMessage(), locked: true };
                if (outcome.failed) {
                    return { slug: slug, ok: false, error: (outcome.failed === 1 ? 'One file' : outcome.failed + ' files') + ' could not be sent (see below).' };
                }
                return finished();
            });
        });

        function finished() {
            delete delivered[slug];
            remember(slug);
            return { slug: slug, ok: true, what: describe(wantNote, files.length) };
        }
    }

    // The files, with the same uploader the stash page uses (a big file goes up in pieces and is retried), one at a time
    // with a progress bar each, under a heading that names the stash. Resolves once every row has settled.
    function uploadFiles(target, path, batch, extra, state) {
        return new Promise(function (resolve) {
            var section = U.make('div', 'share-upload-group');
            section.appendChild(U.make('div', 'share-upload-heading', 'To ' + (target.label || target.slug)));
            var rows = U.make('div');
            section.appendChild(rows);
            $('shareUploads').appendChild(section);
            var locked = false;
            var uploader = window.StashlyUpload.create({
                container: rows,
                url: path + '/files',
                uploadsUrl: path + '/uploads',
                maxBytes: 0, // the server knows its limit and says so for a file that is too big
                onDone: function (body, file) {
                    state.files.push(file);
                    // A file that arrived needs no row any more
                    if (!rows.querySelector('.upload-row')) section.remove();
                },
                onLocked: function () { locked = true; },
            });
            // Settled: nothing is waiting or on its way (a failed row stays on the page but is finished)
            var observer = new MutationObserver(check);
            function check() {
                if (rows.querySelector('.upload-row:not(.failed)')) return;
                observer.disconnect();
                var failed = rows.querySelectorAll('.upload-row.failed').length;
                if (!failed && !locked) section.remove();
                resolve({ locked: locked, failed: failed });
            }
            observer.observe(rows, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
            uploader.add(batch, extra);
            check();
        });
    }

    function sendAll(list) {
        var note = $('shareText').value;
        var results = [];
        var send = $('shareSend');
        send.disabled = true;
        $('shareRetry').disabled = true;
        $('shareUploads').textContent = '';
        return list.reduce(function (chain, target, index) {
            return chain.then(function () {
                $('shareStatus').textContent = list.length > 1
                    ? 'Sending to ' + (target.label || target.slug) + ' (' + (index + 1) + ' of ' + list.length + ')...'
                    : 'Sending...';
                return sendTo(target, note).then(function (result) {
                    result.target = target;
                    results.push(result);
                });
            });
        }, Promise.resolve()).then(function () {
            send.disabled = false;
            $('shareRetry').disabled = false;
            $('shareStatus').textContent = '';
            showResults(results);
        });
    }

    // ---- the summary ----

    var lastFailed = [];

    function showResults(results) {
        var ok = results.filter(function (result) { return result.ok; });
        lastFailed = results.filter(function (result) { return !result.ok; }).map(function (result) { return result.target; });
        ok.forEach(function (result) { result.target.sent = true; result.target.checked = false; });

        var title = $('shareResultTitle');
        if (!ok.length) title.textContent = results.length === 1 ? 'Could not send it' : 'Could not send to any of them';
        else if (lastFailed.length) title.textContent = 'Sent to ' + ok.length + ' of ' + results.length + ' stashes';
        else title.textContent = ok.length === 1 ? 'Sent to ' + (ok[0].target.label || ok[0].slug) : 'Sent to ' + ok.length + ' stashes';

        var list = $('shareResults');
        list.textContent = '';
        results.forEach(function (result) {
            var item = U.make('li', 'share-result ' + (result.ok ? 'ok' : 'failed'));
            var text = U.make('div', 'share-result-text');
            text.appendChild(U.make('strong', result.target.label ? null : 'mono', result.target.label || result.slug));
            text.appendChild(U.make('span', 'muted', result.ok ? 'Got ' + result.what + '.' : result.error));
            item.appendChild(U.make('span', 'share-result-mark', result.ok ? '✓' : '!'));
            item.appendChild(text);
            if (result.ok || result.locked) {
                var open = U.make('a', 'button-link small', 'Open');
                open.href = '/s/' + encodeURIComponent(result.slug);
                open.setAttribute('aria-label', 'Open ' + (result.target.label || result.slug));
                item.appendChild(open);
            }
            list.appendChild(item);
        });

        $('shareRetry').classList.toggle('hidden', !lastFailed.length);
        // Try again is the main button while something did not arrive; Send to another stash is then an outlined one
        $('shareMore').classList.toggle('primary', !lastFailed.length);
        $('shareMore').classList.toggle('ghost', Boolean(lastFailed.length));
        $('shareForm').classList.add('hidden');
        $('shareResult').classList.remove('hidden');
        $('shareResult').focus();
    }

    // Back to the form with everything that was shared still there: the stashes it reached are marked Sent and unticked,
    // the ones it did not reach stay ticked
    $('shareMore').addEventListener('click', function () {
        $('shareResult').classList.add('hidden');
        $('shareForm').classList.remove('hidden');
        $('shareUploads').textContent = '';
        fail('');
        drawTargets();
        (chosen().length ? $('shareSend') : $('shareStash')).focus();
    });

    // Only what did not arrive, to only the stashes it did not reach
    $('shareRetry').addEventListener('click', function () {
        if (lastFailed.length) sendAll(lastFailed.slice());
    });

    $('shareForm').addEventListener('submit', function (event) {
        event.preventDefault();
        fail('');
        // A name typed but not added yet counts too
        addTyped();
        var list = chosen();
        if (!$('shareText').value.trim() && !files.length) return fail('There is nothing to send. Write something first.');
        if (!list.length) return fail(targets.length ? 'Tick a stash to send it to, or add another.' : 'Type the name of the stash to send it to.');
        sendAll(list);
    });
})();
