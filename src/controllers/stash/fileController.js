// Files in a stash: single and resumable uploads, downloads (with byte ranges), thumbnails, zip listings and the export.
const { StashPart } = require('./part');
const crypto = require('crypto');
const { pipeline } = require('stream');
const { detectFile, detectThumb, cleanFileName, extensionProblem } = require('../../utils/fileType');
const { parseTitle } = require('../../utils/title');
const { listZipFile } = require('../../utils/zip');
const { ZipWriter } = require('../../utils/zipWriter');
const { planExport, writeEntries } = require('../../utils/stashExport');
const { fileTypesOf } = require('./shared');
const { isSealed, parseSealedTitle, hasFileMagic } = require('../../utils/vault');

// A drop-box link may attach a thumbnail only to an image it has just uploaded: while the image has none, and for this
// long after the item was made. Full access may attach or replace a thumbnail at any time.
const THUMB_DROP_WINDOW_MS = 5 * 60 * 1000;

// "bytes=START-END", "bytes=START-" or "bytes=-SUFFIX" for one range. Returns { start, end }, 'invalid', or null when
// there is no range to honour (no header, or several ranges, which are served whole).
function parseRange(header, size) {
    if (typeof header !== 'string') return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match || (match[1] === '' && match[2] === '')) return header.startsWith('bytes=') && header.includes(',') ? null : 'invalid';
    let start;
    let end;
    if (match[1] === '') {
        const suffix = Number(match[2]);
        if (suffix === 0) return 'invalid';
        start = Math.max(0, size - suffix);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    }
    if (start >= size || start > end) return 'invalid';
    return { start, end };
}

class FileController extends StashPart {
    // Receives the upload's body into the file store as it arrives (never held in memory), and leaves it on req.upload.
    // Runs after the checks that can refuse an upload without reading it (role, content kind, Content-Length).
    receiveFile = async (req, res, next) => {
        try {
            req.upload = await this.model.files.receive(req, this.config.maxFileBytes);
        } catch (err) {
            if (err.code === 'TOO_LARGE') {
                // The rest of the body is not read: close the connection once this answer is sent
                res.set('Connection', 'close');
                return res.status(413).json({ error: `A file can be at most ${Math.round(this.config.maxFileBytes / 1048576)} MB.` });
            }
            // The client went away part way: there is nobody to answer, but make sure nothing is left hanging
            if (!res.headersSent && !res.destroyed) return res.status(400).json({ error: 'The upload was interrupted.' });
            return;
        }
        next();
    };

    addFile = (req, res) => {
        const upload = req.upload;
        try {
            this.storeUpload(req, res, upload);
        } finally {
            // Does nothing once the upload has been moved into the file store
            this.model.files.discard(upload.tmp);
        }
    };

    // The rules about what a file is called and may be, shared by the single-request upload and the start of a resumable
    // one so they cannot drift apart. With `head` (the first bytes) the type is detected from the content; without it
    // (a resumable upload that has not sent anything yet) only the extension can be judged, and the content is checked
    // when the upload completes. Returns { fileName, mime, title } or { status, error, field? }.
    fileMeta({ stash, rawName, rawTitle, head = null, nameError }) {
        // A Vault file is encrypted in the page: its name arrives sealed, its bytes start with the vault file marker, and the server
        // can judge nothing else about it (not its type, not its content)
        if (stash.vault) {
            if (!isSealed(rawName, 1500)) return { status: 400, error: 'The name of a file in a Vault is sent sealed.', vault: true };
            if (head && !hasFileMagic(head)) return { status: 415, error: 'Files in a Vault are sent encrypted.', vault: true };
            const sealedTitle = parseSealedTitle(rawTitle);
            if (sealedTitle.error) return { status: 400, error: sealedTitle.error, field: 'title' };
            return { fileName: rawName, mime: 'application/octet-stream', title: sealedTitle.value };
        }
        const fileName = cleanFileName(rawName);
        if (!fileName) return { status: 400, error: nameError };

        const mode = fileTypesOf(stash, this.config);
        let mime = null;
        if (head) {
            // File types are recognised from the first bytes, which is all that was kept in memory
            const detected = detectFile(fileName, head, mode);
            if (detected.error) return { status: 415, error: detected.error };
            mime = detected.mime;
        } else {
            const refused = extensionProblem(fileName, mode);
            if (refused) return { status: 415, error: refused };
        }

        const title = parseTitle(rawTitle);
        if (title.error) return { status: 400, error: title.error, field: 'title' };
        return { fileName, mime, title: title.value };
    }

    storeUpload(req, res, { tmp, size, head }) {
        const stash = req.stash;
        if (!size) return res.status(400).json({ error: 'The file is empty.' });

        let rawName = req.get('x-file-name') || '';
        try {
            rawName = decodeURIComponent(rawName);
        } catch {
            // keep the raw header value
        }
        // An optional title, in the X-Title header (URI-encoded, like the name)
        let rawTitle = req.get('x-title');
        if (rawTitle !== undefined) {
            try {
                rawTitle = decodeURIComponent(rawTitle);
            } catch {
                // keep the raw header value
            }
        }
        const meta = this.fileMeta({ stash: req.stash, rawName, rawTitle, head, nameError: 'The file needs a name (X-File-Name header).' });
        if (meta.error) return res.status(meta.status).json({ error: meta.error, ...(meta.field ? { field: meta.field } : {}), ...(meta.vault ? { vault: true } : {}) });

        const problem = this.limitProblem(stash, { file: true, size });
        if (problem) return res.status(problem.status).json({ error: problem.error });

        this.commitFile(req, res, { fileName: meta.fileName, mime: meta.mime, title: meta.title, tmp, size });
    }

    // Makes the finished upload an item and does everything that follows a new file: the counters, the live event, "keep
    // the last N". The same for a single request and a completed resumable upload (uploadId: the upload that ends here).
    commitFile(req, res, { fileName, mime, title, tmp, size, uploadId = null }) {
        const stash = req.stash;
        const row = this.model.addFile(stash.id, { fileName, fileType: mime, tmp, size, title, uploadId }, this.now());
        this.metrics.inc('stashly_uploads_total');
        this.metrics.inc('stashly_uploaded_bytes_total', [], size);
        const item = this.presentItem(stash.slug, row);
        this.events.publish(stash.slug, 'item-added', this.withOrigin(item, req));
        this.trim(stash);
        res.status(201).json(item);
    }

    // ---- resumable (chunked) uploads ----
    // A big file survives a bad connection: it is started with POST .../uploads (all the checks that need no bytes run
    // then), sent in pieces with PATCH (each at the offset the server expects), and made an item with .../complete.
    // The bytes wait in a partial file in the file store's tmp/; the database row only records who started it.

    // The upload ids that have a piece (or the end) being handled right now: a second request for the same upload is
    // refused (409) instead of interleaving with it
    uploadLocks = new Set();

    // Finds the upload in the URL for this stash. An id of another stash is as good as unknown, and a drop-box visitor
    // only reaches uploads started with a drop-box link (so a link cannot poke at uploads of full access).
    uploadOf = (req, res, next) => {
        const id = String(req.params.id || '');
        const row = /^[A-Za-z0-9_-]{16,64}$/.test(id) ? this.model.getUpload(req.stash.id, id) : null;
        if (!row || (req.role === 'drop' && row.role !== 'drop')) return res.status(404).json({ error: 'That upload does not exist (any more).' });
        req.openUpload = row;
        next();
    };

    // How far an upload really got: the partial file is the truth (the database only copies it). While a piece is being
    // written the last whole piece counts, never the middle of one. Null when the file is gone (the upload is dropped).
    uploadOffset(row) {
        if (this.uploadLocks.has(row.id)) return row.received;
        const size = this.model.files.partSize(row.id);
        if (size === null || size > row.size) {
            this.model.dropUploads([row.id]);
            return null;
        }
        if (size !== row.received) this.model.setUploadProgress(row.id, size, new Date(row.last_activity));
        return size;
    }

    describeUpload(row, offset) {
        return { id: row.id, offset, size: row.size, chunkSize: this.config.maxChunkBytes };
    }

    createUpload = (req, res) => {
        const stash = req.stash;
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        if (typeof body.name !== 'string') return res.status(400).json({ error: 'Send the file name as "name".', field: 'name' });
        const size = body.size;
        if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
            return res.status(400).json({ error: 'Send the file size in bytes as "size".', field: 'size' });
        }
        if (!size) return res.status(400).json({ error: 'The file is empty.', field: 'size' });
        if (body.title !== undefined && body.title !== null && typeof body.title !== 'string') {
            return res.status(400).json({ error: 'The title must be text.', field: 'title' });
        }

        const meta = this.fileMeta({ stash: req.stash, rawName: body.name, rawTitle: body.title, nameError: 'The file needs a name.' });
        if (meta.error) return res.status(meta.status).json({ error: meta.error, ...(meta.field ? { field: meta.field } : {}), ...(meta.vault ? { vault: true } : {}) });
        if (size > this.config.maxFileBytes) {
            return res.status(413).json({ error: `A file can be at most ${Math.round(this.config.maxFileBytes / 1048576)} MB.`, field: 'size' });
        }
        // The same limits as a single upload (items, files, stash space, server space), checked against the declared size
        const problem = this.limitProblem(stash, { file: true, size });
        if (problem) return res.status(problem.status).json({ error: problem.error });
        // Many open uploads must not be able to fill the disk together: what they declared counts against the server's space
        if (this.model.totalBytes() + this.model.reservedBytes() + size > this.config.maxTotalBytes) {
            return res.status(507).json({ error: 'The server is out of file space. Try again later.' });
        }
        if (this.model.countUploads(stash.id) >= this.config.maxOpenUploads) {
            return res.status(429).json({ error: `This stash already has ${this.config.maxOpenUploads} unfinished uploads. Finish or cancel one first.` });
        }
        if (this.model.countUploads() >= this.config.maxOpenUploadsServer) {
            return res.status(429).json({ error: 'The server has too many unfinished uploads right now. Try again later.' });
        }

        const id = crypto.randomBytes(24).toString('base64url');
        const row = this.model.createUpload({ id, stashId: stash.id, role: req.role, name: meta.fileName, title: meta.title, size }, this.now());
        res.status(201)
            .set('Location', `/api/stashes/${stash.slug}/uploads/${id}`)
            .set('Upload-Offset', '0')
            .json(this.describeUpload(row, 0));
    };

    // Where the upload stands: the point a client resumes from (also the Upload-Offset header, which HEAD sends alone)
    getUpload = (req, res) => {
        const row = req.openUpload;
        const offset = this.uploadOffset(row);
        if (offset === null) return res.status(404).json({ error: 'That upload does not exist (any more).' });
        res.set({ 'Upload-Offset': String(offset), 'Upload-Length': String(row.size) });
        res.json(this.describeUpload(row, offset));
    };

    // Refuses a piece from its Content-Length before any of the body is read
    checkChunkSize = (req, res, next) => {
        const length = Number(req.headers['content-length']);
        if (Number.isFinite(length) && length > this.config.maxChunkBytes) {
            res.set('Connection', 'close');
            return res.status(413).json({ error: `A piece can be at most ${Math.round(this.config.maxChunkBytes / 1024)} KB.` });
        }
        next();
    };

    // One piece. It is received into its own tmp file (never more than one piece is held, and never in memory) and is
    // appended to the partial file only when it arrived whole, so a piece cut off half way changes nothing: the offset
    // stays at the last whole piece and the client sends that piece again.
    patchUpload = async (req, res) => {
        const row = req.openUpload;
        if (this.uploadLocks.has(row.id)) {
            return res.status(409).json({ error: 'Another piece of this upload is still being received.', busy: true, offset: row.received });
        }
        this.uploadLocks.add(row.id);
        let piece = null;
        try {
            const offset = this.uploadOffset(row);
            if (offset === null) return res.status(404).json({ error: 'That upload does not exist (any more).' });
            const given = req.get('upload-offset');
            if (given === undefined || !/^\d{1,16}$/.test(given)) {
                return res.status(400).json({ error: 'Send the Upload-Offset header: the offset this piece starts at.', offset });
            }
            if (Number(given) !== offset) {
                return res.status(409).set('Upload-Offset', String(offset)).json({ error: 'That is not where this upload stands. Continue at the offset given.', offset });
            }
            const room = row.size - offset;
            const limit = Math.min(this.config.maxChunkBytes, room);
            const length = Number(req.headers['content-length']);
            if (room <= 0 || (Number.isFinite(length) && length > room)) {
                res.set('Connection', 'close');
                return res.status(413).json({ error: 'This piece goes past the size the upload declared.', offset });
            }
            if (Number.isFinite(length) && length === 0) return res.status(400).json({ error: 'The piece is empty.', offset });

            try {
                piece = await this.model.files.receive(req, limit);
            } catch (err) {
                if (err.code === 'TOO_LARGE') {
                    res.set('Connection', 'close');
                    const error = room < this.config.maxChunkBytes ? 'This piece goes past the size the upload declared.' : `A piece can be at most ${Math.round(this.config.maxChunkBytes / 1024)} KB.`;
                    return res.status(413).json({ error, offset });
                }
                // The client went away part way: nothing was kept, and there is nobody to answer
                if (!res.headersSent && !res.destroyed) return res.status(400).json({ error: 'The piece was interrupted. Ask for the offset and send it again.', offset });
                return;
            }
            if (!piece.size) return res.status(400).json({ error: 'The piece is empty.', offset });

            let size;
            try {
                size = await this.model.files.appendPart(row.id, piece.tmp, offset);
            } catch {
                return res.status(500).json({ error: 'Could not store the piece. Try again.', offset });
            }
            this.model.setUploadProgress(row.id, size, this.now());
            res.set('Upload-Offset', String(size)).json(this.describeUpload(row, size));
        } finally {
            if (piece) this.model.files.discard(piece.tmp);
            this.uploadLocks.delete(row.id);
        }
    };

    // The end: only when every byte is there. The type is judged from the first bytes, the limits are checked once more
    // (the stash may have filled up since), and then it becomes an item exactly like a single-request upload.
    completeUpload = (req, res) => {
        const stash = req.stash;
        const row = req.openUpload;
        if (this.uploadLocks.has(row.id)) {
            return res.status(409).json({ error: 'A piece of this upload is still being received.', busy: true, offset: row.received });
        }
        this.uploadLocks.add(row.id);
        try {
            const offset = this.uploadOffset(row);
            if (offset === null) return res.status(404).json({ error: 'That upload does not exist (any more).' });
            if (offset !== row.size) {
                return res.status(409).set('Upload-Offset', String(offset)).json({ error: 'The upload is not complete yet.', offset, size: row.size });
            }
            const meta = this.fileMeta({ stash: req.stash, rawName: row.name, rawTitle: row.title, head: this.model.files.readPartHead(row.id), nameError: 'The file needs a name.' });
            if (meta.error) {
                // The bytes will never be acceptable: nothing to keep
                this.model.dropUploads([row.id]);
                return res.status(meta.status).json({ error: meta.error });
            }
            // Over a limit now: the upload is kept, so it can be completed once there is room
            const problem = this.limitProblem(stash, { file: true, size: row.size });
            if (problem) return res.status(problem.status).json({ error: problem.error });
            this.commitFile(req, res, {
                fileName: meta.fileName, mime: meta.mime, title: meta.title, tmp: this.model.files.partPath(row.id), size: row.size, uploadId: row.id,
            });
        } finally {
            this.uploadLocks.delete(row.id);
        }
    };

    // Cancels an upload and removes what it received
    abortUpload = (req, res) => {
        const row = req.openUpload;
        if (this.uploadLocks.has(row.id)) {
            return res.status(409).json({ error: 'A piece of this upload is still being received. Try again in a moment.', busy: true });
        }
        this.model.dropUploads([row.id]);
        res.status(204).end();
    };

    // Reads one file of this stash, or null
    fileRow(req) {
        const id = Number(req.params.id);
        const row = Number.isInteger(id) ? this.model.getItem(req.stash.id, id) : null;
        return row && row.kind === 'file' ? row : null;
    }

    getFile = (req, res) => this.serveFile(req, res, this.fileRow(req));

    // Sends a file item's bytes (or a 404 when there is no such file). Shared by the stash route and a clip's own link.
    serveFile(req, res, row) {
        // The size on disk is what is served; a row whose file has gone missing is the same as no file
        const length = row ? this.model.files.size(row.id) : null;
        if (length === null) return res.status(404).json({ error: 'File not found.' });

        const type = row.file_type;
        const download = req.query.download === '1';
        // Images show in the page. A PDF opens in its own tab on request (?view=1), because the browser's PDF
        // viewer does not run under the sandbox policy every other file gets.
        const viewPdf = req.query.view === '1' && type === 'application/pdf';
        const inline = (type.startsWith('image/') && !download) || viewPdf;
        const encoded = encodeURIComponent(row.file_name).replace(/['()]/g, escape);
        res.set({
            'Content-Type': type,
            'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': viewPdf ? "default-src 'none'" : "default-src 'none'; sandbox",
            'Cache-Control': 'private, no-store',
            'Accept-Ranges': 'bytes',
        });

        // Audio and video players ask for byte ranges so they can seek
        const range = parseRange(req.headers.range, length);
        if (range === 'invalid') {
            res.set('Content-Range', `bytes */${length}`);
            return res.status(416).end();
        }
        if (range) {
            res.status(206).set({
                'Content-Range': `bytes ${range.start}-${range.end}/${length}`,
                'Content-Length': String(range.end - range.start + 1),
            });
        } else {
            res.set('Content-Length', String(length));
        }
        // Streamed from disk: a big file never sits in memory, and the server stays free for other requests
        pipeline(this.model.files.stream(row.id, range || null), res, () => {
            // A client that goes away part way ends the stream; nothing more to do
        });
    }

    // ---- thumbnails ----
    // The server has no image library, so the page makes the thumbnail in the browser (a canvas) and sends it here.
    // The server only checks what arrives: it must be small and must really be a JPEG, PNG or WebP.

    // Run before the body is read, so a request that is not allowed is refused without receiving it. Full access may
    // attach or replace a thumbnail on any image. A drop-box link has to be able to attach the thumbnail of what it
    // just uploaded (it cannot read anything back), so it may do so only while the image has none and is under
    // THUMB_DROP_WINDOW_MS old: it cannot overwrite or tamper with thumbnails of images it did not just add.
    thumbTarget = (req, res, next) => {
        const row = this.fileRow(req);
        if (!row) return res.status(404).json({ error: 'File not found.' });
        if (!req.stash.vault && !row.file_type.startsWith('image/')) return res.status(400).json({ error: 'Only images have thumbnails.' });
        if (req.role !== 'full') {
            const age = this.now().getTime() - new Date(row.created_at).getTime();
            if (row.has_thumb || age > THUMB_DROP_WINDOW_MS) {
                return res.status(403).json({ error: 'This image already has a thumbnail, or was added too long ago for this link to give it one.', role: req.role });
            }
        }
        req.fileRow = row;
        next();
    };

    putThumb = (req, res) => {
        const stash = req.stash;
        const bytes = req.body;
        if (!Buffer.isBuffer(bytes) || !bytes.length) return res.status(400).json({ error: 'Send the thumbnail image as the request body.' });
        // express.raw has already stopped anything over the limit (413); this is the same rule for a body that slipped by
        if (bytes.length > this.config.maxThumbBytes) {
            return res.status(413).json({ error: `A thumbnail can be at most ${Math.round(this.config.maxThumbBytes / 1024)} KB.` });
        }
        // Judged by content, never by the name or the Content-Type the sender gives: an SVG called .jpg is refused
        // (in a Vault the thumbnail is encrypted too: it has to carry the vault file marker instead)
        if (stash.vault ? !hasFileMagic(bytes) : !detectThumb(bytes)) return res.status(415).json({ error: 'A thumbnail must be a JPEG, PNG or WebP image.' });
        const row = this.model.setThumb(stash.id, req.fileRow.id, bytes);
        if (!row) return res.status(404).json({ error: 'File not found.' });
        const item = this.presentItem(stash.slug, row);
        // Other open pages swap the file icon (or the full image) in their list for the new thumbnail
        this.events.publish(stash.slug, 'item-updated', item);
        res.json(item);
    };

    getThumb = async (req, res) => {
        const row = this.fileRow(req);
        if (!row || !row.has_thumb) return res.status(404).json({ error: 'No thumbnail.' });
        let bytes = null;
        try {
            bytes = await this.model.files.readThumb(row.id);
        } catch {
            // the file has gone from the disk
        }
        // The type comes from the bytes (they were checked when stored); anything else is treated as no thumbnail
        const type = req.stash.vault ? (hasFileMagic(bytes) ? 'application/octet-stream' : null) : detectThumb(bytes);
        if (!type) return res.status(404).json({ error: 'No thumbnail.' });
        res.set({
            'Content-Type': type,
            'Content-Disposition': `inline; filename="thumb-${row.id}"`,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            // Kept by the browser but checked with the server every time (a 304 with no body, from the ETag that send()
            // makes), so a lost access or a replaced thumbnail shows at once
            'Cache-Control': 'private, no-cache',
        });
        res.send(bytes);
    };

    // The whole stash as one zip: stash.json, a text file per note and every file as it was uploaded. Burn-after-reading
    // notes are left out (reading one would use it up). The zip is written entry by entry straight to the response, and
    // each file streams from disk, so even a large stash never sits in memory. Full and read-only access may export;
    // a drop-box link cannot read, so it cannot export either.
    exportZip = async (req, res) => {
        const stash = req.stash;
        const now = this.now();
        const rows = this.model.listItems(stash.id, { now });
        const plan = planExport({ stash, rows, fileSize: id => this.model.files.size(id), now });
        // Checked before a byte is sent, so the answer can still be a clean error instead of a broken download
        if (!plan.fits) {
            return res.status(413).json({ error: 'This stash is too large to export as one zip (the limit is 4 GB or 65535 entries).' });
        }
        this.metrics.inc('stashly_exports_total');
        this.audit('stash.exported', { req, stash });
        res.set({
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${stash.slug}.zip"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
        });
        const zip = new ZipWriter(res, { now });
        try {
            await writeEntries(zip, plan.entries, { files: this.model.files });
            await zip.finish();
        } catch {
            // Part of the zip has already gone out, so there is no way to send an error: cut the connection, which
            // the client sees as a failed download rather than a complete-looking but short zip. Any open file was
            // closed when its stream was destroyed.
            res.destroy();
        }
    };

    // The names inside a zip file, for the preview. Nothing is unpacked, and only the end of the file and its list of
    // entries are read, not the whole file.
    listArchive = async (req, res) => {
        const row = this.fileRow(req);
        if (!row) return res.status(404).json({ error: 'File not found.' });
        if (row.file_type !== 'application/zip') return res.status(400).json({ error: 'Only zip files can be listed.' });
        const size = this.model.files.size(row.id);
        if (size === null) return res.status(404).json({ error: 'File not found.' });
        let listing;
        try {
            listing = await listZipFile((start, length) => this.model.files.readRange(row.id, start, length), size);
        } catch {
            // The file went away between the check and the read (deleted at that moment)
            return res.status(404).json({ error: 'File not found.' });
        }
        if (listing.error) return res.status(422).json({ error: listing.error });
        res.json(listing);
    };
}

module.exports = { FileController };
