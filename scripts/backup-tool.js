#!/usr/bin/env node
// Keys for encrypted backups, and opening them. Run this on your own computer, never on the server: the secret key must
// stay off the server, or an encrypted backup protects nothing.
//
//   npm run backup-tool -- generate-keys                 make a key pair: paste the PUBLIC key into Admin > Server Settings > Security,
//                                                        keep the SECRET key in your password manager
//   npm run backup-tool -- decrypt <file.zip.enc> --key-file <secret-key.txt> [--out <file.zip>]
//   npm run backup-tool -- decrypt <file.zip.enc> --key <secret key>      (shows up in your shell history: prefer --key-file)
//
// The result is the ordinary backup zip (stashly.sqlite and files/). See docs/accounts-and-admin.md to restore it.
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { generateBackupKeys, openBackup } = require('../src/utils/backupCrypto');

const [command, ...args] = process.argv.slice(2);
const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

function fail(message) {
    console.error(message);
    process.exit(1);
}

async function main() {
    if (command === 'generate-keys') {
        const { publicKey, secretKey } = generateBackupKeys();
        console.log('PUBLIC key (paste into Admin > Server Settings > Security > Backup encryption key):');
        console.log(publicKey);
        console.log('');
        console.log('SECRET key (keep it in your password manager and never put it on the server; without it a backup cannot be opened):');
        console.log(secretKey);
        return;
    }
    if (command !== 'decrypt') fail('Usage: npm run backup-tool -- generate-keys | decrypt <file.zip.enc> (--key-file <file> | --key <key>) [--out <file.zip>]');

    const input = args.find((arg, index) => !arg.startsWith('--') && !['--key-file', '--key', '--out'].includes(args[index - 1]));
    if (!input || !fs.existsSync(input)) fail('Say which encrypted backup to open, for example: decrypt stashly-backup-2026-01-15.zip.enc --key-file secret.txt');
    const keyText = value('--key-file') ? fs.readFileSync(value('--key-file'), 'utf8').split(/\r?\n/).find(line => line.trim()) : value('--key');
    if (!keyText) fail('Give the secret key with --key-file <file> (or --key <key>).');
    const out = value('--out') || input.replace(/\.enc$/, '') + (input.endsWith('.enc') ? '' : '.zip');
    if (path.resolve(out) === path.resolve(input)) fail('Choose a different --out file.');
    if (fs.existsSync(out)) fail(`${out} already exists. Choose another --out, or remove it first.`);

    try {
        // Written to the final name only when every block has been checked, so a wrong key or damage leaves nothing behind
        const partial = `${out}.partial`;
        try {
            await pipeline(openBackup(keyText, input), fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
            fs.renameSync(partial, out);
        } catch (err) {
            fs.rmSync(partial, { force: true });
            throw err;
        }
        console.log(`Opened. The backup zip is ${out}`);
    } catch (err) {
        fail(err.name === 'CipherError' ? err.message : err.stack);
    }
}

main().catch(err => fail(err.name === 'CipherError' ? err.message : err.stack));
