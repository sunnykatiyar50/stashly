// The stash page, part 8b of 11: Options > Import / Export. Reads a file in the page (a Clipper for Android backup, or Stashly's own
// simple format), shows its folders so some can be left out, says what the import does to the stash's size, and then sends the clips
// to the server in pieces. Export is two links, which the server answers.
(function () {
    'use strict';

    var P = window.StashlyPage;
    var base = P.base;
    var $ = P.$;
    var state = P.state;
    var api = P.api;
    var toast = P.toast;
    var make = P.make;
    var role = P.role;
    var openDialog = P.openDialog;
    var closeOnBackdrop = P.closeOnBackdrop;

    function load() { return P.load.apply(null, arguments); }
    function locked() { return P.locked.apply(null, arguments); }

    var dialog = $('importDialog');
    var PIECE_CLIPS = 200;                 // clips in one request
    var PIECE_BYTES = 2 * 1024 * 1024;     // and at most about this much text
    var MAX_FILE_BYTES = 60 * 1024 * 1024; // a backup bigger than this is not read in the page
    var encoder = new TextEncoder();

    var current = null;                    // { fileName, kind, groups: [{ name, tag, history, clips, box }], blank, long, existing }
    var busy = false;
    var mode = 'tags';                     // 'tags': into this stash with the folders as tags; 'stashes': each folder its own new stash
    var doneMode = false;                  // after "each folder in its own stash" has run: the button only closes

    function limits() { return (state.stash && state.stash.limits) || {}; }
    function cap() { return limits().maxItemsPerStash || null; }
    function canManage() { return role() === 'full' && Boolean(state.stash && state.stash.canManage); }

    // ---- export (links the server answers) and the sample ----

    function paintImportExport() {
        $('exportClipper').href = base + '/export/clipper';
        $('exportZip').href = base + '/export';
    }
    P.paintImportExport = paintImportExport;

    // Stashly's own simple format, written out as an example to copy from
    var SAMPLE = {
        format: 'stashly-import',
        version: 1,
        help: [
            'Each entry in "items" becomes one note. Only "text" is needed; everything else is optional.',
            '"title": a short title (cut to 150 characters).',
            '"folder": a name that becomes a tag, when "Make folders into tags" is on. Entries are listed by folder so some can be left out.',
            '"tags": up to 8 tags (letters, numbers, - and _; other characters are changed to -).',
            '"pinned": true keeps the note at the top.',
            '"createdAt": when it was made, as 2024-03-01T09:30:00Z, or a number of milliseconds (or seconds) since 1970. Without it the note is dated now.',
            'A note can be up to the stash\'s note size (100 KB by default). Remove this "help" list if you like.'
        ],
        items: [
            { text: 'The text of the first note', title: 'First note', folder: 'Ideas', tags: ['draft'], pinned: true, createdAt: '2024-03-01T09:30:00Z' },
            { text: 'A second note, in the same folder', folder: 'Ideas', createdAt: '2024-03-02T18:00:00Z' },
            { text: 'A note with no folder or date' }
        ]
    };

    $('importSample').addEventListener('click', function () {
        var blob = new Blob([JSON.stringify(SAMPLE, null, 2) + '\n'], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var link = make('a');
        link.href = url;
        link.download = 'stashly-import-sample.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });

    // ---- reading a file ----

    // A time from a number (seconds or milliseconds) or a date text, as an ISO string, or null
    function whenOf(value) {
        if (value === undefined || value === null || value === '') return null;
        var n = typeof value === 'number' ? value : (/^\d+$/.test(String(value)) ? Number(value) : NaN);
        var date = isNaN(n) ? new Date(value) : new Date(n < 100000000000 ? n * 1000 : n);
        return isNaN(date.getTime()) ? null : date.toISOString();
    }

    function tagsOf(value) {
        if (Array.isArray(value)) return value.filter(function (tag) { return typeof tag === 'string'; });
        if (typeof value === 'string') return value.split(',').map(function (tag) { return tag.trim(); }).filter(Boolean);
        return [];
    }

    // One clip from either format, or null when it has no text
    function clipOf(text, title, tags, pinned, when) {
        if (typeof text !== 'string' || !text.trim()) return null;
        return { text: text, title: typeof title === 'string' ? title : '', tags: tags, pinned: pinned === true, createdAt: whenOf(when) };
    }

    // { kind, label, groups: [{ name, tag, history, clips }], blank } or { error }
    function parseBackup(json) {
        var blank = 0;
        var groups = [];
        if (json && Array.isArray(json.lists)) {
            json.lists.forEach(function (list, index) {
                var clips = [];
                (Array.isArray(list && list.clippings) ? list.clippings : []).forEach(function (raw) {
                    var clip = clipOf(raw && raw.contents, raw && raw.title, [], raw && raw.pinned, raw && raw.timestamp_ms !== undefined ? raw.timestamp_ms : raw && raw.timestamp);
                    if (clip) clips.push(clip); else blank++;
                });
                var name = list && typeof list.name === 'string' && list.name.trim() ? list.name.trim() : 'Folder ' + (index + 1);
                groups.push({ name: name, tag: name, history: Boolean(list && list.clipboard), clips: clips });
            });
            return { kind: 'clipper', label: 'Clipper backup' + (json.info && json.info.platform ? ' (' + json.info.platform + ')' : ''), groups: groups, blank: blank };
        }
        var items = Array.isArray(json) ? json : json && Array.isArray(json.items) ? json.items : null;
        if (!items) return { error: 'This is not a Clipper backup or a Stashly import file. Download the sample file to see the format.' };
        var byFolder = {};
        var order = [];
        items.forEach(function (raw) {
            if (!raw || typeof raw !== 'object') { blank++; return; }
            var text = raw.text !== undefined ? raw.text : raw.contents !== undefined ? raw.contents : raw.content;
            var when = raw.createdAt !== undefined ? raw.createdAt : raw.created !== undefined ? raw.created : raw.date !== undefined ? raw.date : raw.timestamp;
            var clip = clipOf(text, raw.title, tagsOf(raw.tags), raw.pinned, when);
            if (!clip) { blank++; return; }
            var folder = typeof raw.folder === 'string' ? raw.folder.trim() : '';
            if (!byFolder[folder]) { byFolder[folder] = { name: folder || 'No folder', tag: folder, history: false, clips: [] }; order.push(folder); }
            byFolder[folder].clips.push(clip);
        });
        order.forEach(function (folder) { groups.push(byFolder[folder]); });
        return { kind: 'simple', label: 'Stashly import file', groups: groups, blank: blank };
    }

    $('importChoose').addEventListener('click', function () { $('importFile').click(); });

    $('importFile').addEventListener('change', function (event) {
        var input = event.target;
        var file = input.files && input.files[0];
        input.value = '';
        $('importFileError').textContent = '';
        if (!file) return;
        if (file.size > MAX_FILE_BYTES) { $('importFileError').textContent = 'That file is too big to read here (the limit is ' + Math.round(MAX_FILE_BYTES / 1048576) + ' MB).'; return; }
        file.text().then(function (text) {
            var json;
            try { json = JSON.parse(text); } catch (e) { $('importFileError').textContent = 'That file is not valid JSON, so it cannot be read.'; return; }
            var parsed = parseBackup(json);
            if (parsed.error) { $('importFileError').textContent = parsed.error; return; }
            var total = parsed.groups.reduce(function (sum, group) { return sum + group.clips.length; }, 0);
            if (!total) { $('importFileError').textContent = 'There are no clips with text in that file.'; return; }
            openImport(file.name, parsed);
        }, function () { $('importFileError').textContent = 'Could not read that file.'; });
    });

    // ---- the dialog ----

    function bytesOf(text) { return encoder.encode(text).length; }

    function openImport(fileName, parsed) {
        var maxBytes = limits().maxNoteBytes;
        var tooLong = 0;
        parsed.groups.forEach(function (group) {
            group.clips = group.clips.filter(function (clip) {
                if (maxBytes && bytesOf(clip.text) > maxBytes) { tooLong++; return false; }
                return true;
            });
        });
        current = { fileName: fileName, kind: parsed.kind, groups: parsed.groups, blank: parsed.blank, long: tooLong, existing: null };
        $('importError').textContent = '';
        $('importProgress').classList.add('hidden');
        $('importTagLabel').textContent = parsed.kind === 'clipper' ? 'Make folders into tags' : 'Use each folder as a tag';
        $('importTagRow').classList.toggle('hidden', !parsed.groups.some(function (group) { return group.tag; }));
        $('importAsTags').checked = true;
        renderFolders();
        $('importGo').disabled = true;
        busy = false;
        doneMode = false;
        $('importTitle').textContent = 'Import Clips';
        $('importCancel').classList.remove('hidden');
        $('importModeRow').classList.add('hidden');
        document.querySelector('input[name="importMode"][value="tags"]').checked = true;
        $('importStashPassword').value = '';
        setMode('tags');
        openDialog(dialog);
        // One stash per folder is for someone signed in who may make stashes, with more than one folder to bring in
        api('/api/config').then(function (res) {
            if (!current || !res.ok) return;
            current.config = res.body;
            var several = current.groups.filter(function (group) { return group.clips.length; }).length > 1;
            // (not for a Vault: its notes are sealed one by one into this stash, and a new stash per folder would not be a Vault)
            $('importModeRow').classList.toggle('hidden', !(several && P.signedIn() && res.body.canCreate) || Boolean(state.stash && state.stash.vault));
            $('importStashHint').textContent = (neverAllowed()
                ? 'The new stashes never expire (you can change that in each stash\'s settings). '
                : 'This server does not allow stashes that never expire, so they last for your usual time. ')
                + 'The name is the lock on a stash without a password, so it ends in random letters: keep them.';
        }, function () { /* the other way is still there */ });
        // How many clips are in the stash now (the whole stash, whatever the list is filtered to)
        api(base + '?limit=1').then(function (res) {
            if (!current) return;
            current.existing = res.ok && res.body && typeof res.body.total === 'number' ? res.body.total : state.total || 0;
            paint();
        }, function () { if (current) { current.existing = state.total || 0; paint(); } });
    }

    function renderFolders() {
        var box = $('importFolders');
        box.textContent = '';
        var total = current.groups.reduce(function (sum, group) { return sum + group.clips.length; }, 0);
        var parts = [current.fileName + ': ' + total.toLocaleString() + (total === 1 ? ' clip' : ' clips') + ' in ' + current.groups.length + (current.groups.length === 1 ? ' folder.' : ' folders.')];
        if (current.blank) parts.push(current.blank + ' empty ' + (current.blank === 1 ? 'entry is' : 'entries are') + ' left out.');
        if (current.long) parts.push(current.long + ' ' + (current.long === 1 ? 'clip is' : 'clips are') + ' longer than this server allows a note to be, and ' + (current.long === 1 ? 'is' : 'are') + ' left out.');
        $('importSummary').textContent = parts.join(' ');
        if (current.groups.length > 1) {
            var all = make('div', 'import-all');
            var every = make('button', 'link-button', 'Select all');
            every.type = 'button';
            every.addEventListener('click', function () { setAll(true); });
            var none = make('button', 'link-button', 'Select none');
            none.type = 'button';
            none.addEventListener('click', function () { setAll(false); });
            all.appendChild(every);
            all.appendChild(none);
            box.appendChild(all);
        }
        current.groups.forEach(function (group) {
            var row = make('label', 'opt import-folder');
            var input = make('input');
            input.type = 'checkbox';
            input.checked = group.clips.length > 0;
            input.disabled = group.clips.length === 0;
            input.addEventListener('change', paint);
            group.box = input;
            if (!group.stashName) group.stashName = suggestName(group.name);
            row.appendChild(input);
            row.appendChild(make('span', 'import-folder-name', group.name));
            if (group.history) row.appendChild(make('span', 'chip', 'clipboard history'));
            row.appendChild(make('span', 'muted import-folder-count', group.clips.length.toLocaleString() + (group.clips.length === 1 ? ' clip' : ' clips')));
            var nameBox = make('span', 'import-folder-stash');
            var nameInput = make('input');
            nameInput.type = 'text';
            nameInput.value = group.stashName;
            nameInput.maxLength = 64;
            nameInput.autocomplete = 'off';
            nameInput.spellcheck = false;
            nameInput.setAttribute('aria-label', 'Stash name for ' + group.name);
            nameInput.addEventListener('input', function () { nameInput.classList.remove('invalid'); });
            group.nameInput = nameInput;
            nameBox.appendChild(nameInput);
            row.appendChild(nameBox);
            box.appendChild(row);
        });
    }

    function setAll(on) {
        current.groups.forEach(function (group) { if (group.clips.length) group.box.checked = on; });
        paint();
    }

    function selectedCount() {
        return current.groups.reduce(function (sum, group) { return sum + (group.box && group.box.checked ? group.clips.length : 0); }, 0);
    }

    // Sizes in "Keep only the last", smallest first, that the server allows
    function keepChoices() {
        var max = cap();
        return (P.KEEP_CHOICES || []).filter(function (n) { return !max || n <= max; });
    }

    // What the import would do to the stash's size, and what the person can do about it. Returns { count, raise, overCap }, where
    // count is how many clips will go in, raise is the new keep-last (a number, or null for everything) when the person is
    // offered to raise it and has not said no, overCap that the server's limit cuts the selection.
    function plan() {
        var chosen = selectedCount();
        var max = cap();
        var existing = current.existing || 0;
        var room = max ? Math.max(0, max - existing) : Infinity;
        var count = Math.min(chosen, room);
        var keep = state.stash && state.stash.keepLast ? state.stash.keepLast : null;
        var after = existing + count;
        var result = { chosen: chosen, count: count, overCap: chosen > room, room: room, keep: keep, after: after, raise: undefined, drop: 0 };
        if (keep && after > keep) {
            result.drop = after - keep;
            var next = keepChoices().filter(function (n) { return n >= after; })[0];
            result.raise = next || null;
        }
        return result;
    }

    // ---- each folder in its own new stash (signed in only) ----

    // Whether the server lets a stash never expire (the "Never" choice exists only then)
    function neverAllowed() {
        var options = (current && current.config && current.config.ttlOptions) || [];
        return options.some(function (option) { return option.key === 'never'; });
    }

    // "Work notes" becomes work-notes-x7k2pq: the folder's name, and random letters, because without a password the name is the
    // only lock (long enough, too, for what the server asks of an open stash)
    var LETTERS = 'abcdefghijklmnopqrstuvwxyz234567';
    function randomLetters(n) {
        var bytes = new Uint8Array(n);
        crypto.getRandomValues(bytes);
        var out = '';
        for (var i = 0; i < n; i++) out += LETTERS[bytes[i] % LETTERS.length];
        return out;
    }

    function suggestName(folder) {
        var word = folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'folder';
        var name = word + '-' + randomLetters(6);
        var min = (current && current.config && current.config.minOpenNameLength) || 10;
        while (name.length < min) name += randomLetters(1);
        return name;
    }

    function nameProblem(name, password) {
        var min = (current.config && current.config.minOpenNameLength) || 0;
        if (name.length < 4) return 'That name is too short.';
        if (name.length > 64) return 'The name can be at most 64 characters.';
        if (!/^[a-z0-9_-]+$/.test(name)) return 'Use only letters, numbers, dashes and underscores.';
        if (!password && min && name.length < min) return 'Without a password the name must be at least ' + min + ' characters.';
        return '';
    }

    function setMode(next) {
        mode = next;
        var stashes = mode === 'stashes';
        $('importFolders').classList.toggle('import-as-stashes', stashes);
        $('importStashFields').classList.toggle('hidden', !stashes);
        $('importTagRow').classList.toggle('hidden', stashes || !(current && current.groups.some(function (group) { return group.tag; })));
        if (current) paint();
    }

    Array.prototype.forEach.call(document.querySelectorAll('input[name="importMode"]'), function (input) {
        input.addEventListener('change', function () { if (input.checked) setMode(input.value); });
    });

    // The folders that will become stashes, the clips that go in, and how many a stash on this server cannot take
    function stashPlan() {
        var max = cap();
        var result = { folders: 0, clips: 0, cut: 0 };
        current.groups.forEach(function (group) {
            if (!group.box || !group.box.checked || !group.clips.length) return;
            result.folders++;
            var count = max ? Math.min(group.clips.length, max) : group.clips.length;
            result.clips += count;
            result.cut += group.clips.length - count;
        });
        return result;
    }

    function paint() {
        if (!current) return;
        if (mode === 'stashes') {
            var sp = stashPlan();
            var capBox = $('importCapacity');
            capBox.textContent = '';
            capBox.classList.toggle('hidden', !sp.cut);
            if (sp.cut) capBox.appendChild(make('p', 'import-note', 'A stash on this server holds at most ' + cap().toLocaleString() + ' clips. A folder with more has its newest ' + cap().toLocaleString() + ' imported, and ' + sp.cut.toLocaleString() + ' older clips are left out.'));
            $('importGo').textContent = sp.folders ? 'Create ' + sp.folders + (sp.folders === 1 ? ' stash' : ' stashes') + ' and import ' + sp.clips.toLocaleString() + (sp.clips === 1 ? ' clip' : ' clips') : 'Import';
            $('importGo').disabled = busy || !sp.folders;
            return;
        }
        if (current.existing === null) return;
        var p = plan();
        var box = $('importCapacity');
        box.textContent = '';
        box.classList.add('hidden');
        if (p.chosen && (p.overCap || p.drop)) {
            box.classList.remove('hidden');
            if (p.overCap) {
                box.appendChild(make('p', 'import-note', 'A stash on this server holds at most ' + cap().toLocaleString() + ' clips, and this one has ' + current.existing.toLocaleString() + '. '
                    + (p.room ? 'Only the newest ' + p.room.toLocaleString() + ' of the ' + p.chosen.toLocaleString() + ' you chose will fit. Untick a folder to choose which ones, or ask whoever runs the server to raise the limit.' : 'There is no room left. Delete some clips first, or ask whoever runs the server to raise the limit.')));
            }
            if (p.drop && p.count) {
                box.appendChild(make('p', 'import-note', 'This stash keeps only the last ' + p.keep.toLocaleString() + ' clips, so importing ' + p.count.toLocaleString() + ' would delete the ' + p.drop.toLocaleString() + ' oldest (pinned ones are never deleted).'));
                if (canManage()) {
                    var raise = make('label', 'opt');
                    var raiseInput = make('input');
                    raiseInput.type = 'radio';
                    raiseInput.name = 'importKeep';
                    raiseInput.value = 'raise';
                    raiseInput.checked = true;
                    raise.appendChild(raiseInput);
                    raise.appendChild(make('span', null, ' ' + (p.raise ? 'Raise it to keep the last ' + p.raise.toLocaleString() + ' clips (recommended)' : 'Keep everything, with no limit (recommended)')));
                    var anyway = make('label', 'opt');
                    var anywayInput = make('input');
                    anywayInput.type = 'radio';
                    anywayInput.name = 'importKeep';
                    anywayInput.value = 'anyway';
                    anyway.appendChild(anywayInput);
                    anyway.appendChild(make('span', null, ' Import anyway and let the oldest be deleted'));
                    box.appendChild(raise);
                    box.appendChild(anyway);
                } else {
                    box.appendChild(make('p', 'import-note muted', 'Only the stash\'s owner can raise that. You can import anyway, or choose fewer folders.'));
                }
            }
        }
        $('importGo').textContent = p.count ? 'Import ' + p.count.toLocaleString() + (p.count === 1 ? ' clip' : ' clips') : 'Import';
        $('importGo').disabled = busy || !p.count;
    }

    $('importAsTags').addEventListener('change', paint);
    $('importCancel').addEventListener('click', function () { if (!busy) dialog.close(); });
    closeOnBackdrop(dialog, function () { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', function (event) { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', function () { if (!busy) current = null; });

    // ---- sending ----

    // The clips to send: the ticked folders, the folder as a tag when asked, and when the server's limit cuts them, the newest
    function clipsToSend(p) {
        var asTags = $('importAsTags').checked;
        var out = [];
        current.groups.forEach(function (group) {
            if (!group.box.checked) return;
            group.clips.forEach(function (clip) {
                var tags = (asTags && group.tag ? [group.tag] : []).concat(clip.tags);
                out.push({ text: clip.text, title: clip.title, tags: tags, pinned: clip.pinned, createdAt: clip.createdAt });
            });
        });
        if (out.length > p.count) {
            out.sort(function (a, b) { return (b.createdAt || '9') < (a.createdAt || '9') ? -1 : (b.createdAt || '9') > (a.createdAt || '9') ? 1 : 0; });
            out = out.slice(0, p.count);
        }
        return out;
    }

    function pieces(clips) {
        var list = [];
        var piece = [];
        var bytes = 0;
        clips.forEach(function (clip) {
            var size = bytesOf(clip.text) + 200;
            if (piece.length && (piece.length >= PIECE_CLIPS || bytes + size > PIECE_BYTES)) { list.push(piece); piece = []; bytes = 0; }
            piece.push(clip);
            bytes += size;
        });
        if (piece.length) list.push(piece);
        return list;
    }

    function fail(message, added) {
        busy = false;
        $('importProgress').classList.add('hidden');
        $('importCancel').disabled = false;
        $('importError').textContent = message + (added ? ' ' + added.toLocaleString() + ' clips were added before that.' : '');
        paint();
        if (added) load(true);
    }

    // Makes a stash for each ticked folder and imports the folder into it. A folder that cannot be made is reported, the others go on.
    function goStashes() {
        var picked = current.groups.filter(function (group) { return group.box.checked && group.clips.length; });
        var password = $('importStashPassword').value;
        var config = current.config || {};
        $('importError').textContent = '';
        if (!P.signedIn()) { $('importError').textContent = 'Sign in to make a stash for each folder.'; return; }
        if (password && config.minPasswordLength && password.length < config.minPasswordLength) {
            $('importError').textContent = 'The password must be at least ' + config.minPasswordLength + ' characters, or leave it empty.';
            return;
        }
        var seen = {};
        var first = null;
        picked.forEach(function (group) {
            var name = group.nameInput.value.trim().toLowerCase();
            group.chosen = name;
            var problem = nameProblem(name, password) || (seen[name] ? 'Two folders have the same name.' : '');
            seen[name] = true;
            group.nameInput.classList.toggle('invalid', Boolean(problem));
            if (problem && !first) first = group.name + ': ' + problem;
        });
        if (first) { $('importError').textContent = first; return; }

        busy = true;
        $('importGo').disabled = true;
        $('importCancel').disabled = true;
        var total = picked.reduce(function (sum, group) { return sum + Math.min(group.clips.length, cap() || Infinity); }, 0);
        var progress = $('importProgress');
        progress.max = total;
        progress.value = 0;
        progress.classList.remove('hidden');
        var results = [];

        function send(url, clips) {
            var list = pieces(clips);
            var added = 0;
            function next(index) {
                if (index >= list.length) return Promise.resolve({ added: added });
                return api(url, { method: 'POST', body: { items: list[index] } }).then(function (res) {
                    if (!res.ok) return { added: added, error: (res.body && res.body.error) || 'Could not import those clips.' };
                    added += res.body.added;
                    progress.value = Math.min(total, progress.value + list[index].length);
                    return next(index + 1);
                }, function () { return { added: added, error: 'Could not reach the server.' }; });
            }
            return next(0);
        }

        function one(index) {
            if (index >= picked.length) return finishStashes(results);
            var group = picked[index];
            var clips = group.clips.map(function (clip) { return { text: clip.text, title: clip.title, tags: clip.tags, pinned: clip.pinned, createdAt: clip.createdAt }; });
            if (cap() && clips.length > cap()) {
                clips.sort(function (a, b) { return (b.createdAt || '9') < (a.createdAt || '9') ? -1 : (b.createdAt || '9') > (a.createdAt || '9') ? 1 : 0; });
                clips = clips.slice(0, cap());
            }
            // The new stashes never expire (when the server allows that); otherwise they get the usual time
            var body = { slug: group.chosen };
            if (neverAllowed()) body.ttl = 'never';
            if (password) body.password = password;
            return api('/api/stashes', { method: 'POST', body: body }).then(function (res) {
                if (!res.ok) {
                    results.push({ folder: group.name, error: (res.body && res.body.error) || 'Could not make that stash.' });
                    // Not allowed to make more, or the server is full: the next folders would fail the same way
                    if (res.status === 403 || res.status === 503) return finishStashes(results);
                    return one(index + 1);
                }
                return send('/api/stashes/' + encodeURIComponent(group.chosen) + '/import', clips).then(function (out) {
                    results.push({ folder: group.name, slug: group.chosen, added: out.added, error: out.error || '' });
                    return one(index + 1);
                });
            }, function () {
                results.push({ folder: group.name, error: 'Could not reach the server.' });
                return finishStashes(results);
            });
        }
        return one(0);
    }

    // What was made: a link to each new stash, and what went wrong for any that were not
    function finishStashes(results) {
        busy = false;
        doneMode = true;
        var made = results.filter(function (item) { return item.slug; });
        var clips = made.reduce(function (sum, item) { return sum + item.added; }, 0);
        $('importProgress').classList.add('hidden');
        $('importModeRow').classList.add('hidden');
        $('importStashFields').classList.add('hidden');
        $('importCapacity').classList.add('hidden');
        $('importTagRow').classList.add('hidden');
        $('importTitle').textContent = 'Import done';
        $('importSummary').textContent = made.length + (made.length === 1 ? ' stash' : ' stashes') + ' made, with ' + clips.toLocaleString() + (clips === 1 ? ' clip' : ' clips') + '. They are under My stashes too.';
        var box = $('importFolders');
        box.classList.remove('import-as-stashes');
        box.textContent = '';
        var list = make('ul', 'import-results');
        results.forEach(function (item) {
            var li = make('li');
            if (item.slug) {
                var link = make('a', null, item.slug);
                link.href = '/s/' + encodeURIComponent(item.slug);
                li.appendChild(link);
                li.appendChild(make('span', 'muted', item.folder + ': ' + item.added.toLocaleString() + (item.added === 1 ? ' clip' : ' clips')));
            } else {
                li.appendChild(make('strong', null, item.folder));
            }
            if (item.error) li.appendChild(make('span', 'bad', item.error));
            list.appendChild(li);
        });
        box.appendChild(list);
        $('importCancel').classList.add('hidden');
        $('importCancel').disabled = false;
        $('importGo').disabled = false;
        $('importGo').textContent = 'Done';
        return null;
    }

    $('importGo').addEventListener('click', function () {
        if (doneMode) { dialog.close(); return; }
        if (busy || !current) return;
        if (mode === 'stashes') return goStashes();
        var p = plan();
        if (!p.count) return;
        var clips = clipsToSend(p);
        var raise = null;
        var choice = dialog.querySelector('input[name="importKeep"]:checked');
        if (p.drop && canManage() && choice && choice.value === 'raise') raise = { keepLast: p.raise };
        busy = true;
        $('importError').textContent = '';
        $('importGo').disabled = true;
        $('importCancel').disabled = true;
        var progress = $('importProgress');
        progress.max = clips.length;
        progress.value = 0;
        progress.classList.remove('hidden');
        var added = 0;
        var skipped = { empty: 0, tooLong: 0, full: 0 };
        var list = pieces(clips);

        function next(index) {
            if (index >= list.length) return finish();
            return api(base + '/import', { method: 'POST', body: { items: list[index] } }).then(function (res) {
                if (res.status === 401) { busy = false; dialog.close(); locked(); return null; }
                if (!res.ok) return fail((res.body && res.body.error) || 'Could not import those clips.', added);
                added += res.body.added;
                ['empty', 'tooLong', 'full'].forEach(function (key) { skipped[key] += (res.body.skipped && res.body.skipped[key]) || 0; });
                progress.value = Math.min(clips.length, progress.value + list[index].length);
                return next(index + 1);
            }, function () { return fail('Could not reach the server.', added); });
        }

        function finish() {
            busy = false;
            var left = skipped.empty + skipped.tooLong + skipped.full;
            toast('Imported ' + added.toLocaleString() + (added === 1 ? ' clip' : ' clips') + (left ? '. ' + left.toLocaleString() + ' could not be added.' : ''));
            current = null;
            dialog.close();
            load(true);
            return null;
        }

        // Raising "keep the last" comes first, so the new clips are not deleted the moment they arrive
        if (!raise) return next(0);
        api(base + '/keep-last', { method: 'PUT', body: raise }).then(function (res) {
            if (!res.ok) return fail((res.body && res.body.error) || 'Could not change how many clips this stash keeps.', 0);
            state.stash.keepLast = raise.keepLast;
            if (P.renderOptions) P.renderOptions();
            return next(0);
        }, function () { return fail('Could not reach the server.', 0); });
    });
})();
