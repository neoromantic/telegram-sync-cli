# telegram-sync-cli

Agent-friendly Telegram CLI with a local cache, a read-only sync daemon and full MTProto API access.
Website: [sergeybaus.com/telegram-sync-cli](https://www.sergeybaus.com/telegram-sync-cli). Made by [Sergey Baus](https://www.sergeybaus.com).

[![CI](https://github.com/neoromantic/telegram-sync-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/neoromantic/telegram-sync-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@goodit/telegram-sync-cli)](https://www.npmjs.com/package/@goodit/telegram-sync-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Usage stats](https://img.shields.io/badge/usage-stats-595b54)](https://www.sergeybaus.com/usage/telegram-sync-cli)

<img src="docs/images/telegram-sync-cli@2x.png" width="800" alt="A terminal split in two: the top pane shows tg daemon start logging that it bootstrapped 186 dialogs and initialized sync jobs; the bottom pane runs tg messages search --query lisbon piped through jq, column and grep, listing four matches from different chats (Weekend Crew, Ana Ribeiro, Climbing Club, Product Team) with the word Lisbon highlighted">

## Install

With [Homebrew](https://brew.sh) on macOS or Linux, a standalone binary:

```bash
brew install neoromantic/tap/tg
```

With [Bun](https://bun.sh) >= 1.4:

```bash
bun i -g @goodit/telegram-sync-cli
```

The npm package runs the TypeScript source with Bun; nothing is compiled at install time.
`npm i -g @goodit/telegram-sync-cli` also works, as long as `bun` is on your `PATH`. Binaries
for every platform, Windows included, are attached to each
[GitHub Release](https://github.com/neoromantic/telegram-sync-cli/releases).

The agent skill for Claude Code, Codex and other coding agents:

```bash
bunx skills add neoromantic/telegram-sync-cli
```

`tg skill install --dir` and the `tg skill validate` that the skill describes need tg newer than
0.14.0. In 0.14.0 and older, `tg skill install` ignores `--dir` and writes `skill.json` into the
data directory.

From source:

```bash
git clone https://github.com/neoromantic/telegram-sync-cli.git
cd telegram-sync-cli
bun install
bun run src/index.ts --help   # or: bun run build, then ./dist/tg
```

## Quickstart

```bash
# Telegram API credentials from https://my.telegram.org/apps
export TELEGRAM_API_ID=123456
export TELEGRAM_API_HASH=your_api_hash

tg auth login --phone +15551234567   # or: tg auth login-qr
tg chats list --limit 20 --format pretty
tg daemon start                      # keep the cache in sync (foreground)
tg messages search --query "hello" --format pretty
```

`tg --help` and `tg --version` work before you set any credentials. When running from source,
Bun auto-loads `.env`, so you can `cp .env.example .env` and fill it in instead.

## Features

- Multi-account management (`tg accounts`, `--account`)
- Phone and QR login (`tg auth`)
- Read-only daemon for real-time sync and history backfill that keeps the contact list current;
  catch-up and history for large groups and channels on request (`tg chats sync`); the CLI does
  all mutations (`tg send`)
- Groups are cached only while you take part: a group adds new messages only if you sent a
  message there in the last 90 days; what is cached stays
  ([sync strategy](docs/sync-strategy.md#group-participation))
- Full Telegram API access through `tg api <method>`
- Cache-first reads (stale-while-revalidate) with `--fresh` to bypass the cache
- Chat history with cursor paging (`tg messages list`), filtered by type (voice notes, round
  videos, photos…) and date, and a message in context (`tg messages get`), cache-first
- Unread messages: chats with unread messages (`tg chats list --unread`), their unread messages
  (`tg messages unread`) and marking them read (`tg messages read`); the daemon keeps the
  counts current
- Full-text search (FTS5) over cached messages; `--forms` also finds other forms of each word
  (`квартира` finds `квартиру`, `meeting` finds `meetings`)
- Rich messages: `tg send --markdown` or `--html` sends headings, tables, lists, quotations,
  code blocks and formulas that Telegram renders natively
- Edit a message you sent (`tg messages edit`): the new text, plain or a rich message from
  Markdown or HTML, goes to Telegram and into the cache at once
- Delete messages (`tg messages delete`), for yourself or for everyone; the cache hides them at
  once
- Forward messages to another chat (`tg messages forward`, up to 100 per call): the copies are
  cached at once
- Pin and unpin a message (`tg messages pin`, `tg messages unpin`, `--silent` to pin without
  notifying the chat): the change goes to Telegram and into the cache at once
- Files: send one with `tg send --file` (images as photos, MP4 and MOV as videos); download the
  files of one or many messages into a per-account media cache with `tg media download` (cached
  files need no network, partial downloads resume, name templates for `--out`); every message
  item shows its attachment (kind, name, MIME type, size)
- Voice notes and video notes to text with a speech-to-text program on your machine
  (`tg media transcribe`, whisper.cpp or an openai-whisper CLI); `tg messages search` finds spoken words, and `tg messages` shows the
  transcript
- Service messages say what happened: calls (video, duration, why they ended), pins and group
  changes in each item's `action`
- Rich messages (headings, tables, lists, task lists, code, formulas) read as rich Markdown in
  `text`, and search finds them by any word
- Contacts, chats and users (`tg contacts`, `tg chats`, `tg me`, `tg user`)
- Read-only SQL over the cache (`tg sql`) with an annotated schema
- Rate-limit tracking, config and status tooling (`tg config`, `tg status`)
- JSON output and a stable error schema for scripts and agents; paged reads add `next`, the
  command for the next page with the same account and filters

## How it compares

`tg` keeps your Telegram in a local SQLite cache for offline search and SQL;
[telegram-mcp](https://github.com/chigwell/telegram-mcp) is an MCP server that makes one live call
per tool. Compared on 2026-10-21 from its README and tool list:

| Feature                                      | tg                                                                                                                                                                                                            | telegram-mcp                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Interface                                    | CLI, JSON output, fixed exit codes                                                                                                                                                                            | MCP server (stdio, HTTP, SSE)                              |
| Agent integration                            | any agent with a shell                                                                                                                                                                                        | MCP clients, Claude Desktop bundle                         |
| Local cache, offline queries                 | ✅ SQLite, cache-first, `--fresh`                                                                                                                                                                             | ❌ live calls only                                         |
| Message search                               | ✅ full-text (FTS5) over cached messages                                                                                                                                                                      | ✅ Telegram server search                                  |
| SQL over your data                           | ✅ read-only `tg sql`                                                                                                                                                                                         | ❌                                                         |
| Background sync                              | ✅ read-only daemon: real-time, catch-up after restarts and reconnects, history backfill; catch-up and history for large groups and channels on request (`tg chats sync`)                                     | partial: waits for events, stores nothing                  |
| Any MTProto method                           | ✅ `tg api <method>`                                                                                                                                                                                          | ❌ fixed tool set                                          |
| Read chat history                            | ✅ `tg messages list` (paging) and `tg messages get` (context), cache-first, `--fresh`                                                                                                                        | ✅                                                         |
| Unread messages, mark as read                | ✅ `tg chats list --unread`, `tg messages unread`, `tg messages read`                                                                                                                                         | ✅                                                         |
| Send text                                    | ✅ replies, silent, rich messages from Markdown or HTML (`--markdown`, `--html`)                                                                                                                              | ✅ replies, Markdown/HTML                                  |
| Edit, delete, forward, pin                   | ✅ `tg messages edit`, `delete`, `forward`, `pin` and `unpin`                                                                                                                                                 | ✅                                                         |
| Send and download media                      | ✅ one file per message (`tg send --file`), cached downloads with resume (`tg media download`), local transcription of voice and video notes (`tg media transcribe`); sending albums and voice messages later | ✅ files, albums, voice, transcription                     |
| Wait for new messages                        | ✅ `tg messages wait` (JSON, timeout, settle) and `tg messages watch` (NDJSON), from the daemon's cache                                                                                                       | ✅                                                         |
| Groups, channels, admin rights               | partial: via `tg api`                                                                                                                                                                                         | ✅                                                         |
| Contacts                                     | list, search, get; the rest via `tg api`                                                                                                                                                                      | ✅ add, import, block, export                              |
| Reactions, polls, drafts, scheduled, folders | partial: via `tg api`                                                                                                                                                                                         | ✅                                                         |
| Multi-account                                | ✅ `--account`; one cache per account, the daemon syncs each account with its own client                                                                                                                      | ✅                                                         |
| Guardrails for agents                        | ✅ read-only mode, chat allowlist (`readOnly`, `allowedChats`)                                                                                                                                                | ✅ read-only mode, chat allowlist                          |
| Install                                      | Homebrew binary, or bun/npm with Bun                                                                                                                                                                          | git clone + uv, pip from git, Docker                       |
| Runtime, license                             | TypeScript on Bun ([mtcute](https://mtcute.dev)), MIT                                                                                                                                                         | Python ([Telethon](https://docs.telethon.dev)), Apache-2.0 |

## Usage

```bash
tg <command> [options]

tg accounts list
tg contacts list --limit 50
tg chats list --limit 20
tg chats sync @examplenews          # also sync a large group or channel
tg messages list --chat @username --limit 20
tg messages list --chat @username --type voice,round --since 7d   # voice notes and round videos
tg messages get --chat @username --id 42 --context 3
tg messages search --query "hello world" --since 7d   # both words, any order
tg messages search --query "квартира"                # квартиру, квартирой… too
tg messages wait --chat @username --after 42 --timeout 60   # block until the next reply
tg messages unread                   # unread messages of every chat
tg messages read --chat @username    # mark the chat read
tg messages delete --chat @username --id 43 --revoke   # delete for everyone, cannot be undone
tg send --to @username --message "Hi there"
tg messages edit --chat @username --id 43 --message "Hi there!"   # fix a message you sent
tg messages forward --from @username --to me --id 42   # copy a message into Saved Messages
tg messages pin --chat @teamchat --id 42 --silent   # pin without notifying the members
tg send --to me --file ./report.pdf --caption "Q3"
tg media download --chat me --id 42 --out ./   # into the media cache, then copied here
tg media download --chat me --id 42 --id 43 --out './media/{date}_{id}_{name}'
tg api account.checkUsername --username=myuser
tg sql --query "SELECT * FROM users_cache LIMIT 10"
tg daemon start
tg status
tg db vacuum                         # give an account cache's free space back to the disk
tg config path
```

Global options: `--format json|pretty|quiet`, `--verbose`, `--quiet`. Many commands accept
`--account` (each account has its own cache; without the flag a command uses the active
account); cache-aware commands accept `--fresh`. See `tg <command> --help`. Upgrading from 0.3
with several accounts: see [per-account caches](docs/configuration.md#upgrading-to-per-account-caches).

| Variable                          | Description                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `TELEGRAM_API_ID`                 | Your Telegram API ID                                                                                                 |
| `TELEGRAM_API_HASH`               | Your Telegram API hash                                                                                               |
| `TELEGRAM_PROXY`                  | Optional proxy URL for CLI and daemon connections                                                                    |
| `TELEGRAM_SYNC_CLI_DATA_DIR`      | Override the data directory (default `~/.telegram-sync-cli`)                                                         |
| `TELEGRAM_SYNC_CLI_TELEMETRY`     | `0` turns [usage stats](#usage-stats) off                                                                            |
| `TELEGRAM_SYNC_CLI_READ_ONLY`     | `1` refuses commands that change Telegram ([read-only mode](docs/configuration.md#read-only-mode-and-allowed-chats)) |
| `TELEGRAM_SYNC_CLI_ALLOWED_CHATS` | Comma-separated chats this process may use, such as `@teamchat,me`                                                   |
| `DO_NOT_TRACK`                    | `1` turns usage stats off                                                                                            |
| `MTCUTE_LOG_LEVEL`                | mtcute log level                                                                                                     |
| `VERBOSE`                         | Verbose logging (`1`)                                                                                                |

For a proxy, set `TELEGRAM_PROXY=socks5://127.0.0.1:1080`. Supports `socks4://`,
`socks5://`, `http://`, `https://` and MTProxy links, with credentials in the URL.
`socks5h://` and addresses without a scheme are unsupported. See
[proxy configuration](docs/configuration.md#proxy).

Reference: [CLI commands](docs/cli-commands.md), [authentication](docs/auth.md),
[configuration](docs/configuration.md), [architecture](docs/architecture.md),
[daemon](docs/daemon.md), [sync strategy](docs/sync-strategy.md), [caching](docs/caching.md),
[database schema](docs/database-schema.md), [storage](docs/storage.md), [SQL](docs/sql.md),
[search](docs/search.md), [media](docs/media.md), [rate limiting](docs/rate-limiting.md).
Known gaps are tracked in [issues](https://github.com/neoromantic/telegram-sync-cli/issues).

## For AI agents

- Output is JSON by default. Errors look like
  `{"success": false, "error": {"code": "RATE_LIMITED", "message": "…", "details": {"method": "messages.getHistory", "wait_seconds": 30}, "suggestion": "Wait 30s, then run the same command again", "retryable": true}}`.
  `retryable` says whether running the same command again can work (for `RATE_LIMITED`, after
  `details.wait_seconds`); `suggestion`, when present, is what to run or change.
- A paged read that has more (`tg messages list`, `tg messages search`, `tg chats list`,
  `tg contacts list`) adds `next` beside `data`: `[{"command": "tg messages list --chat=… --before=…", "why": "…"}]`.
  Run `next[0].command` as written to get the next page with the same account and filters
  instead of rebuilding it from `nextBefore` or `offset`. An empty `tg chats search` suggests
  `tg chats list --fresh` the same way.
- Exit codes: `0` ok, `1` general error, `2` auth required, `3` invalid arguments,
  `4` network error, `5` Telegram error or rate limit, `6` account not found.
- "Summarize my unread messages": `tg messages unread` prints each chat with unread messages,
  its unread count and its oldest unread messages (`--limit` per chat). `missing` says how many
  the cache lacks, as in large groups and channels the daemon doesn't sync; `--fresh` fetches
  them. Then `tg messages read --chat <id> --max-id <nextAfter>` marks what was summarized read.
- `tg sql --query "…"` runs read-only SQL over the selected account's cache (`--account`, else
  the active account); `tg sql print-schema` prints the annotated schema.
- The agent skill, [`skills/telegram-sync-cli/SKILL.md`](skills/telegram-sync-cli/SKILL.md),
  teaches an agent all of the above: `bunx skills add neoromantic/telegram-sync-cli`, or
  `tg skill install --dir <skills dir>`, which replaces the file there. `tg skill validate`
  reports the credentials, the account record the next command uses and whether a live process
  holds `daemon.pid`; it doesn't check that the session is authorized or online. Both need tg
  0.15.0 or later ([details](docs/api-design.md#agent-skill)).
- The daemon never sends or edits anything, so it is safe to leave running.
- When tg lacked something or you worked around it, even successfully, offer the user a
  `tg feedback send` report ([feedback](#feedback)). Your own observations need `--agent` and
  the user's `tg feedback agent on`; without it you get a draft to show them.
- To wait for a reply, `tg messages wait --chat @username --after <last message ID>` returns
  the new messages as soon as the daemon stores them, or `{"messages": [], "timedOut": true}`
  after `--timeout` seconds; `tg messages watch` streams them as NDJSON. Both need the daemon.
- `TELEGRAM_SYNC_CLI_READ_ONLY=1` refuses sends and other changes with `READ_ONLY`, and
  `TELEGRAM_SYNC_CLI_ALLOWED_CHATS=@teamchat,me` limits commands to those chats
  (`CHAT_NOT_ALLOWED`); `readOnly` and `allowedChats` in `config.json` do the same for every
  run. A guard against mistakes, not a sandbox: see
  [read-only mode](docs/configuration.md#read-only-mode-and-allowed-chats).
- `tg status` reports each account's cache size (`--sizes` adds each table's and the media
  cache's); `tg db vacuum` prunes old bookkeeping rows and gives free space back to the disk,
  and works while the daemon runs on a cache this version created.
- After an upgrade that changes how rows are stored, the daemon rewrites the older rows in the
  background, a little each second; `tg db migrate` finishes that without it, and `tg status`
  shows the progress. Reads work the same meanwhile.

## Feedback

Missing a feature, hit a bug, or found a workaround? Tell the maintainer from the terminal, in
your own words. Workarounds that worked are just as useful: "I couldn't find a date filter, so I
exported everything and filtered it myself" is worth sending even if the filter exists.

```bash
tg feedback send "Couldn't find a date filter, so I exported the whole chat and filtered it myself" --category friction
tg feedback send "Thanks, search in my own cache is fast" --category thanks --contact you@example.com
```

No account and no Telegram login are needed. The report goes privately to the maintainer as
`{product, message, source, category?, version, contact?}`: your text, the optional category
(`friction`, `bug`, `feature`, `thanks`, `frustration`) and the tg version. Nothing else is
attached: no messages, chats, command lines, logs or files. A way to reach you goes only when you
pass `--contact`. On acceptance tg prints a receipt ID (`"accepted": true, "id": "…"`). Otherwise
it exits non-zero: `"delivered": false` when the report was refused, `"delivered": null` when it
may have been saved but no receipt came back (a dropped connection, a timeout, a server error).
Then run `details.retry`, the same command with `--key <key>`: the maintainer gets one report per
key, and a saved one answers with its receipt ID. Usage stats record only that
`feedback send` ran, never what it said.

An AI agent sends a report you ask for as yours. Its own observations (`--agent`) go only after
you allow it once with `tg feedback agent on`, which asks you to type `yes` in a terminal to
confirm you mean it; until then it gets a draft
back to show you. `tg feedback agent status` shows the setting and `tg feedback agent off`
takes it back.

## Usage stats

tg sends usage stats to its author: how often it runs, which commands run (the command name,
such as `chats list`, never its arguments), which errors come up, the tg version, how it was
installed, the OS and CPU, and whether a terminal, a script, an AI agent or the daemon runs it,
tied to a random install ID. A Telegram error is sent by its name only (`FLOOD_WAIT`); an error
reading the config file or a cache also carries its message, with your home folder, a data
directory you set and your user name taken out. tg never sends messages, chat or contact names,
phone numbers, account, chat or user IDs, search queries or any other argument.

Nothing is sent until tg has shown you a one-line notice (in a terminal, or to an AI agent that
runs it), and nothing from CI, tests or a source checkout. The daemon and runs from a script send
each event at most once a day. A command never waits for them: as it exits, a background copy
of tg sends its events and exits within a few seconds. Events go through usage.sergeybaus.com to
PostHog, which stores them in its US Cloud as the author's processor and sees your IP address.

Turn it off with `tg telemetry off` (it also deletes the install ID),
`TELEGRAM_SYNC_CLI_TELEMETRY=0` or `DO_NOT_TRACK=1`. `tg telemetry status` shows whether it's
on, why, and the install ID. Everything that is sent:
[usage.sergeybaus.com](https://usage.sergeybaus.com); details in
[configuration](docs/configuration.md#usage-stats).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Security issues:
[SECURITY.md](SECURITY.md). License: [MIT](LICENSE); third-party notices:
[NOTICE](NOTICE).
