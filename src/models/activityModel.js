// The stored activity log (see utils/activity.js)
const PAGE = 50;

class ActivityModel {
    constructor(db) {
        this.db = db;
    }

    userById(id) {
        return this.db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) || null;
    }

    add({ at, userId, actor, action, stash, publicStash, ip, agent, status, detail }) {
        this.db
            .prepare('INSERT INTO activity (at, user_id, actor, action, stash, public_stash, ip, user_agent, status, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(at, userId, actor, action, stash, publicStash ? 1 : 0, ip, agent, status, detail ? JSON.stringify(detail) : null);
    }

    // Newest first, a page at a time (`before` is the last id of the page above). One person's own actions, or what
    // anyone did on public stashes. `q` looks in who, what, the stash name and the address.
    list({ userId, publicOnly, before, q }) {
        const where = [publicOnly ? 'public_stash = 1' : 'user_id = ?'];
        const values = publicOnly ? [] : [userId];
        if (before) {
            where.push('id < ?');
            values.push(before);
        }
        if (q) {
            where.push("(actor LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR stash LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')");
            const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
            values.push(like, like, like, like);
        }
        const rows = this.db.prepare(`SELECT * FROM activity WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${PAGE + 1}`).all(...values);
        return {
            more: rows.length > PAGE,
            entries: rows.slice(0, PAGE).map(row => ({
                id: row.id,
                at: row.at,
                actor: row.actor,
                action: row.action,
                stash: row.stash,
                ip: row.ip,
                userAgent: row.user_agent,
                status: row.status,
                clip: row.detail ? JSON.parse(row.detail).clip : undefined,
            })),
        };
    }

    prune(olderThan) {
        return this.db.prepare('DELETE FROM activity WHERE at < ?').run(olderThan).changes;
    }
}

module.exports = ActivityModel;
