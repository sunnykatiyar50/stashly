const fs = require('fs');
const zlib = require('zlib');
const { Transform, pipeline } = require('stream');
const { pipeline: pipelineDone } = require('stream/promises');

// Reads entries out of a zip file on disk, one at a time, without ever holding the whole file: the central directory is read
// first (names, sizes, where each entry starts), and an entry is then streamed out and inflated on demand. Used to restore a
// backup (what utils/stashExport.js and the multi-stash export wrote), so only the plain zip form is understood: stored and
// deflated entries, no encryption, no zip64 (the writer never makes any).
//
// Nothing here ever turns an entry's name into a path on disk: names are only keys. An entry that inflates to more than it
// says, or whose CRC does not match, fails instead of being passed on (so a zip bomb or a damaged file stops at its own size).
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_SIZE = 22;
const TAIL_SIZE = EOCD_SIZE + 0xffff;
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;

class ZipError extends Error {}

class ZipFile {
    constructor(file, entries) {
        this.file = file;
        this.entries = entries; // Map: name -> { name, method, compressed, size, crc, offset }
    }

    static async open(file) {
        const handle = await fs.promises.open(file, 'r');
        try {
            const { size } = await handle.stat();
            if (size < EOCD_SIZE) throw new ZipError('This does not look like a zip file.');
            const tailStart = Math.max(0, size - TAIL_SIZE);
            const tail = Buffer.alloc(size - tailStart);
            await handle.read(tail, 0, tail.length, tailStart);
            let eocd = -1;
            for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
                if (tail.readUInt32LE(i) === EOCD) { eocd = i; break; }
            }
            if (eocd < 0) throw new ZipError('This does not look like a zip file.');
            const total = tail.readUInt16LE(eocd + 10);
            const length = tail.readUInt32LE(eocd + 12);
            const offset = tail.readUInt32LE(eocd + 16);
            if (total === 0xffff || length === 0xffffffff || offset === 0xffffffff) throw new ZipError('This zip file is too large to read (zip64 is not supported).');
            if (offset + length > size || length > MAX_DIRECTORY_BYTES) throw new ZipError('The zip file is damaged.');
            const directory = Buffer.alloc(length);
            await handle.read(directory, 0, length, offset);
            const entries = new Map();
            let at = 0;
            for (let n = 0; n < total; n++) {
                if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw new ZipError('The zip file is damaged.');
                const flags = directory.readUInt16LE(at + 8);
                const nameLength = directory.readUInt16LE(at + 28);
                const extraLength = directory.readUInt16LE(at + 30);
                const commentLength = directory.readUInt16LE(at + 32);
                if (at + 46 + nameLength > directory.length) throw new ZipError('The zip file is damaged.');
                const name = directory.toString(flags & 0x0800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength);
                const entry = {
                    name,
                    encrypted: Boolean(flags & 1),
                    method: directory.readUInt16LE(at + 10),
                    crc: directory.readUInt32LE(at + 16),
                    compressed: directory.readUInt32LE(at + 20),
                    size: directory.readUInt32LE(at + 24),
                    offset: directory.readUInt32LE(at + 42),
                };
                if (!name.endsWith('/') && !entries.has(name)) entries.set(name, entry);
                at += 46 + nameLength + extraLength + commentLength;
            }
            return new ZipFile(file, entries);
        } finally {
            await handle.close();
        }
    }

    // Where an entry's data starts: after its local header, whose name and extra field can differ in length from the central record's
    async dataStart(entry) {
        const handle = await fs.promises.open(this.file, 'r');
        try {
            const header = Buffer.alloc(30);
            const { bytesRead } = await handle.read(header, 0, 30, entry.offset);
            if (bytesRead < 30 || header.readUInt32LE(0) !== LOCAL) throw new ZipError(`${entry.name} is damaged.`);
            return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        } finally {
            await handle.close();
        }
    }

    // The entry's bytes as a stream, inflated and checked: it errors if the entry is longer than it says, or does not add up
    async stream(entry) {
        if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) throw new ZipError(`${entry.name} is stored in a way that cannot be read.`);
        const start = await this.dataStart(entry);
        let size = 0;
        let crc = 0;
        const check = new Transform({
            transform(chunk, encoding, done) {
                size += chunk.length;
                if (size > entry.size) return done(new ZipError(`${entry.name} is larger than it says.`));
                crc = zlib.crc32(chunk, crc);
                done(null, chunk);
            },
            flush(done) {
                if (size !== entry.size || crc >>> 0 !== entry.crc) return done(new ZipError(`${entry.name} is damaged.`));
                done();
            },
        });
        if (!entry.compressed) {
            // nothing stored: an empty entry
            const empty = new Transform({ transform(chunk, enc, done) { done(); } });
            pipeline(empty, check, () => {});
            empty.end();
            return check;
        }
        const raw = fs.createReadStream(this.file, { start, end: start + entry.compressed - 1 });
        const stages = entry.method === 8 ? [raw, zlib.createInflateRaw(), check] : [raw, check];
        return pipeline(...stages, () => {});
    }

    // A small entry (a manifest, a note) as a Buffer; refused when it says it is bigger than `max`
    async buffer(entry, max) {
        if (entry.size > max) throw new ZipError(`${entry.name} is too large.`);
        const chunks = [];
        for await (const chunk of await this.stream(entry)) chunks.push(chunk);
        return Buffer.concat(chunks);
    }

    // An entry written to a new file at `dest` (never overwriting one)
    async toFile(entry, dest) {
        const source = await this.stream(entry);
        await pipelineDone(source, fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
    }
}

module.exports = { ZipFile, ZipError };
