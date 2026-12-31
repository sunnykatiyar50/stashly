// The Activity page (/activity): what you did while signed in and, for an admin, what anyone did on public stashes.
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var states = { loading: $('stateLoading'), login: $('stateLogin'), activity: $('viewActivity') };
    var api = window.StashlyUtil.api;

    function show(name) {
        Object.keys(states).forEach(function (key) { states[key].classList.toggle('hidden', key !== name); });
    }

    function signedOut() {
        show('login');
    }

    // "Chrome on Windows" from a browser's own description of itself
    function device(agent) {
        if (!agent) return '';
        var browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : agent.split(/[\/ ]/)[0];
        var system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
        return system ? browser + ' on ' + system : browser;
    }

    // The activity log: newest first, a page at a time, with a search over who, what, stash and address
    function activityBox(url, showWho) {
        function el(tag, className, text) {
            var node = document.createElement(tag);
            if (className) node.className = className;
            if (text !== undefined) node.textContent = text;
            return node;
        }
        var box = el('div', 'activity');
        box.appendChild(el('p', 'muted', showWho ? 'What anyone did on public stashes (no password, not private).' : 'What you did while signed in, and wrong passwords tried on stashes you own.'));
        var search = el('input', 'activity-search');
        search.type = 'search';
        search.placeholder = showWho ? 'Search person, action, stash or IP' : 'Search action, stash or IP';
        search.setAttribute('aria-label', search.placeholder);
        var scroll = el('div', 'activity-scroll');
        var table = el('table', 'activity-table');
        var head = table.createTHead().insertRow();
        (showWho ? ['When', 'Who', 'Action', 'Stash', 'IP address', 'Device'] : ['When', 'Action', 'Stash', 'IP address', 'Device']).forEach(function (name) {
            head.appendChild(el('th', null, name));
        });
        var rows = table.createTBody();
        scroll.appendChild(table);
        var status = el('p', 'form-status');
        status.setAttribute('role', 'status');
        var moreButton = el('button', 'ghost hidden', 'Show older');
        moreButton.type = 'button';
        [search, scroll, status, moreButton].forEach(function (node) { box.appendChild(node); });

        var last = null;
        var asked = 0;
        function load(older) {
            var turn = ++asked;
            var query = '?q=' + encodeURIComponent(search.value.trim()) + (older && last ? '&before=' + last : '');
            api(url + query).then(function (res) {
                // A later search has been asked for since
                if (turn !== asked) return null;
                if (res.status === 401) return signedOut();
                if (!res.ok) { status.textContent = 'Could not load the activity.'; return null; }
                if (!older) rows.textContent = '';
                res.body.entries.forEach(function (entry) {
                    var row = rows.insertRow();
                    var cells = [new Date(entry.at).toLocaleString()];
                    if (showWho) cells.push(entry.actor);
                    cells.push(entry.action + (entry.clip ? ' (#' + entry.clip + ')' : ''), entry.stash || '', entry.ip || '', device(entry.userAgent));
                    cells.forEach(function (text) { row.insertCell().textContent = text; });
                    row.title = entry.userAgent || '';
                    last = entry.id;
                });
                moreButton.classList.toggle('hidden', !res.body.more);
                status.textContent = rows.rows.length ? '' : 'Nothing recorded yet.';
                return null;
            }).catch(function () { status.textContent = 'Could not reach the server.'; });
        }
        var waiting = null;
        search.addEventListener('input', function () {
            clearTimeout(waiting);
            waiting = setTimeout(function () { load(false); }, 300);
        });
        moreButton.addEventListener('click', function () { load(true); });
        load(false);
        box.reload = function () { load(false); };
        return box;
    }

    var VIEWS = [
        { key: 'mine', label: 'My activity', url: '/api/me/activity', showWho: false },
        { key: 'public', label: 'Public stashes', url: '/api/admin/activity', showWho: true },
    ];

    function ask(url) {
        return api(url).then(function (res) { return res.body || {}; });
    }

    Promise.all([ask('/api/me'), ask('/api/admin/status')]).then(function (answers) {
        var mine = Boolean(answers[0].user);
        var admin = Boolean(answers[1].enabled && answers[1].signedIn);
        var views = VIEWS.filter(function (view) { return view.key === 'mine' ? mine : admin; });
        if (!views.length) return show('login');
        show('activity');
        var boxes = {};
        function open(view) {
            Array.prototype.forEach.call($('activityViews').children, function (button) {
                button.setAttribute('aria-pressed', String(button.dataset.view === view.key));
                button.classList.toggle('active', button.dataset.view === view.key);
            });
            $('activityHost').textContent = '';
            // Made once; opening it again reads what is new
            if (boxes[view.key]) boxes[view.key].reload();
            else boxes[view.key] = activityBox(view.url, view.showWho);
            $('activityHost').appendChild(boxes[view.key]);
        }
        // One view needs no switch
        $('activityViews').classList.toggle('hidden', views.length < 2);
        views.forEach(function (view) {
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'ghost';
            button.textContent = view.label;
            button.dataset.view = view.key;
            button.addEventListener('click', function () { open(view); });
            $('activityViews').appendChild(button);
        });
        open(views[0]);
        return null;
    }).catch(function () { window.StashlyUtil.toast('Could not reach the server.', true); });
})();
