# Configuration

> **Status: Implemented (v0.1.0)** — current configuration system for telegram-sync-cli.

## Overview

The CLI supports an optional JSON config file for app-wide settings such as
active account selection and cache TTLs. Environment variables remain the
source of truth for Telegram API credentials.

## Environment Variables

| Variable                          | Purpose                                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `TELEGRAM_API_ID`                 | Telegram API ID                                                                                           |
| `TELEGRAM_API_HASH`               | Telegram API hash                                                                                         |
| `TELEGRAM_PROXY`                  | Optional proxy URL for CLI and daemon connections                                                         |
| `TELEGRAM_SYNC_CLI_DATA_DIR`      | Override data directory                                                                                   |
| `TELEGRAM_SYNC_CLI_TELEMETRY`     | Usage stats: `0` off, `1` on, `debug` prints them; see [Usage stats](#usage-stats)                        |
| `TELEGRAM_SYNC_CLI_READ_ONLY`     | Anything but empty, `0`, `false` or `off` turns [read-only mode](#read-only-mode-and-allowed-chats) on    |
| `TELEGRAM_SYNC_CLI_ALLOWED_CHATS` | Comma-separated chats that replace `allowedChats`; see [allowed chats](#read-only-mode-and-allowed-chats) |
| `TELEGRAM_SYNC_CLI_FEEDBACK_URL`  | Receiver for `tg feedback send` instead of the maintainer's ([feedback](cli-commands.md#feedback))        |
| `DO_NOT_TRACK`                    | Any value but `0` or `false` turns usage stats off                                                        |
| `MTCUTE_LOG_LEVEL`                | mtcute log level                                                                                          |
| `VERBOSE`                         | Verbose logging (`1`)                                                                                     |

### Proxy

```bash
export TELEGRAM_PROXY=socks5://127.0.0.1:1080
tg daemon start
```

The CLI and daemon use mtcute's URL parser: `socks4://`, `socks5://`, `http://`,
`https://`, and MTProxy links (`tg://proxy?server=…&port=…&secret=…` or
`https://t.me/proxy?server=…&port=…&secret=…`). Credentials go in the URL, for
example `http://user:password@127.0.0.1:8080`. `socks5h://` and addresses without
a scheme are unsupported.

The variable is read only when connecting to Telegram. When unset, connections
use the default direct TCP transport. `ALL_PROXY` and `HTTPS_PROXY` are ignored.
Invalid URLs produce a configuration error (exit code 3 for CLI calls, exit
code 1 on daemon start) without printing the URL. Restart a running daemon
after changing the variable. Keep proxy credentials in the environment, not
`config.json`.

## Storage Layout

Default data directory: `~/.telegram-sync-cli` (override with `TELEGRAM_SYNC_CLI_DATA_DIR`).

```
~/.telegram-sync-cli/
├── data.db              # Accounts table
├── session_<id>.db      # mtcute session per account
├── accounts/<id>/       # One directory per account (mode 0700)
│   ├── cache.db         # The account's cache, sync state, jobs and rate limits
│   └── media/           # Files tg media download saved, one folder per file
├── daemon.pid           # PID file when daemon is running
├── config.json          # User config
├── telemetry.json       # Usage stats: install ID, on/off, notice seen
└── feedback.json        # Whether agents may send their own feedback (tg feedback agent)
```

Each account's data lives in its own `accounts/<id>/cache.db`, where `<id>` is the ID that
`tg accounts list` prints. Back up or delete one account by its directory. `media/` holds the
files `tg media download` saved; `tg media clean` removes them
([media.md](media.md#media-cache)).
`tg accounts remove` and `tg auth logout` keep `accounts/<id>/`; delete the directory to drop
that account's cache. Table layouts: [database-schema.md](database-schema.md).

Logging in again after `tg auth logout` (or `tg accounts remove`) gives the same Telegram user
a new account ID, and that account starts an empty cache: tg doesn't pick the old directory up
by itself. To keep the old cache, stop the daemon, delete the new `accounts/<new-id>/` if it
exists, and rename `accounts/<old-id>/` to `accounts/<new-id>/`. tg takes it on the next open,
because the file is stamped for the same Telegram user and its old account ID is gone. A cache
stamped for another Telegram user is refused with `CACHE_UNAVAILABLE` (`owner_mismatch`).

A login of a Telegram user who still has an account keeps that account's ID and cache,
also when it comes by another way: `tg auth login-qr` after a phone login, or
`tg auth login --phone` after a QR login or with a changed number. The new session replaces the
account's session, so a login after the old session was ended in Telegram makes the account
work again. A running daemon uses the new session after `tg daemon stop` and `tg daemon start`.
If the session can't be moved, the login fails and keeps the account it made for the new
session.

### Which account a command uses

Every command that reads or writes a cache works on one account:

1. the account `--account` selects (ID, `@username` or label);
2. otherwise the active account: the one `tg accounts switch --id <id>` or the last successful
   `tg auth login` or `login-qr` made active. When `config.json` sets `activeAccount`, that
   value wins at the start of every command, and `tg accounts switch` and a successful login
   update it; see [Runtime Behavior](#runtime-behavior);
3. otherwise the only account, if there is exactly one.

With no account, cache commands fail with `AUTH_REQUIRED` (exit 2). With several accounts and
none active they fail with `NO_ACTIVE_ACCOUNT` (exit 1); `error.details.accounts` lists them.
`tg status` and `tg sql print-schema` need no account.

### Upgrading to per-account caches

Up to 0.3 every account shared one `cache.db` at the root of the data directory. Stop the
daemon of the older version (`tg daemon stop`) before upgrading. The first command that needs a
cache moves the old file. The move decides by how many accounts there are, so `tg auth login`,
`tg auth login-qr`, `tg auth logout` and `tg accounts remove` also move it first, before they
change the accounts; `tg accounts list`, `tg config`, `tg daemon stop`, `--help` and
`--version` leave it alone:

- **One account**: the file becomes `accounts/<id>/cache.db`. Every message, cursor, job and
  rate limit carries over, and nothing is synced again.
- **Several accounts** (or none): the old file's rows can't be split by account, so it is set
  aside as `shared-cache.db` (`shared-cache-2.db`, … if that name is taken) and each account
  starts an empty cache that the daemon fills again. One line on stderr says where the file
  went, and `tg status` lists it under `storage.legacy_caches`. An old file with no data is
  deleted instead.

While an older tg still has the old file open, the move waits. With one account, cache
commands fail with `CACHE_UNAVAILABLE` (`details.reason`: `shared_cache_in_use`) until it
exits; with several (or none), they go on and a later run moves the file. `tg auth login`,
`login-qr`, `logout` and `tg accounts remove` fail the same way whatever the count, and change
no account: the move decides by the count when it runs, so a second account would force the
first one's cache aside, and removing one of two (or adding the first one) would hand the
account that is left rows that other accounts wrote. A file that can't be moved yet, such as a
read-only one or one on a full disk, waits the same way with `move_failed`; only a file that is
not a database is set aside even for one account. `tg status` shows a waiting move under
`storage.migration`.

To hand a set-aside file to one account yourself: stop the daemon, move that account's
`accounts/<id>/cache.db` (and its `-wal` and `-shm`, if any) away, then move
`shared-cache.db` to `accounts/<id>/cache.db`. The file holds every row from before the
upgrade, of every account that synced into it, and tg then serves all of them, access hashes
included, as that account's. Hand it over only when one account synced into it (for example,
the others were added after the older version last ran); otherwise keep it as an archive and
query it directly with `sqlite3`.

Going back to 0.3 or older after the move is not supported: it would start a new, empty
shared cache. Scripts that opened `cache.db` directly should open
`accounts/<id>/cache.db` or use `tg sql --account`. Details:
[database-schema.md](database-schema.md#from-the-shared-cache-of-03-and-older).

## Configuration File

**Path:** `<dataDir>/config.json` where `dataDir` is `TELEGRAM_SYNC_CLI_DATA_DIR` or
`~/.telegram-sync-cli`.

Supported keys:

- `activeAccount` (number): made active at every start; `tg accounts switch`, `tg auth login`
  and `tg auth login-qr` update it
- `readOnly` (boolean, default `false`): refuse every command that changes something on
  Telegram ([read-only mode](#read-only-mode-and-allowed-chats))
- `allowedChats` (array of strings, default none): the only chats commands may use, each an
  `@username`, a chat or user ID as tg prints it (`-100…`, `-N`, a user ID) or `me`
  ([allowed chats](#read-only-mode-and-allowed-chats)). `tg config set allowedChats` takes them
  comma-separated
- `cache.staleness.peers` (duration)
- `cache.staleness.dialogs` (duration)
- `cache.staleness.fullInfo` (duration)
- `cache.backgroundRefresh` (boolean)
- `cache.maxCacheAge` (duration)
- `cache.retention.apiActivity` (duration, default `7d`): how long each account's cache keeps
  its `api_activity` rows
- `cache.retention.rateLimits` (duration, default `1h`): how long it keeps `rate_limits`
  windows. The current 60-second window and a FLOOD_WAIT that is still running are always
  kept, whatever the value
- `cache.retention.completedJobs` (duration, default `24h`): how long it keeps completed sync
  jobs
- `cache.retention.failedJobs` (duration, default `24h`): how long it keeps failed sync jobs.
  A failed row keeps its chat from getting a new job of the same type, so this is also how
  long a job waits for its next try after its retries ran out

- `sync.pacing.maxCallsPerSecond` (number, default `0.9`): the fastest the daemon calls
  `messages.getHistory` per account while first or history pages are due. A number above 0
  and at most 2, such as `0.8`; the adaptive pace starts at 0.7 (or this value, if lower)
  and never goes above it ([rate-limiting.md](rate-limiting.md#pacing))
- `sync.pacing.calmInterval` (duration, default `3s`): how often a job may start per account
  with no history due

- `transcribe.local.command` (string, default none): the speech-to-text program the local provider of
  `tg media transcribe` runs ([media.md](media.md#providers)), a name on `PATH` or a path. A program named `whisper-cli` is run
  as whisper.cpp, any other as an openai-whisper-compatible CLI. Without it, tg looks on `PATH`
  for `whisper-cli`, `mlx_whisper`, `whisper-ctranslate2` and `whisper`, in that order
- `transcribe.local.model` (string): the model; for whisper.cpp the path of a model file, which it
  needs (the error for a missing one suggests `~/.cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin`). Defaults: `mlx-community/whisper-large-v3-turbo` for `mlx_whisper`, `large-v3-turbo`
  for the others ([media.md](media.md#transcribe))
- `transcribe.language` (string, default none): the language code of the speech, such as `ru`;
  without it the program detects the language. `--language` overrides it

The retention keys and `sync.pacing.calmInterval` take a value above 0; `0s` is rejected. The daemon prunes on a schedule
([daemon.md](daemon.md#cache-pruning)) and `tg db vacuum` prunes before it compacts.
Messages, chats and users are never pruned.

Duration format: `<number><unit>` with units `s`, `m`, `h`, `d`, `w`
(case-insensitive). Values are normalized to lowercase (e.g., `7D` → `7d`).

Example:

```json
{
  "activeAccount": 1,
  "cache": {
    "staleness": {
      "peers": "7d",
      "dialogs": "1h",
      "fullInfo": "7d"
    },
    "backgroundRefresh": true,
    "maxCacheAge": "30d",
    "retention": {
      "apiActivity": "7d",
      "rateLimits": "1h",
      "completedJobs": "24h",
      "failedJobs": "24h"
    }
  },
  "sync": {
    "pacing": {
      "maxCallsPerSecond": 0.9,
      "calmInterval": "3s"
    }
  }
}
```

Unknown keys are ignored. Invalid values produce errors when running commands
that require strict config validation.

## CLI Commands

```bash
tg config path
tg config get <key>
tg config set <key> <value>
```

Examples:

```bash
tg config get cache.staleness.peers
tg config set cache.staleness.peers 3d
tg config set activeAccount 2
tg config set sync.pacing.maxCallsPerSecond 0.8
tg config set transcribe.local.model /path/to/ggml-large-v3-turbo-q5_0.bin
```

## Runtime Behavior

- At the start of every command except `tg config`, `tg skill`, `tg telemetry` and
  `tg daemon` (any output format, `-q` included), the CLI checks `config.json` and makes the
  account `activeAccount` names active, if it exists. While `activeAccount` is set it wins:
  `tg accounts switch --id <id>` writes `<id>` to it so the switch lasts, `tg auth login` and
  `tg auth login-qr` write the ID of the account they logged in to, and a hand edit or
  `tg config set activeAccount <id>` takes effect from the next command. Without
  `activeAccount` the active account lives only in `data.db`, and neither the switch nor a
  login creates `config.json`. A failed login leaves `activeAccount` and the active account in
  `data.db` as they were.
- If `activeAccount` has to change and `config.json` can't be written, `tg accounts switch`
  fails with `GENERAL_ERROR` (`details.path`) and changes neither file. A login has already
  succeeded by then: it fails the same way, its message starts with `Logged in as account <id>`
  and `details.account_id` names the account, and `data.db` keeps the active account it had.
  Make `config.json` writable or remove `activeAccount` from it, then run
  `tg accounts switch --id <id>` to use the new account.
- An invalid `config.json` (not a JSON object, or a supported key with a wrong value) fails
  every command except `tg config`, `tg skill`, `tg telemetry` and `tg daemon` with
  `INVALID_ARGS` and issue details before it runs; `tg config set` can still fix a wrong
  value. A `config.json` that can't be read fails them with `GENERAL_ERROR` (`details.path`).
  `tg daemon` reads only `cache.retention.*` and `sync.pacing.*`, non-strictly, once at
  start, so such a file doesn't stop `tg daemon start`, with `--quiet` or without: the daemon
  logs one warning and uses the default for each value it can't read, and the next other
  command reports the file. A change to `cache.retention.*` or `sync.pacing.*` takes effect
  when the daemon restarts.
- Cache-related commands resolve TTLs via `config.json` overrides.

## Read-only mode and allowed chats

Two switches keep an agent (or a script) from doing what it shouldn't by mistake. They are not a
security boundary: anything that can run `tg` with a shell can also edit `config.json`, change
its environment or open the SQLite files directly. For a hard limit, run the agent where it
can't reach the data directory.

```bash
tg config set readOnly true
tg config set allowedChats "@teamchat,-1001234567890,me"

# Or for one process only, without touching config.json
TELEGRAM_SYNC_CLI_READ_ONLY=1 TELEGRAM_SYNC_CLI_ALLOWED_CHATS="@teamchat,me" my-agent
```

**Read-only mode** (`readOnly`, or `TELEGRAM_SYNC_CLI_READ_ONLY` set to anything but empty, `0`,
`false` or `off`; the variable turns it on, never off) refuses every command that changes
something on Telegram, before it connects, with `READ_ONLY` (exit 1):

- `tg send`, `tg messages edit`, `delete`, `forward`, `pin` and `unpin`, and `tg messages read`, which marks a chat read;
- `tg api` with a method whose name after the namespace doesn't start with `get`, `search`,
  `resolve` or `check` (`messages.getHistory`, `account.checkUsername` and `help.getConfig`
  run; `messages.sendMessage` and `messages.readHistory` don't). The rule goes by the name, so a
  read method that has a side effect on Telegram, such as `messages.getBotCallbackAnswer`
  (presses a bot's button), still runs;
- `tg auth login`, `tg auth login-qr` and `tg auth logout`, which add or end a session on
  Telegram.

Everything else runs: cache reads, `--fresh` reads, `tg media download`, `transcribe` and `clean`,
`tg chats sync` (it only changes what the daemon syncs), `tg db`, `tg config`, `tg daemon`,
`tg telemetry`, `tg skill`, `tg sql`, and the account commands. The daemon is read-only anyway.

**Allowed chats** (`allowedChats`, or `TELEGRAM_SYNC_CLI_ALLOWED_CHATS`, which replaces the list
while it is set, even to an empty string) limit the commands that read or send to a chat:

- A command that names a chat refuses one outside the list with `CHAT_NOT_ALLOWED` (exit 1,
  `details: { chat, id }`: the chat as given and its marked ID). That is `--to` of `tg send`,
  `--chat` of `tg messages list`, `get`, `search`, `wait`, `watch`, `unread` and `read` and of
  `tg media download` and `transcribe`, `--id` of
  `tg chats get` and the chat of `tg chats sync`. The chat and the list resolve the same way,
  cache-first: `@name` and its ID are the same chat, `me` is the account's own user ID (Saved
  Messages), and an ID in the list is taken as written. A command that changes Telegram
  (`tg send`, `tg messages read`, a `tg api` method that isn't a read) resolves every `@name`, its own and those in the list, through
  Telegram instead: an `@name` in the list allows the chat that holds it now, not a previous
  owner the cache still knows by it, and each costs a `contacts.resolveUsername` per write (list
  IDs to avoid that). The command acts on the chat and account the check resolved, so a switch
  of the active account in between doesn't move it.
- Commands that read across chats show only allowed ones: `tg chats list` (with `--unread`
  too), `tg chats search`, `tg messages search` (its `chat:` query filter narrows within them;
  `--forms` matches words only as typed, since their other forms come from the whole cache),
  and `tg messages wait`, `watch` and `unread`, all without `--chat`.
- `tg api` runs when its request names at least one chat and every chat it names is in the
  list, at any depth: `messages.getHistory --peer @teamchat` runs, and a reply that quotes a
  message of another chat doesn't. People count too (`fromId`, `userId`, a mentioned user), so
  put them in the list if a request needs them. A chat outside the list is `CHAT_NOT_ALLOWED`
  with `details: { command, method, id }`; a request that names no chat (`help.getConfig`,
  `messages.getDialogs`, `messages.deleteMessages`), an empty peer or a folder is the same
  without `id`. An `offsetPeer` or `offsetUser` is a place in a list and doesn't count. The
  check reads the request, not the answer, which can still mention other chats
  (`messages.getCommonChats`), and it can't tell what a message ID, file, call or invite link
  belongs to.
- `tg sql` can't be limited to some chats, so it fails with `CHAT_NOT_ALLOWED`
  (`details: { command }`) while a list is set.
- Contacts are people, not chats: `tg contacts`, `tg user` and `tg me` aren't limited. Nor is
  `tg status`, which shows counts and chat IDs, not titles or messages, or the daemon, which
  keeps syncing every chat.

An empty list allows no chat; remove the key (and unset the variable) to allow every chat. An
`@username` the cache doesn't know is looked up on Telegram, which needs credentials. A command
that reads only the cache (`tg messages search`, and `tg messages list` with `--type`, `--since`
or `--until`) resolves the chat and the list from the cache alone and never connects: a cached
`@username` resolves without its access hash, and a name the cache doesn't know is
`INVALID_ARGS` that says so; pass the chat's ID instead. `tg status`
shows both switches as `access: { read_only, allowed_chats }` (`allowed_chats` is `null`
without a list), so an agent that was refused can see why.

## Usage stats

tg reports how it is used, as the README's [Usage stats](../README.md#usage-stats) says. Each
run that may send sends `app_started`, `feature_used` with the command path from the
dispatcher (`chats list`, `daemon start`; a name it doesn't know is sent as `other`) and, when
the command fails, `error_occurred`. The first event of an install is `app_installed`. Every
event carries the tg version, the OS and its version, the CPU architecture, the Bun version,
the channel (`homebrew`, `npm`, `binary` for a downloaded binary, `source`), the mode
(`interactive`, `agent`, `script` or `daemon`), the AI agent's name when one runs tg, and the
random install ID. The full list and an example event: <https://usage.sergeybaus.com>.

- **Errors.** A failed command is sent as its error code (`AUTH_REQUIRED`, `INVALID_ARGS`), or
  for a Telegram error as the RPC error's name without numbers (`FLOOD_WAIT`,
  `PEER_ID_INVALID`), never with the message: messages can name chats, users or a query. An
  error reading `config.json` or opening a cache adds its message, with account numbers, a data
  directory set by `TELEGRAM_SYNC_CLI_DATA_DIR` (as `<data-dir>`), the home directory and the
  user name taken out, cut to 300 characters. The daemon reports its exit
  (`DAEMON_ALREADY_RUNNING`) and a configuration or main loop error by its type.
- **The notice.** Nothing is sent until tg has printed its one-line notice to stderr: when
  stderr is a terminal or an AI agent runs tg, and not with `--quiet` or `-f quiet`. The run that
  prints it sends nothing. A daemon under launchd or systemd waits until any later `tg` run in a
  terminal has shown it.
- **The daemon** sends each event at most once per UTC day, checks in every hour while it runs,
  and reads `telemetry.json` each time, so `tg telemetry off` stops it without a restart.
- **Scripts.** A run with no terminal and no AI agent, such as a cron job or a status bar that
  runs tg every minute, also sends each event at most once per UTC day.
- **Delivery.** One HTTPS request per event to `https://usage.sergeybaus.com/i/v0/e/`, which
  passes it to PostHog (US Cloud). A request gets 3 seconds and one attempt; nothing is queued
  on disk. A command never waits for them: as it exits, it starts a background copy of tg (the
  same binary, or Bun for the npm package) with no terminal output, which sends the run's events
  and exits, after 5 seconds at most. No copy starts when there is nothing to send: usage stats
  off, the notice not shown yet, or a script run whose events all went out today. The daemon
  sends from its own process, and so does `TELEGRAM_SYNC_CLI_TELEMETRY=debug`; their exit waits
  at most 500 ms for requests in flight.

What decides, the first rule that matches:

1. A source checkout (`bun run src/index.ts`, `bun link`) sends nothing unless
   `TELEGRAM_SYNC_CLI_TELEMETRY` is `1` or `debug`.
2. `DO_NOT_TRACK` set to anything but empty, `0` or `false`: off.
3. `TELEGRAM_SYNC_CLI_TELEMETRY`: `0`, `off` or `false` is off; `1`, `on` or `true` is on, even
   in CI; `debug` prints each event to stderr as `[telemetry] {json}` instead of sending it.
4. CI (`CI`, `GITHUB_ACTIONS` and the like), a test run (`NODE_ENV=test`) or a development
   version: off.
5. `tg telemetry on` or `tg telemetry off`, kept in `telemetry.json`.
6. Otherwise on.

```bash
tg telemetry status          # on or off, the rule that decided, the install ID, the state file
tg telemetry status --json
tg telemetry off             # off, and the install ID and counters are deleted
tg telemetry on              # on again, with a new install ID
```

`tg telemetry` reads no config key and records nothing itself. `telemetry.json` lives in the
data directory, so `TELEGRAM_SYNC_CLI_DATA_DIR` gives each data directory its own install ID
and switch. When the directory can't be written, nothing is sent.

## Validation

- `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` are required.
- Missing credentials fail fast with actionable errors.

## Security

- Treat `session_<id>.db`, `data.db`, `accounts/<id>/cache.db`, `accounts/<id>/media/` and
  any `shared-cache*.db` as sensitive.
- Do not embed API credentials in compiled binaries.
