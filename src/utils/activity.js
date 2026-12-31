// The activity log that people can read in the app: what a signed-in person did (User Settings > Activity), and what
// anyone did on the public stashes (Server Settings > Activity, admins only). It is separate from the operator's audit
// log (auditLog.js, stdout): it is kept in the database, for ACTIVITY_DAYS days.
//
// One middleware sees every request and records the ones listed below once they have been answered. It keeps the time,
// who, what, the stash name, the address and the browser. Never note text, file names, passwords or tokens.

const S = '/stashes/([^/]+)';
const N = '(\\d+)';

// [method, path after /api, words shown]. Only what is listed here is recorded (an admin's changes aside, see below),
// so page loads, live updates and upload pieces do not fill the log.
const RULES = [
    ['POST', '/stashes', 'Created a stash'],
    ['DELETE', S, 'Deleted a stash'],
    ['POST', `${S}/unlock`, 'Entered the stash password'],
    ['POST', `${S}/redeem`, 'Opened a share link'],
    ['POST', `${S}/logout`, 'Locked a stash'],
    ['POST', `${S}/vault/recover`, 'Recovered a Vault stash'],
    ['POST', `${S}/notes`, 'Added a note'],
    ['POST', `${S}/files`, 'Uploaded a file'],
    ['POST', `${S}/uploads/[^/]+/complete`, 'Uploaded a file'],
    ['GET', `${S}/files/${N}`, 'Downloaded a file'],
    ['GET', `${S}/export(?:/clipper)?`, 'Exported a stash'],
    ['POST', `${S}/import`, 'Imported clips'],
    ['POST', `${S}/latest`, 'Read the latest note'],
    ['PUT', `${S}/items/${N}`, 'Edited a note'],
    ['DELETE', `${S}/items/${N}`, 'Deleted a clip'],
    ['POST', `${S}/items/${N}/restore`, 'Restored a clip'],
    ['POST', `${S}/items/${N}/reveal`, 'Revealed a burn note'],
    ['POST', `${S}/items/${N}/pin`, 'Pinned or unpinned a clip'],
    ['PUT', `${S}/items/${N}/tags`, 'Changed a clip\'s tags'],
    ['POST', `${S}/items/${N}/share`, 'Made a link to a clip'],
    ['DELETE', `${S}/items/${N}/share`, 'Cancelled a clip link'],
    ['POST', `${S}/items/bulk`, 'Changed several clips'],
    ['POST', `${S}/items/move`, 'Moved or copied clips'],
    ['POST', `${S}/reorder`, 'Reordered clips'],
    ['PUT', `${S}/(?:keep-last|content|file-types|first-line-title|display-name)`, 'Changed stash settings'],
    ['PUT', `${S}/private`, 'Changed who can open a stash'],
    ['PUT', `${S}/access`, 'Changed stash access'],
    ['PUT', `${S}/mcp`, 'Changed AI assistant access'],
    ['PUT', `${S}/members`, 'Shared a stash with someone'],
    ['DELETE', `${S}/members/[^/]+`, 'Removed someone from a stash'],
    ['POST', `${S}/extend`, 'Extended a stash'],
    ['POST', `${S}/password`, 'Changed a stash password'],
    ['POST', `${S}/rename`, 'Renamed a stash'],
    ['POST', `${S}/tags/rename`, 'Renamed a tag'],
    ['DELETE', `${S}/tags/[^/]+`, 'Deleted a tag'],
    ['POST', `${S}/owner`, 'Transferred a stash'],
    ['POST', `${S}/sign-out-others`, 'Signed others out of a stash'],
    ['POST', `${S}/share-links`, 'Made a share link'],
    ['DELETE', `${S}/share-links/[^/]+`, 'Cancelled a share link'],

    ['POST', '/auth/login', 'Signed in'],
    ['POST', '/auth/logout', 'Signed out'],
    ['POST', '/auth/reset', 'Reset the password'],
    ['PATCH', '/me', 'Changed account details'],
    ['PUT', '/me/email', 'Changed the email address'],
    ['POST', '/me/password', 'Changed the password'],
    ['PUT', '/me/accent', 'Changed the theme colour'],
    ['PUT', '/me/mcp-default', 'Changed the AI assistant default'],
    ['POST', '/me/mcp-tokens', 'Made an access token'],
    ['DELETE', `/me/mcp-tokens/${N}`, 'Revoked an access token'],
    ['PUT', '/me/clipboard', 'Chose the clipboard stash'],
    ['POST', '/me/clipboard/notes', 'Saved from the clipboard'],
    ['POST', '/me/stashes', 'Added a stash to My stashes'],
    ['DELETE', '/me/stashes/([^/]+)', 'Removed a stash from My stashes'],
    ['PUT', '/me/stashes/([^/]+)/(?:group|pin)', 'Organised My stashes'],
    ['PUT', '/me/groups', 'Renamed a stash group'],
    ['GET', '/me/export', 'Exported stashes'],
    ['POST', '/me/restore/[^/]+', 'Restored stashes'],

    ['POST', '/admin/login', 'Signed in to the admin area'],
    ['POST', '/admin/logout', 'Signed out of the admin area'],
    ['PUT', '/admin/settings', 'Changed server settings'],
    ['GET', '/admin/backup', 'Downloaded a backup'],
].map(([method, pattern, label]) => ({ method, label, regex: new RegExp(`^/api${pattern}/?$`), stash: pattern.startsWith(S) || pattern.startsWith('/me/stashes/') }));

// A wrong password is worth seeing too
const RECORD_FAILURES = new Set(['Signed in', 'Entered the stash password']);

const decode = text => {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
};

// A stash anyone who knows its name can open
const isPublic = stash => Boolean(stash) && !stash.password_hash && !stash.is_private;

function createActivity({ store, model, adminAuth, config, now = () => new Date() }) {
    // Writes one line. Nothing is kept for a guest unless it was on a public stash, and a log that cannot be written
    // must not break what was done.
    function add({ req, action, stash, slug, userId, detail, status }) {
        try {
            const user = userId ? store.userById(userId) : req.user;
            const rootAdmin = !user && adminAuth.isAdmin(req);
            const publicStash = isPublic(stash);
            if (!user && !rootAdmin && !publicStash) return;
            store.add({
                at: now().toISOString(),
                userId: user ? user.id : null,
                actor: user ? user.username : rootAdmin ? 'Admin' : 'Guest',
                action,
                stash: (stash && stash.slug) || slug || null,
                publicStash,
                ip: req.ip || null,
                agent: String(req.headers['user-agent'] || '').slice(0, 300),
                status,
                detail: detail || null,
            });
        } catch (err) {
            console.error('Activity log:', err.message);
        }
    }

    function middleware(req, res, next) {
        const url = req.originalUrl.split('?')[0];
        const rule = RULES.find(r => r.method === req.method && r.regex.test(url));
        // Any other change an admin makes is recorded by its address
        const otherAdmin = !rule && req.method !== 'GET' && url.startsWith('/api/admin/');
        if (!rule && !otherAdmin) return next();
        const match = rule ? rule.regex.exec(url) : null;
        // A file is fetched to show it as well as to save it: only saving counts
        if (rule && rule.label === 'Downloaded a file' && req.query.download !== '1') return next();

        // Looked up now: a deleted or renamed stash is gone by the time the answer is sent
        let slug = rule && rule.stash ? decode(match[1]).toLowerCase() : null;
        let stash = slug ? model.findBySlug(slug) : null;
        const user = req.user;
        let answer = null;
        const json = res.json.bind(res);
        res.json = body => {
            answer = body;
            return json(body);
        };

        res.on('finish', () => {
            const action = rule ? rule.label : `Admin change: ${req.method} ${url.slice('/api/admin'.length)}`;
            const failed = res.statusCode >= 400;
            if (failed && !RECORD_FAILURES.has(action)) return;
            // A new stash has its name in the answer
            if (action === 'Created a stash' && answer && answer.slug) {
                slug = answer.slug;
                stash = model.findBySlug(slug);
            }
            const item = rule && /\/(?:items|files)\/(\d+)/.exec(url);
            req.user = req.user || user;
            add({
                req,
                action: failed ? `Failed: ${action.toLowerCase()}` : action,
                stash,
                slug,
                userId: req.activityUserId,
                detail: item ? { clip: Number(item[1]) } : null,
                status: res.statusCode,
            });
        });
        next();
    }

    const prune = () => store.prune(new Date(now().getTime() - config.activityDays * 86400000).toISOString());

    return { middleware, add, prune };
}

module.exports = { createActivity, RULES };
