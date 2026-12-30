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

    // A short message for the next page: set before leaving, shown by that page's script (the tab's own storage, once)
    var FLASH_KEY = 'sl_flash';
    function flash(message) {
        try { sessionStorage.setItem(FLASH_KEY, message); } catch (e) { /* the next page just shows nothing */ }
    }
    function showFlash() {
        try {
            var message = sessionStorage.getItem(FLASH_KEY);
            if (!message) return;
            sessionStorage.removeItem(FLASH_KEY);
            toast(message);
        } catch (e) { /* nothing to show */ }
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

    // ---- the "..." menu on a row: the actions that change something live here, one click away but not in the way ----

    var openMenu = null; // { button, menu }

    function closeMenu(returnFocus) {
        if (!openMenu) return;
        openMenu.menu.remove();
        openMenu.button.setAttribute('aria-expanded', 'false');
        if (returnFocus) openMenu.button.focus();
        openMenu = null;
    }

    function isMenuOpen() { return Boolean(openMenu); }

    // An optional icon in front of a menu entry: item.icon is a list of SVG path strings, drawn as shapes
    function entryIcon(item) {
        var picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        picture.setAttribute('viewBox', '0 0 24 24');
        picture.setAttribute('aria-hidden', 'true');
        item.icon.forEach(function (d) {
            var line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            line.setAttribute('d', d);
            picture.appendChild(line);
        });
        return picture;
    }

    // Draws a menu's entries (again, when a submenu is opened or left) and places it under its button, or above it near the
    // bottom of the window. Fixed, so a scrolling table never clips it. An entry with `items` opens those in the same box,
    // with a Back entry first; `hint` is a short word shown at the right (the choice that is current in a submenu).
    function fillMenu(menu, items, button, back) {
        menu.textContent = '';
        menu.style.top = '0px';
        menu.style.left = '0px';
        var list = typeof items === 'function' ? items() : items;
        if (back) list = [{ label: 'Back', back: true, onClick: back }, null].concat(list);
        list.forEach(function (item) {
            if (!item) {
                var rule = document.createElement('div');
                rule.className = 'row-menu-rule';
                rule.setAttribute('role', 'separator');
                menu.appendChild(rule);
                return;
            }
            if (item.heading) {
                var heading = document.createElement('div');
                heading.className = 'row-menu-heading';
                heading.textContent = item.heading;
                menu.appendChild(heading);
                return;
            }
            var entry = document.createElement('button');
            entry.type = 'button';
            var choice = item.checked !== undefined;
            entry.setAttribute('role', choice ? 'menuitemradio' : 'menuitem');
            if (choice) entry.setAttribute('aria-checked', String(Boolean(item.checked)));
            entry.className = 'row-menu-item' + (item.danger ? ' danger' : '') + (choice ? ' choice' : '') + (item.items ? ' submenu' : '') + (item.back ? ' back' : '') + (item.active ? ' active' : '');
            var text = document.createElement('span');
            text.className = 'row-menu-label';
            text.textContent = item.label;
            entry.appendChild(text);
            if (item.icon) { entry.classList.add('with-icon'); entry.insertBefore(entryIcon(item), entry.firstChild); }
            if (item.hint) {
                var hint = document.createElement('span');
                hint.className = 'row-menu-hint';
                hint.textContent = item.hint;
                entry.appendChild(hint);
            }
            if (item.items) entry.setAttribute('aria-haspopup', 'menu');
            if (item.ariaLabel) entry.setAttribute('aria-label', item.ariaLabel);
            entry.addEventListener('click', function (event) {
                if (item.items || item.back) {
                    // Stays open: the box shows the submenu (or the menu it came from) in its place
                    event.stopPropagation();
                    if (item.back) item.onClick();
                    else fillMenu(menu, item.items, button, function () { fillMenu(menu, items, button, back); });
                    return;
                }
                closeMenu(true);
                item.onClick();
            });
            menu.appendChild(entry);
        });
        var at = button.getBoundingClientRect();
        var height = menu.offsetHeight;
        var width = menu.offsetWidth;
        var top = at.bottom + 4;
        if (top + height > window.innerHeight - 8) top = Math.max(8, at.top - height - 4);
        menu.style.top = top + 'px';
        menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, at.right - width)) + 'px';
        var first = menu.querySelector('.row-menu-item:not(.back)') || menu.querySelector('.row-menu-item');
        if (first) first.focus();
    }

    // items: [{ label, onClick, danger, ariaLabel, icon }], or a function returning that list. A null entry draws a divider. Choosing an item closes the menu and gives
    // the focus back to the button (a dialog the item opens takes it from there).
    // An item with `checked` set is a choice among several (the current one is ticked). options.icon
    // (a list of SVG path strings, drawn as shapes: an icon button in place of the three dots); options.className is added to the button.
    function menuButton(items, label, options) {
        options = options || {};
        var button = document.createElement('button');
        button.type = 'button';
        button.className = (options.icon ? 'ghost icon-only' : 'ghost small menu-button') + (options.className ? ' ' + options.className : '');
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-label', label);
        button.title = label;
        if (options.icon) {
            var picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            picture.setAttribute('viewBox', '0 0 24 24');
            picture.setAttribute('aria-hidden', 'true');
            options.icon.forEach(function (d) {
                var line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                line.setAttribute('d', d);
                picture.appendChild(line);
            });
            button.appendChild(picture);
        } else {
            // Three dots, drawn as shapes (no text, no markup built from data)
            var dots = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            dots.setAttribute('viewBox', '0 0 24 24');
            [5, 12, 19].forEach(function (cy) {
                var dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                dot.setAttribute('cx', '12');
                dot.setAttribute('cy', String(cy));
                dot.setAttribute('r', '1.8');
                dots.appendChild(dot);
            });
            button.appendChild(dots);
        }

        button.addEventListener('click', function (event) {
            event.stopPropagation();
            if (openMenu && openMenu.button === button) { closeMenu(true); return; }
            closeMenu(false);
            var menu = document.createElement('div');
            menu.className = 'row-menu';
            menu.setAttribute('role', 'menu');
            if (options.menuClass) menu.classList.add(options.menuClass);
            document.body.appendChild(menu);
            fillMenu(menu, items, button, null);
            button.setAttribute('aria-expanded', 'true');
            openMenu = { button: button, menu: menu };
        });
        return button;
    }

    // The same menu opened at a point on the page (a long press on a row), with no button. It closes like the others.
    function contextMenu(items, x, y) {
        closeMenu(false);
        var menu = document.createElement('div');
        menu.className = 'row-menu';
        menu.setAttribute('role', 'menu');
        items.forEach(function (item) {
            if (!item) {
                var rule = document.createElement('div');
                rule.className = 'row-menu-rule';
                rule.setAttribute('role', 'separator');
                menu.appendChild(rule);
                return;
            }
            var entry = document.createElement('button');
            entry.type = 'button';
            entry.setAttribute('role', 'menuitem');
            entry.className = 'row-menu-item' + (item.danger ? ' danger' : '');
            entry.textContent = item.label;
            entry.addEventListener('click', function () { closeMenu(false); item.onClick(); });
            menu.appendChild(entry);
        });
        document.body.appendChild(menu);
        var height = menu.offsetHeight;
        var width = menu.offsetWidth;
        menu.style.top = Math.max(8, Math.min(window.innerHeight - height - 8, y)) + 'px';
        menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, x - width / 2)) + 'px';
        // A stand-in "button" so closeMenu has something to update
        openMenu = { button: document.createElement('button'), menu: menu };
        return menu;
    }

    document.addEventListener('click', function () { closeMenu(false); });
    window.addEventListener('resize', function () { closeMenu(false); });
    window.addEventListener('scroll', function () { closeMenu(false); }, true);
    document.addEventListener('keydown', function (event) {
        if (!openMenu) return;
        var entries = Array.prototype.slice.call(openMenu.menu.querySelectorAll('.row-menu-item'));
        var at = entries.indexOf(document.activeElement);
        if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
        else if (event.key === 'ArrowDown') { event.preventDefault(); entries[(at + 1) % entries.length].focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); entries[(at - 1 + entries.length) % entries.length].focus(); }
        else if (event.key === 'Home') { event.preventDefault(); entries[0].focus(); }
        else if (event.key === 'End') { event.preventDefault(); entries[entries.length - 1].focus(); }
        else if (event.key === 'Tab') closeMenu(false);
    });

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
        flash: flash,
        showFlash: showFlash,
        menuButton: menuButton,
        contextMenu: contextMenu,
        isMenuOpen: isMenuOpen,
    };
})();
