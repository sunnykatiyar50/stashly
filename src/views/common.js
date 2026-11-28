// Small helpers every page uses: asking the server, showing a toast, building elements, sizes and times, and dialogs.
// Loaded before the page's own script, which picks what it needs from window.StashlyUtil.
(function () {
    'use strict';

    function byId(id) { return document.getElementById(id); }

    // A JSON request to this server. Resolves to { ok, status, body } (body is null when the answer is not JSON) and
    // rejects only when the server cannot be reached. options: method, body (sent as JSON), headers (added to the request).
    function api(path, options) {
        options = options || {};
        var headers = {};
        if (options.body) headers['Content-Type'] = 'application/json';
        Object.keys(options.headers || {}).forEach(function (key) { headers[key] = options.headers[key]; });
        return fetch(path, {
            method: options.method || 'GET',
            credentials: 'same-origin',
            headers: headers,
            body: options.body ? JSON.stringify(options.body) : undefined,
        }).then(function (res) {
            return res.json().catch(function () { return null; }).then(function (body) {
                return { ok: res.ok, status: res.status, body: body };
            });
        });
    }

    // A short message in the page's #toast. Errors stay longer. Pages without a #toast show nothing.
    var toastTimer;
    function toast(message, isError, ms) {
        var el = byId('toast');
        if (!el) return;
        el.textContent = message;
        el.classList.toggle('error', Boolean(isError));
        el.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.classList.add('hidden'); }, ms || (isError ? 4000 : 2200));
    }

    function make(tag, className, text) {
        var el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined && text !== null) el.textContent = text;
        return el;
    }

    function formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1048576) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
        if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
        return (bytes / 1073741824).toFixed(2) + ' GB';
    }

    // "just now", "5 min ago", "3 h ago"; past a day, "2 days ago", or the date when options.olderAsDate is set
    function relativeTime(iso, options) {
        var seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
        if (seconds < 45) return 'just now';
        var minutes = Math.round(seconds / 60);
        if (minutes < 60) return minutes + ' min ago';
        var hours = Math.round(minutes / 60);
        if (hours < 24) return hours + ' h ago';
        if (options && options.olderAsDate) return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        var days = Math.round(hours / 24);
        return days + (days === 1 ? ' day ago' : ' days ago');
    }

    // "Expires in 5 min", "Expires in 3 h", "Expires in 2 d". options.prefix replaces "Expires in ", options.never the
    // words for no expiry ("Never expires").
    function expiryText(iso, options) {
        options = options || {};
        var prefix = options.prefix === undefined ? 'Expires in ' : options.prefix;
        if (!iso) return options.never || 'Never expires';
        var ms = new Date(iso).getTime() - Date.now();
        if (ms <= 0) return 'Expired';
        var minutes = Math.floor(ms / 60000);
        if (minutes < 60) return prefix + Math.max(1, minutes) + ' min';
        var hours = Math.floor(minutes / 60);
        if (hours < 24) return prefix + hours + ' h';
        return prefix + Math.floor(hours / 24) + ' d';
    }

    // Opens a <dialog> as a modal (or just shows it in a browser without showModal)
    function openDialog(dialog) {
        if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    }

    // Closes the dialog when the dimmed backdrop around it is clicked (the click lands on the dialog element itself)
    function closeOnBackdrop(dialog, onClose) {
        dialog.addEventListener('click', function (event) {
            if (event.target !== event.currentTarget) return;
            if (onClose) onClose(); else dialog.close();
        });
    }

    window.StashlyUtil = {
        byId: byId,
        api: api,
        toast: toast,
        make: make,
        formatSize: formatSize,
        relativeTime: relativeTime,
        expiryText: expiryText,
        openDialog: openDialog,
        closeOnBackdrop: closeOnBackdrop,
    };
})();
