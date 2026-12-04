// Tags on clips (one clip, or renamed and deleted across the whole stash), and moving or copying clips to another stash.
const { StashPart } = require('./part');
const { parseTag, parseTags } = require('../../utils/tags');
const { MAX_BULK, contentOf } = require('./shared');

class TagController extends StashPart {
    // A clip's tags: { tags: [...] } replaces them (an empty list clears them). Like pinning, tagging is not an edit.
    setTags = (req, res) => {
        const stash = req.stash;
        const id = Number(req.params.id);
        // A Vault note's tags are sealed in the browser: the server stores that one text and never sees a tag name
        if (stash.vault) return this.setSealedTags(req, res);
        const tags = parseTags(req.body && req.body.tags);
        if (tags.error) return res.status(400).json({ error: tags.error, field: 'tags' });
        const row = Number.isInteger(id) ? this.model.getLiveItem(stash.id, id, this.now()) : null;
        const updated = row ? this.model.setTags(stash.id, id, tags.value) : null;
        if (!updated) return res.status(404).json({ error: 'Item not found.' });
        const item = this.presentItem(stash.slug, updated);
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    };

    setSealedTags(req, res) {
        const stash = req.stash;
        const id = Number(req.params.id);
        const sealed = req.body && req.body.sealedTags;
        const empty = sealed === null || sealed === '';
        if (!empty && !(typeof sealed === 'string' && /^v1\.[A-Za-z0-9_-]{38,4000}$/.test(sealed))) {
            return res.status(400).json({ error: 'The tags of a Vault note are sent sealed.', field: 'tags', vault: true });
        }
        const row = Number.isInteger(id) ? this.model.getLiveItem(stash.id, id, this.now()) : null;
        const updated = row ? this.model.setSealedTags(stash.id, id, empty ? null : sealed) : null;
        if (!updated) return res.status(404).json({ error: 'Item not found.' });
        const item = this.presentItem(stash.slug, updated);
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    }

    // ---- tags across the stash (Options > Organize) ----

    tagList(stash) {
        return this.model.tagCounts(stash.id, this.now()).map(entry => ({ name: entry.tag, count: entry.count }));
    }

    // { from, to }: renames a tag on every clip that has it. A clip that already has the new name just loses the old one.
    renameTag = (req, res) => {
        const stash = req.stash;
        const from = parseTag(req.body && req.body.from);
        const to = parseTag(req.body && req.body.to);
        if (from.error) return res.status(400).json({ error: from.error, field: 'from' });
        if (to.error) return res.status(400).json({ error: to.error, field: 'to' });
        if (from.value === to.value) return res.status(400).json({ error: 'That is already its name.', field: 'to' });
        const changed = this.model.renameTag(stash.id, from.value, to.value);
        if (!changed) return res.status(404).json({ error: 'No clip has that tag.', field: 'from' });
        this.events.publish(stash.slug, 'tags-changed', {});
        this.audit('stash.tags_changed', { req, stash, detail: { action: 'rename', clips: changed } });
        res.json({ changed, tags: this.tagList(stash) });
    };

    // Removes a tag from every clip that has it (the clips stay)
    deleteTag = (req, res) => {
        const stash = req.stash;
        const tag = parseTag(req.params.name);
        if (tag.error) return res.status(400).json({ error: tag.error });
        const changed = this.model.deleteTag(stash.id, tag.value);
        if (!changed) return res.status(404).json({ error: 'No clip has that tag.' });
        this.events.publish(stash.slug, 'tags-changed', {});
        this.audit('stash.tags_changed', { req, stash, detail: { action: 'delete', clips: changed } });
        res.json({ changed, tags: this.tagList(stash) });
    };

    // ---- moving and copying clips to another stash of yours ----
    // { ids, to, copy? }. The person must be signed in and own the target stash (a guest cannot prove they own another one).
    // Move keeps each clip's id (a file keeps its bytes), copy makes new items. Clips that cannot go (gone, a burn note being
    // copied, a kind the target does not take) are listed under skipped; if the target would pass a limit nothing is moved.
    moveClips = (req, res) => {
        const stash = req.stash;
        const body = req.body || {};
        if (!req.user) return res.status(403).json({ error: 'Sign in to move clips to a stash of yours.' });
        const ids = body.ids;
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_BULK || !ids.every(id => Number.isInteger(id) && id > 0)) {
            return res.status(400).json({ error: `Send between 1 and ${MAX_BULK} clip ids.` });
        }
        const copy = body.copy === true;
        const now = this.now();
        const target = typeof body.to === 'string' ? this.model.findBySlug(body.to.trim().toLowerCase()) : null;
        if (!target || (target.expires_at && target.expires_at <= now.toISOString())) return res.status(404).json({ error: 'There is no such stash (it may have expired).', field: 'to' });
        if (target.id === stash.id) return res.status(400).json({ error: 'Pick a different stash.', field: 'to' });
        if (!this.ownedBy(req.user, target)) return res.status(403).json({ error: 'You can only move clips to a stash you own.', field: 'to' });

        const takes = contentOf(target);
        const rows = [];
        const skipped = [];
        for (const id of Array.from(new Set(ids))) {
            const row = this.model.getLiveItem(stash.id, id, now);
            if (!row) skipped.push({ id, reason: 'gone' });
            else if (copy && row.burn) skipped.push({ id, reason: 'burn' });
            else if ((row.kind === 'file' && takes === 'notes') || (row.kind === 'note' && takes === 'files')) skipped.push({ id, reason: 'kind' });
            else rows.push(row);
        }
        if (!rows.length) return res.json({ moved: [], copied: [], skipped, target: target.slug });
        // The place they have now, top first, is the place they keep
        rows.sort((a, b) => (b.sort_order - a.sort_order) || (b.id - a.id));

        const usage = this.model.usage(target.id);
        const files = rows.filter(row => row.kind === 'file');
        const bytes = files.reduce((sum, row) => sum + row.file_size, 0);
        const c = this.config;
        if (usage.items + rows.length > c.maxItemsPerStash) return res.status(413).json({ error: `${target.slug} would pass its ${c.maxItemsPerStash} items. Nothing was moved.` });
        if (usage.files + files.length > c.maxFilesPerStash) return res.status(413).json({ error: `${target.slug} can hold ${c.maxFilesPerStash} files. Nothing was moved.` });
        if (usage.bytes + bytes > c.maxStashBytes) return res.status(413).json({ error: `${target.slug} would pass its ${Math.round(c.maxStashBytes / 1048576)} MB limit. Nothing was moved.` });
        if (copy && this.model.totalBytes() + bytes > c.maxTotalBytes) return res.status(507).json({ error: 'The server is out of file space. Nothing was copied.' });

        const order = rows.map(row => row.id);
        if (copy) {
            const made = this.model.copyItems(stash.id, target.id, order);
            made.forEach(row => this.events.publish(target.slug, 'item-added', this.presentItem(target.slug, row)));
            this.audit('items.copied', { req, stash, detail: { count: made.length } });
            return res.json({ moved: [], copied: made.map(row => row.id), skipped, target: target.slug });
        }
        this.model.moveItems(stash.id, target.id, order);
        for (const row of rows) {
            this.events.publish(stash.slug, 'item-deleted', { id: row.id });
            this.events.publish(target.slug, 'item-added', this.presentItem(target.slug, this.model.getItem(target.id, row.id)));
        }
        this.audit('items.moved', { req, stash, detail: { count: rows.length } });
        res.json({ moved: order, copied: [], skipped, target: target.slug });
    };
}

module.exports = { TagController };
