// Restoring stashes from a zip made by Export (home page > Export, one folder per stash with stash.json, notes/ and files/; a single
// stash's own export zip works too). Two steps, so the person can look before anything changes:
//   1. POST /api/me/restore  the zip as the request body. It is kept in a temp file, read (never held whole), and the answer lists the
//      stashes in it: how much each holds, and whether its name is already taken.
//   2. POST /api/me/restore/:id  { stashes: [{ key, action, name? }] }: for each stash, 'create' (the name is free), 'add' (into the
//      existing stash of that name, only with full access to it), 'copy' (a new stash under another name) or 'skip'.
//
// A stash made here belongs to the person, is private (a backup holds neither the password nor who it was shared with) and follows
// their usual rules for a new stash (expiry, assistants). Every note and file passes the checks a normal upload does: the size of a
// note, the file types the stash takes, and the limits of the stash and the server; what does not is counted by reason and left out.
// Adding into a stash that already holds an item (same text and time, or same file name, size and time) does not repeat it, so
// restoring the same backup twice changes nothing.
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { generateLinkToken } = require('../utils/token');
const { parseSlug, MAX_LENGTH } = require('../utils/slug');
const { ZipFile, ZipError } = require('../utils/zipReader');
const { deriveTitle, parseTitle, MAX_TITLE } = require('../utils/title');
const { fitTags, whenOf } = require('./stash/importController');
const { contentOf } = require('./stash/shared');

const KEEP_MS = 30 * 60 * 1000; // a zip that was sent waits this long for the person to decide
const MAX_STASHES = 500;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_ADDITIONS = 50; // names tried when looking for a free one

class RestoreController {
    constructor({ model, users, stashes, readable, config, now = () => new Date(), audit }) {
        this.model = model;
        this.users = users;
        this.stashes = stashes; // the stash controller: its rules for creating, limits and file types are used as they are
        this.readable = readable; // user -> [{ row, owned, role }], what the person can open
        this.config = config;
        this.now = now;
        this.audit = audit;
        this.staged = new Map(); // id -> { userId, tmp, zip, stashes, timer }
    }

    // ---- what waits for a decision ----

    drop(id) {
        const staged = this.staged.get(id);
        if (!staged) return;
        clearTimeout(staged.timer);
        this.staged.delete(id);
        this.model.files.discard(staged.tmp);
    }

    dropOf(userId) {
        for (const [id, staged] of this.staged) if (staged.userId === userId) this.drop(id);
    }

    find(req) {
        const staged = this.staged.get(String(req.params.id || ''));
        return staged && staged.userId === req.user.id ? staged : null;
    }

    // ---- names ----

    taken(slug) {
        return Boolean(this.model.findBySlug(slug)) || this.stashes.nameReserved(slug);
    }

    // The first free name for a copy: NAME-2, NAME-3...
    freeName(slug) {
        for (let n = 2; n < MAX_ADDITIONS + 2; n++) {
            const suffix = `-${n}`;
            const candidate = `${slug.slice(0, MAX_LENGTH - suffix.length)}${suffix}`;
            if (!parseSlug(candidate).error && !this.taken(candidate)) return candidate;
        }
        return `${slug.slice(0, MAX_LENGTH - 7)}-${crypto.randomBytes(3).toString('hex')}`;
    }

    // Stashes this person can add to: full access (their own, or shared with them to edit)
    editable(user) {
        return new Set(this.readable(user).filter(found => found.role === 'full').map(found => found.row.slug));
    }

    // ---- step 1: the zip arrives and is read ----

    upload = async (req, res) => {
        const max = this.config.maxTotalBytes;
        let received;
        try {
            received = await this.model.files.receive(req, max);
        } catch (err) {
            if (err.code === 'TOO_LARGE') {
                res.set('Connection', 'close');
                return res.status(413).json({ error: `A backup can be at most ${Math.round(max / 1048576)} MB.` });
            }
            if (!res.headersSent && !res.destroyed) return res.status(400).json({ error: 'The upload was interrupted.' });
            return;
        }
        try {
            const zip = await ZipFile.open(received.tmp);
            const found = await this.readManifests(zip);
            if (!found.length) {
                this.model.files.discard(received.tmp);
                return res.status(400).json({ error: 'This zip has no stash in it. Use a zip made with Export on the home page (or a stash\'s own Export > Everything).' });
            }
            this.dropOf(req.user.id);
            const id = generateLinkToken();
            const timer = setTimeout(() => this.drop(id), KEEP_MS);
            timer.unref();
            this.staged.set(id, { userId: req.user.id, tmp: received.tmp, zip, stashes: new Map(found.map(item => [item.key, item])), timer });
            res.json(this.describe(id, req, found));
        } catch (err) {
            this.model.files.discard(received.tmp);
            if (err instanceof ZipError) return res.status(400).json({ error: err.message });
            throw err;
        }
    };

    // Every stash.json in the zip, at the top or one folder down, with what it lists (checked against what the zip really holds)
    async readManifests(zip) {
        const found = [];
        for (const [name, entry] of zip.entries) {
            const match = /^(?:([^/]+)\/)?stash\.json$/.exec(name);
            if (!match) continue;
            let manifest;
            try {
                manifest = JSON.parse((await zip.buffer(entry, MAX_MANIFEST_BYTES)).toString('utf8'));
            } catch {
                continue;
            }
            if (!manifest || typeof manifest !== 'object' || typeof manifest.slug !== 'string' || !Array.isArray(manifest.items)) continue;
            const prefix = match[1] ? `${match[1]}/` : '';
            const items = { notes: [], files: [], burn: 0, missing: 0 };
            let bytes = 0;
            for (const item of manifest.items) {
                if (!item || typeof item !== 'object') continue;
                if (item.skipped) { if (item.burn) items.burn++; else items.missing++; continue; }
                const entryOf = typeof item.path === 'string' ? zip.entries.get(prefix + item.path) : null;
                if (!entryOf) { items.missing++; continue; }
                if (item.kind === 'note') items.notes.push({ item, entry: entryOf });
                else if (item.kind === 'file') items.files.push({ item, entry: entryOf });
                bytes += entryOf.size;
            }
            found.push({ key: prefix || '/', prefix, slug: manifest.slug, manifest, ...items, bytes });
            if (found.length > MAX_STASHES) throw new ZipError(`This zip holds more than ${MAX_STASHES} stashes. Restore it in smaller backups.`);
        }
        return found.sort((a, b) => (a.slug < b.slug ? -1 : 1));
    }

    describe(id, req, found) {
        const editable = this.editable(req.user);
        const ttl = this.config.ttlOptions.find(option => option.key === this.stashes.defaultTtlFor(req));
        return {
            id,
            keepMinutes: Math.round(KEEP_MS / 60000),
            canCreate: Boolean(this.stashes.canCreate(req)),
            expiry: ttl ? ttl.label : null,
            stashes: found.map(item => {
                const parsed = parseSlug(item.slug);
                const taken = Boolean(parsed.error) || this.taken(parsed.slug);
                return {
                    key: item.key,
                    slug: item.slug,
                    notes: item.notes.length,
                    files: item.files.length,
                    skippedBurn: item.burn,
                    missing: item.missing,
                    bytes: item.bytes,
                    invalid: parsed.error || null,
                    exists: !parsed.error && Boolean(this.model.findBySlug(parsed.slug)),
                    taken,
                    canAdd: !parsed.error && editable.has(parsed.slug),
                    suggestion: taken ? this.freeName(parsed.slug || 'restored-stash') : parsed.slug,
                };
            }),
        };
    }

    cancel = (req, res) => {
        const staged = this.find(req);
        if (staged) this.drop(req.params.id);
        res.json({ ok: true });
    };

    // ---- step 2: do what the person chose ----

    commit = async (req, res) => {
        const staged = this.find(req);
        if (!staged) return res.status(404).json({ error: 'That backup is no longer waiting here. Choose the zip again.' });
        const chosen = req.body && Array.isArray(req.body.stashes) ? req.body.stashes : null;
        if (!chosen || !chosen.length) return res.status(400).json({ error: 'Choose what to restore.' });
        const editable = this.editable(req.user);
        const plan = [];
        const names = new Set();
        let creating = 0;
        for (const pick of chosen) {
            const item = pick && typeof pick.key === 'string' ? staged.stashes.get(pick.key) : null;
            if (!item) return res.status(400).json({ error: 'One of those stashes is not in the zip.' });
            if (plan.some(p => p.item === item)) return res.status(400).json({ error: 'A stash is listed twice.' });
            if (pick.action === 'skip') continue;
            const parsed = parseSlug(item.slug);
            let target;
            if (pick.action === 'add') {
                if (parsed.error || !editable.has(parsed.slug)) return res.status(400).json({ error: `You cannot add to "${item.slug}": it is not yours to change.` });
                target = { existing: parsed.slug };
            } else if (pick.action === 'create' || pick.action === 'copy') {
                const asked = pick.action === 'create' ? item.slug : pick.name;
                const name = parseSlug(asked);
                if (name.error) return res.status(400).json({ error: `"${asked || ''}": ${name.error}`, key: pick.key });
                if (this.taken(name.slug)) return res.status(409).json({ error: `The name "${name.slug}" is taken. Pick another for the copy.`, key: pick.key });
                if (names.has(name.slug)) return res.status(400).json({ error: `Two stashes would get the name "${name.slug}".`, key: pick.key });
                names.add(name.slug);
                creating++;
                target = { create: name.slug };
            } else {
                return res.status(400).json({ error: 'Say what to do with each stash: create, add, copy or skip.' });
            }
            plan.push({ item, target });
        }
        if (!plan.length) { this.drop(req.params.id); return res.json({ results: [] }); }
        if (creating) {
            if (!this.stashes.canCreate(req)) return res.status(403).json({ error: 'You cannot create stashes on this server.' });
            if (this.model.countStashes() + creating > this.config.maxStashes) return res.status(503).json({ error: 'This server has reached its limit of stashes.' });
        }
        const results = [];
        for (const { item, target } of plan) {
            try {
                results.push(await this.restoreOne(req, staged.zip, item, target));
            } catch (err) {
                if (!(err instanceof ZipError)) console.error('Restore failed:', err && err.message);
                results.push({ key: item.key, from: item.slug, error: err instanceof ZipError ? err.message : 'Something went wrong with this stash.' });
            }
        }
        this.drop(req.params.id);
        this.audit('user.restored', { req, actor: 'user', detail: { user: req.user.id, stashes: results.filter(r => !r.error).length, failed: results.filter(r => r.error).length } });
        res.json({ results });
    };

    // A new stash for the person: theirs, private, with their usual expiry and assistant setting
    createFor(req, slug) {
        const now = this.now();
        const ttl = this.config.ttlOptions.find(option => option.key === this.stashes.defaultTtlFor(req));
        const stash = this.model.createStash({ slug, ttlMs: ttl ? ttl.ms : null, ownerId: req.user.id, now });
        this.model.setPrivate(stash.id, true);
        if (this.users.getMcpDefault(req.user.id)) this.model.setMcp(stash.id, { access: true, hideSensitive: true });
        this.users.follow(req.user.id, stash.id, { role: 'full', salt: stash.password_salt, version: stash.session_version || 0, viewHash: null }, now);
        this.audit('stash.created', { req, stash, detail: { password: false, ttl: ttl ? ttl.key : null, owned: true, via: 'restore' } });
        return this.model.findBySlug(slug);
    }

    async restoreOne(req, zip, item, target) {
        const now = this.now();
        const created = Boolean(target.create);
        const stash = created ? this.createFor(req, target.create) : this.model.findBySlug(target.existing);
        if (!stash) throw new ZipError('That stash is gone.');
        const content = contentOf(stash);
        const skipped = { empty: 0, tooLong: 0, full: 0, tooBig: 0, refused: 0, already: 0, missing: item.missing, burn: item.burn };

        // What is there already (adding into an existing stash): the same note or file is not repeated
        const present = new Set();
        if (!created) {
            for (const row of this.model.listItems(stash.id, { now })) {
                if (row.kind === 'note' && !row.burn) present.add(`n\n${row.created_at}\n${row.text}`);
                else if (row.kind === 'file') present.add(`f\n${row.created_at}\n${row.file_name}\n${row.file_size}`);
            }
        }

        // Notes, oldest first, so the newest ends on top (like an import)
        const rows = [];
        if (content === 'files') skipped.refused += item.notes.length;
        else {
            let room = Math.max(0, this.config.maxItemsPerStash - this.model.usage(stash.id).items);
            for (const { item: meta, entry } of item.notes) {
                if (entry.size > this.config.maxNoteBytes) { skipped.tooLong++; continue; }
                const text = (await zip.buffer(entry, this.config.maxNoteBytes)).toString('utf8');
                if (!text.trim()) { skipped.empty++; continue; }
                const createdAt = whenOf(meta.createdAt, now) || now.toISOString();
                if (present.has(`n\n${createdAt}\n${text}`)) { skipped.already++; continue; }
                if (rows.length >= room) { skipped.full++; continue; }
                const wanted = typeof meta.title === 'string' ? Array.from(meta.title).slice(0, MAX_TITLE).join('') : undefined;
                const title = parseTitle(wanted);
                rows.push({
                    text,
                    // A title that is only the first words of the note was made up by the export: it is made up again
                    title: title.error || !title.value || title.value === deriveTitle(text) || (meta.secret && title.value === 'Secret note') ? null : title.value,
                    tags: fitTags(meta.tags),
                    pinned: meta.pinned === true,
                    secret: meta.secret === true,
                    createdAt,
                    editedAt: whenOf(meta.editedAt, now),
                });
            }
            rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
            if (rows.length) this.model.restoreNotes(stash.id, rows);
        }

        // Files, one at a time: each is written to a temp file, judged by its first bytes like an upload, then made an item
        let files = 0;
        if (content === 'notes') skipped.refused += item.files.length;
        else {
            for (const { item: meta, entry } of item.files) {
                const createdAt = whenOf(meta.createdAt, now) || now.toISOString();
                const name = typeof meta.fileName === 'string' ? meta.fileName : '';
                if (!entry.size) { skipped.empty++; continue; }
                if (present.has(`f\n${createdAt}\n${name}\n${entry.size}`)) { skipped.already++; continue; }
                if (entry.size > this.config.maxFileBytes) { skipped.tooBig++; continue; }
                const problem = this.stashes.limitProblem(stash, { file: true, size: entry.size });
                if (problem) { skipped.full++; continue; }
                this.model.files.ensure();
                const tmp = path.join(this.model.files.tmpDir, crypto.randomBytes(12).toString('hex'));
                try {
                    await zip.toFile(entry, tmp);
                    const head = Buffer.alloc(8192);
                    const handle = await fs.promises.open(tmp, 'r');
                    let read = 0;
                    try { read = (await handle.read(head, 0, head.length, 0)).bytesRead; } finally { await handle.close(); }
                    const wantedTitle = typeof meta.title === 'string' && meta.title !== name ? Array.from(meta.title).slice(0, MAX_TITLE).join('') : undefined;
                    const info = this.stashes.files.fileMeta({ stash, rawName: name, rawTitle: wantedTitle, head: head.subarray(0, read), nameError: 'A file in the backup has no name.' });
                    if (info.error) { skipped.refused++; continue; }
                    const row = this.model.addFile(stash.id, { fileName: info.fileName, fileType: info.mime, tmp, size: entry.size, title: info.title }, new Date(createdAt));
                    this.model.restoreItemMeta(stash.id, row.id, { pinned: meta.pinned === true, tags: fitTags(meta.tags), editedAt: whenOf(meta.editedAt, now) });
                    files++;
                } finally {
                    // Does nothing once the file has been moved into the file store
                    this.model.files.discard(tmp);
                }
            }
        }
        // Open pages read the list again
        if (rows.length || files) this.stashes.events.publish(stash.slug, 'tags-changed', {});
        return { key: item.key, from: item.slug, slug: stash.slug, created, notes: rows.length, files, skipped };
    }
}

module.exports = { RestoreController };
