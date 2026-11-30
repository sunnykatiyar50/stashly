// After deleting a stash the page leaves it: its address would only say "does not exist". It goes to My stashes when someone is
// signed in (their list), else home, says what happened there, and forgets the stash in this browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { makeApp } = require('./helpers/app');

const page = async (ctx, url) => (await request(ctx.app).get(url).expect(200)).text;

test('deleting a stash leaves for My stashes (signed in) or home, replacing the dead page in the history', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const js = await page(ctx, '/stash-options.js');
    // The delete answer leads to leaving, not to the "does not exist" page
    assert.match(js, /closeDeleteForm\(\);\s*\$\('optionsDialog'\)\.close\(\);\s*leaveDeleted\(name\);/);
    assert.match(js, /var target = P\.signedIn && P\.signedIn\(\) \? '\/account' : '\/';/);
    assert.match(js, /location\.replace\(target\)/);
    // The name is taken before the request: the live "stash gone" event can clear what the page knows first
    assert.match(js, /var name = P\.shownName\(\);\s*api\(base, \{ method: 'DELETE' \}\)/);
    // Closing Options steps the history back (back.js); leaving waits for that, or the step cancels the navigation
    assert.match(js, /window\.addEventListener\('popstate', go, \{ once: true \}\);\s*[^\n]*\n\s*setTimeout\(go, 800\);/);
    // This browser forgets the stash: the installed app does not reopen it, the share page does not suggest it
    assert.match(js, /StashlyLast\.clear\(slug\);\s*if \(window\.StashlyForget\) window\.StashlyForget\(slug\);/);
    assert.match(js, /StashlyUtil\.flash\('Deleted "' \+ name \+ '"'\)/);
});

test('the next page shows what happened once, and a stash that is gone is dropped from the share page suggestions', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const common = await page(ctx, '/common.js');
    assert.match(common, /sessionStorage\.setItem\(FLASH_KEY, message\)/);
    assert.match(common, /sessionStorage\.removeItem\(FLASH_KEY\);\s*toast\(message\);/);
    // My stashes and home show it
    assert.match(await page(ctx, '/account.js'), /show\('account'\);\s*U\.showFlash\(\);/);
    assert.match(await page(ctx, '/home.js'), /window\.StashlyUtil\.showFlash\(\);/);
    const pwa = await page(ctx, '/pwa.js');
    assert.match(pwa, /window\.StashlyForget = function \(slug\) \{/);
    assert.match(pwa, /filter\(function \(name\) \{ return name !== slug; \}\)/);
});

test('the "gone" page offers My stashes to someone signed in', async () => {
    const ctx = makeApp({ adminPassword: 'admin-pass-123' });
    const html = await page(ctx, '/s/anything');
    assert.match(html, /<a id="goneMyStashes" class="button-link primary-link hidden" href="\/account">My stashes<\/a>/);
    const load = await page(ctx, '/stash-load.js');
    assert.match(load, /\$\('goneMyStashes'\)\.classList\.toggle\('hidden', !\(P\.signedIn && P\.signedIn\(\)\)\);/);
    assert.match(load, /StashlyForget\(slug\);/);
});
