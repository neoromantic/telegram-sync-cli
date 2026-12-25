# SQL Command

The `tg sql` command provides direct SQL access to an account's local cache database for power users, debugging, and AI agent integration.

## Key Features

- **READ-ONLY**: Prevents accidental data corruption
- **Annotated schema**: Built-in documentation for all tables and columns
- **AI-friendly output**: JSON output for machine consumption, CSV for export

---

## Database Target

The command reads **one account's cache database**, `<dataDir>/accounts/<id>/cache.db`:

- the account `--account` selects (ID, `@username` or label);
- otherwise the active account, otherwise the only account.

`<dataDir>` is `~/.telegram-sync-cli`, or `TELEGRAM_SYNC_CLI_DATA_DIR` when set. With no
account the command fails with `AUTH_REQUIRED`; with several and none active, with
`NO_ACTIVE_ACCOUNT` (see [configuration.md](configuration.md#which-account-a-command-uses)).
`ATTACH` stays blocked, so a query never reads two accounts: query each with its own
`--account`. Message IDs, basic group IDs and job IDs are unique only within one account.

| Table                     | Description                                                                                                                          | TTL                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `users_cache`             | Cached Telegram user information                                                                                                     | 1 week                                                                           |
| `chats_cache`             | Cached chat/group/channel information                                                                                                | 1 week                                                                           |
| `messages_cache`          | Synced messages from enabled chats                                                                                                   | Eternal                                                                          |
| `message_attachments`     | The file of each cached message (kind, name, MIME type, size, `unique_file_id`), filled for older messages by a background migration | Eternal                                                                          |
| `chat_content_protection` | What `tg media download` last found about a chat's content protection                                                                | N/A                                                                              |
| `cache_migrations`        | Progress of each background migration (`tg status` shows the unfinished ones)                                                        | N/A                                                                              |
| `history_ranges`          | Message ID ranges cached without gaps                                                                                                | Eternal                                                                          |
| `sync_state`              | Global sync progress tracking                                                                                                        | N/A                                                                              |
| `chat_sync_state`         | Per-chat sync progress                                                                                                               | N/A                                                                              |
| `sync_jobs`               | Background sync job queue                                                                                                            | Completed and failed jobs: `cache.retention.completedJobs` / `failedJobs` (24 h) |
| `rate_limits`             | API rate limiting data                                                                                                               | `cache.retention.rateLimits` (1 h); running FLOOD_WAITs are kept                 |
| `api_activity`            | API call audit log                                                                                                                   | `cache.retention.apiActivity` (7 days)                                           |
| `daemon_status`           | Daemon runtime state for this account                                                                                                | N/A                                                                              |
| `cache_meta`              | Which account the file belongs to (`account_id`, `user_id`)                                                                          | N/A                                                                              |
| `message_search_text`     | View: full-text matches with the message, chat and sender columns                                                                    | N/A                                                                              |

**Note:** Account information is stored separately in `data.db`. Use `tg accounts list` for account queries.

`message_search` is the full-text index of `messages_cache`. On SQLite 3.43 and newer it keeps
no copy of the text, so its columns read as `NULL`. Query the view `message_search_text` instead:
it joins the index with `messages_cache`, the chat and the sender, and has the same columns as a
`tg messages search` row (`chat_id`, `message_id`, `text`, `date`, `chat_title`,
`sender_username`, …) plus `rank` and `rowid`. Filter with its column named like the view, which
SQLite hands to FTS5 ([search.md](search.md#sql-the-message_search_text-view)):

```bash
tg sql "SELECT chat_title, message_id, text FROM message_search_text WHERE message_search_text MATCH 'deploy OR release' AND date >= unixepoch('now', '-7 days') ORDER BY rank LIMIT 20"
```

`snippet()` and `highlight()` don't work on the contentless index;
`tg messages search --snippet` returns highlighted fragments instead.

---

## Usage

### Execute SQL Query

```bash
# JSON output (default)
tg sql --query="SELECT * FROM users_cache LIMIT 10"
tg sql "SELECT user_id, username FROM users_cache WHERE is_contact = 1"

# CSV output
tg sql --query="SELECT user_id, username FROM users_cache" --output=csv

# Custom row limit
tg sql --query="SELECT * FROM messages_cache" --limit=5000

# Unlimited rows
tg sql --query="SELECT * FROM messages_cache" --limit=0

# Another account's cache
tg sql "SELECT COUNT(*) AS messages FROM messages_cache" --account work
```

### View Database Schema

```bash
# Full schema (all tables, JSON)
tg sql print-schema

# Single table schema
tg sql print-schema --table=users_cache

# Text format (human readable)
tg sql print-schema --table=users_cache --output=text

# SQL format (annotated DDL with comments)
tg sql print-schema --table=users_cache --output=sql
```

---

## Options

### `tg sql`

| Flag        | Alias | Description                                                | Default                               |
| ----------- | ----- | ---------------------------------------------------------- | ------------------------------------- |
| `--query`   | `-q`  | SQL query to execute                                       | -                                     |
| `--output`  | `-o`  | Output format: `json`, `csv`                               | `json`                                |
| `--limit`   | `-l`  | Max rows to return (0 = unlimited)                         | `1000`                                |
| `--account` | -     | The account whose cache to query: ID, `@username` or label | The active account, else the only one |

### `tg sql print-schema`

| Flag       | Alias | Description                          | Default    |
| ---------- | ----- | ------------------------------------ | ---------- |
| `--table`  | `-t`  | Show schema for specific table       | All tables |
| `--output` | `-o`  | Output format: `json`, `text`, `sql` | `json`     |

Every account's cache has the same schema, so `print-schema` needs no account and creates no
file.

`--output` may come before the subcommand too (`tg sql -o sql print-schema`). A format the
command doesn't take, such as `csv` for `print-schema` or `sql` for a query, is `INVALID_ARGS`.

---

## Output Formats

### JSON (Default)

```bash
tg sql --query="SELECT user_id, username FROM users_cache LIMIT 2"
```

```json
{
  "success": true,
  "data": {
    "columns": ["user_id", "username"],
    "rows": [
      { "user_id": "123456", "username": "alice" },
      { "user_id": "789012", "username": "bob" }
    ],
    "rowCount": 2
  }
}
```

### CSV

```bash
tg sql --query="SELECT user_id, username FROM users_cache" --output=csv
```

```csv
user_id,username
123456,alice
789012,bob
```

CSV formatting follows RFC 4180:

- Fields with commas, quotes, or newlines are quoted
- Quotes are escaped by doubling (`"` → `""`)
- NULL values are empty fields
- Header row always included

---

## Schema Output

### JSON Format

```bash
tg sql print-schema --table=users_cache
```

Returns table metadata with column descriptions, types, and annotations.

### Text Format

```bash
tg sql print-schema --table=users_cache --output=text
```

```
Table: users_cache
Description: Cached Telegram user profiles...
TTL: 1 week
Primary Key: user_id

Columns:
  user_id  [PK, NN]
    Telegram user ID (unique identifier)
    Type: bigint_string
  username
    Telegram @username without the @ symbol
    Type: username
  ...

Indexes:
  idx_users_cache_username: Fast lookup by @username
```

### SQL Format

```bash
tg sql print-schema --table=users_cache --output=sql
```

Outputs annotated SQL DDL with inline comments explaining each column:

```sql
-- Cached Telegram user profiles. Includes contacts, chat participants, and any user encountered.
-- TTL: 1 week
CREATE TABLE users_cache (
  user_id              TEXT         PRIMARY KEY,                                -- Telegram user ID (unique identifier) [bigint_string]
  username             TEXT        ,                                            -- Telegram @username without the @ symbol [username]
  first_name           TEXT        ,                                            -- User's first name as set in their profile
  phone                TEXT        ,                                            -- Phone number (only visible for contacts) [phone]
  is_contact           INTEGER      DEFAULT 0,                                  -- Whether user is in your contacts list [boolean_int]
  fetched_at           INTEGER      NOT NULL,                                   -- Unix timestamp (ms) when data was fetched [timestamp]
  raw_json             TEXT         NOT NULL,                                   -- Complete Telegram User object as JSON [json]
  ...
);

-- Fast lookup by @username
CREATE INDEX idx_users_cache_username ON users_cache(username) WHERE username IS NOT NULL;
```

SQL comments include:

- **Table description** as header comment
- **TTL** if applicable (for cache tables)
- **Column descriptions** explaining purpose
- **Semantic type hints** in brackets: `[bigint_string]`, `[timestamp]`, `[json]`, `[boolean_int]`, `[enum]`
- **Enum values** for enum columns (e.g., `Values: text | photo | video | ...`)
- **Index descriptions** explaining each index's purpose

---

## Security

### Read-Only Enforcement

Write operations are blocked:

```bash
tg sql --query="DELETE FROM users_cache"
# Error: SQL_WRITE_NOT_ALLOWED
```

Two layers enforce it. A keyword check refuses statements that don't start with `SELECT`,
`WITH` or `PRAGMA`, those with a write keyword, and pragmas that set a value, in either form
(`PRAGMA user_version = 0`, `PRAGMA writable_schema(1)`), with a clear message. A pragma with an
argument is allowed only when the argument names what to read: `table_info`, `table_xinfo`,
`table_list`, `index_list`, `index_info`, `index_xinfo`, `foreign_key_list`,
`foreign_key_check`, `integrity_check`, `quick_check`. A query holds one statement: with more
(`SELECT 1; PRAGMA user_version = 0`) it returns `SQL_OPERATION_BLOCKED`, since only the first
would run; a `;` at the end is fine. Then tg opens and migrates the cache as usual and runs the query on a
second connection opened read-only, with `PRAGMA query_only = ON`, so nothing that passes the
check can change the file either: a write such as `PRAGMA optimize` or
`PRAGMA incremental_vacuum` also returns `SQL_WRITE_NOT_ALLOWED`. Reading pragmas works:
`PRAGMA user_version`, `PRAGMA table_info(messages_cache)`. A pragma gets no `LIMIT`.

### Blocked Operations

- `INSERT`, `UPDATE`, `DELETE`, `REPLACE`
- `DROP`, `ALTER`, `CREATE`, `TRUNCATE`
- `ATTACH`, `DETACH`
- `VACUUM`, `REINDEX`
- Setting a pragma: `PRAGMA <name> = <value>` or `PRAGMA <name>(<value>)`
- More than one statement per query (`SQL_OPERATION_BLOCKED`)

---

## Example Queries

### Count messages per chat

```bash
tg sql --query="SELECT chat_id, COUNT(*) as count FROM messages_cache GROUP BY chat_id ORDER BY count DESC LIMIT 10"
```

### Messages per chat, with titles

```bash
tg sql --query="SELECT m.chat_id, c.title, c.type, COUNT(*) AS messages FROM messages_cache m LEFT JOIN chats_cache c ON c.chat_id = CAST(m.chat_id AS TEXT) GROUP BY m.chat_id ORDER BY messages DESC, m.chat_id LIMIT 10"
```

Every table stores a chat under the same marked peer ID (`-100…` for supergroups and channels,
`-N` for basic groups, the user ID for a private chat; see
[database-schema.md](database-schema.md#peer-ids)). `chats_cache.chat_id` is TEXT and
`messages_cache.chat_id` is INTEGER, so the join casts the message side, which lets SQLite use
the `chats_cache` primary key.

### Full-text search with the message text

```bash
tg sql --query="SELECT chat_title, sender_username, datetime(date, 'unixepoch') AS sent, text FROM message_search_text WHERE message_search_text MATCH 'квартир*' AND is_deleted = 0 ORDER BY date DESC LIMIT 20"
```

`messages_cache.date` is in Unix seconds, so it takes `datetime(date, 'unixepoch')` without the
`/1000` that the `*_at` columns in milliseconds need.

### Largest cached files

```bash
tg sql --query="SELECT m.chat_id, m.message_id, a.kind, a.file_name, a.file_size FROM message_attachments a JOIN messages_cache m USING (chat_id, message_id) ORDER BY a.file_size DESC LIMIT 10"
```

`message_attachments` has a row for every message written by 0.7.0 and later; messages cached
by 0.6.0 and older get theirs from a
[background migration](database-schema.md#background-migrations) (`tg status` shows its
progress, `tg db migrate` finishes it). Until then their file is only in `raw_json`, which
`tg messages list`/`get`/`search` read for every message (`attachment`). `tg media download --chat <chat_id> --id <message_id>` saves a file the query
finds.

### Find users by username pattern

```bash
tg sql --query="SELECT user_id, username, first_name FROM users_cache WHERE username LIKE '%john%'"
```

### Check cache freshness

```bash
tg sql --query="SELECT entity_type, datetime(last_sync_at/1000, 'unixepoch') as last_sync FROM sync_state"
```

### View rate limit status

```bash
tg sql --query="SELECT method, datetime(flood_wait_until/1000, 'unixepoch') as wait_until FROM rate_limits WHERE flood_wait_until IS NOT NULL"
```

### Export contacts to CSV

```bash
tg sql --query="SELECT first_name, last_name, username, phone FROM users_cache WHERE is_contact = 1" --output=csv > contacts.csv
```

---

## Error Codes

| Code                    | Description                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SQL_SYNTAX_ERROR`      | Invalid SQL: a syntax error, an incomplete query or an unknown function                                                                              |
| `SQL_TABLE_NOT_FOUND`   | Table doesn't exist                                                                                                                                  |
| `SQL_COLUMN_NOT_FOUND`  | Column doesn't exist; `suggestion` names the `tg sql print-schema` call that lists a table's columns                                                 |
| `SQL_WRITE_NOT_ALLOWED` | Write operation attempted                                                                                                                            |
| `SQL_OPERATION_BLOCKED` | More than one statement in a query                                                                                                                   |
| `AUTH_REQUIRED`         | No account: log in with `tg auth login` (exit 2)                                                                                                     |
| `NO_ACTIVE_ACCOUNT`     | Several accounts and none active: pass `--account` (exit 1)                                                                                          |
| `ACCOUNT_NOT_FOUND`     | `--account` matches no account (exit 6)                                                                                                              |
| `CACHE_UNAVAILABLE`     | The account's cache can't be opened yet: an older tg still holds the shared cache, or the file belongs to another account (`details.reason`, exit 1) |
| `CHAT_NOT_ALLOWED`      | `allowedChats` is set, and SQL can't be limited to those chats ([allowed chats](configuration.md#read-only-mode-and-allowed-chats), exit 1)          |

---

## Implementation

Source files:

- `src/commands/sql/query.ts` - SQL query command
- `src/commands/sql/print-schema.ts` - Schema display command
- `src/commands/sql/schema-text.ts` - Text and SQL format output
- `src/db/schema-annotations.ts` - Schema metadata registry
- `src/utils/csv.ts` - CSV formatting utilities

---

_Last updated: 2026-12-25_
