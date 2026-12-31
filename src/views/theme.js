// Theme: System (follows the browser/OS), Light or Dark.
//
// Loaded in <head>, so the saved theme is in place on first paint. Sets on <html>:
//   data-theme="light" | "dark"   only for an explicit choice (styles.css keys the palettes off this)
//   data-theme-choice="system" | "light" | "dark"   always
// The switch in the sidebar has one [data-theme-set="system|light|dark"] button per choice; the chosen one is marked.
(function () {
    'use strict';

    var KEY = 'sl_theme';
    var ORDER = ['system', 'light', 'dark'];
    var root = document.documentElement;

    function read() {
        try {
            var value = localStorage.getItem(KEY);
            return ORDER.indexOf(value) === -1 ? 'system' : value;
        } catch (e) {
            return 'system';
        }
    }

    function apply(choice) {
        if (choice === 'system') root.removeAttribute('data-theme');
        else root.setAttribute('data-theme', choice);
        root.setAttribute('data-theme-choice', choice);
        var buttons = document.querySelectorAll('[data-theme-set]');
        for (var i = 0; i < buttons.length; i++) {
            var on = buttons[i].getAttribute('data-theme-set') === choice;
            buttons[i].classList.toggle('active', on);
            buttons[i].setAttribute('aria-pressed', String(on));
        }
    }

    function save(choice) {
        try {
            if (choice === 'system') localStorage.removeItem(KEY);
            else localStorage.setItem(KEY, choice);
        } catch (e) {
            // storage unavailable: the choice lasts until the page is reloaded
        }
    }

    apply(read());

    // The theme colour, in place of blue. The account keeps the choice (User Settings); this browser remembers it too, so
    // it is there on first paint. Each entry: name, label, the colour shown in the picker.
    var ACCENT_KEY = 'sl_accent';
    var ACCENTS = [['blue', 'Blue', '#2563eb'], ['indigo', 'Indigo', '#4f46e5'], ['purple', 'Purple', '#7c3aed'], ['pink', 'Pink', '#db2777'],
        ['orange', 'Orange', '#c2410c'], ['green', 'Green', '#15803d'], ['teal', 'Teal', '#0f766e'],
        ['cyan', 'Cyan', '#0e7490'], ['sky', 'Sky', '#0369a1'], ['fuchsia', 'Fuchsia', '#a21caf'], ['rose', 'Rose', '#be123c'],
        ['amber', 'Amber', '#b45309'], ['slate', 'Slate', '#475569']];

    function accentOf(name) { return ACCENTS.filter(function (a) { return a[0] === name; })[0] || ACCENTS[0]; }

    function readAccent() {
        try { return accentOf(localStorage.getItem(ACCENT_KEY))[0]; } catch (e) { return 'blue'; }
    }

    function applyAccent(name) {
        var accent = accentOf(name);
        if (accent[0] === 'blue') root.removeAttribute('data-accent');
        else root.setAttribute('data-accent', accent[0]);
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', accent[2]);
    }

    window.StashlyAccent = {
        list: ACCENTS,
        get: readAccent,
        set: function (name) {
            var chosen = accentOf(name)[0];
            try {
                if (chosen === 'blue') localStorage.removeItem(ACCENT_KEY);
                else localStorage.setItem(ACCENT_KEY, chosen);
            } catch (e) { /* storage unavailable: it lasts until the page is reloaded */ }
            applyAccent(chosen);
        },
    };
    applyAccent(readAccent());

    document.addEventListener('DOMContentLoaded', function () {
        apply(read());
        applyAccent(readAccent());
        document.addEventListener('click', function (event) {
            var button = event.target.closest && event.target.closest('[data-theme-set]');
            if (!button) return;
            var choice = button.getAttribute('data-theme-set');
            if (ORDER.indexOf(choice) === -1) return;
            save(choice);
            apply(choice);
        });
    });

    // Another tab changed the theme
    window.addEventListener('storage', function (event) {
        if (event.key === KEY) apply(read());
        if (event.key === ACCENT_KEY) applyAccent(readAccent());
    });
})();
