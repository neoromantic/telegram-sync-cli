# Architecture Documentation

## Overview

telegram-sync-cli is a command-line utility for interacting with Telegram's full API. It's designed for:

- Agent-friendly automation
- Multi-account support
- Non-interactive command execution
- Responsive caching with stale-while-revalidate pattern

## Architecture Diagram (Current)

```
┌─────────────────────────────────────────────────────────┐
│                 Telegram Servers (MTProto)               │
└─────────────────────────────────────────────────────────┘
          ▲                                      │
          │ API calls (mutations, queries)       │ Updates
          │                                      ▼
┌────────────────────────────┐        ┌────────────────────────────┐
│        CLI Mode (tg)        │        │      Daemon Mode (tg)       │
│  - Citty command parser     │        │  - mtcute connections       │
│  - Cache read/write         │        │  - realtime handlers        │
│  - Mutations                │        │  - sync job scheduler        │
└──────────────┬─────────────┘        └──────────────┬─────────────┘
               │                                     │
               └──────────────┬──────────────────────┘
                              ▼
                      SQLite (WAL mode)
          data.db (accounts) + accounts/<id>/cache.db
```

## Data Layout (Current)

Default data directory: `~/.telegram-sync-cli` (override with `TELEGRAM_SYNC_CLI_DATA_DIR`).

```
~/.telegram-sync-cli/
├── data.db              # accounts
├── session_<id>.db      # mtcute session per account
├── accounts/<id>/
│   ├── cache.db         # the account's cache + sync tables
│   └── media/           # files tg media download saved
└── daemon.pid           # daemon PID when running
```

## Technology Stack

| Component    | Choice                            | Rationale                                     |
| ------------ | --------------------------------- | --------------------------------------------- |
| Runtime      | Bun                               | Native SQLite, fast startup, TypeScript-first |
| Language     | TypeScript                        | Type safety, better DX                        |
| Telegram     | mtcute (`@mtcute/bun`)            | Modern, Bun support, TypeScript-first         |
| CLI          | Citty                             | Lightweight, TypeScript-first                 |
| Storage      | bun:sqlite                        | Native, zero deps                             |
| Linting      | `bun lint` + landmines, `bun fmt` | devkit's shared lint and format standard      |
| Type Checker | TypeScript 7 (`tsc`)              | Native Go compiler, fast `--noEmit` checks    |
| Git Hooks    | lefthook                          | Simple, parallel hook execution               |

## Core Components

### 1. CLI Layer (`src/commands/`)

- Uses Citty for command parsing
- Each command is a separate module
- Commands delegate to services and cache layers
- The command tree is in `src/cli.ts`; `src/index.ts` wraps every command with the access
  guard (`src/commands/access.ts`: read-only mode and `allowedChats`, checked before the
  command connects) and usage stats
- Implemented: `auth`, `accounts`, `contacts`, `chats`, `messages`, `send`, `media`, `api`, `me`, `user`, `daemon`, `status`, `sql`

### 2. Service Layer (`src/services/`)

- Telegram client management
- Rate-limit coordination
- Shared utilities

### 3. Database Layer (`src/db/`)

- **Accounts DB** (`data.db`) — account records
- **Cache/Sync DB** (`accounts/<id>/cache.db`, one per account) — users/chats cache,
  messages, sync jobs/state, rate limits. Opened with `getAccountCacheDb(accountId)`; a command
  picks the account with `resolveAccount` (`src/utils/account-selector.ts`)
- **Sessions** (`session_<id>.db`) — mtcute session storage per account

> `TELEGRAM_SYNC_CLI_DATA_DIR` overrides the base data directory (defaults to `~/.telegram-sync-cli`).

### 4. Cache Services (`src/db/*-cache.ts`)

- `UsersCache` — user/contact caching with search
- `ChatsCache` — dialog/chat caching with filtering
- Prepared statements for performance
- Transaction support for bulk operations

### 5. Daemon & Sync (`src/daemon/`)

- Long-running daemon process for real-time updates and background message sync
- Per-account mtcute connections (max 5), each with its own cache, scheduler and sync worker
- Sync jobs for forward catchup and backfill
- Read-only to Telegram (no mutations). Besides new messages, it applies Telegram's read
  updates to the cached unread counts (`chats_cache.unread_count`, `read_inbox_max_id`)

## Data Flow

```
User Input → CLI Parser → Command → Cache Check → Service → Telegram API
                              ↓                       ↓
                        Cache Services ←──────────────┘
                              ↓
          SQLite (data.db, the account's accounts/<id>/cache.db)
```

### Caching Flow

```
Command Request
      │
      ▼
┌─────────────────┐
│ --fresh flag?   │
└────────┬────────┘
         │
    ┌────┴────┐
   Yes        No
    │          │
    │          ▼
    │    ┌──────────────┐
    │    │ Check Cache  │
    │    └──────┬───────┘
    │           │
    │      ┌────┴────┐
    │     Hit       Miss
    │      │          │
    │      ▼          │
    │  ┌───────────┐  │
    │  │ Return    │  │
    │  │ cached +  │  │
    │  │ stale flag│  │
    │  └───────────┘  │
    │                 │
    ▼                 ▼
┌─────────────────────────┐
│ Fetch from Telegram API │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ Update Cache + Return   │
│ source: "api"           │
└─────────────────────────┘
```

## Database Schema

The project keeps SQLite databases under the data directory:

- `data.db` — account records (`accounts` table)
- `accounts/<id>/cache.db` — one per account: users/chats cache, messages, sync jobs/state,
  rate limits, daemon status

For full table definitions, see `docs/database-schema.md`.

## Command Structure

```
tg <command> [options]

Commands:
  auth login        Login to Telegram account
  auth login-qr     Login via QR code
  auth logout       Logout from account
  auth status       Check authentication status

  accounts list     List all accounts
  accounts switch   Switch active account
  accounts remove   Remove account
  accounts info     Show account details

  contacts list     List contacts (cached, --fresh for API)
  contacts search   Search contacts
  contacts get      Get contact by ID or @username

  chats list        List dialogs (cached, --fresh for API, --unread)
  chats search      Search chats by title/username (cache-only)
  chats get         Get chat by @username
  chats sync        Turn background sync on or off for a chat (cache-only)

  messages list     Chat history, newest first (cache-first, --before/--after paging, --fresh)
  messages get      One message with --context messages on each side (cache-first, --fresh)
  messages search   Search cached messages (FTS5, --chat/--sender/--since/--until/--sort)
  messages wait     Wait for new messages the daemon stores (cache-only, needs the daemon)
  messages watch    Print each new message as NDJSON until stopped (needs the daemon)
  messages unread   Unread messages per chat (cache-first, --fresh)
  messages read     Mark a chat read on Telegram

  send              Send a message or one file (--file) to a user/chat

  media download    A message's file into the account's media cache (cache-first, resumes)
  media clean       Remove cached files and stale partial downloads

  api               Generic API call (chat arguments resolve like send --to)
  me                Show current user
  user              Lookup user
  status            Show system status
  daemon            Start/stop/status daemon
  sql               Query cache DB (read-only)
```

### Global Flags

| Flag        | Description                              |
| ----------- | ---------------------------------------- |
| `--format`  | Output format: `json`, `pretty`, `quiet` |
| `--verbose` | Detailed output                          |
| `--quiet`   | Minimal output                           |

> `--account` and `--fresh` are **per-command** options where supported. `--account` accepts an ID, `@username`, or label.

## Error Handling Strategy

1. Consistent JSON output with `success` wrapper
2. Structured error codes + details
3. Exit codes for scripting

## Security Considerations

- Sessions stored locally in SQLite (`session_<id>.db`)
- No cloud sync of credentials
- 2FA support
- Session revocation support
