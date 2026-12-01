// The docs page: Getting started is in the page, features / api / mcp are the project's Markdown files served by name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('/docs is a page anyone can open, with the four docs listed', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/docs').expect(200);
    assert.match(res.headers['content-type'], /html/);
    for (const name of ['start', 'features', 'api', 'mcp']) assert.ok(res.text.includes(`data-doc="${name}"`), name);
    assert.ok(res.text.includes('id="docsSearch"'));
    assert.ok(res.text.includes('id="curlExample"'), 'the curl example moved here from the home page');
});

test('the Markdown docs are served by name, as text, and only the public ones', async () => {
    const { app } = makeApp();
    for (const name of ['features', 'api', 'mcp']) {
        const res = await request(app).get(`/docs/content/${name}.md`).expect(200);
        assert.match(res.headers['content-type'], /text\/markdown/);
        assert.equal(res.text, read('docs', `${name}.md`));
    }
    // The ones for whoever runs the server, and anything else, are not served
    for (const name of ['configuration', 'operations', 'releasing', 'accounts-and-admin', 'README', 'package']) {
        await request(app).get(`/docs/content/${name}.md`).expect(404);
    }
    await request(app).get('/docs/content/..%2FREADME.md').expect(404);
    await request(app).get('/docs/content/%2e%2e/package.json').expect(404);
    await request(app).get('/docs/content/api.txt').expect(404);
});

test('the API doc is one table (nothing splits it), so it draws as a table', () => {
    const lines = read('docs', 'api.md').split(/\r?\n/);
    const header = lines.findIndex(l => l.startsWith('| Method | Path | Purpose |'));
    assert.ok(header >= 0);
    let end = header;
    while (end < lines.length && lines[end].startsWith('|')) end++;
    // The table's rows run on without a break: the first non-row line is well past the first few rows
    assert.ok(end - header > 40, `the table has ${end - header} lines`);
});

test('every page has the Docs link in its menu, and the Docker image carries the docs', () => {
    const shell = read('src', 'views', 'shell.js');
    assert.ok(shell.includes("link.href = '/docs'") && shell.includes('addDocsLink();'));
    const dockerfile = read('Dockerfile');
    assert.match(dockerfile, /^COPY docs \.\/docs$/m);
    assert.doesNotMatch(read('.dockerignore'), /^docs$/m);
    // The built-in pages that show it
    assert.ok(read('src', 'views', 'docs.js').includes('/docs/content/'));
});

test('on the Docs page the Docs link opens and closes the list of its pages, just above Settings', () => {
    const shell = read('src', 'views', 'shell.js');
    assert.match(shell, /link\.addEventListener\('click', function \(event\) \{\s*event\.preventDefault\(\);\s*closed = !closed;/);
    assert.ok(shell.includes("'aria-expanded'") && shell.includes("tabs.classList.toggle('hidden', shut)"));
    const html = read('src', 'views', 'docs.html');
    const footer = html.slice(html.indexOf('<div class="sidebar-footer">'));
    assert.ok(footer.indexOf('id="docsTabs"') > -1 && footer.indexOf('id="docsTabs"') < footer.indexOf('id="themeSwitch"'));
    assert.match(read('src', 'views', 'styles.css'), /\.sidebar-footer #docsNavLink, \.sidebar-footer #docsTabs \{ order: -1; \}/);
});
