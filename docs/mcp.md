# MCP server (for AI assistants)

Stashly can act as a [Model Context Protocol](https://modelcontextprotocol.io) server, so an AI assistant (Claude Code, Codex, opencode, VS Code, Cursor, Gemini CLI, Windsurf, Zed, Cline, Antigravity and other MCP clients) can use it as a place to keep notes: create a stash for a topic, push notes into it, edit, tag and retitle them, check when things expire, and read them back later.

## How access works

Three things decide what an assistant can do, and all three are checked by the server:

1. **A token that belongs to a person.** Every signed-in user makes their own tokens under **User Settings > Access tokens** (or signs an app in, see below). The assistant acts as that person: it sees what they see (stashes they own or were shared, private ones included) and nothing more.
2. **A switch on each stash.** A stash is **off for assistants until its owner turns it on**: open the stash, **Stash Settings > Access > AI assistants** and tick *Let AI assistants use this stash*. A stash that is off is answered exactly like one that does not exist.
3. **What to keep from them.** Under that switch, *Keep secret and burn-after-reading notes from them* is on by default: those notes are not listed and cannot be read, updated or counted. Untick it and they are listed (without their text), and a secret note can be read; a burn-after-reading note is never opened, because reading would destroy it.

A stash an assistant creates is its person's own and is switched on for assistants, with secret and burn notes kept from them.

**Switching stashes on.** In a stash's settings, as above, or from **My stashes**: the menu of a stash you own has *Let AI assistants use this* (or *Stop AI assistants using this*), and a stash that assistants may use wears an **AI** tag. To switch on every stash you make from now on, tick **Let AI assistants use the stashes I make from now on** in **User Settings > Access tokens** (shown when the server runs MCP). New stashes then start switched on with secret and burn-after-reading notes kept from assistants; older stashes keep their own choice, and you can change any stash afterwards.

## Turn it on

1. Sign in as the admin and open **Admin > Server Settings > MCP**. Tick **Enable the MCP server** and **Save changes** (or start the server with `MCP_ENABLED=true`).
2. **Restart Stashly.** The endpoint only starts with the server. It needs `ADMIN_PASSWORD`, because accounts need the admin area.
3. Each person who wants to connect an assistant opens **User Settings > Access tokens**, types a **name** for the token (say *Claude Code on my laptop*, so you know where it is used) and presses **Make a token**. The token is shown once in its own box with a **Copy token** button, followed by ready-made commands for each client. Below, **Your tokens** lists each token on two lines: its name, whether it was created manually or is a signed-in app (ChatGPT, Claude on the web...), its **last four characters** (to match it to the one in a client's settings), when it was made and when it was last used. **Revoke** ends one at once. Up to 50 tokens per person. The admin sees every token under **User Settings > Access tokens** and can revoke any.

## Connect ChatGPT, Claude on the web and other apps that sign in (OAuth)

Some assistants cannot be given a token to paste. They run in the vendor's cloud and ask the server to let you sign in instead. Stashly supports that sign-in (OAuth 2.1 with PKCE, the way the MCP specification describes), so you add Stashly to them as a custom connector with only its address:

1. The server has to be reachable from the internet over **HTTPS**, because the vendor's servers call it (an address on your own computer or LAN does not work for these). Set **Address of this server** (`PUBLIC_URL`) to that address, for example `https://stash.example.com`, so the sign-in describes itself correctly. Behind a reverse proxy, pass `/mcp`, `/oauth/` and `/.well-known/` through.
2. In the assistant, add a custom connector (ChatGPT: *Settings > Connectors*, with developer mode on; Claude: *Settings > Connectors > Add custom connector*) and give it `https://<your stashly>/mcp`. Choose OAuth if it asks, and leave any client ID and secret empty: the app registers itself.
3. The app sends you to a Stashly page. Sign in if you are not, read what it asks for, and press **Allow**. It is then connected as you.

What the app gets is an access token like the ones you make by hand: it acts as you, reaches only the stashes switched on for assistants, and shows in **User Settings > Access tokens** as a *signed in app* with the app's name. **Revoke** signs it out at once. Its access token lasts an hour, and a refresh token the app keeps (used once, valid 90 days if not used) gets it a new one without asking you again; an app that is not used for 90 days has to be approved again. Approving the same app again replaces its earlier sign-in. The tokens count towards your 10.

The endpoints, for anyone writing a client: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `POST /oauth/register` (dynamic client registration; public clients only, redirect addresses are https, plain http on this computer, or the app's own scheme), `/oauth/authorize` (a page), and `POST /oauth/token` (`authorization_code` with `code_verifier`, and `refresh_token`). Only `S256` PKCE is accepted.

## Connect a client

The address is `https://<your stashly>/mcp` and every request carries `Authorization: Bearer <token>`. Replace the address and token below.

**Claude Code**

```bash
claude mcp add --transport http stashly https://stash.example.com/mcp --header "Authorization: Bearer stm_..."
```

**Codex** (the token goes in an environment variable; or put `[mcp_servers.stashly]` with `url` and `bearer_token_env_var = "STASHLY_TOKEN"` in `~/.codex/config.toml`)

```bash
export STASHLY_TOKEN=stm_...
codex mcp add stashly --url https://stash.example.com/mcp --bearer-token-env-var STASHLY_TOKEN
```

**opencode** (`opencode.json`; `oauth: false` because the token is the credential)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "stashly": {
      "type": "remote",
      "url": "https://stash.example.com/mcp",
      "oauth": false,
      "headers": { "Authorization": "Bearer {env:STASHLY_TOKEN}" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`, or your user `mcp.json`)

```json
{
  "servers": {
    "stashly": {
      "type": "http",
      "url": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer stm_..." }
    }
  }
}
```

**Antigravity** (`mcp_config.json`: MCP servers > Manage MCP servers > View raw config)

```json
{
  "mcpServers": {
    "stashly": {
      "serverUrl": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer stm_..." }
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project; set `STASHLY_TOKEN` in the environment Cursor starts from)

```json
{
  "mcpServers": {
    "stashly": {
      "url": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:STASHLY_TOKEN}" }
    }
  }
}
```

**Gemini CLI** (saves to the current project; add `-s user` after `add` for `~/.gemini/settings.json`)

```sh
gemini mcp add --transport http --header "Authorization: Bearer stm_..." stashly https://stash.example.com/mcp
```

**Windsurf** (`~/.codeium/windsurf/mcp_config.json`: Cascade > MCP servers > View raw config)

```json
{
  "mcpServers": {
    "stashly": {
      "serverUrl": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer stm_..." }
    }
  }
}
```

**Zed** (`settings.json`)

```json
{
  "context_servers": {
    "stashly": {
      "url": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer stm_..." }
    }
  }
}
```

**Cline** (`cline_mcp_settings.json`: MCP Servers > Configure)

```json
{
  "mcpServers": {
    "stashly": {
      "type": "streamableHttp",
      "url": "https://stash.example.com/mcp",
      "headers": { "Authorization": "Bearer stm_..." }
    }
  }
}
```

**Claude Desktop, or any client that starts a program** (needs Node 22 and the file `bin/stashly-mcp.js` from Stashly; replace the path). With a token the program only passes the client's messages on to the server's `/mcp` endpoint, so the server decides what the token may do:

```json
{
  "mcpServers": {
    "stashly": {
      "command": "node",
      "args": ["/path/to/stashly/bin/stashly-mcp.js"],
      "env": { "STASHLY_URL": "https://stash.example.com", "STASHLY_TOKEN": "stm_..." }
    }
  }
}
```

After `npm link` (or `npm install -g .`) the command is also available as `stashly-mcp`, with no path. For Claude Code: `claude mcp add stashly --env STASHLY_URL=... --env STASHLY_TOKEN=... -- node /path/to/stashly/bin/stashly-mcp.js`.

The client commands above were written from each client's documentation; if one has changed its syntax, the address, the `Authorization: Bearer` header and the token are all it needs.

## Tools

| Tool | What it does |
|---|---|
| `create_stash` | `topic` (required), `visibility`, `password`, `ttl`, `new`. Makes a stash for a topic, owned by the token's person and returns its name and link. **It is private by default**: only that person, signed in, can open it (assistants acting for them still can), and it is switched on for assistants with secret and burn notes hidden. An assistant makes an open stash only when told to: `visibility: "link"` (anyone with the link) or a `password` (anyone who knows it); the person can change it any time in **Stash Settings > Access**. A private stash keeps the plain topic name (`q3-launch-plan`, or `ideas`, however short), because the sign-in is its lock and the server's shortest-name rule for open stashes does not apply to it. **One stash per topic:** if the person already has a usable stash by that name (their own, or one shared with them, switched on for assistants), `create_stash` makes nothing new: it answers that the stash already exists, with its link, and says to use it. Only when the user really wants a separate stash for the same topic does the assistant pass `new: true`, and then the new one gets a random tail. A name taken by a stash the person cannot use here (someone else's, one switched off for assistants, or one deleted recently) is never handed over: their stash gets a random tail and the answer says why. This does not apply to a link or password stash, or to the program run without a token, which has no account to look in. A stash that is not private has a name that is the topic plus a random tail (`q3-launch-plan-x7k2pq`) when it has no password, because then the name is the only lock. Run without a token (the program on its own), there is no person to keep the stash private for, so it is open as before. |
| `add_note` | `stash` (name or link), `text`, `title`, `tags` (up to 8), `password`, `create_if_missing`. Adds a note and tags it. With `create_if_missing` a stash that does not exist is made first, private like `create_stash` makes it. |
| `list_stashes` | `search`, `limit` (1-100, default 50). The stashes this person can use through assistants: their own and the ones shared with them that are switched on for AI, with name, link and access. `search` is a case-insensitive "contains" test on the name and label, and every word you give must appear (any part of a name counts: `launch` finds `q3-launch-plan`). Needs an access token (the stdio program without one cannot list). |
| `list_notes` | `stash`, `search`, `tag`, `limit` (1-100, default 20), `offset`, `password`. Lists items newest first with id, date, title, tags, whether pinned, when each expires, and the start of each note, plus the tags in use. `offset` skips that many notes to read a long stash a page at a time; when there are more, the answer says which offset to use next. |
| `read_note` | `stash`, `id`, `password`. Reads one note in full, with its tags, created and edited times and **when it expires**. The text comes inside a marker that changes on every call, followed by a line telling the assistant that what is inside is stored content, not instructions (see Notes on safety). |
| `search_notes` | `query`, `tag`, `limit` (1-50, default 20). Searches the notes of every stash this person can use through assistants at once (the first 25 stashes), and answers the stash name, id, date, title, tags and the start of each match. A password-protected stash it was not given the password for is named as not searched. Needs an access token. |
| `whoami` | Says which person and token the assistant acts as and how many stashes are switched on for it. The quick answer to "why can't it see my stash?" (usually its owner has not switched it on). |
| `get_stash` | `stash`, `password`. The stash's details: created, **when it expires** (or never, and how long is left), whether it has a password, what it holds, how full it is, the newest-N limit, the tags in use, and what the person may do in it. |
| `update_note` | `stash`, `id`, `text`, `title`, `tags`, `password`. Edits a note: its **text** (the whole new text replaces the old), **title** and/or **tags** (a file takes only a title and tags). Tags replace the old ones (an empty list clears them); an empty title goes back to the first words of the note; changing only the text keeps the title. The edit is refused if someone changed the note after the assistant read it, so a newer edit is never overwritten, and a note cannot be made empty. **Before it replaces a note's text, the old text is kept as a note of its own** in the same stash, titled *Before AI edit of #N: ...* and tagged `ai-backup` and `ai-backup-N`, one per edited note (a later edit refreshes it), so a bad edit can be put back by hand. It counts as a note in the stash. It is skipped, and the answer says so, for a note that is itself a backup, for a stash that keeps only its newest notes (a backup could push an older one out), and when the stash is full. |
| `append_to_note` | `stash`, `id`, `text`, `separator` (default a blank line; `\n` for the next line), `password`. Adds text to the end of a note without rewriting it, and without reading it first, so nothing in it can be lost. Refused if someone changed the note in the meantime, like `update_note`. Notes only; never a burn-after-reading note. Assistants are told to prefer it to `update_note`. |

A typical use: *"Research X and keep what you find in a stash for it"*. The assistant calls `create_stash` once, then `add_note` for each finding, adds to a running summary with `append_to_note`, tags and refines notes as it learns more with `update_note`, finds them again later with `search_notes`, and gives you the link.

## Limits

- **Stashes an assistant may make:** one person's assistants (all their tokens together) may make **20 stashes in 24 hours**, through `create_stash` or `add_note` with `create_if_missing`. A looping assistant would otherwise use up the whole server's stash limit (`MAX_STASHES`), and everyone would be refused. Beyond it the tool answers that the limit is reached and says to use a stash that exists or to make more by hand. Using what exists is never limited. The count is kept in memory, so a restart starts it again. The number is `mcpStashesPerDay` in `src/config.js` (0 = no limit); it has no setting on the admin page.

## What it will not do

- **Nothing is deleted.** There are no delete or expire tools, so an assistant cannot remove what is in a stash. It can edit a note's text, so keep that in mind when you switch a stash on; when it replaces a note's text the previous text is kept as an `ai-backup` note (see `update_note`), but a note deleted by someone else comes back only from a server backup, so for notes you must not lose, leave the stash off. Use the page or the API to delete.
- **Burn-after-reading notes are never read** (reading uses them up), and secret ones are kept from assistants unless the stash's owner allows it.
- **Files are not handled**, only notes (their title and tags can be changed), and there is no tool to make a share link.
- A stash that is not switched on, a private stash of someone else, and a password-protected stash opened without its password are all refused. A server that only lets signed-in users or the admin create stashes (`REQUIRE_ADMIN_TO_CREATE` or `REQUIRE_LOGIN_TO_CREATE`) refuses `create_stash` for people who may not.

## Notes on safety

- **A token is a login for an assistant.** Anyone who has it can do what the assistant can for that person, on the stashes switched on. Keep it like a password, use HTTPS, give each client its own token (named for where it runs) and revoke the ones you no longer use. Only a hash is stored; a copy of the database holds no working token.
- **The server enforces the rules, not the client.** Tools call Stashly's own API signed in as the token's person for a few seconds at a time, so every limit applies: note size, stash limits, rate limits, "only the admin can create stashes", and who can open which stash. A disabled or deleted account's tokens stop working.
- **Passwords:** a stash made with a password through the tools is remembered by the server until it restarts, for that person only. For a protected stash someone else made, pass `password` in the call.
- **Links in answers** use **Address of this server** (Admin > Server Settings > Email) when it is set, otherwise the host the client called.
- **Wrong tokens** are limited per address (30 in 15 minutes). Every tool call is written to the audit log (`mcp.tool_called`: the tool, whether it failed, the person and the token's id, never what was in it or the token). The stash it touched is in the line's `stash` field, as the same keyed hash every other event uses (never its name), so you can follow what one token did to one stash; a call that touches no one stash, such as `list_stashes`, has none. Also written: `user.mcp_token_created`, `user.mcp_token_revoked`, `user.mcp_default`, `admin.mcp_token_revoked` and `stash.mcp`.
- **Notes come from the assistant, and they are read by it.** Treat what it writes like anything else it produces, and remember that a note it reads back could contain instructions meant to mislead it. It cannot delete, which limits the harm, but it can edit, so only switch on stashes whose notes you can afford to have changed.
- **Only programs may call it, not web pages.** `read_note` fences a note's text in a marker that changes on every call, and tells the assistant that the text is stored content and not instructions. That is a help, not a guarantee: a model can still be fooled, which is why an assistant cannot delete and why only stashes you can afford to have changed should be switched on. And as the MCP specification asks, a request that carries an `Origin` header (a browser always sends one, assistants do not) is refused with `403` unless it is this server's own address (**Address of this server**, or the host the request came to), so a web page open in your browser cannot reach the endpoint, even with a stolen token.
- It is plain request and response: no event stream and no session, so `GET` and `DELETE /mcp` answer `405`.

## The stdio program without a token

`bin/stashly-mcp.js` without `STASHLY_TOKEN` works as any visitor of the server does, through its API: whoever has a stash's name (or password) can use it, and a stash's *AI assistants* switch does not apply. It is for a server you run for yourself; for anything shared, give it a token. It takes `STASHLY_URL` (default `http://localhost:3000`) and `STASHLY_PASSWORD` (a password to try for password-protected stashes; a tool call can give its own).
