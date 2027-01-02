// The title above an open clip is clicked to change it in place. For that, PUT /items/:id takes a title alone: a note keeps its text.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp, createStash } = require('./helpers/app');

const page = async (ctx, url) => (await request(ctx.app).get(url).expect(200)).text;

test('a note takes a title on its own and keeps its text, an empty title clears it', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'title-only');
    const note = (await request(ctx.app).post(`${base}/notes`).send({ title: 'First', text: 'line one\r\nline two' }).expect(201)).body;

    const renamed = (await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: '  A   better\ttitle ' }).expect(200)).body;
    assert.equal(renamed.title, 'A better title');
    assert.equal(renamed.hasTitle, true);
    assert.equal(renamed.text, 'line one\nline two');
    assert.ok(renamed.editedAt, 'a title change is an edit');

    // Empty goes back to the first words of the note
    const cleared = (await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: '' }).expect(200)).body;
    assert.equal(cleared.hasTitle, false);
    assert.equal(cleared.title, 'line one line two');
    assert.equal(cleared.text, 'line one\nline two');

    // The old way (title and text together) still works, and still refuses an empty note
    const both = (await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'T', text: 'new text' }).expect(200)).body;
    assert.deepEqual([both.title, both.text], ['T', 'new text']);
    await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'T', text: '   ' }).expect(400);
});

test('a title alone needs the title, is refused for a burn note and a too long title, and shares the conflict check', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'title-only-rules');
    const note = (await request(ctx.app).post(`${base}/notes`).send({ text: 'plain note' }).expect(201)).body;
    // Neither title nor text: nothing to do, and the title is not wiped by accident
    const empty = await request(ctx.app).put(`${base}/items/${note.id}`).send({}).expect(400);
    assert.equal(empty.body.field, 'title');
    const tooLong = await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'x'.repeat(151) }).expect(400);
    assert.equal(tooLong.body.field, 'title');

    const burn = (await request(ctx.app).post(`${base}/notes`).send({ text: 'secret words', burn: true }).expect(201)).body;
    await request(ctx.app).put(`${base}/items/${burn.id}`).send({ title: 'nope' }).expect(400);

    // The version the person started from: someone else's change in between is a conflict, nothing is saved
    const first = (await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'Mine', baseEditedAt: null }).expect(200)).body;
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 5000);
    const stale = await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'Stale', baseEditedAt: null }).expect(409);
    assert.equal(stale.body.conflict, true);
    assert.equal(stale.body.item.title, 'Mine');
    await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'Fresh', baseEditedAt: first.editedAt }).expect(200);
});

test('a title change works on a stored note that is over a size limit lowered since, while editing its text does not', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'title-only-limit');
    const note = (await request(ctx.app).post(`${base}/notes`).send({ text: 'y'.repeat(2000) }).expect(201)).body;
    ctx.config.maxNoteBytes = 100;
    await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'Still renamable' }).expect(200);
    await request(ctx.app).put(`${base}/items/${note.id}`).send({ title: 'x', text: 'y'.repeat(2000) }).expect(413);
});

test('a file keeps taking a title the same way', async () => {
    const ctx = makeApp();
    const base = await createStash(ctx, 'title-file');
    const file = (await request(ctx.app).post(`${base}/files`).set('X-File-Name', 'report.txt').set('Content-Type', 'application/octet-stream').send('body').expect(201)).body;
    const titled = (await request(ctx.app).put(`${base}/items/${file.id}`).send({ title: 'Quarterly report' }).expect(200)).body;
    assert.deepEqual([titled.title, titled.fileName], ['Quarterly report', 'report.txt']);
    const cleared = (await request(ctx.app).put(`${base}/items/${file.id}`).send({ title: '' }).expect(200)).body;
    assert.equal(cleared.title, 'report.txt');
});

test('the title above an open clip is a button for full access, plain text otherwise, and edits in place', async () => {
    const ctx = makeApp();
    const detail = await page(ctx, '/stash-detail.js');
    assert.match(detail, /if \(role\(\) !== 'full' \|\| \(item\.kind === 'note' && item\.burn\)\) \{ heading\.textContent = shown; return; \}/);
    assert.match(detail, /var edit = make\('button', 'title-edit'\);/);
    assert.match(detail, /edit\.addEventListener\('click', function \(\) \{ editTitleInline\(item\); \}\);/);
    assert.doesNotMatch(detail, /\$\('detailTitle'\)\.textContent = itemTitle\(item\)/);

    const items = await page(ctx, '/stash-items.js');
    // Only the title is sent, with the version the field started from; a borrowed first line also leaves the text
    assert.match(items, /var change = \{ title: wanted, baseEditedAt: baseEditedAt \};\s+if \(split\) change\.text = split\.text;/);
    assert.match(items, /api\(base \+ '\/items\/' \+ item\.id, \{ method: 'PUT', body: change \}\)/);
    // Enter saves, Escape goes back, and leaving the field saves too
    assert.match(items, /if \(event\.key === 'Enter'\) \{ event\.preventDefault\(\); save\(\); \}/);
    assert.match(items, /else if \(event\.key === 'Escape'\) \{ event\.preventDefault\(\); event\.stopPropagation\(\); leave\(\); \}/);
    assert.match(items, /input\.addEventListener\('blur', function \(\) \{ setTimeout\(save, 0\); \}\);/);
    // Nothing changed: nothing is sent. Another edit of the clip is open: this one does not start.
    assert.match(items, /if \(wanted\.trim\(\) === \(split \? split\.title : item\.hasTitle \? item\.title : ''\) \|\| \(split && !wanted\.trim\(\)\)\) \{ leave\(\); return; \}/);
    assert.match(items, /if \(state\.editingId === item\.id\) return;/);
    const css = await page(ctx, '/styles.css');
    for (const rule of ['.title-edit', '.title-edit-text', '.title-input']) assert.ok(css.includes(rule), rule);
});
