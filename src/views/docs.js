// The docs page: "Getting started" is written in the page itself (a <template>), and the other three are the project's own
// Markdown files, served by the server at /docs/content/<name>.md and drawn with the same safe Markdown renderer notes use.
// A contents list is built from the headings, and the search box shows only the parts of the page that match.
(function () {
    'use strict';

    var $ = function (id) { return document.getElementById(id); };
    var body = $('docsBody');
    var toc = $('docsToc');
    var search = $('docsSearch');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('#docsTabs a'));

    var DOCS = { start: 'Getting started', features: 'Features', api: 'API and scripts', mcp: 'AI assistants (MCP)' };
    var current = null;
    var loaded = {};

    function slugOf(text, taken) {
        var base = String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'section';
        var id = base;
        for (var n = 2; taken[id]; n++) id = base + '-' + n;
        taken[id] = true;
        return id;
    }

    // The contents list: the page's own headings (second and third level), each a link to that heading
    function buildToc() {
        toc.textContent = '';
        var taken = {};
        var headings = body.querySelectorAll('h2, h3');
        // A long page (the features) would make a wall of chips, so when there are many sub-headings only the main ones are listed
        var many = body.querySelectorAll('h3').length > 12;
        Array.prototype.forEach.call(headings, function (heading) {
            heading.id = 'sec-' + slugOf(heading.textContent, taken);
            if (many && heading.tagName === 'H3') return;
            var li = document.createElement('li');
            li.className = heading.tagName === 'H3' ? 'docs-toc-sub' : '';
            var a = document.createElement('a');
            a.href = '#' + current + '/' + heading.id;
            a.textContent = heading.textContent;
            a.addEventListener('click', function (event) {
                event.preventDefault();
                heading.scrollIntoView({ block: 'start' });
                history.replaceState(null, '', '#' + current + '/' + heading.id);
            });
            li.appendChild(a);
            toc.appendChild(li);
        });
        $('docsToc').parentNode.classList.toggle('no-toc', !toc.children.length);
    }

    // Wraps what follows each second-level heading in a section, so the search can hide whole parts
    function sectionise() {
        var nodes = Array.prototype.slice.call(body.childNodes);
        var section = null;
        body.textContent = '';
        nodes.forEach(function (node) {
            if (node.nodeType === 1 && node.tagName === 'H2') {
                section = document.createElement('section');
                section.className = 'docs-section';
                body.appendChild(section);
            }
            (section || body).appendChild(node);
        });
    }

    function filter() {
        var query = search.value.trim().toLowerCase();
        var sections = body.querySelectorAll('.docs-section');
        var any = false;
        Array.prototype.forEach.call(sections, function (section) {
            var headingHit = !query || (section.querySelector('h2') || { textContent: '' }).textContent.toLowerCase().indexOf(query) !== -1;
            var visible = 0;
            // Within a part, a table row, list item or paragraph shows only when it matches (or the heading does)
            Array.prototype.forEach.call(section.querySelectorAll('tbody tr, li, section > p, section > pre'), function (el) {
                var hit = headingHit || el.textContent.toLowerCase().indexOf(query) !== -1;
                el.classList.toggle('docs-hidden', !hit);
                if (hit) visible++;
            });
            Array.prototype.forEach.call(section.querySelectorAll('table'), function (table) {
                table.classList.toggle('docs-hidden', Boolean(query) && !headingHit && !table.querySelector('tbody tr:not(.docs-hidden)'));
            });
            var show = !query || headingHit || visible > 0;
            section.classList.toggle('docs-hidden', !show);
            if (show) any = true;
        });
        var none = body.querySelector('.docs-none');
        if (query && !any) {
            if (!none) { none = document.createElement('p'); none.className = 'docs-none muted'; body.appendChild(none); }
            none.textContent = 'Nothing on this page matches "' + search.value.trim() + '".';
        } else if (none) none.remove();
    }

    function curl() {
        var el = $('curlExample');
        if (!el) return;
        el.textContent =
            '# send a note\n' +
            'curl -d "text to share" -H "Content-Type: text/plain" ' + location.origin + '/api/stashes/NAME/notes\n\n' +
            '# send a file\n' +
            'curl -X POST ' + location.origin + '/api/stashes/NAME/files -H "X-File-Name: report.pdf" -H "Content-Type: application/octet-stream" --data-binary @report.pdf\n\n' +
            '# read the newest note\n' +
            'curl ' + location.origin + '/api/stashes/NAME/latest';
    }

    function paintDoc(name, text) {
        body.textContent = '';
        if (name === 'start') {
            body.appendChild($('docStart').content.cloneNode(true));
            curl();
        } else {
            body.appendChild(window.StashlyMarkdown.render(text, window.StashlyHighlight, 'markdown'));
            // The renderer draws "#" as an h2 (the page keeps h1 for itself). The first heading is the file's title, which the
            // tab already says, so it goes; the others come up one level so "##" is a part of the page (h2) and "###" inside it (h3).
            var first = body.querySelector('h2');
            if (first) first.remove();
            for (var level = 3; level <= 6; level++) {
                Array.prototype.slice.call(body.querySelectorAll('h' + level)).forEach(function (old) {
                    var up = document.createElement('h' + (level - 1));
                    up.className = old.className;
                    while (old.firstChild) up.appendChild(old.firstChild);
                    old.parentNode.replaceChild(up, old);
                });
            }
        }
        sectionise();
        buildToc();
        filter();
    }

    function show(name, anchor) {
        if (!DOCS[name]) name = 'start';
        current = name;
        tabs.forEach(function (a) {
            var on = a.dataset.doc === name;
            a.classList.toggle('active', on);
            if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
        });
        document.title = DOCS[name] + ' · Docs · Stashly';
        search.value = '';
        if (name === 'start' || loaded[name]) {
            paintDoc(name, loaded[name]);
            jump(anchor);
            return;
        }
        body.textContent = 'Loading...';
        fetch('/docs/content/' + name + '.md').then(function (res) {
            if (!res.ok) throw new Error('missing');
            return res.text();
        }).then(function (text) {
            loaded[name] = text;
            if (current === name) { paintDoc(name, text); jump(anchor); }
        }).catch(function () {
            if (current === name) body.textContent = 'Could not load this page. Try again in a moment.';
        });
    }

    function jump(anchor) {
        var target = anchor && document.getElementById(anchor);
        if (target) target.scrollIntoView({ block: 'start' });
        else window.scrollTo(0, 0);
    }

    function fromHash() {
        var parts = location.hash.replace(/^#/, '').split('/');
        show(parts[0] || 'start', parts[1] || '');
    }

    tabs.forEach(function (a) {
        a.addEventListener('click', function (event) {
            event.preventDefault();
            history.pushState(null, '', '#' + a.dataset.doc);
            show(a.dataset.doc, '');
        });
    });
    window.addEventListener('popstate', fromHash);
    window.addEventListener('hashchange', fromHash);
    search.addEventListener('input', filter);

    fromHash();
})();
