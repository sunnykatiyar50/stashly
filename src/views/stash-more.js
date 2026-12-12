// The stash page on a phone: the stash's everyday buttons (copy, QR code, share links, extend, follow, pin) collapse into one
// three-dot menu in the top bar, so the header is a single row. The menu is built when it opens, from the real buttons in
// the header (which stay in the page, hidden on a phone): each entry shows the button's current word ("Follow" or
// "Following", "Pin" or "Pinned") and pressing it presses that button, so nothing here repeats what those buttons do or
// what decides when they show.
(function () {
    'use strict';

    var P = window.StashlyPage;
    var $ = P.$;
    var button = $('moreButton');
    if (!button) return;

    // In the order they appear in the menu: Copy latest, then the ones that switch on and off (Follow, Pin), then the rest
    var BUTTONS = ['copyLatestButton', 'followStashButton', 'pinStashButton', 'extendButton', 'qrButton', 'copyLinkButton', 'shareButton'];
    var open = null; // { menu }

    function available() {
        return BUTTONS.map($).filter(function (el) { return el && !el.classList.contains('hidden'); });
    }

    function labelOf(el) {
        var label = el.querySelector('.btn-label');
        return (label && label.textContent.trim()) || el.getAttribute('aria-label') || el.title || '';
    }

    function close(returnFocus) {
        if (!open) return;
        open.menu.remove();
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', onAway);
        window.removeEventListener('scroll', onAway, true);
        button.setAttribute('aria-expanded', 'false');
        open = null;
        // Not open any more: its history entry (see back.js) goes too
        if (window.StashlyBack) window.StashlyBack.release('more-menu');
        if (returnFocus) button.focus();
    }

    function onOutside(event) {
        if (open && !open.menu.contains(event.target) && !button.contains(event.target)) close(false);
    }

    function onAway() { close(false); }

    function onKey(event) {
        if (!open) return;
        var items = Array.prototype.slice.call(open.menu.querySelectorAll('.row-menu-item:not([disabled])'));
        var at = items.indexOf(document.activeElement);
        if (event.key === 'Escape') { event.preventDefault(); close(true); }
        else if (event.key === 'ArrowDown') { event.preventDefault(); (items[at + 1] || items[0]).focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); (items[at - 1] || items[items.length - 1]).focus(); }
        else if (event.key === 'Home') { event.preventDefault(); items[0].focus(); }
        else if (event.key === 'End') { event.preventDefault(); items[items.length - 1].focus(); }
        else if (event.key === 'Tab') close(false);
    }

    // The two clipboard switches, at the end of the menu: { label, on, run }. "Copy from clipboard to stash" is only for someone
    // signed in who can add to the stash, when the admin allows it and this browser can read the clipboard.
    // Icons for the two: the same clipboard, with the arrow going in (stash to clipboard) or out (clipboard to stash)
    var CLIP_COMMON = ['M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h2', 'M16 4h2a2 2 0 0 1 2 2v2'];
    var CLIP_TOP = 'M15 2H9a1 1 0 0 0-1 1v2c0 .6.4 1 1 1h6c.6 0 1-.4 1-1V3c0-.6-.4-1-1-1Z';
    var CLIP_IN = [CLIP_TOP].concat(CLIP_COMMON, ['M21 14H11', 'm15 10-4 4 4 4']);
    var CLIP_OUT = [CLIP_TOP].concat(CLIP_COMMON, ['M11 14h10', 'm17 10 4 4-4 4']);

    function iconOf(paths) {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        paths.forEach(function (d) {
            var path = document.createElementNS(ns, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
        });
        return svg;
    }

    function clipboardEntries(now) {
        var C = window.StashlyClipboard;
        var list = [{ label: 'Copy from stash to clipboard', icon: CLIP_IN, on: Boolean(P.state.autoCopy), run: function () { P.setAutoCopy(!P.state.autoCopy); } }];
        if (C && now && now.signedIn && now.allowed && C.supported() && P.role() === 'full') {
            var on = C.enabled() && now.slug === P.slug;
            list.push({ label: 'Copy from clipboard to stash', icon: CLIP_OUT, on: on, run: function () { P.setClipToStash(!on); } });
        }
        return list;
    }

    function show() {
        var C = window.StashlyClipboard;
        (C ? C.status() : Promise.resolve(null)).then(function (now) { if (!open) build(now); });
    }

    function build(now) {
        var buttons = available();
        var extras = clipboardEntries(now);
        if (!buttons.length && !extras.length) return;
        var menu = document.createElement('div');
        menu.className = 'row-menu more-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', 'Stash actions');
        buttons.forEach(function (source) {
            var pressed = source.getAttribute('aria-pressed');
            var entry = document.createElement('button');
            entry.type = 'button';
            // Follow and Pin are switches: say which way they are set
            entry.setAttribute('role', pressed === null ? 'menuitem' : 'menuitemcheckbox');
            if (pressed !== null) entry.setAttribute('aria-checked', pressed);
            entry.className = 'row-menu-item' + (pressed === 'true' ? ' on' : '');
            entry.disabled = source.disabled;
            var icon = source.querySelector('svg');
            if (icon) entry.appendChild(icon.cloneNode(true));
            var text = document.createElement('span');
            text.textContent = labelOf(source);
            entry.appendChild(text);
            entry.addEventListener('click', function () {
                close(false);
                source.click();
            });
            menu.appendChild(entry);
        });
        extras.forEach(function (extra, at) {
            var entry = document.createElement('button');
            entry.type = 'button';
            entry.setAttribute('role', 'menuitemcheckbox');
            entry.setAttribute('aria-checked', extra.on ? 'true' : 'false');
            entry.className = 'row-menu-item switch' + (extra.on ? ' on' : '') + (at === 0 && buttons.length ? ' menu-divider' : '');
            if (extra.icon) entry.appendChild(iconOf(extra.icon));
            var text = document.createElement('span');
            text.textContent = extra.label;
            entry.appendChild(text);
            entry.addEventListener('click', function () { close(false); extra.run(); });
            menu.appendChild(entry);
        });
        document.body.appendChild(menu);
        // Under the button, kept inside the window
        var at = button.getBoundingClientRect();
        var width = menu.offsetWidth;
        var height = menu.offsetHeight;
        var top = at.bottom + 4;
        if (top + height > window.innerHeight - 8) top = Math.max(8, at.top - height - 4);
        menu.style.top = top + 'px';
        menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, at.right - width)) + 'px';
        button.setAttribute('aria-expanded', 'true');
        open = { menu: menu };
        // Back closes the menu (back.js)
        if (window.StashlyBack) window.StashlyBack.push('more-menu', function () { close(false); });
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onAway);
        window.addEventListener('scroll', onAway, true);
        var first = menu.querySelector('.row-menu-item:not([disabled])');
        if (first) first.focus();
    }

    button.addEventListener('click', function (event) {
        event.stopPropagation();
        if (open) close(true); else show();
    });
})();
