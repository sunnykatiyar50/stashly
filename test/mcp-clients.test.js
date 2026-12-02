// The "Connect a client" list in Settings: every client offered has a snippet in the page script and a section in the docs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('every client in the Settings list has a snippet and is covered in docs/mcp.md', () => {
    const html = read('src/views/settings.html');
    const script = read('src/views/settings.js');
    const docs = read('docs/mcp.md');
    const select = /<select id="mcpClient"[^>]*>([\s\S]*?)<\/select>/.exec(html)[1];
    const options = [...select.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map(m => ({ kind: m[1], label: m[2] }));
    const kinds = options.map(o => o.kind);
    for (const wanted of ['claude', 'codex', 'opencode', 'vscode', 'antigravity', 'cursor', 'gemini', 'windsurf', 'zed', 'cline', 'stdio']) {
        assert.ok(kinds.includes(wanted), `${wanted} is offered`);
    }
    for (const { kind, label } of options) {
        if (kind !== 'stdio') assert.ok(script.includes(`kind === '${kind}'`), `${kind} has a snippet`);
        assert.ok(docs.toLowerCase().includes(label.split(' ')[0].toLowerCase()), `${label} is in the docs`);
    }
});
