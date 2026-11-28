// The stash page, part 8 of 11: Options > Organize > Tags, every tag with its count, to rename or delete across the whole stash.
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

    // Functions that live in the other parts of the page, called through P so the load order does not matter
    function load() { return P.load.apply(null, arguments); }
    function locked() { return P.locked.apply(null, arguments); }

    function tagError(message) { $('tagManagerError').textContent = message || ''; }

    // Applies a rename or a delete to what this page knows: the tag list, the strip above the list, the tags being filtered by
    function appliedTags(body, from, to) {
        state.tagList = body.tags || [];
        var filters = state.filters.tags || [];
        if (filters.indexOf(from) !== -1) {
            state.filters = { search: state.filters.search, startDate: state.filters.startDate, endDate: state.filters.endDate, tags: filters.filter(function (name) { return name !== from; }).concat(to && filters.indexOf(to) === -1 ? [to] : []) };
        }
        if (P.renderTagBar) P.renderTagBar();
        renderTagManager();
        // The rows show the new names: read the list again (other pages are told by the server)
        lastOwnTagChange = Date.now();
        load(true);
    }

    var lastOwnTagChange = 0;

    // Another page changed the tags: read the list again, unless this page just did
    function onTagsChanged() {
        if (Date.now() - lastOwnTagChange < 1500) return;
        load(true);
    }

    function tagRow(entry) {
        var row = make('div', 'tag-manage-row');
        var chip = make('span', 'tag-chip static');
        chip.appendChild(make('span', null, entry.name));
        row.appendChild(chip);
        row.appendChild(make('span', 'muted tag-manage-count', entry.count + (entry.count === 1 ? ' clip' : ' clips')));
        var actions = make('span', 'tag-manage-actions');
        var rename = make('button', 'ghost small', 'Rename');
        rename.type = 'button';
        rename.setAttribute('aria-label', 'Rename the tag ' + entry.name);
        var remove = make('button', 'danger-ghost small', 'Delete');
        remove.type = 'button';
        remove.setAttribute('aria-label', 'Delete the tag ' + entry.name);
        actions.appendChild(rename);
        actions.appendChild(remove);
        row.appendChild(actions);

        rename.addEventListener('click', function () {
            tagError('');
            row.textContent = '';
            var form = make('form', 'tag-rename-form');
            form.noValidate = true;
            var input = make('input', 'mono');
            input.type = 'text';
            input.maxLength = 24;
            input.value = entry.name;
            input.autocomplete = 'off';
            input.setAttribute('aria-label', 'New name for the tag ' + entry.name);
            var save = make('button', 'primary small', 'Save');
            save.type = 'submit';
            var cancel = make('button', 'ghost small', 'Cancel');
            cancel.type = 'button';
            form.appendChild(input);
            form.appendChild(save);
            form.appendChild(cancel);
            row.appendChild(form);
            input.focus();
            input.select();
            cancel.addEventListener('click', renderTagManager);
            form.addEventListener('submit', function (event) {
                event.preventDefault();
                var to = P.cleanTag(input.value);
                if (!to) { tagError('A tag can only have letters, numbers, - and _ (up to 24 characters).'); input.focus(); return; }
                if (to === entry.name) { renderTagManager(); return; }
                save.disabled = true;
                api(base + '/tags/rename', { method: 'POST', body: { from: entry.name, to: to } }).then(function (res) {
                    if (res.ok) {
                        appliedTags(res.body, entry.name, to);
                        toast('Renamed ' + entry.name + ' to ' + to + ' on ' + res.body.changed + (res.body.changed === 1 ? ' clip' : ' clips'));
                    } else if (res.status === 401) { $('optionsDialog').close(); locked(); }
                    else { save.disabled = false; tagError((res.body && res.body.error) || 'Could not rename the tag.'); }
                }).catch(function () { save.disabled = false; tagError('Could not reach the server.'); });
            });
        });

        remove.addEventListener('click', function () {
            tagError('');
            if (!window.confirm('Remove the tag "' + entry.name + '" from ' + entry.count + (entry.count === 1 ? ' clip' : ' clips') + '? The clips stay.')) return;
            remove.disabled = true;
            api(base + '/tags/' + encodeURIComponent(entry.name), { method: 'DELETE' }).then(function (res) {
                if (res.ok) {
                    appliedTags(res.body, entry.name, null);
                    toast('Removed the tag ' + entry.name + ' from ' + res.body.changed + (res.body.changed === 1 ? ' clip' : ' clips'));
                } else if (res.status === 401) { $('optionsDialog').close(); locked(); }
                else { remove.disabled = false; tagError((res.body && res.body.error) || 'Could not remove the tag.'); }
            }).catch(function () { remove.disabled = false; tagError('Could not reach the server.'); });
        });
        return row;
    }

    function renderTagManager() {
        var box = $('tagManager');
        box.textContent = '';
        var list = state.tagList || [];
        if (!list.length) {
            box.appendChild(make('span', 'muted', 'No tags yet. Open a clip and add one on its Tags line.'));
            return;
        }
        list.forEach(function (entry) { box.appendChild(tagRow(entry)); });
    }

    // What the other parts use
    P.renderTagManager = renderTagManager;
    P.onTagsChanged = onTagsChanged;
})();
