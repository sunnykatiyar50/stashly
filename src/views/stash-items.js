// The stash page, part 4 of 11: changing items (pin, edit, delete) and the new-note box.
(function () {
    'use strict';

    var P = window.StashlyPage;
    // From part 1 (already loaded)
    var base = P.base;
    var $ = P.$;
    var state = P.state;
    var api = P.api;
    var toast = P.toast;
    var make = P.make;
    var findItem = P.findItem;
    var button = P.button;
    var stashContent = P.stashContent;

    // Functions that live in the other parts of the page. Called through P when used, so the order the
    // scripts load in does not matter.
    function updateCounts() { return P.updateCounts.apply(null, arguments); }
    function showSomethingElse() { return P.showSomethingElse.apply(null, arguments); }
    function renderDetail() { return P.renderDetail.apply(null, arguments); }
    function locked() { return P.locked.apply(null, arguments); }
    function onItemAdded() { return P.onItemAdded.apply(null, arguments); }
    function onItemUpdated() { return P.onItemUpdated.apply(null, arguments); }

    function setPinned(item, pinned) {
        api(base + '/items/' + item.id + '/pin', { method: 'POST', body: { pinned: pinned } }).then(function (res) {
            if (res.ok) { onItemUpdated(res.body); toast(pinned ? 'Pinned' : 'Unpinned'); }
            else if (res.status === 401) locked();
            else toast((res.body && res.body.error) || 'Could not do that.', true);
        });
    }

    // The box a form shows when a save finds the item changed by someone else since the form was opened. The form
    // (and what was typed in it) stays as it is, and there are two real buttons: overwrite their version with mine, or
    // drop mine and take theirs. Built fresh each time so screen readers announce it.
    function conflictPrompt(form, noun) {
        var box = null;
        function clear() { if (box) { box.remove(); box = null; } }
        function show(onOverwrite, onTheirs) {
            clear();
            box = make('div', 'edit-conflict');
            box.setAttribute('role', 'alert');
            box.tabIndex = -1;
            box.appendChild(make('p', '', 'Someone else changed this ' + noun + ' while you were editing.'));
            var row = make('div', 'edit-conflict-actions');
            row.appendChild(button('Overwrite with mine', 'primary', onOverwrite));
            row.appendChild(button('Use theirs', 'ghost', onTheirs));
            box.appendChild(row);
            form.appendChild(box);
            box.focus();
        }
        return { show: show, clear: clear };
    }

    // Give a file a title of its own: the title becomes a field above the file. Empty goes back to the file's name.
    function editFileTitle(item) {
        state.editingId = item.id;
        // The version this form started from. The server compares it with the current one; a live update for this
        // item while the form is open does not change it (the form is never silently rebased onto someone else's edit).
        var baseEditedAt = item.editedAt || null;
        var actions = $('detailActions');
        var body = $('detailBody');
        actions.textContent = '';
        var form = make('form', 'edit-form');
        var title = make('input');
        title.type = 'text';
        title.maxLength = 150;
        title.placeholder = item.fileName;
        title.value = item.hasTitle ? item.title : '';
        title.setAttribute('aria-label', 'Title (empty uses the file name)');
        var hint = make('small', 'field-hint', 'Leave it empty to show the file name. The download keeps the real name.');
        var error = make('small', 'field-error');
        error.setAttribute('role', 'alert');
        form.appendChild(title);
        form.appendChild(hint);
        form.appendChild(error);
        body.insertBefore(form, body.firstChild);
        var conflict = conflictPrompt(form, 'file');

        function leave() {
            state.editingId = null;
            var current = findItem(item.id);
            if (current && state.selectedId === item.id) renderDetail(current); else showSomethingElse(0);
        }
        var save = button('Save', 'primary', function () { form.requestSubmit(); });
        actions.appendChild(save);
        actions.appendChild(button('Cancel', 'ghost', leave));

        function send() {
            error.textContent = '';
            conflict.clear();
            save.disabled = true;
            api(base + '/items/' + item.id, { method: 'PUT', body: { title: title.value, baseEditedAt: baseEditedAt } }).then(function (res) {
                save.disabled = false;
                if (res.ok) {
                    state.editingId = null;
                    onItemUpdated(res.body);
                    toast('Saved');
                } else if (res.status === 401) {
                    locked();
                } else if (res.status === 404) {
                    error.textContent = 'That file is gone.';
                } else if (res.status === 409 && res.body && res.body.conflict) {
                    var theirs = res.body.item;
                    save.disabled = true; // saving again would only conflict again: choose first
                    conflict.show(function () {
                        baseEditedAt = theirs.editedAt || null;
                        send();
                    }, function () {
                        conflict.clear();
                        state.editingId = null;
                        if (findItem(item.id)) onItemUpdated(theirs); else leave();
                        toast('Showing their version');
                    });
                } else {
                    error.textContent = (res.body && res.body.error) || 'Could not save.';
                }
            }).catch(function () { save.disabled = false; error.textContent = 'Could not reach the server.'; });
        }
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (!save.disabled) send();
        });
        form.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') { event.preventDefault(); leave(); }
        });
        title.focus();
        title.select();
    }

    // Click the title above a clip to change it right there. Enter (or leaving the field) saves, Escape goes back. Only the title is
    // sent: a note keeps its text and a file keeps its content. An empty title goes back to the first words of the note, or to
    // the file's name.
    function editTitleInline(item) {
        // Another edit of this clip is open already (its form has a title field of its own)
        if (state.editingId === item.id) return;
        var heading = $('detailTitle');
        state.editingId = item.id;
        var baseEditedAt = item.editedAt || null;
        var input = make('input', 'title-input');
        input.type = 'text';
        input.maxLength = 150;
        // A first line that shows as the title is what gets edited, and saving moves it out of the text
        var split = P.splitTitle(item);
        input.value = split ? split.title : item.hasTitle ? item.title : '';
        input.placeholder = item.kind === 'file' ? item.fileName : 'Title (optional)';
        input.setAttribute('aria-label', item.kind === 'file' ? 'Title (empty uses the file name)' : 'Title (empty uses the first words)');
        var error = make('small', 'field-error');
        error.setAttribute('role', 'alert');
        heading.textContent = '';
        heading.appendChild(input);
        heading.appendChild(error);
        input.focus();
        input.select();

        var finished = false;
        function leave() {
            if (finished) return;
            finished = true;
            state.editingId = null;
            var latest = findItem(item.id);
            // (when another clip is open by now, there is nothing to draw back)
            if (latest && state.selectedId === item.id) renderDetail(latest);
        }
        function save() {
            if (finished) return;
            var wanted = input.value;
            // Nothing changed: just go back
            if (wanted.trim() === (split ? split.title : item.hasTitle ? item.title : '') || (split && !wanted.trim())) { leave(); return; }
            var change = { title: wanted, baseEditedAt: baseEditedAt };
            if (split) change.text = split.text;
            finished = true;
            input.disabled = true;
            api(base + '/items/' + item.id, { method: 'PUT', body: change }).then(function (res) {
                if (res.ok) {
                    state.editingId = null;
                    onItemUpdated(res.body); // draws the pane again with the new title
                    toast('Title saved');
                    return;
                }
                state.editingId = null;
                if (res.status === 401) { locked(); return; }
                if (res.status === 409 && res.body && res.body.conflict) {
                    // Someone else changed it meanwhile: show theirs, and the person can click the title again
                    if (findItem(item.id)) onItemUpdated(res.body.item);
                    toast('Someone else changed this just now. Showing their version: click the title to try again.', true);
                    return;
                }
                finished = false;
                input.disabled = false;
                state.editingId = item.id;
                error.textContent = res.status === 404 ? 'That clip is gone.' : (res.body && res.body.error) || 'Could not save.';
                input.focus();
            }).catch(function () {
                finished = false;
                input.disabled = false;
                state.editingId = item.id;
                error.textContent = 'Could not reach the server.';
                input.focus();
            });
        }
        input.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') { event.preventDefault(); save(); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); leave(); }
        });
        // Clicking elsewhere saves, like pressing Enter
        input.addEventListener('blur', function () { setTimeout(save, 0); });
    }

    // Edit a note in place: the title and text become fields, Save sends them, Cancel goes back
    function editNote(item) {
        state.editingId = item.id;
        // The version this form started from (see editFileTitle): the server decides whether it is still current
        var baseEditedAt = item.editedAt || null;
        var actions = $('detailActions');
        var body = $('detailBody');
        actions.textContent = '';
        body.textContent = '';
        var form = make('form', 'edit-form');
        var title = make('input');
        title.type = 'text';
        title.maxLength = 150;
        title.placeholder = 'Title (Optional)';
        var split = P.splitTitle(item);
        title.value = split ? split.title : item.hasTitle ? item.title : '';
        title.setAttribute('aria-label', 'Title (optional)');
        var text = make('textarea');
        text.value = split ? split.text : item.text;
        text.setAttribute('aria-label', 'Note');
        var error = make('small', 'field-error');
        error.setAttribute('role', 'alert');
        form.appendChild(title);
        form.appendChild(text);
        form.appendChild(error);
        body.appendChild(form);
        var conflict = conflictPrompt(form, 'note');

        function leave() {
            state.editingId = null;
            var current = findItem(item.id);
            if (current && state.selectedId === item.id) renderDetail(current); else showSomethingElse(0);
        }
        var save = button('Save', 'primary', function () { form.requestSubmit(); });
        actions.appendChild(save);
        actions.appendChild(button('Cancel', 'ghost', leave));

        function send() {
            error.textContent = '';
            conflict.clear();
            if (!text.value.trim()) { error.textContent = 'A note cannot be empty.'; text.focus(); return; }
            save.disabled = true;
            api(base + '/items/' + item.id, { method: 'PUT', body: { title: title.value, text: text.value, baseEditedAt: baseEditedAt } }).then(function (res) {
                save.disabled = false;
                if (res.ok) {
                    state.editingId = null;
                    onItemUpdated(res.body); // also shows the saved note in the pane
                    toast('Saved');
                } else if (res.status === 401) {
                    locked();
                } else if (res.status === 404) {
                    error.textContent = 'That note is gone.';
                } else if (res.status === 409 && res.body && res.body.conflict) {
                    // Nothing was saved and nothing typed here is lost: the form stays as it is
                    var theirs = res.body.item;
                    save.disabled = true; // saving again would only conflict again: choose first
                    conflict.show(function () {
                        baseEditedAt = theirs.editedAt || null;
                        send();
                    }, function () {
                        conflict.clear();
                        state.editingId = null;
                        if (findItem(item.id)) onItemUpdated(theirs); else leave();
                        toast('Showing their version');
                    });
                } else {
                    error.textContent = (res.body && res.body.error) || 'Could not save.';
                }
            }).catch(function () { save.disabled = false; error.textContent = 'Could not reach the server.'; });
        }
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (!save.disabled) send();
        });
        form.addEventListener('keydown', function (event) {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); form.requestSubmit(); }
            else if (event.key === 'Escape') { event.preventDefault(); leave(); }
        });
        // From the top: a long note would otherwise open at its end, with its first lines out of sight
        text.focus();
        text.setSelectionRange(0, 0);
        text.scrollTop = 0;
    }

    function onItemDeleted(id) {
        if (state.editingId === id) state.editingId = null;
        var index = state.items.findIndex(function (item) { return item.id === id; });
        // A clip on the page is one fewer match on the server too. One that was not loaded (further down) is not
        // counted off: it may not have matched the search, and the next page read sets the total right.
        if (index !== -1 && state.total > 0) state.total--;
        state.items = state.items.filter(function (item) { return item.id !== id; });
        var el = document.querySelector('.clip[data-id="' + id + '"]');
        if (el) el.remove();
        updateCounts();
        // A note that was just revealed stays on screen (its text is no longer anywhere else) until another clip is opened
        if (state.selectedId === id && state.revealedId !== id) showSomethingElse(index);
    }

    // Brings a deleted item back (the Undo button). The live event may deliver it too: onItemAdded ignores a known id.
    function restoreItem(id) {
        api(base + '/items/' + id + '/restore', { method: 'POST' }).then(function (res) {
            if (res.ok) { onItemAdded(res.body); toast('Restored'); }
            else if (res.status === 401) locked();
            else if (res.status === 404) toast('Too late: that item cannot be brought back any more.', true);
            else toast((res.body && res.body.error) || 'Could not bring it back.', true);
        }).catch(function () { toast('Could not reach the server.', true); });
    }

    function removeItem(item) {
        api(base + '/items/' + item.id, { method: 'DELETE' }).then(function (res) {
            if (res.ok || res.status === 404) onItemDeleted(item.id);
            else if (res.status === 401) locked();
            else toast('Could not delete that.', true);
            if (res.ok && res.body && res.body.undoUntil) {
                // The Undo toast stays until the undo time is up, but never longer than 10 seconds
                var left = new Date(res.body.undoUntil).getTime() - Date.now();
                toast((item.kind === 'file' ? 'File' : 'Note') + ' deleted', false, {
                    action: { label: 'Undo', onClick: function () { restoreItem(item.id); } },
                    duration: left > 0 ? Math.min(10000, left) : 4000,
                });
            }
        });
    }

    // The note box starts at two rows and keeps one empty row under what is typed or pasted, up to the max-height in
    // styles.css, then scrolls. A size dragged by hand is kept: from there the box only grows.
    var fitted = '';

    function fitNote() {
        var box = $('noteInput');
        // Nothing to measure while the form is closed
        if (!box.clientWidth) return;
        var dragged = box.style.height && box.style.height !== fitted ? box.offsetHeight : 0;
        // Squeezed flat for a moment, its scroll height is the height of the text alone
        box.style.minHeight = '0';
        box.style.height = '0';
        var needed = box.scrollHeight + parseFloat(getComputedStyle(box).lineHeight) + box.offsetHeight - box.clientHeight;
        box.style.minHeight = '';
        box.style.height = Math.ceil(Math.max(needed, dragged)) + 'px';
        // (a hand-dragged size stays "not ours", so it is remembered next time)
        fitted = dragged > needed ? '' : box.style.height;
    }

    $('noteInput').addEventListener('input', fitNote);
    window.addEventListener('resize', fitNote);

    $('composer').addEventListener('submit', function (event) {
        event.preventDefault();
        if (stashContent() === 'files') return;
        var input = $('noteInput');
        var error = $('noteError');
        error.textContent = '';
        var text = input.value;
        if (!text.trim()) { error.textContent = 'Write something first.'; input.focus(); return; }
        var submit = $('addNoteButton');
        submit.disabled = true;
        // With no title typed, the first line is saved as the title. Not for a secret or burn note: a title is not masked
        var split = !$('titleInput').value.trim() && !$('burnInput').checked && !$('secretInput').checked
            ? P.splitTitle({ kind: 'note', text: text }) : null;
        var note = {
            // (files take their title from the same box, which a files-only stash always shows)
            title: split ? split.title : $('titleInput').value,
            text: split ? split.text : text,
            burn: $('burnInput').checked,
            secret: $('secretInput').checked,
            expires: $('itemTtlSelect').value,
        };
        api(base + '/notes', { method: 'POST', body: note }).then(function (res) {
            submit.disabled = false;
            if (res.ok) {
                input.value = '';
                fitNote();
                $('titleInput').value = '';
                // The options are for one note: the next one starts plain
                $('burnInput').checked = false;
                $('secretInput').checked = false;
                $('itemTtlSelect').value = '';
                onItemAdded(res.body);
                toast('Note added');
                input.focus();
            } else if (res.status === 401) {
                locked();
            } else {
                error.textContent = (res.body && res.body.error) || 'Could not add the note.';
            }
        }).catch(function () {
            submit.disabled = false;
            error.textContent = 'Could not reach the server.';
        });
    });

    // The title box, kept out of the way: a note's first line is its title. Whether it shows is remembered on this device.
    var TITLE_BOX_KEY = 'stashly.composerTitle';
    var paintNotePlaceholder = function () {};

    function setTitleShown(shown) {
        $('composer').classList.toggle('with-title', shown);
        var button = $('titleToggle');
        button.setAttribute('aria-pressed', String(shown));
        button.title = shown ? 'Remove the separate title' : 'Add a separate title';
        button.setAttribute('aria-label', button.title);
        button.classList.toggle('active', shown);
        // A title that cannot be seen is not sent
        if (!shown) $('titleInput').value = '';
        paintNotePlaceholder();
    }

    $('titleToggle').addEventListener('click', function () {
        var shown = !$('composer').classList.contains('with-title');
        setTitleShown(shown);
        try { localStorage.setItem(TITLE_BOX_KEY, shown ? '1' : '0'); } catch (e) { /* storage may be blocked */ }
        $(shown ? 'titleInput' : 'noteInput').focus();
    });

    // The note box is one line tall, so on a phone a long hint would wrap and show half of its second line.
    // The short form has no Ctrl+Enter either, which a phone's keyboard does not have.
    (function shortPlaceholder() {
        var box = $('noteInput');
        var phone = window.matchMedia('(max-width: 760px)');
        function set() {
            var titled = $('composer').classList.contains('with-title');
            box.setAttribute('placeholder', phone.matches ? (titled ? 'Write or paste a note...' : 'First line is the title...')
                : 'Write or paste a note.' + (titled ? '' : ' The first line becomes the title') + ' (Ctrl+Enter to add)');
        }
        paintNotePlaceholder = set;
        set();
        if (phone.addEventListener) phone.addEventListener('change', set); else phone.addListener(set);
    })();

    $('noteInput').addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            $('composer').requestSubmit();
        }
    });

    $('titleInput').addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); $('noteInput').focus(); }
    });

    try { setTitleShown(localStorage.getItem(TITLE_BOX_KEY) === '1'); } catch (e) { /* storage may be blocked */ }

    // The form is kept out of the way (the Add clip button in the header opens it, or the + in the phone's top bar), so the list has the room, most of all on a phone.
    // Open or closed is remembered on this device. Starting an upload (a paste, a drop) opens it, so its progress is seen.
    var COMPOSER_KEY = 'stashly.composerOpen';

    function setComposerOpen(open, save, focus) {
        $('composer').classList.toggle('collapsed', !open);
        if (open) fitNote();
        var toggle = $('composeToggle');
        toggle.setAttribute('aria-expanded', String(open));
        // Blue while there is a form to open; plain once it is open
        toggle.classList.toggle('primary', !open);
        toggle.classList.toggle('ghost', open);
        toggle.title = open ? 'Hide the new clip form' : 'New note or file';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.querySelector('.btn-label').textContent = open ? 'Hide form' : 'New';
        if (save) { try { localStorage.setItem(COMPOSER_KEY, open ? '1' : '0'); } catch (e) { /* storage may be blocked */ } }
        if (open && focus) (state.stash && stashContent() === 'files' ? $('dropZone') : $('composer').classList.contains('with-title') ? $('titleInput') : $('noteInput')).focus();
    }

    $('composeToggle').addEventListener('click', function () {
        setComposerOpen($('composer').classList.contains('collapsed'), true, true);
    });

    // The + in the phone's top bar: it presses the Add clip button (which is hidden on a phone) and follows it, so the role
    // rules (only with full access) and the open/closed state stay in one place
    var addTop = $('addTopButton');
    if (addTop) {
        var mirror = function () {
            var source = $('composeToggle');
            addTop.classList.toggle('hidden', source.classList.contains('hidden'));
            addTop.setAttribute('aria-expanded', source.getAttribute('aria-expanded'));
            addTop.title = source.title;
            addTop.setAttribute('aria-label', source.title);
        };
        addTop.addEventListener('click', function () { $('composeToggle').click(); });
        if (window.MutationObserver) new MutationObserver(mirror).observe($('composeToggle'), { attributes: true, attributeFilter: ['class', 'aria-expanded', 'title'] });
        mirror();
    }

    try { setComposerOpen(localStorage.getItem(COMPOSER_KEY) === '1', false, false); } catch (e) { /* stays closed */ }

    // What the other parts use
    P.showComposer = function () { if ($('composer').classList.contains('collapsed')) setComposerOpen(true, false, false); };
    P.setPinned = setPinned;
    P.editFileTitle = editFileTitle;
    P.editNote = editNote;
    P.editTitleInline = editTitleInline;
    P.onItemDeleted = onItemDeleted;
    P.removeItem = removeItem;
})();
