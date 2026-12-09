// The stash page, part 9 of 11: Options > Access > Share with people (the owner only).
(function () {
    'use strict';

    var P = window.StashlyPage;
    // From part 1 (already loaded)
    var base = P.base;
    var $ = P.$;
    var api = P.api;
    var toast = P.toast;
    var make = P.make;
    var state = P.state;

    // Functions that live in the other parts of the page, called through P so the load order does not matter
    function locked() { return P.locked.apply(null, arguments); }

    // Sharing with named people (the owner only). The people are listed with what each can do, and the box suggests
    // usernames as the owner types.
    var peopleMax = 20;
    var suggestTimer = null;
    var suggestSeq = 0;

    function peopleError(message) { $('peopleError').textContent = message || ''; }

    function paintPeople(members) {
        var list = $('peopleList');
        list.textContent = '';
        members.forEach(function (member) {
            var li = make('li', 'people-row');
            var who = make('span', 'people-name');
            who.appendChild(make('strong', null, member.displayName || member.username));
            if (member.displayName) who.appendChild(make('span', 'muted mono', ' @' + member.username));
            if (member.disabled) who.appendChild(make('span', 'chip warn', 'Disabled'));
            li.appendChild(who);
            var role = document.createElement('select');
            role.setAttribute('aria-label', 'What ' + member.username + ' can do');
            [['full', 'Can edit'], ['view', 'Read only']].forEach(function (pair) {
                var option = make('option', null, pair[1]);
                option.value = pair[0];
                if (pair[0] === member.role) option.selected = true;
                role.appendChild(option);
            });
            role.addEventListener('change', function () {
                var wanted = role.value;
                // One change at a time, so an earlier answer cannot land after a later one
                role.disabled = true;
                api(base + '/members', { method: 'PUT', body: { username: member.username, role: wanted } }).then(function (res) {
                    role.disabled = false;
                    if (res.ok) {
                        // What a later failed change goes back to
                        member.role = wanted;
                        toast(member.username + ': ' + (wanted === 'full' ? 'can edit' : 'read only'));
                    } else {
                        role.value = member.role;
                        peopleError((res.body && res.body.error) || 'Could not change that.');
                    }
                }).catch(function () {
                    role.disabled = false;
                    role.value = member.role;
                    peopleError('Could not reach the server.');
                });
            });
            li.appendChild(role);
            var remove = make('button', 'danger-ghost small', 'Remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Remove ' + member.username);
            remove.addEventListener('click', function () {
                remove.disabled = true;
                api(base + '/members/' + encodeURIComponent(member.username), { method: 'DELETE' }).then(function (res) {
                    if (res.ok || res.status === 404) { toast(member.username + ' no longer has access'); loadPeople(); }
                    else { remove.disabled = false; peopleError((res.body && res.body.error) || 'Could not remove them.'); }
                }).catch(function () { remove.disabled = false; peopleError('Could not reach the server.'); });
            });
            li.appendChild(remove);
            list.appendChild(li);
        });
        $('peopleCount').textContent = members.length ? members.length + ' of ' + peopleMax + ' people' : 'Not shared with anyone yet.';
        // The access choice reads the list: a private stash with people in it is "Specific people"
        state.memberCount = members.length;
        if (P.paintAccess) P.paintAccess();
    }

    function loadPeople() {
        peopleError('');
        api(base + '/members').then(function (res) {
            if (!res.ok || !res.body) { peopleError((res.body && res.body.error) || 'Could not load the list.'); return; }
            peopleMax = res.body.max || 20;
            paintPeople(res.body.members);
        }).catch(function () { peopleError('Could not reach the server.'); });
    }

    function clearSuggest() {
        $('peopleSuggest').textContent = '';
        $('peopleSuggest').classList.add('hidden');
        $('peopleInput').setAttribute('aria-expanded', 'false');
        $('peopleInput').removeAttribute('aria-activedescendant');
    }

    $('peopleInput').addEventListener('blur', function () { setTimeout(clearSuggest, 100); });
    // Arrow keys move through the suggestions, Enter picks the marked one (or adds what is typed), Esc closes the list
    function marked() { return $('peopleSuggest').querySelector('li.active'); }

    function mark(next) {
        var items = $('peopleSuggest').querySelectorAll('li');
        if (!items.length) return;
        var current = marked();
        var index = current ? Array.prototype.indexOf.call(items, current) : -1;
        if (current) current.classList.remove('active');
        index = (index + next + items.length) % items.length;
        items[index].classList.add('active');
        $('peopleInput').setAttribute('aria-activedescendant', items[index].id);
    }

    function pick(option) {
        $('peopleInput').value = option.dataset.username;
        $('peopleInput').removeAttribute('aria-activedescendant');
        clearSuggest();
    }

    $('peopleInput').addEventListener('keydown', function (event) {
        var open = !$('peopleSuggest').classList.contains('hidden');
        if (event.key === 'Escape') { if (open) { event.stopPropagation(); event.preventDefault(); } clearSuggest(); }
        else if (open && event.key === 'ArrowDown') { event.preventDefault(); mark(1); }
        else if (open && event.key === 'ArrowUp') { event.preventDefault(); mark(-1); }
        else if (open && event.key === 'Enter' && marked()) { event.preventDefault(); pick(marked()); }
    });

    $('peopleInput').addEventListener('input', function () {
        peopleError('');
        var typed = $('peopleInput').value.trim();
        clearTimeout(suggestTimer);
        // Too short to suggest: also drop any answer still on its way, so it cannot reopen the list
        if (typed.length < 2) { suggestSeq++; clearSuggest(); return; }
        var mine = ++suggestSeq;
        suggestTimer = setTimeout(function () {
            api('/api/me/users/suggest?q=' + encodeURIComponent(typed)).then(function (res) {
                // An answer for something typed before the latest letter is thrown away
                if (mine !== suggestSeq || !res.ok || !res.body) return;
                var box = $('peopleSuggest');
                box.textContent = '';
                $('peopleInput').removeAttribute('aria-activedescendant');
                res.body.users.forEach(function (user) {
                    var option = make('li', null);
                    option.setAttribute('role', 'option');
                    option.id = 'peopleOption' + box.children.length;
                    option.dataset.username = user.username;
                    option.appendChild(make('strong', null, user.username));
                    if (user.displayName) option.appendChild(make('span', 'muted', user.displayName));
                    // mousedown, so it lands before the box loses focus
                    option.addEventListener('mousedown', function (event) {
                        event.preventDefault();
                        pick(option);
                    });
                    box.appendChild(option);
                });
                box.classList.toggle('hidden', !res.body.users.length);
                $('peopleInput').setAttribute('aria-expanded', res.body.users.length ? 'true' : 'false');
            }).catch(function () { /* no suggestions: the person can still type the whole name */ });
        }, 200);
    });

    $('peopleForm').addEventListener('submit', function (event) {
        event.preventDefault();
        var username = $('peopleInput').value.trim();
        if (!username) { peopleError('Enter the username of the person.'); return; }
        $('peopleAdd').disabled = true;
        api(base + '/members', { method: 'PUT', body: { username: username, role: $('peopleRole').value } }).then(function (res) {
            $('peopleAdd').disabled = false;
            if (res.ok) {
                $('peopleInput').value = '';
                clearSuggest();
                toast(res.body.member.username + ' can now open this stash');
                loadPeople();
            } else if (res.status === 401) {
                $('optionsDialog').close();
                locked();
            } else {
                peopleError((res.body && res.body.error) || 'Could not share the stash.');
            }
        }).catch(function () { $('peopleAdd').disabled = false; peopleError('Could not reach the server.'); });
    });

    // What the other parts use
    P.loadPeople = loadPeople;
})();
