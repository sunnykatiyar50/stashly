// Lists the entries of a zip file from its central directory, without unpacking anything.
// Returns { entries: [{ name, size, isDir }], total, truncated } or { error }.
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
// The end-of-central-directory record is 22 bytes, followed by a comment of up to 64 KB
const EOCD_SIZE = 22;
const TAIL_SIZE = EOCD_SIZE + 0xffff;
// The most of the central directory read for one listing (500 ordinary entries take well under 100 KB)
const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;

// Where the central directory is, from the end of the file (`tail` holds the file's last bytes, from position tailStart)
function findDirectory(tail, tailStart, fileSize) {
    let eocd = -1;
    for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD) { eocd = i; break; }
    }
    if (eocd === -1) return { error: 'This does not look like a zip file.' };
    const total = tail.readUInt16LE(eocd + 10);
    const size = tail.readUInt32LE(eocd + 12);
    const offset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || offset === 0xffffffff || size === 0xffffffff) return { error: 'This zip file is too large to list.' };
    if (offset + size > tailStart + eocd || offset + size > fileSize) return { error: 'The zip file is damaged.' };
    return { total, size, offset };
}

// The entries in `directory` (the central directory, or its first part when it was too big to read whole: `partial`)
function readEntries(directory, total, limit, partial) {
    const entries = [];
    let offset = 0;
    for (let n = 0; n < total && entries.length < limit; n++) {
        const fits = offset + 46 <= directory.length && offset + 46 + directory.readUInt16LE(offset + 28) <= directory.length;
        if (!fits && partial) break;
        if (!fits || directory.readUInt32LE(offset) !== CENTRAL) return { error: 'The zip file is damaged.' };
        const flags = directory.readUInt16LE(offset + 8);
        const size = directory.readUInt32LE(offset + 24);
        const nameLength = directory.readUInt16LE(offset + 28);
        const extraLength = directory.readUInt16LE(offset + 30);
        const commentLength = directory.readUInt16LE(offset + 32);
        const nameStart = offset + 46;
        // Bit 11 means UTF-8; otherwise the name is in the old DOS code page, of which latin1 is the closest simple reading
        const name = directory.toString(flags & 0x0800 ? 'utf8' : 'latin1', nameStart, nameStart + nameLength);
        entries.push({ name, size, isDir: name.endsWith('/') });
        offset = nameStart + nameLength + extraLength + commentLength;
    }
    return { entries, total, truncated: total > entries.length };
}

// A zip file that is in memory
function listZip(buffer, limit = 500) {
    const tailStart = Math.max(0, buffer.length - TAIL_SIZE);
    const where = findDirectory(buffer.subarray(tailStart), tailStart, buffer.length);
    if (where.error) return where;
    const length = Math.min(where.size, MAX_DIRECTORY_BYTES);
    return readEntries(buffer.subarray(where.offset, where.offset + length), where.total, limit, length < where.size);
}

// A zip file on disk, read in two small parts (its end, then its central directory) instead of whole.
// read(start, length) resolves to the bytes at that position; size is the file's size.
async function listZipFile(read, size, limit = 500) {
    if (size < EOCD_SIZE) return { error: 'This does not look like a zip file.' };
    const tailStart = Math.max(0, size - TAIL_SIZE);
    const where = findDirectory(await read(tailStart, size - tailStart), tailStart, size);
    if (where.error) return where;
    const length = Math.min(where.size, MAX_DIRECTORY_BYTES);
    return readEntries(await read(where.offset, length), where.total, limit, length < where.size);
}

module.exports = { listZip, listZipFile };
