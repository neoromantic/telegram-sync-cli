# Testing Guide

This document covers the implemented testing infrastructure for telegram-sync-cli.

## Overview

| Type              | Location                                                         | Purpose                                 |
| ----------------- | ---------------------------------------------------------------- | --------------------------------------- |
| Unit Tests        | `*.test.ts` beside the module they test (`src/db/cache.test.ts`) | Fast, isolated component tests          |
| E2E Tests         | `*.e2e.test.ts`, mostly in `src/test/`                           | CLI execution + exit code behavior      |
| Integration Tests | `*.integration.test.ts` in `src/test/`                           | Real Telegram API validation (optional) |

Shared test helpers live in `src/test/*.test-utils.ts`. The scripts select the suites by file
suffix: `test` runs every `*.test.ts` except `*.e2e.test.ts` and `*.integration.test.ts`.

> For current coverage, run `bun run test:coverage`.

## Running Tests

```bash
# Unit tests only
bun run test

# E2E tests only
bun run test:e2e

# Integration tests only (real API, optional)
bun run test:integration

# All tests (unit + E2E)
bun run test:all

# With coverage report
bun run test:coverage

# Watch mode
bun test --watch

# Specific test file
bun test src/commands/auth.test.ts
```

## Unit Tests

Unit tests run without network access, on the real code with a fake Telegram client (see
[Test doubles](#test-doubles)).

`test-setup.ts`, preloaded for every test file, points `TELEGRAM_SYNC_CLI_DATA_DIR` at a new
`tg-test-data-*` dir in the system temp dir (`TMPDIR`) and removes it after the file, even if the
shell or `.env` sets the variable, so tests that use the file-backed cache database never touch
a real data dir or another file's. It also sets `TELEGRAM_SYNC_CLI_TELEMETRY=0`, so no
test and no CLI a test spawns sends usage stats; `src/test/telemetry.e2e.test.ts` sets it to
`debug`, which prints each event to stderr instead of sending it, or to `1` with
`TELEGRAM_SYNC_CLI_TELEMETRY_ENDPOINT` pointing at a local server (a source checkout only), to
check that the background copy sends the events and the command doesn't wait for it.

The test scripts pass `--parallel`: files run in worker processes, one per CPU core, and each
file gets a fresh module registry (`--parallel` implies `--isolate`). `mock.module()` replaces a
module for the whole process and `mock.restore()` doesn't undo it, so without isolation a module
mock would leak into every file that runs after it. Files share no state: a test that needs a
directory, a database or a server makes its own (`mkdtemp`, `:memory:`, port 0).

### Test Patterns

**In-memory database**: Each test gets an isolated SQLite instance.

```typescript
import { createTestDatabase } from "../db";

const { accountsDb, db } = createTestDatabase();
```

**Dependency injection**: a service takes its Telegram client, or a function that makes one,
as a parameter, so a test passes a fake client and real everything else.

```typescript
const deps: AuthDependencies = {
  accountsDb: createTestDatabase().accountsDb,
  createClient: () => fakeClient,
};
```

### Test doubles

Tests run the real code: SQLite caches (in memory or in the temp data dir), the config and the
file system, the scheduler, the sync worker, the daemon loop and its pacing, and the loggers,
watched by spies that still log. Time moves with `setSystemTime()`, and the daemon loop takes
its tick clock as a parameter.

The one fake is the Telegram client, the MTProto network boundary: MTProto has no offline
server to run tests against. It is faked in three ways:

- A client object a test builds, whose `call` (and `getMe`, `withParams` and the other client
  methods the code uses) answers as Telegram would: `src/test/fake-history.test-utils.ts`
  (`messages.getHistory`), `src/test/fake-dialogs.test-utils.ts` (dialog lists),
  `src/test/flood-wait.test-utils.ts` (a FLOOD_WAIT that the daemon stop ends), or inline in
  a test.
- `mock.module("@mtcute/bun")` and `mock.module("@mtcute/core")`, for code that creates the
  client itself: `src/test/fake-telegram-client.test-utils.ts`,
  `src/daemon/daemon-accounts.connect.test.ts` and `src/services/telegram-factory.test.ts`.
- `mock.module("../services/telegram")`, for commands that get their client from the
  service: `src/test/fake-client-cli.test-utils.ts` and the contacts, send and user command
  tests.

Nothing else is faked. To make the cache fail, make SQLite fail: `failWrites` in
`src/test/cache-db.test-utils.ts`, a dropped table, a column that can't be read. To run jobs,
give the account the real scheduler and sync worker with `realSyncParts` from
`src/test/daemon-runtime.test-utils.ts`, and watch them with `spyOn` if a test needs to know
what was called.

`no-test-doubles` from `@interfere/landmines` 0.1.0 doesn't see `bun:test` doubles yet; an
upstream proposal teaches it to ([interfere-inc/landmines#14](https://github.com/interfere-inc/landmines/pull/14)).
Once that lands, the Telegram client fakes above need an explicit override in `bunfig.toml`.

**Lint rules for tests**: `bun run lint` runs the landmines testing rules on every test file.

- Keep real implementations. Fake only the Telegram client (MTProto, which has no offline
  server), and give a fake its behaviour when you build it, not by replacing a method later.
  To make a cache write fail, make SQLite fail it (a trigger that raises) instead of stubbing
  the cache. Spies on `console` only observe.
- Move time with `setSystemTime()` from `bun:test` (reset it with `setSystemTime()` in
  `afterEach` or `finally`), or with `vi.useFakeTimers()` for intervals. Never assign
  `Date.now` or `setTimeout`.
- Wait for the operation or a signal it gives: its promise, a callback of a test double, or
  output from a spawned CLI. No fixed `Bun.sleep()`.
- No raised per-test timeouts and no retries. `bun run test:e2e` gives every e2e test 30
  seconds. The few tests that can't do without a fixed wait or a raised timeout are listed with
  their count in `bunfig.toml`.

### Core Unit Test Files

- `auth.test.ts` — authentication flows (phone, QR, logout); a login makes its account the
  only active one and writes it to `activeAccount` when `config.json` sets the key (never
  creating the file), and a failed one, or one whose `config.json` can't be written, leaves
  the active account alone
- `db.test.ts` — database operations
- `output.test.ts` — the JSON success output, which errors are retryable, exit codes, `info`
  and `verbose`
- `telegram.test.ts` — Telegram service layer
- `cli.test.ts` — loading the command tree loads no mtcute module, so a cache read starts fast
- `sync-jobs.test.ts` — sync job lifecycle, retries and counts
- `sync-scheduler.test.ts` — what the scheduler queues and the lane turns
- `sync-worker-utils.test.ts` — which errors are permanent
- `refetch-empty-raw-json.test.ts` — messages cached with `raw_json = '{}'` are queued by a
  background pass and fetched again by ID, a chat at a time (#130)
- `update-handlers.test.ts` — daemon update handlers
- `daemon-restart-gap.test.ts` — messages that arrive while the daemon is stopped are all
  cached after a restart
- `sync-fair-share.test.ts` — history and first pages make progress next to catch-up, chats
  that are caught up cost no calls, and every chat ends up synced
- `sync-failing-chats.test.ts` — a chat whose pages keep failing retries after 1, 2, 4 and 8
  minutes and gives up after five attempts (fake clock)

The last three run the real scheduler, sync worker and job loop against a fake
`messages.getHistory` (`src/test/fake-history.test-utils.ts`; `createMultiChatHistory` routes on the
request's peer).

- `telegram-peer-ids.test.ts` — marked peer IDs, cross-checked against mtcute's
  `getMarkedPeerId` and `parseMarkedPeerId`
- `peer-id-migration.test.ts` — the move of a 0.2.0 cache to marked IDs: rows re-keyed from
  `raw_json` or their type, duplicates merged, group and channel senders marked, senders filled
  in for messages without `fromId`, a failure rolled back and retried, a second run that changes
  nothing
- `cache-layout.test.ts` — the move of the shared cache of 0.3 and older on temp data dirs:
  adopt, set aside or delete for 0, 1 or 2 accounts with or without a per-account cache, rows
  still in the WAL, an earlier `shared-cache.db` never overwritten
- `cache-meta.test.ts` — the owner stamp of an account's cache
- `cache-db-lock.test.ts` — several processes opening, migrating and moving caches at once
- `account-selector.test.ts` — `--account` as an ID, an @username or a label, and the errors
- `api-request.test.ts` — `buildApiRequest`, typed by the TL schema: chats as InputPeer,
  InputUser, InputChannel and vectors of them, resolved from the cache or Telegram; longs as
  Long and base64 as bytes, also inside objects and vectors and as `tg api` prints them; the path
  and type in the error for a wrong value; the zeros, random ID and empty offset peer of required arguments left out; unknown
  methods as given
- `args.test.ts` — which `tg api` flags take the next argument as their value: a method
  argument after the method, followed by a value or a negative number; not `--name=value`,
  `--no-name`, `--account`/`-a`, `--json`/`-j` or `-r`, a flag before the method or followed
  by another option, a value such as `-hi`, or anything after `--`
- `daemon-scheduler.test.ts`, `daemon-bootstrap.test.ts`, `daemon-accounts.connect.test.ts`,
  `daemon-start-caches.test.ts` — the daemon with two accounts: each job runs on its own
  account's client, each account runs its own jobs at its own pace (history pacing: 0.7
  calls/s from each start, the next job right after one that outlasted its interval, calm 3 s)
  and one account's
  FLOOD_WAIT doesn't hold another's, dialogs, live messages and deletes land in the
  receiving account's cache, and an account whose cache doesn't open is left out
- `daemon-loop.test.ts` — the daemon's main loop: per-account job loops, a stop ends the tick
  wait at once, the tick wakes for a job that comes due inside it, and a health check runs
  beside a sync job while a reconnect waits for it
- `sync-pacing.test.ts` — the adaptive pace on an injected clock: start at 0.7 calls/s, speed-up
  after clean runs, the cap, halving on a FLOOD_WAIT and waiting it out, back to calm
- `daemon-stop.test.ts` — the daemon's start and stop with fake clients: a stop during a
  FLOOD_WAIT in the startup dialog pass or a sync job ends the wait at once, and the job stays
  pending (`src/test/flood-wait.test-utils.ts` waits like mtcute's flood waiter until the request's
  `abortSignal` aborts)
- `daemon-platform.test.ts` — the daemon's mtcute platform, on a real client and a temp
  session file in a child process (`src/daemon/session-exit-child.test-utils.ts`, no network): mtcute adds
  no signal listeners, a session write after SIGTERM is saved when the client closes, and an
  exit without closing it still saves the queued writes

Daemon tests give each account its own in-memory cache with `addAccountRuntime(ctx, id)`
(`src/test/daemon-runtime.test-utils.ts`). Tests that `mock.module('../db', …)` use `mockDbModule`
(`src/test/db-mock.test-utils.ts`), which maps each account ID to its cache. A test that writes a SQLite
file another process must find closed (the shared cache that tg moves) seeds it with
`seedInChild(path, seeder)` (`src/test/seed-in-child.test-utils.ts`, seeders in `src/test/seeders.test-utils.ts`):
bun:sqlite keeps a file open after `close()` while prepared statements remain.

### Peer ID fixtures

Seed `chats_cache` the way `tg` writes it: through `dialogToCacheInput(fakeDialog(…))`
(`src/test/fake-dialogs.test-utils.ts`), `rawChatToCacheInput` or `userToPrivateChatCacheInput`, and
messages through `parseRawMessage` of a raw TL message, or with valid marked IDs. A hand-made
row under a bare group or channel ID is the 0.2.0 format, which the next `initSyncSchema`
migrates.

- `src/test/legacy-cache.test-utils.ts` builds a cache as 0.2.0 left it (`initLegacySchema`,
  `seedLegacyCache`), for migration tests.
- `src/test/peer-id-invariants.test-utils.ts` has `assertPeerIdInvariants(db)`: every `chats_cache` and
  `chat_sync_state` ID fits its type, every chat ID in the other tables parses with mtcute, and
  none of them is a positive ID that `chats_cache` or `chat_sync_state` knows as a group or
  channel. The bootstrap, update handler, send cache and e2e tests run it at the end.

### Snapshot Tests

Snapshot tests lock down formatted output to catch regressions.

- Example: the `snapshots` block in `src/utils/output.test.ts`
- Snapshots use Bun's `toMatchSnapshot` / `toMatchInlineSnapshot`
- Update snapshots with `bun test -u`

```typescript
const logSpy = spyOn(console, "log");

setOutputFormat("json");
success({ message: "Snapshot test", count: 2, items: ["alpha", "beta"] });
expect(logSpy.mock.calls[0]?.[0]).toMatchInlineSnapshot(`
"{
  "success": true,
  "data": {
    "message": "Snapshot test",
    "count": 2,
    "items": [
      "alpha",
      "beta"
    ]
  }
}"
`);
```

## E2E Tests

E2E tests execute the CLI binary via `Bun.spawn` to verify actual command behavior. A test can run several commands.
`bun run test:e2e` allows 30 seconds per test. The CLI helper allows 10 seconds per command by default.

### Test Isolation

Tests use `TELEGRAM_SYNC_CLI_DATA_DIR` to create isolated environments:

- Unique temp directory per test
- Fresh SQLite database
- No interference with production data (`~/.telegram-sync-cli/`)
- Automatic cleanup after each test

`TELEGRAM_SYNC_CLI_TEST_FREE_DISK_BYTES` replaces the free disk that `tg db vacuum` and
`tg status` read with `statfs` before a full VACUUM, so `src/db/db.e2e.test.ts` and
`status.e2e.test.ts` can test a disk with enough and too little room without filling one. It
is for tests only.

### E2E Files

- `format.e2e.test.ts` — `-f pretty`, `--format quiet` and `--quiet`
- `accounts.e2e.test.ts` — `list`, `switch`, `remove`, `info`
- `config.e2e.test.ts` — `tg config path`, `get` and `set`; `tg config` repairs an invalid
  `config.json` and `tg skill` runs with one after any format flag (`-q`, `-f <format>`), as
  `tg daemon start` does with and without its `--quiet`; an unreadable one fails other commands
  with `GENERAL_ERROR` (empty stderr under `-q`)
- `commands.e2e.test.ts` — `tg contacts list`, `search` and `get` and `tg chats search` and `get`
  on a seeded cache, without credentials; an empty cache asks Telegram
- `daemon.e2e.test.ts` — daemon start/stop/status
- `sql.e2e.test.ts` — `tg sql` queries through the real argument parser
- `messages.e2e.test.ts` — `tg messages search`, `list` and `get` on a seeded cache, without
  credentials; chat titles and IDs in search results, and the first run on a 0.2.0 cache
- `messages-search-query.e2e.test.ts` — the query rules of `tg messages search` (plain words,
  FTS5 syntax, `--phrase`, query errors), `--since`/`--until`, `--sort` and `--count`
- `messages-wait.e2e.test.ts` — `tg messages wait` and `watch` next to a simulated running
  daemon: a message written from another process comes back within a second, the timeout
  result, `--after`, `--settle`, `DAEMON_NOT_RUNNING`, and `watch` printing NDJSON and exiting 0
  on SIGTERM
- `unread.e2e.test.ts` — `tg chats list --unread`, `tg messages unread` and `tg messages read`
  with the fake Telegram client, which prints each read call so the test checks the method and
  `max_id` for every peer type
- `access.e2e.test.ts` — read-only mode and `allowedChats`: every write command of the command
  tree refused with `READ_ONLY`, every chat-scoped one with `CHAT_NOT_ALLOWED` for an outside
  chat, cross-chat lists and `wait` without `--chat` limited to the allowed chats, `tg sql`
  off with a list, `tg api` limited to requests for allowed chats, and the env vars replacing `config.json`
- `chats-sync.e2e.test.ts` — `tg chats sync` against a seeded cache, without credentials
- `media.e2e.test.ts` — `tg media download` cache hits without credentials (`--out` to a
  directory, a file and stdout, `FILE_EXISTS` and `--overwrite`, `--thumb`), a file the cache
  lacks needing credentials, `NO_MEDIA`, `CONTENT_PROTECTED` from a cached message or a stored
  check, and `tg media clean` (bare, `--older-than`, `--all`, `--chat`, invalid flags) on
  made-up files
- `send-file.e2e.test.ts` — `tg send --file` argument errors (`INVALID_ARGS`, exit 3) before
  any connection
- `api.e2e.test.ts` — `tg api` with a fake Telegram client (`src/test/fake-client-cli.test-utils.ts`, run
  as runCli's `entry`), which keeps the process alive even after it is closed, as a connected
  mtcute client might: with and without `--raw` and on a failed call, the command prints its
  output, closes the client and exits the process itself
- `skill.e2e.test.ts` — `tg skill install --dir` writes the repo's `SKILL.md`, replaces a file
  with other contents, follows a skills directory that is a link, refuses a link for the skill
  directory or the file and rejects an empty `--dir`; `tg skill validate` reports the account
  the next command uses (right after `tg config set activeAccount`, agreeing with
  `tg accounts info`), an invalid `config.json` as an issue, the accounts and the daemon of a
  read-only data directory, an unreadable `daemon.pid` as `unknown`, and a corrupt `data.db` as
  an issue while install still works
- `skill-examples.e2e.test.ts` — every command in the code blocks of
  `skills/telegram-sync-cli/SKILL.md` runs against a seeded cache with a deleted voice note, a
  deleted text and a gap of ten messages between two history ranges. The SQL examples must
  return the exact rows: the live voice notes, the live message IDs and the two ranges. The
  other cache examples must answer a non-empty list. Two examples reach Telegram in real use:
  `tg daemon start` runs only up to the credentials check (the test unsets them), and
  `tg api` runs with the fake client of `fake-client-cli.test-utils.ts`
- `status.e2e.test.ts` — `tg status` counts and lists running, pending, retrying and failed
  sync jobs from a seeded cache, in JSON and pretty output, without credentials; the retry
  commands it prints delete the failed jobs and keep each chat's mode; it shows the daemon's
  version, a restart hint for a running daemon of another or unrecorded version and a "use the
  newer tg" hint for a newer one; no hint for the same version, a stopped daemon or one still
  starting
- `multi-account.e2e.test.ts` — two accounts, each with its own cache and a message with the
  same ID: every cache command returns only the selected account's rows, `tg accounts switch`
  changes which and lasts across later commands with and without `activeAccount` in
  `config.json` (and under `-q`), `tg chats sync` writes only its account's file, the errors for
  zero, one or several accounts, `tg status` totals (calls by method summed, flood waits and the
  overall top 5 sample chats with their `account_id`), and no root `cache.db` is ever created
- `cache-layout.e2e.test.ts` — the first run after an upgrade from 0.3 or older: a shared cache
  adopted (a 0.2.0 one migrated too), set aside with one notice, `CACHE_UNAVAILABLE` while an
  older tg holds it (and no account added or removed), and the owner check
- `api-args.e2e.test.ts` — the request `tg api` builds: each test records a replay fixture
  for an exact request with a stub client, then `tg api` in replay mode finds it only if it
  sends that request with no extra keys; `--username myuser`, `--username=myuser` and `--json`
  build the same call, as do flags with no value, dotted names and negative numbers (`-10` in
  either form, `-1.5`), with `--account`/`-a` before or after the method; tg's own options
  (`-v`, `--verbose`, `-f json`, `--format json`, `-q`, `--quiet`) stay out of the request;
  `--peer me` and a cached `--peer @username` resolve, the offsets get 0 and `hash` a Long, and
  a group where the method takes a user is `INVALID_ARGS`

### E2E Helpers

**CLI execution** (`src/test/cli.test-utils.ts`):

```typescript
// Run CLI and capture output
const result = await runCli(["accounts", "list"]);
// result.stdout, result.stderr, result.exitCode, result.json
```

**Test environment** (`src/test/e2e-setup.test-utils.ts`):

```typescript
const env = createTestEnvironment("my-test");
env.initDatabase();
env.seedAccounts([{ phone: "+15550000000", is_active: true }]);
// accounts/1/cache.db with the current schema; open until cleanup()
const cacheDb = env.openCacheDb(1); // env.cachePath(1) is its path

await runCli(["chats", "list"], env.getCliOptions());

env.cleanup();
```

Seed an account before running a cache command: with no account it fails with
`AUTH_REQUIRED`.

## Integration Tests (Real API)

`src/test/telegram.integration.test.ts` is a live smoke suite: it runs the CLI the way a user would, against the
real Telegram API. It is skipped unless the variables below are set, and it never runs in CI.

| Test                     | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| auth status and me       | the session is valid; `me --fresh` writes the profile and `me` reads it back from the cache                                                                                                                                                                                                                                                                                                                                                                                   |
| chats and contacts       | dialogs and contacts come from the API, then `chats list` serves them from the cache                                                                                                                                                                                                                                                                                                                                                                                          |
| send to Saved Messages   | `send --to me` delivers a message; `tg api messages.getMessages` reads it back                                                                                                                                                                                                                                                                                                                                                                                                |
| send caches for search   | with no daemon running, `messages search` finds a message right after `send --to me`, under the own user ID                                                                                                                                                                                                                                                                                                                                                                   |
| messages list and get    | after two sends whose cache rows are dropped, `messages list --chat me --fresh` returns them newest first from the API under the own user ID; the next read comes from the cache with equal items, `messages search` finds them, `--after` pages forward, and `messages get --context 1` reads one in context from the API, then from the cache; a cache-first `get --context 2` returns it with the newer message and up to two older ones                                   |
| send and download a file | `send --to me --file` uploads 700,000 made-up bytes as a document with a caption; `media download --chat me --id <id>` saves them into `accounts/<id>/media/<uniqueFileId>/` byte for byte (`cached: false`), and a second run serves them from the cache (`cached: true`)                                                                                                                                                                                                    |
| daemon                   | the daemon connects, starts real-time updates, bootstraps dialogs (waiting out FLOOD_WAITs) into `accounts/<id>/cache.db` (no root `cache.db`), syncs messages into the cache, shows up in `tg status` with its own version and stops cleanly with `tg daemon stop` while sync jobs are queued: exit code 0, one "Received SIGTERM", no updates-loop error, closed-database error or failed close, no job left running and no `DaemonStopError` or `AbortError` in the output |

Each test copies the session into its own temp data dir. Messages go only to the account's
Saved Messages and are deleted after each test. A run takes about a minute.

### Environment Variables

- `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`
- `TELEGRAM_TEST_ACCOUNT`: the account's phone number in international format
- `TELEGRAM_TEST_SESSION_PATH` (or `TELEGRAM_TEST_SESSION`): path to a `session_<id>.db`

Log in once into a data dir used only for tests, so the suite never shares a session with
your own daemon:

```bash
TELEGRAM_SYNC_CLI_DATA_DIR=/path/to/tg-test-data tg auth login --phone=+15550000000
# then: TELEGRAM_TEST_SESSION_PATH=/path/to/tg-test-data/session_1.db
```

Bun loads `.env`, so the variables can live there (see `.env.example`).

### Run Integration Tests

```bash
bun run test:integration
```

### Record/Replay Fixtures (Offline Mode)

To run integration tests deterministically without network access, you can
record and replay API fixtures.

```bash
# Record fixtures
TELEGRAM_API_RECORD=1 bun run test:integration

# Replay fixtures (no network)
TELEGRAM_API_REPLAY=1 bun run test:integration
```

By default fixtures are stored under:
`$TELEGRAM_SYNC_CLI_DATA_DIR/fixtures/telegram`. Override with
`TELEGRAM_API_FIXTURES_DIR`.

## CI/CD

`.github/workflows/ci.yml` runs on every push to `main`, on pull requests and weekly:

- `build` calls devkit's `ci-bun.yml`. It runs `bun run check` (formatting, lint, types and
  Knip), builds tg, and runs the unit suite. The `pack` step installs the npm tarball in a
  clean project and runs the installed `tg --help` and `tg --version` without credentials.
- `e2e` runs the E2E suite in two shards on separate runners, beside `build`: the suite is limited
  by the CPU. `test-timings.json` balances the shards, so refresh it after big test changes.
- `hygiene` — devkit's `hygiene.yml`: actionlint, zizmor, gitleaks, a privacy scan of added
  lines and the toolchain check (only `bun fmt` and `bun lint`, Bun version pinned).
- `binary` compiles the standalone executable and runs `./dist/tg --help` and
  `./dist/tg --version` with an empty home directory and no Telegram credentials.
- `latest-deps` — weekly (Monday) and on manual runs: `bun update` within the declared ranges,
  then typecheck and the offline suites (no lint: linter rule updates come through Renovate).
  The weekly run also builds with Bun canary.
- `ci` — the gate job and the one required check.

CI has no Telegram secrets; integration tests never run there.

## Storage Benchmark

`bun run bench:storage` builds a made-up account cache through tg's own write paths and
measures its size, write rates, query times, `tg db vacuum` and a search index rebuild;
`--old-form` times `tg db migrate` on rows in the form 0.5.0 and older wrote. It is
not part of `test` or CI, needs no Telegram credentials and works in a temp folder under
`$TMPDIR` that it removes at the end. Options, method and the numbers:
[storage.md](storage.md#re-running-the-benchmark).

## Troubleshooting

### Tests Hanging

Ensure all Telegram clients are closed. mtcute closes a client with `destroy()`:

```typescript
// In tests, mock the destroy method
destroy: mock(() => Promise.resolve());
```

### Database Locked

Each test should create its own database:

```typescript
beforeEach(() => {
  const { accountsDb } = createTestDatabase();
});
```
