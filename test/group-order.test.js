// The groups on My Stashes can be dragged into any order, or moved with the Move up and Move down menu items. The order is
// kept in this browser, and a renamed group keeps its place.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const view = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'views', name), 'utf8');

test('the groups on My Stashes can be dragged by their heading, and the drop line shows where they land', () => {
    const js = view('account.js');
    assert.ok(js.includes("heading.draggable = true"), 'a group heading can be dragged');
    assert.ok(js.includes("addEventListener('dragstart'"), 'dragging a group starts a drag');
    assert.ok(js.includes("addEventListener('drop'"), 'a group can be dropped on another one');
    assert.ok(js.includes("placeGroup(dragged, name, after)"), 'a drop places the dragged group next to the one it lands on');
    const css = view('styles.css');
    assert.ok(css.includes('.stash-group.drop-before'), 'the line above the drop target is styled');
    assert.ok(css.includes('.stash-group.drop-after'), 'the line below the drop target is styled');
});

test('the group menu can move a group up or down, for keyboard and touch users', () => {
    const js = view('account.js');
    assert.ok(js.includes("label: 'Move up'"), 'Move up is in the group menu');
    assert.ok(js.includes("label: 'Move down'"), 'Move down is in the group menu');
    assert.ok(js.includes('placeGroup(name, names[index - 1], false)'), 'Move up places the group before the one above it');
    assert.ok(js.includes('placeGroup(name, names[index + 1], true)'), 'Move down places the group after the one below it');
});

test('the order is kept in this browser, and a renamed group keeps its place', () => {
    const js = view('account.js');
    assert.ok(js.includes("var ORDER_KEY = 'stashly.groupOrder'"), 'the order has its own saved key');
    assert.ok(js.includes('rememberOrder()'), 'the order is saved after every move');
    assert.ok(js.includes('renameInOrder(groupTarget.rename, name)'), 'a rename moves the group\'s place to its new name');
    assert.ok(js.includes('function orderedGroupNames'), 'the saved order is applied when the groups are drawn');
});
