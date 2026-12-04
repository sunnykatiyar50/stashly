// Export my stashes (home page): pick which of your stashes to include, and download them as one zip, a folder per stash. The list
// is the one the page shows (/api/me/stashes); the zip is made by GET /api/me/export.
(function () {
    'use strict';

    var MAX_PICKED = 150; // the picked names go in the address, so a very long pick would not fit; "everything" sends none
    var $ = function (id) { return document.getElementById(id); };
    var button = $('exportButton');
    var dialog = $('exportDialog');
    if (!button || !dialog || typeof fetch !== 'function') return;

    var list = $('exportList');
    var status = $('exportStatus');
    var download = $('exportDownload');
    var boxes = [];

    function say(message, isError) {
        status.textContent = message;
        status.classList.toggle('error', Boolean(isError));
    }

    function picked() {
        return boxes.filter(function (box) { return box.checked; });
    }

    function refresh() {
        var count = picked().length;
        download.disabled = count === 0;
        download.textContent = count === 0 ? 'Download' : 'Download ' + count + (count === 1 ? ' stash' : ' stashes');
        say(count > MAX_PICKED && count < boxes.length ? 'Pick at most ' + MAX_PICKED + ' stashes, or all of them.' : '', true);
        if (count > MAX_PICKED && count < boxes.length) download.disabled = true;
    }

    function setAll(on) {
        boxes.forEach(function (box) { box.checked = on; });
        refresh();
    }

    function row(stash) {
        var label = document.createElement('label');
        label.className = 'export-row';
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = true;
        box.value = stash.slug;
        box.addEventListener('change', refresh);
        var name = document.createElement('span');
        name.className = 'export-name';
        name.textContent = stash.label || stash.slug;
        name.title = stash.slug;
        var who = document.createElement('span');
        who.className = 'muted export-who';
        who.textContent = stash.owned ? 'yours' : stash.role === 'view' ? 'shared with you, read only' : 'shared with you';
        label.appendChild(box);
        label.appendChild(name);
        label.appendChild(who);
        boxes.push(box);
        return label;
    }

    function open() {
        list.textContent = '';
        boxes = [];
        say('Loading your stashes...');
        download.disabled = true;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        fetch('/api/me/stashes').then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, body: body }; });
        }).then(function (answer) {
            if (!answer.ok) return say('Could not load your stashes. Sign in again and retry.', true);
            // A stash that needs its password again cannot be exported until it is followed again
            var usable = (answer.body.stashes || []).filter(function (stash) { return !stash.needsPassword; });
            if (!usable.length) return say('You have no stash to export yet.', false);
            usable.forEach(function (stash) { list.appendChild(row(stash)); });
            refresh();
        }).catch(function () { say('Could not reach the server.', true); });
    }

    function close() {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    }

    // Everything picked sends no names, so it also covers a stash made after the list was drawn
    function address() {
        var chosen = picked();
        if (chosen.length === boxes.length) return '/api/me/export';
        return '/api/me/export?' + chosen.map(function (box) { return 'stash=' + encodeURIComponent(box.value); }).join('&');
    }

    button.addEventListener('click', open);
    $('exportSelectAll').addEventListener('click', function () { setAll(true); });
    $('exportClear').addEventListener('click', function () { setAll(false); });
    $('exportCancel').addEventListener('click', close);
    $('exportForm').addEventListener('submit', function (event) {
        event.preventDefault();
        if (download.disabled) return;
        // A plain link, so the browser downloads the zip as it is written (nothing is held in the page)
        var link = document.createElement('a');
        link.href = address();
        link.download = '';
        document.body.appendChild(link);
        link.click();
        link.remove();
        close();
    });
})();
