// Bringing clips in from a file (a Clipper backup or Stashly's own simple format, read in the page) and taking them out as a
// Clipper backup. The page reads the file, so the person can choose what to bring in; this part checks every clip again.
const { StashPart } = require('./part');
const { parseTitle, MAX_TITLE } = require('../../utils/title');
const { MAX_TAGS, MAX_TAG, tagsOf } = require('../../utils/tags');
const { contentOf } = require('./shared');
const { isSealed, parseSealedTitle } = require('../../utils/vault');

// A request carries at most this many clips (the page sends a big file in pieces)
const MAX_IMPORT = 500;

// A tag from another app is made to fit instead of refused: lower case, anything else becomes "-", cut to the length
function fitTag(raw) {
    if (typeof raw !== 'string') return '';
    const value = raw.trim().replace(/^#+/, '').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '');
    return Array.from(value).slice(0, MAX_TAG).join('').replace(/-+$/g, '');
}

function fitTags(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const tag = fitTag(raw);
        if (tag && !out.includes(tag)) out.push(tag);
        if (out.length === MAX_TAGS) break;
    }
    return out;
}

// When the clip was made: a valid time that is not in the far future, else null (the caller uses "now")
function whenOf(raw, now) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const at = new Date(raw);
    if (Number.isNaN(at.getTime())) return null;
    if (at.getFullYear() < 1990 || at.getTime() > now.getTime() + 24 * 3600 * 1000) return null;
    return at.toISOString();
}

class ImportController extends StashPart {
    // { items: [{ text, title?, tags?, pinned?, createdAt? }] } adds each as a note. Clips that cannot be added are counted by
    // the reason; the rest are added in the order given, oldest first, so the newest ends on top.
    importClips = (req, res) => {
        const stash = req.stash;
        const items = req.body && req.body.items;
        if (!Array.isArray(items) || !items.length || items.length > MAX_IMPORT) {
            return res.status(400).json({ error: `Send between 1 and ${MAX_IMPORT} clips at a time.` });
        }
        if (contentOf(stash) === 'files') return res.status(400).json({ error: 'This stash takes files only. Change that in Options > Organize first.' });
        const now = this.now();
        const skipped = { empty: 0, tooLong: 0, full: 0 };
        const rows = [];
        const room = Math.max(0, this.config.maxItemsPerStash - this.model.usage(stash.id).items);
        // A Vault stash: the page sealed every text, so the server only checks the shape and stores it as it came
        const vault = Boolean(stash.vault);
        for (const item of items) {
            if (vault) {
                const sealedText = item && item.text;
                if (typeof sealedText === 'string' && sealedText.length > this.config.maxNoteBytes) { skipped.tooLong++; continue; }
                if (!isSealed(sealedText, this.config.maxNoteBytes)) return res.status(400).json({ error: 'The notes of a Vault are sent sealed.', vault: true });
                if (rows.length >= room) { skipped.full++; continue; }
                const sealedTitle = parseSealedTitle(item.title);
                const tags = item.sealedTags;
                if (sealedTitle.error || (tags !== undefined && tags !== null && !(typeof tags === 'string' && /^v1\.[A-Za-z0-9_-]{38,4000}$/.test(tags)))) {
                    return res.status(400).json({ error: 'The notes of a Vault are sent sealed.', vault: true });
                }
                rows.push({
                    text: sealedText,
                    title: sealedTitle.value,
                    tags: [],
                    sealedTags: tags || null,
                    pinned: item.pinned === true,
                    createdAt: whenOf(item.createdAt, now) || now.toISOString(),
                });
                continue;
            }
            const raw = item && typeof item.text === 'string' ? item.text : '';
            // A lone carriage return (some apps) is a line break too
            const text = raw.replace(/\r\n?/g, '\n');
            if (!text.trim()) { skipped.empty++; continue; }
            if (Buffer.byteLength(text) > this.config.maxNoteBytes) { skipped.tooLong++; continue; }
            if (rows.length >= room) { skipped.full++; continue; }
            // A title that is too long is cut, not refused
            const title = parseTitle(typeof item.title === 'string' ? Array.from(item.title).slice(0, MAX_TITLE).join('') : undefined);
            rows.push({
                text,
                title: title.error ? null : title.value,
                tags: fitTags(item.tags),
                pinned: item.pinned === true,
                createdAt: whenOf(item.createdAt, now) || now.toISOString(),
            });
        }
        rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
        const added = rows.length ? this.model.importNotes(stash.id, rows) : 0;
        if (added) {
            // Open pages read the list again (the same call a tag rename makes)
            this.events.publish(stash.slug, 'tags-changed', {});
            this.audit('stash.imported', { req, stash, detail: { count: added } });
            this.trim(stash);
        }
        res.status(added ? 201 : 200).json({ added, skipped, items: this.model.usage(stash.id).items });
    };

    // The notes of the stash as a Clipper backup (Clipper for Android: lists with clippings). Each tag is a list; a clip goes in the
    // list of its first tag, and a clip with no tag in a list named after the stash. Files, and burn-after-reading notes (their text
    // is withheld until read), are left out.
    exportClipper = (req, res) => {
        const stash = req.stash;
        const now = this.now();
        const rows = this.model.listItems(stash.id, { now }).filter(row => row.kind === 'note' && !row.burn && typeof row.text === 'string');
        const lists = new Map();
        // Oldest first, so a list's position 0 is its oldest clip like the app writes it
        for (const row of rows.slice().reverse()) {
            const name = tagsOf(row)[0] || stash.slug;
            if (!lists.has(name)) lists.set(name, []);
            const ms = new Date(row.created_at).getTime();
            lists.get(name).push({
                title: row.title || '',
                contents: row.text,
                pinned: Boolean(row.pinned),
                position: lists.get(name).length,
                timestamp_ms: ms,
                timestamp: Math.floor(ms / 1000),
            });
        }
        const backup = {
            info: { platform: 'Stashly', platform_version: 1, package: 'fi.rojekti.clipper', application_version_code: 116, export_version: 3 },
            lists: Array.from(lists, ([name, clippings], index) => ({ name, position: index, clipboard: false, clippings })),
        };
        this.audit('stash.exported', { req, stash, detail: { format: 'clipper' } });
        res.set({
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${stash.slug}-clipper.json"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
        });
        res.send(JSON.stringify(backup));
    };
}

module.exports = { ImportController, MAX_IMPORT, fitTags, whenOf };
