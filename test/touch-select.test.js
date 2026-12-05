'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', name), 'utf8');

test('a long press on a clip (finger or pen, not a mouse) opens its options', () => {
    const list = read('stash-list.js');
    assert.match(list, /event\.pointerType === 'mouse' \|\| state\.selecting/);
    assert.match(list, /function clipMenu\(/);
    assert.match(list, /P\.contextMenu\(list, x, y\)/);
    assert.match(read('common.js'), /contextMenu: contextMenu/);
});

test('on a phone the logo turns select mode on, only where select mode exists', () => {
    const select = read('stash-select.js');
    assert.match(select, /querySelector\('\.mobile-brand'\)/);
    assert.match(select, /\$\('selectToggle'\)\.classList\.contains\('hidden'\)\) return;/);
});
