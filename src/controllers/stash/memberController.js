// People a stash is shared with by name (the owner only): who they are and what each may do.
const { StashPart } = require('./part');
const { normalizeUsername } = require('../../models/userModel');

class MemberController extends StashPart {
    // The owner may share a stash with at most this many people
    static MAX_MEMBERS = 20;

    // Answers with the reason and returns false unless the caller is the owner of a stash that can be shared
    mayShare(req, res) {
        if (!this.isOwner(req)) {
            res.status(403).json({ error: req.stash.owner_id ? 'Only the owner of this stash can share it with people.' : 'Only a stash made while signed in can be shared with people. This one has no owner.' });
            return false;
        }
        if (this.model.isClipboardStash(req.stash.id)) {
            res.status(403).json({ error: 'Your Clipboard stash is only for you.' });
            return false;
        }
        return true;
    }

    presentMember(row) {
        return { username: row.username, displayName: row.display_name || null, role: row.role, addedAt: row.added_at, disabled: Boolean(row.disabled) };
    }

    listMembers = (req, res) => {
        if (!this.mayShare(req, res)) return;
        res.json({ members: this.users.listMembers(req.stash.id).map(row => this.presentMember(row)), max: MemberController.MAX_MEMBERS });
    };

    // Shares the stash with an account by its exact username, or changes the role of someone it is already shared with
    setMember = (req, res) => {
        if (!this.mayShare(req, res)) return;
        const body = req.body || {};
        const username = normalizeUsername(body.username);
        if (!username) return res.status(400).json({ error: 'Enter the username of the person.', field: 'username' });
        if (body.role !== 'full' && body.role !== 'view') return res.status(400).json({ error: 'Pick "Can edit" or "Read only".', field: 'role' });
        const person = this.users.findByUsername(username);
        // The same answer for no such account and a disabled one
        if (!person || person.disabled) return res.status(404).json({ error: 'There is no active account with that username.', field: 'username' });
        if (person.id === req.user.id) return res.status(400).json({ error: 'You own this stash already.', field: 'username' });
        const had = this.users.getMemberRole(person.id, req.stash.id);
        if (!had && this.users.countMembers(req.stash.id) >= MemberController.MAX_MEMBERS) {
            return res.status(409).json({ error: `A stash can be shared with at most ${MemberController.MAX_MEMBERS} people. Remove someone first.` });
        }
        this.users.addMember(req.stash.id, person.id, body.role, this.now());
        this.audit('stash.shared', { req, stash: req.stash, detail: { user: person.id, role: body.role, changed: Boolean(had) } });
        res.status(had ? 200 : 201).json({ member: this.presentMember({ ...person, user_id: person.id, role: body.role, added_at: this.now().toISOString() }) });
    };

    removeMember = (req, res) => {
        if (!this.mayShare(req, res)) return;
        const person = this.users.findByUsername(normalizeUsername(req.params.username));
        if (!person || !this.users.removeMember(req.stash.id, person.id)) return res.status(404).json({ error: 'The stash is not shared with that person.' });
        this.audit('stash.unshared', { req, stash: req.stash, detail: { user: person.id } });
        res.json({ ok: true });
    };
}

module.exports = { MemberController };
