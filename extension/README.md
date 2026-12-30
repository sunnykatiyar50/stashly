# Stashly browser extension

A small Manifest V3 extension for Chrome, Edge and Firefox. It lets you use a stash from any tab without opening the
Stashly page. It has no build step: load this folder as it is.

- **Popup** (toolbar button, or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>): type a stash name and choose **Open**
  to see its clips right in the popup (the last five stashes are remembered and open by themselves). The **+** icon
  opens the add form (<kbd>Escape</kbd> in an empty box closes it again): type or paste text and choose **Add** (or
  <kbd>Ctrl</kbd>+<kbd>Enter</kbd>). The clipboard icon adds what is on the clipboard, and the paperclip icon adds a
  file. Pasting a picture into the add box (a screenshot, or an image copied from a page) uploads it, and dropping a file
  onto the popup adds it even while the form is closed. Each clip has a copy icon. Click a clip's title to open it: a
  note shows its whole text, and a file shows a preview (for pictures) with **Open** and **Download** (a Vault file is
  decrypted in the popup and saved). The search box finds older clips. The ↗ icon next to **Open** opens the stash in a browser tab.
  The list icon next to the stash box shows your stashes, as on the Stashly home page: pinned first, then your groups,
  then Created by You, Shared: Can Edit, Shared: View Only and Password Required. Type to filter by name or group,
  use the arrow keys or Enter to pick one, and Escape to close it. It opens by itself when no stash is chosen yet. It
  needs you to be signed in to Stashly in the same browser; the order you dragged groups and sections into on the
  home page stays on that page. The stash box also suggests all your stashes, not only the recent ones.
  Closing the popup loses nothing. It reopens on the same stash, with the same search, any half-typed text, and the
  list scrolled to the same place.
- **Right-click → Send to Stashly**: sends the selected text, the link, the picture (as a file) or the page address.
  A site that refuses its pictures to anything but its own pages has the picture read inside that page (the right-click
  gives the extension that one tab, nothing more). When even that fails, the picture's address is sent instead. With more than one recent
  stash it becomes a submenu. The toolbar button shows **OK**, or **!** with the reason in its tooltip.
- **Password-protected stashes**: the popup asks for the password the first time and then retries what you were doing.
  It uses the same sign-in cookie as the Stashly page, so unlocking in one unlocks the other.
- **Vault stashes**: the popup asks for the passphrase and opens the Vault itself, with the stash page's own code
  (`vault.js`, a copy of `src/views/vault.js`). The passphrase never leaves the popup. Notes and files are encrypted
  before they are sent and decrypted in the popup, and the search runs there. With **Keep it open on this device**
  ticked (the default), the key is kept in the extension's own storage for as long as you chose to stay signed in, so
  the next popup and **Send to Stashly** can use it. It can't be read out, but anyone using this browser profile can use it
  until then. **Lock**, under the clips, forgets it. Without a kept key, Send to Stashly refuses to send to a Vault,
  and the server refuses plain text in a Vault anyway. A forgotten passphrase is recovered on the stash page.

## Load it

Every GitHub Release has the extension built for that version. You can also build it yourself (see below).

| Browser | File | How |
| --- | --- | --- |
| Chrome, Edge (and other Chromium browsers) | `stashly-extension-<version>-chromium.zip` | Unzip it. Open `chrome://extensions` (or `edge://extensions`), turn on *Developer mode*, choose *Load unpacked* and pick the unzipped folder. It stays installed, but outside the Chrome Web Store and Edge Add-ons, unpacked is the only way: Chrome and Edge do not install a packed extension from a file (except through enterprise policy), and the browser may remind you that developer-mode extensions are on. |
| Firefox, Zen (and other Firefox-based browsers) for a permanent install | `stashly-extension-<version>-firefox-signed.xpi` | Open the file in the browser (drag it into a window, or *Install Add-on From File…* in the cog menu of `about:addons`). This file is only in a release when signing is set up (see below). |
| Firefox, Zen, for a quick try | `stashly-extension-<version>-firefox.zip` | Open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on…* and pick the zip. It is removed when the browser closes. |

**Signed or not, in Firefox and Zen.** Release Firefox installs an add-on permanently only when Mozilla has signed
it. It refuses the unsigned zip as a normal install, and its `xpinstall.signatures.required` setting changes nothing.
Zen ships with that setting on, so it refuses the unsigned zip in the same way (tested in Zen 1.24.1b: "signature
required"). Zen is built without the hard lock, though, so setting `xpinstall.signatures.required` to `false` in
`about:config` lets it install the unsigned zip permanently (also tested). Firefox Developer Edition, Nightly, ESR and
unbranded builds behave like Zen here. Turning signature checks off applies to every add-on, so the signed `.xpi` is
the better choice.

From a checkout, load the `extension` folder itself the same way (Chrome/Edge: *Load unpacked*; Firefox/Zen:
*Load Temporary Add-on…* and pick `extension/manifest.json`). It shows version 0.0.0, because only the build writes
the real version.

Firefox needs version 128 or later.

Then open the extension's settings (the ⚙ in the popup, or *Options* in the browser's extension menu), enter your
server (for example `https://stash.example.com` or `http://localhost:3000`) and save. The browser asks for access to
that host only. No server address is built in.

## Settings

| Section | What it does |
| --- | --- |
| **Server** | Your Stashly address. **Test connection** shows the server's version and who is signed in, with a **Sign in to Stashly** button when nobody is. |
| **Appearance** | Theme: Auto (follows the system), Light or Dark, for the popup and the settings page. Popup size: Compact (320 px wide, smaller text), Normal (380 px) or Large (520 px, taller lists). |
| **Popup** | What it opens on (the last stash's clips, the add form ready to type, or the stash list), how many clips it shows (10 to 100), how many recent stashes it remembers (3, 5 or 10), and **Clear recent stashes**. |
| **Send to Stashly** | Show or hide the right-click menu, and send to the stash used last or choose from the recent ones. |
| **Vault stashes** | Whether "Keep it open on this device" starts ticked, how many Vault keys are kept, and **Forget all Vault keys now**. |
| **Keyboard shortcut** | The current shortcut. Firefox and Zen can set a new one right there (press the keys, then **Set**). Chrome and Edge only allow it on their own shortcuts page, which the button opens. |
| **Import and export** | A `.json` file with the server, the recent stashes and these settings, to move them to another browser, plus **Reset to defaults**. It never holds passwords, passphrases or Vault keys. An imported server is filled in, and you choose **Save** so the browser can ask for access to it. |

Everything but the server is saved as soon as you change it.

## Tests in a real browser

```powershell
npm run test:e2e
```

`test/e2e/extension.e2e.js` loads the extension into Chrome for Testing (downloaded into `.cache/` on the first run,
about 150 MB) and drives the real popup, settings page and service worker against a Stashly server started for the
test. It covers notes, the + form, pasted and right-clicked pictures (including a site that refuses hotlinking), file
previews, a Vault (unlock, the key kept in IndexedDB and used by the next popup and the service worker, ciphertext on
the server) and the settings reaching the popup. It is not part of `npm test`.

## Build and release

```powershell
npm run build:extension
```

`scripts/build-extension.js` needs only Node, with no other tools, and works the same on Windows and Linux. It reads
the version from `package.json` and writes:

| Path | What |
| --- | --- |
| `dist/stashly-extension-<version>-chromium.zip` | for Chrome and Edge. The manifest has no `background.scripts` and no `browser_specific_settings`, which Chromium does not use. |
| `dist/stashly-extension-<version>-firefox.zip` | for Firefox and Zen. The manifest has no `background.service_worker`; Firefox runs the background script instead. |
| `dist/chromium/`, `dist/firefox/` | the same files unpacked |

`dist/` is ignored by git. The same input always gives the same zip, byte for byte.

**The version.** `package.json` is the only place it is kept. `extension/manifest.json` says `0.0.0`, and the build
writes the real version into each copy, so the two can never drift apart. A manifest version is digits only, so a
pre-release such as `1.8.0-rc.1` is built as `1.8.0`. Chromium also gets `"version_name": "1.8.0-rc.1"`, which
`chrome://extensions` shows. Firefox has no `version_name`. It would load `1.8.0-rc.1` locally, but
addons.mozilla.org accepts only digits and dots, so the Firefox build uses `1.8.0` too, and pre-releases are not
signed (see below).

**On a release.** `npm run release` builds the extension before it tags, so a broken build stops the release. Pushing
the tag runs `.github/workflows/release.yml`, which:
1. checks the tag against `package.json`
2. builds both zips
3. checks that each built manifest carries the tag's version
4. attaches both zips to the GitHub Release

### Signing the Firefox build (optional)

With two repository secrets, the release workflow also signs the Firefox build on addons.mozilla.org as an
**unlisted** add-on. Unlisted means Mozilla signs it but does not list it on the store. The workflow then attaches
`stashly-extension-<version>-firefox-signed.xpi`, which installs permanently in Firefox and Zen.

1. Sign in to addons.mozilla.org with a Firefox account.
2. Open *Tools → Manage API Keys* (https://addons.mozilla.org/developers/addon/api/key/) and generate credentials.
3. In the GitHub repository, add two secrets under *Settings → Secrets and variables → Actions*:
   - `AMO_JWT_ISSUER`: the *JWT issuer*, which looks like `user:12345:67`
   - `AMO_JWT_SECRET`: the *JWT secret*

Without both secrets the signing step is skipped and the release carries only the two zips. The step:
- runs `web-ext sign --channel=unlisted` (web-ext 8.3.0, fetched with `npx` only for this step)
- uses the add-on ID in the manifest, `stashly@stashly.extension`; the first signing registers that ID to your account
- signs stable versions only. AMO allows each version number once, and a pre-release is built with its final number.
- does not stop the release if it fails. The release is then published without the `.xpi`, with a warning in the run.

Mozilla runs automatic checks before it signs, which usually takes a few minutes; `web-ext` waits for it. To check the
build against the same rules locally, run `npx web-ext@8.3.0 lint --source-dir dist/firefox` (it currently reports
no errors or warnings).

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | The server address and the recent stashes |
| `contextMenus` | *Send to Stashly* |
| Your server's host (asked at run time) | To call the Stashly API with your sign-in cookie. Nothing else is declared up front. The pattern has no port, because Firefox ignores a pattern with a port ([bug 1362809](https://bugzilla.mozilla.org/show_bug.cgi?id=1362809)). So access covers that host on any port. |
| `clipboardRead` (optional, asked the first time) | Only for the clipboard icon next to **Add**. Pasting into the box needs nothing. |

The extension does not read pages. It sends only what you choose to send, and only to your server. The full privacy
policy is in [PRIVACY.md](../PRIVACY.md); link to it from a store listing.

## Good to know

- **The clip list** shows the stash's 20 newest items (pinned ones first), each note with its own copy icon, which turns into a tick once copied. Files are
  listed by name only. Emoji names in clip titles, such as `:rocket:`, are shown as emoji; the stored title, search and
  copied text are unchanged. A secret note can be copied without being shown. The search box searches the whole stash on
  the server (`POST /api/stashes/:slug/query` with `{ search, limit: 20 }`, so the words stay out of addresses), a
  moment after you stop typing, and only 20 results come back. On a server older than this extension, `limit` is
  ignored and the whole list is downloaded, though still only 20 are shown.
- **Burn-after-reading notes** appear without their text. **Reveal**, then **Reveal and delete?**, fetches the text
  once and deletes the note for everyone, as on the stash page. Only full access can reveal; listing never uses a
  note up.
- **Where the popup was left** is kept in `storage.session`: the stash, search, half-typed text and scroll position.
  That storage is held in memory and cleared when the browser closes, so a draft is never written to disk. Passwords
  and revealed burn-after-reading text are never kept.
- In Firefox the popup can close when a file dialog opens. Drag the file onto the popup instead.
- A drop-box share link (`#drop=…`) or a read-only link (`#view=…`) should work too, though this is not yet tested.
  Open the link once in the same browser and the extension uses that cookie. A drop-box link can send but cannot show
  notes.

## Sign-in cookies from an extension (spike, November 2026)

A stash's sign-in cookie is `HttpOnly; SameSite=Strict`. The question was whether requests from the extension carry it.

**Chromium (tested on Edge 157, the same engine as Chrome)**: yes. With a host permission for the server:

| Test | Result |
| --- | --- |
| Unlock in a normal tab, then `fetch(…/latest, {credentials: 'include'})` from the service worker | 200, cookie sent |
| The same from an extension page (the popup) | 200, cookie sent |
| The extension calls `/unlock` itself | the `Set-Cookie` is stored, later extension requests are signed in |
| After that, a normal Stashly tab | also signed in (one cookie jar) |

Chromium treats a request from an extension with host permission for the URL as same-site, so Strict cookies go along.
No server change is needed for Chromium.

**Firefox (tested on Zen 1.24.1b, which is Firefox 159.0.1)**: yes, the same as Chromium. As documented since
Firefox 77 ([bug 1629436](https://bugzilla.mozilla.org/show_bug.cgi?id=1629436)), requests from extension pages and
background scripts count as first-party when the extension has host permission for the URL. The extension sets
`strict_min_version` 128. Two Firefox catches have shaped the code:

- A host pattern with a port is shown as granted but matches nothing. The CORS bypass and cookies then silently do not
  apply ([bug 2052000](https://bugzilla.mozilla.org/show_bug.cgi?id=2052000), a duplicate of 1362809). Fixed by
  requesting the host without a port.
- MV3 host permissions are not granted at install in Firefox. The options page asks for them when you save.

### Firefox checks

Run on Zen 1.24.1b (Firefox 159.0.1) with a fresh temporary profile, driven over WebDriver BiDi against
`PORT=3917 node src/app.js`. The extension was installed as a temporary add-on. Most checks used a test copy that has
the `127.0.0.1` host permission already granted, plus a small hook that opens its pages in tabs, because BiDi cannot
answer the permission prompt or open `moz-extension://` addresses. The extension code itself was unchanged.

| # | Check | Result |
| --- | --- | --- |
| 1 | The real extension loads with no console errors. The popup shows the setup step. No host access at install (only `storage` and `contextMenus`). | Passed |
| 2 | Options saves the server, verifies it, and access to `http://127.0.0.1/*` is in place | Passed. The real permission prompt was not clicked. |
| 3 | **Key check**: unlock in a normal tab, then `fetch(…/latest, {credentials: 'include'})` from the **background script** | Passed: 404 "No notes yet", not 401. The Strict cookie was sent. |
| 4 | The same from the **popup**; the popup sends to the locked stash without asking for the password | Passed |
| 5 | Cookies cleared → the popup asks for the password; a wrong password shows the error. Then it unlocks and retries the send. The normal tab and the background script are signed in by the cookie the extension got. | Passed |
| 6 | Open stash: add a note and see it in the list with its copy icon, drop a file (the CRLF bytes arrive intact), and the recent list is kept in order | Passed |
| 6 | Note list: 20 of 26 shown with the total; search waits for typing to stop and finds an older note on the server; no match and a cleared search; a burn note shows no text, the first click only asks, the second reveals it and the server deletes it | Passed |
| 6 | Pressing the copy icon (writing to the clipboard), the clipboard icon, dragging a real file from the desktop, the ↗ tab icon | Not run: these need a real click, and BiDi cannot send input to extension pages |
| 7 | Context menu: selection and link sent, the badge shows **OK**, and the submenu lists the recent stashes. <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> is bound to `_execute_action`. | Passed. The menu was not clicked by hand and the key was not pressed. |

So no server change is needed for Firefox either.

**Had a browser not sent the cookie**, this was the smallest server change. It is not needed now and is kept only as
a record. Let the API routes also accept the token in an `Authorization: Bearer <token>` header. That token is either
a share-link token (`view` or `drop`, checked with the same `linkTokenMatches` as `/redeem`), or a signed full-access
token returned in the `/unlock` response body when the request asks for it. `access()` in
`src/controllers/stashController.js` would check the header after the cookies. A header cannot be sent cross-site
without a CORS preflight, which Stashly does not answer, so CSRF stays closed.
