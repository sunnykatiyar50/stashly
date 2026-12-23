// The extension opens Vault stashes with the stash page's own crypto: extension/vault.js is a copy of src/views/vault.js,
// because the popup cannot load the page's scripts (it works offline and its content security policy allows only its own files).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');

test('the extension seals and opens Vault notes with the same code as the stash page', () => {
    // A change on one side only would make notes one of them cannot open
    assert.equal(read('extension/vault.js'), read('src/views/vault.js'), 'copy src/views/vault.js to extension/vault.js');
});

test('vault.js loads before common.js in the popup and in both kinds of background script', () => {
    assert.match(read('extension/popup.html'), /<script src="vault\.js"><\/script>\s*<script src="common\.js"><\/script>/);
    assert.match(read('extension/background.js'), /importScripts\('vault\.js', 'common\.js'\)/);
    const manifest = JSON.parse(read('extension/manifest.json'));
    assert.deepEqual(manifest.background.scripts, ['vault.js', 'common.js', 'background.js']);
});

test('the context menu never sends plain text to a Vault', () => {
    const background = read('extension/background.js');
    // A Vault gets the sealed note, or nothing
    assert.match(background, /if \(probe\.vault\) \{[\s\S]*?if \(!key\) return flash\(false[\s\S]*?sendVaultNote\(/);
});
