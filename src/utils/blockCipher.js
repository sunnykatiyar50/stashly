const crypto = require('crypto');
const fs = require('fs');
const { Readable, Transform } = require('stream');

// Encrypts and decrypts a stream of bytes with a 32-byte key, in blocks (AES-256-GCM). It is what the encrypted backup
// is made with (utils/backupCrypto.js says where the key comes from).
//
// The output is a 16-byte header (`STF1`, the block size, 8 random bytes) followed by blocks of 64 KiB, each sealed on
// its own with a nonce made of the 8 random bytes and the block number. Sealing in blocks means nothing is held in
// memory beyond one block, however big the input is, and that part of the file can be read without opening all of it.
// The last block is marked as the last, so a file cut short at a block boundary fails to open instead of opening as a
// shorter file. Any changed byte makes the block it is in fail.
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const BLOCK_SIZE = 64 * 1024;
const MAGIC = Buffer.from('STF1');
const HEADER_LENGTH = 16;
const LAST = Buffer.from([1]);
const MORE = Buffer.from([0]);

class CipherError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'CipherError';
        this.code = code;
    }
}

// The size of the plain data inside an encrypted body of this size, or null when it cannot be one
function plainSizeOf(encryptedSize) {
    const body = encryptedSize - HEADER_LENGTH;
    if (!Number.isInteger(body) || body < TAG_LENGTH) return null;
    const blocks = Math.ceil(body / (BLOCK_SIZE + TAG_LENGTH));
    const size = body - blocks * TAG_LENGTH;
    // Every block but the last is full, so a size that fits no whole number of blocks is damaged
    return size >= (blocks - 1) * BLOCK_SIZE && size <= blocks * BLOCK_SIZE ? size : null;
}

const damaged = () => new CipherError('DAMAGED', 'The encrypted data is damaged, was changed, or was made with another key.');

class BlockCipher {
    constructor(key) {
        if (!Buffer.isBuffer(key) || key.length !== 32) throw new CipherError('BAD_KEY', 'The key must be 32 bytes.');
        this.key = key;
    }

    nonce(fileId, index) {
        const nonce = Buffer.alloc(NONCE_LENGTH);
        fileId.copy(nonce, 0);
        nonce.writeUInt32BE(index, 8);
        return nonce;
    }

    sealBlock(fileId, index, plain, last) {
        const cipher = crypto.createCipheriv('aes-256-gcm', this.key, this.nonce(fileId, index));
        cipher.setAAD(last ? LAST : MORE);
        return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    }

    // A stream that turns the bytes written to it into encrypted ones
    sealStream() {
        const cipher = this;
        const fileId = crypto.randomBytes(8);
        const header = Buffer.alloc(HEADER_LENGTH);
        MAGIC.copy(header, 0);
        header.writeUInt32BE(BLOCK_SIZE, 4);
        fileId.copy(header, 8);
        let pending = Buffer.alloc(0);
        let index = 0;
        let started = false;
        return new Transform({
            transform(chunk, encoding, callback) {
                try {
                    if (!started) {
                        started = true;
                        this.push(header);
                    }
                    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
                    // Keep the last (possibly full) block back: only flush knows whether it is the final one
                    while (pending.length > BLOCK_SIZE) {
                        this.push(cipher.sealBlock(fileId, index++, pending.subarray(0, BLOCK_SIZE), false));
                        pending = pending.subarray(BLOCK_SIZE);
                    }
                    callback();
                } catch (err) {
                    callback(err);
                }
            },
            flush(callback) {
                try {
                    if (!started) this.push(header);
                    this.push(cipher.sealBlock(fileId, index, pending, true));
                    callback();
                } catch (err) {
                    callback(err);
                }
            },
        });
    }

    async openBlock(handle, base, fileId, index, blocks, size) {
        const last = index === blocks - 1;
        const plainLength = last ? size - index * BLOCK_SIZE : BLOCK_SIZE;
        const buffer = Buffer.alloc(plainLength + TAG_LENGTH);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, base + HEADER_LENGTH + index * (BLOCK_SIZE + TAG_LENGTH));
        if (bytesRead !== buffer.length) throw damaged();
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, this.nonce(fileId, index));
            decipher.setAAD(last ? LAST : MORE);
            decipher.setAuthTag(buffer.subarray(plainLength));
            return Buffer.concat([decipher.update(buffer.subarray(0, plainLength)), decipher.final()]);
        } catch {
            throw damaged();
        }
    }

    // Reads the encrypted data in a file that starts at byte `base` (a file may hold something in front of it), or just
    // the plain bytes start..end (inclusive). Fails with a CipherError, before giving out anything that is not proven.
    openStream(filePath, { base = 0, range = null } = {}) {
        const cipher = this;
        return Readable.from(
            (async function* read() {
                const handle = await fs.promises.open(filePath, 'r');
                try {
                    const size = plainSizeOf((await handle.stat()).size - base);
                    if (size === null) throw damaged();
                    const head = Buffer.alloc(HEADER_LENGTH);
                    await handle.read(head, 0, HEADER_LENGTH, base);
                    if (!head.subarray(0, 4).equals(MAGIC) || head.readUInt32BE(4) !== BLOCK_SIZE) throw damaged();
                    const fileId = head.subarray(8, 16);
                    const blocks = Math.max(1, Math.ceil(size / BLOCK_SIZE));
                    const start = range ? range.start : 0;
                    const end = range ? Math.min(range.end, size - 1) : size - 1;
                    if (size === 0) {
                        // Nothing to give out, but the one empty block must still open
                        await cipher.openBlock(handle, base, fileId, 0, 1, 0);
                        return;
                    }
                    if (start > end) return;
                    const first = Math.floor(start / BLOCK_SIZE);
                    const lastIndex = Math.floor(end / BLOCK_SIZE);
                    for (let index = first; index <= lastIndex; index++) {
                        const plain = await cipher.openBlock(handle, base, fileId, index, blocks, size);
                        yield plain.subarray(index === first ? start - index * BLOCK_SIZE : 0, index === lastIndex ? end - index * BLOCK_SIZE + 1 : plain.length);
                    }
                } finally {
                    await handle.close();
                }
            })()
        );
    }
}

module.exports = { BlockCipher, CipherError, plainSizeOf, BLOCK_SIZE, HEADER_LENGTH, TAG_LENGTH };
