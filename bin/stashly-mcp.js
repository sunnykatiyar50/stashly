#!/usr/bin/env node
'use strict';
// A Model Context Protocol server for Stashly over stdio (one JSON-RPC message per line), for AI clients that start a
// program themselves: Claude Desktop, Codex, Claude Code, Cursor, ... When the client can call a remote server with a bearer
// header, the server's own HTTP endpoint (POST /mcp, switched on in Admin > Settings > MCP) needs no program and no file path.
// The tools are the same; they live in src/utils/mcp.js. Nothing to install beyond Node 22.
//
//   STASHLY_URL        where Stashly runs (default http://localhost:3000)
//   STASHLY_TOKEN      an access token made under My account > AI assistants. With it this program only passes the client's
//                      messages on to the server's /mcp endpoint, so the server decides what the token may do: it acts as
//                      its user, and only on stashes whose owner switched MCP on. Use this one.
//   STASHLY_PASSWORD   (without a token) the password to try for password-protected stashes (a tool call can give its own)
//
// Without a token it works as any visitor does, with the API of the server: whoever has a stash's name (or password) can use it,
// and a stash's "AI assistants" switch does not apply. It never deletes anything. See docs/mcp.md.
const readline = require('readline');
const { createServer, stashNameFor, stashName, TOOLS } = require('../src/utils/mcp');

// One message to the server's /mcp endpoint with the token, and what it answers: the reply (null for a notification)
async function forward(url, token, message, fetchImpl = fetch) {
    const res = await fetchImpl(`${url.replace(/\/+$/, '')}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(message),
        redirect: 'error',
    });
    if (res.status === 202) return null;
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    // A JSON-RPC answer is passed on as it is; anything else (a wrong token, a rate limit) becomes an error the client understands
    if (res.ok && parsed) return parsed;
    const why = (parsed && typeof parsed.error === 'string' ? parsed.error : text.trim()) || 'no reason given';
    return message && message.id !== undefined && message.id !== null
        ? { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: `Stashly answered ${res.status}: ${why}`.slice(0, 300) } }
        : null;
}

function main(env, input = process.stdin, output = process.stdout) {
    const url = env.STASHLY_URL || 'http://localhost:3000';
    const server = env.STASHLY_TOKEN ? null : createServer({ url, password: env.STASHLY_PASSWORD || '' });
    const handle = message => (server ? server.handle(message) : forward(url, env.STASHLY_TOKEN, message));
    const send = reply => { if (reply) output.write(`${JSON.stringify(reply)}\n`); };
    const pending = new Set();
    const lines = readline.createInterface({ input });
    lines.on('line', line => {
        if (!line.trim()) return;
        let message;
        try { message = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
        const work = handle(message).then(send, err => {
            process.stderr.write(`stashly-mcp: ${err.stack || err}\n`);
            if (message && message.id !== undefined && message.id !== null) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: `Cannot reach Stashly at ${url}.` } });
        });
        pending.add(work);
        work.finally(() => pending.delete(work));
    });
    // When the client closes the pipe, finish what is in flight, then exit
    lines.on('close', () => Promise.allSettled([...pending]).then(() => process.exit(0)));
}

if (require.main === module) main(process.env);

module.exports = { createServer, stashNameFor, stashName, TOOLS, forward };
