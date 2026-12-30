// Small rules about a stash that more than one controller needs

// The most clips one bulk delete, restore, pin, unpin or move may name
const MAX_BULK = 500;

// What a stash takes: notes and files, notes only, or files only (older rows have no value: everything)
const CONTENT_KINDS = ['all', 'notes', 'files'];
const contentOf = stash => (CONTENT_KINDS.includes(stash.content) ? stash.content : 'all');

// Which files a stash takes: its own choice, or the safe list when it has made none
const FILE_MODES = ['safe', 'no-programs', 'any'];
// A guest's stash (no owner) takes only the safe list while the admin's "Guest stashes take only safe file types" is on
const fileTypesLocked = (stash, config) => Boolean(config && config.guestSafeFilesOnly && !stash.owner_id);
const fileTypesOf = (stash, config) => (fileTypesLocked(stash, config) ? 'safe' : FILE_MODES.includes(stash.file_types) ? stash.file_types : 'safe');

module.exports = { MAX_BULK, CONTENT_KINDS, contentOf, FILE_MODES, fileTypesOf, fileTypesLocked };
