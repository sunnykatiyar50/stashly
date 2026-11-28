// What every part of the stash routes shares. A part (files, tags, members, clip share links) is made by the
// StashController with itself as `stashes`, and reads the model, config, clock and logs from it, so tests and the app
// configure one controller and every part follows. Handlers are arrow-function fields, so the routes can pass them as
// they are.
class StashPart {
    constructor(stashes) {
        this.stashes = stashes;
    }

    get model() { return this.stashes.model; }
    get events() { return this.stashes.events; }
    get config() { return this.stashes.config; }
    get users() { return this.stashes.users; }
    get audit() { return this.stashes.audit; }
    get metrics() { return this.stashes.metrics; }
    get now() { return this.stashes.now; }

    // Helpers of the stash controller the parts use
    presentItem(...args) { return this.stashes.presentItem(...args); }
    withOrigin(...args) { return this.stashes.withOrigin(...args); }
    trim(...args) { return this.stashes.trim(...args); }
    limitProblem(...args) { return this.stashes.limitProblem(...args); }
    ownedBy(...args) { return this.stashes.ownedBy(...args); }
    isOwner(...args) { return this.stashes.isOwner(...args); }
}

module.exports = { StashPart };
