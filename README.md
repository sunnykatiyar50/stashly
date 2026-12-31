# Stashly

**Share text, images and files between computers that can't reach each other.** Open the same link on both, drop something on one, and it shows up on the other. No account needed.

Stashly is self-hosted: you run it on your own machine or server, and your notes and files stay there.

## Using it

1. **Open or create a stash.** The home page (**My stashes**) has an **Open a stash** box that takes a name, or a link you were given, and an **Add stash** button at the top right. **Add stash** opens a popup with a name — press **Use a random name**, or leave the box empty and press **Create** — plus an optional password and how long it lives (30 days to start with when you are signed in, 1 day otherwise). A stash lives at `/s/<name>`.
2. **Open the same link on your other machine** (the **QR code** button in the header opens it on a phone).
3. **Add things.** Type a note, add files with the paperclip, drag them onto the page, or paste a screenshot (Ctrl+V).
4. **Copy them on the other side.** Items appear live, with no refresh. Press **Copy latest** (or **Alt+C**) for the newest note, or the copy button on any note.

Everything else is optional:

- **Protect it**: set a password, and share a **read-only link** or a **drop-box link** (add but not see) from the **Share links** button.
- **Keep it private from the server too**: a **Vault** stash is end-to-end encrypted in your browser (AES-256-GCM, key made from your passphrase). Note text, titles, tags, file names and file contents are sealed before they are sent, so even whoever runs the server, or copies its database or backups, sees only scrambled data. You get a one-time **recovery code** (nobody can reset a forgotten passphrase), the key can stay open on your device for as long as you stay signed in, and you can **export** a Vault to a readable file or **import** notes into one (that is how an existing stash is moved in). Vaults have no share links, server search or admin reset, and need https (see Features).
- **Share one clip**: press **Share** on a note or file for a link that opens only that clip, no sign-in and nothing else from the stash. It expires (7 days by default) and can be cancelled.
- **Let it expire**: a stash and everything in it is deleted after 1 hour to 1 year (new stashes made while signed in start on 30 days). **Extend** restarts the timer.
- **Keep it tidy**: pin items, drag to reorder, search, filter by date, or keep only the last N items so a stash works like a rolling clipboard.
- **Import and export**: bring clips in from an Android Clipper backup (or a simple file format) under **Stash Settings > Import / Export**, turning each folder into a tag or into its own new stash, and export a stash as a Clipper backup or a zip.
- **Handle sensitive notes**: **Burn after reading** shows a note once and deletes it; **Secret** hides it as dots; a note can delete itself after 10 minutes to 90 days.
- **Undo a delete** for a couple of minutes, and **edit** notes in place.
- **Install it on your phone** (HTTPS needed) and use your phone's share sheet to send text, links, photos or any files straight to one stash or several at once (reinstall the app once if you installed it before files were supported: the share sheet only lists an app for files when the installed copy knows it takes them; iPhones and iPads do not offer web apps in the share sheet at all).
- **Optional accounts**: if the server has them on, sign in to follow your stashes in one place, pin the ones you use most, and manage your details and pick a theme colour under **User Settings**. **Activity** in the sidebar lists what you did; admins also see what happened on public stashes.

All of it, with the details, is in [docs/features.md](docs/features.md).

## From a terminal

```bash
curl -d "text to share" -H "Content-Type: text/plain" http://HOST:3000/api/stashes/NAME/notes
curl http://HOST:3000/api/stashes/NAME/latest
curl -X POST http://HOST:3000/api/stashes/NAME/files -H "X-File-Name: report.pdf" \
     -H "Content-Type: application/octet-stream" --data-binary @report.pdf
```

For a password-protected stash, unlock once and reuse the cookie: `curl -c jar -d '{"password":"..."}' -H "Content-Type: application/json" .../unlock`, then add `-b jar` to later calls.

### The `stashly` command

`bin/stashly.js` does the same in one file with no dependencies (Node 22+). It unlocks password-protected stashes for you and uploads files straight from disk. Run it as `node bin/stashly.js ...`, or as `stashly ...` after `npm link`.

```bash
export STASHLY_URL=http://HOST:3000        # default http://localhost:3000
export STASHLY_PASSWORD=...                # only for password-protected stashes

stashly new NAME --ttl 7d --password P     # create a stash
stashly send NAME "text to share"          # a note (or pipe text in on stdin)
stashly send NAME --file report.pdf        # upload a file
stashly get NAME                           # the newest note
stashly list NAME                          # what is in the stash
stashly pull NAME ID --out copy.pdf        # download a file
stashly export NAME --out all.zip          # the whole stash as a zip
```

## For AI assistants (MCP)

Stashly can be a Model Context Protocol server, so Claude Code and other assistants can create a stash for a topic, push notes into it (with tags) and read them back. Switch it on in **Admin > Server Settings > MCP** (then restart); each user makes their own named access tokens under **User Settings > MCP**, and each stash has its own switch (**Stash Settings > Access**, or the menu in My stashes) that is off until its owner turns it on (or they choose "let AI assistants use the stashes I make from now on"). Connect a client (Claude Code, Codex, opencode, VS Code, Cursor, Gemini CLI, Windsurf, Zed, Cline, Antigravity, ...) to `https://<your stashly>/mcp`, or sign in ChatGPT or Claude on the web as a custom connector with OAuth (the server needs a public HTTPS address), or run `bin/stashly-mcp.js` from the client instead. It can add to, read, search (across every stash you switched on), edit and tag notes, keeps the previous text when it rewrites a note, and never deletes anything. Setup and the tools are in [docs/mcp.md](docs/mcp.md).

## Browser extension

A small extension for Chrome, Edge and Firefox sends notes, links and files to a stash from any tab, and lists, searches and copies your notes. Each release attaches it built for that version; see [extension/README.md](extension/README.md). What it and the server do with your data is in [PRIVACY.md](PRIVACY.md).

## Run your own

Needs Node 22.13 or newer (nothing to compile).

```powershell
npm install
npm start
```

Open http://localhost:3000. Settings go in environment variables (see [.env.example](.env.example)); to load a file: `node --env-file=.env src/app.js`.

### With Docker

The image is published as `ghcr.io/sunnykatiyar50/stashly` for `linux/amd64` and `linux/arm64`.

```powershell
docker compose up -d
docker compose pull; docker compose up -d     # update later
```

Open http://localhost:3000. Copy `.env.example` to `.env` next to `docker-compose.yml` and set at least `SESSION_SECRET` and `ADMIN_PASSWORD`.

**Keep your data on a volume.** The database (`/data/stashly.sqlite`) and uploaded files (`/data/files`) must be on a volume or bind mount, because updating the image recreates the container and deletes anything stored inside it. The compose file already does this: it pins `SQLITE_PATH` to `/data/stashly.sqlite`, so a `SQLITE_PATH` in your `.env` (such as the `./stashly.sqlite` used when running without Docker) cannot move the database off the volume. Leave it unset.

Without Compose:

```bash
docker run -d --name stashly --restart unless-stopped -p 3000:3000 \
  -v stashly-data:/data ghcr.io/sunnykatiyar50/stashly:latest
```

### Once it is running

- **Put it behind HTTPS** if it leaves your home or office network. Installing the phone app and "Copy image" both need it. Behind a reverse proxy, set `TRUST_PROXY=1`.
- **Turn on the admin area** by setting `ADMIN_PASSWORD` and restarting. Sign in on the home page, then open `/admin` to see stashes, create users, change limits (no restart needed) and download a backup. Use a long random password.
- **Back up** the database and the `files` folder together (or use **Admin > Stashes > Download backup**). Set a public backup key in **Admin > Server Settings > Security** and that download is encrypted for you, so a copy of it is useless to anyone else (see [accounts and admin](docs/accounts-and-admin.md)).

## Keep in mind

- A stash name is its key. Random names can't be guessed; short custom names can, so add a password for anything private. Stashes without a password need a name of at least 10 characters.
- Content is stored unencrypted on the server's disk, so protect the server and its backups. The exception is a **Vault** stash, which the server cannot read; it still sees that the stash exists, its name and size, and a server owner who rewrites the page's code could capture a passphrase, so a Vault protects against a server that is read or copied, not one actively turned against you. Stash passwords are stored as salted scrypt hashes.
- Uploads are not scanned for viruses. Treat Stashly as a personal or team tool, not a public file host.

## More documentation

| | |
|---|---|
| [Features in detail](docs/features.md) | Every feature, option and limit of a stash |
| [Accounts and admin](docs/accounts-and-admin.md) | Users, roles, following stashes, password reset by email, the admin area |
| [Configuration](docs/configuration.md) | All settings and environment variables, file types |
| [Running a server](docs/operations.md) | Logs, metrics and security notes |
| [API](docs/api.md) | HTTP endpoints and resumable uploads |
| [Releasing](docs/releasing.md) | How maintainers cut a release |

## Tests

```powershell
npm test
```
