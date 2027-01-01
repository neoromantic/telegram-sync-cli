# CLI Commands

> **Status: Implemented**
>
> This document summarizes current CLI behavior. For exact flags, use `tg <command> --help`.

## Command Index

| Command     | Notes                                                                                                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`      | login, login-qr, logout, status                                                                                                                                                                                                                     |
| `accounts`  | list, switch, remove, info                                                                                                                                                                                                                          |
| `contacts`  | list, search, get (cached; supports `--fresh`)                                                                                                                                                                                                      |
| `chats`     | list, search (cache-only), get (@username only), sync (cache-only)                                                                                                                                                                                  |
| `messages`  | list, get (cache-first, `--fresh`), search (FTS5, cache-only), wait and watch (new messages the daemon stores), unread (cache, `--fresh`), read (marks a chat read on Telegram), edit, delete, forward, pin and unpin (change messages on Telegram) |
| `send`      | send a message or one file (`--to`, `--message`, `--file`)                                                                                                                                                                                          |
| `media`     | download (cache-first), clean                                                                                                                                                                                                                       |
| `api`       | raw Telegram API calls                                                                                                                                                                                                                              |
| `me`        | current user                                                                                                                                                                                                                                        |
| `user`      | user lookup                                                                                                                                                                                                                                         |
| `status`    | system status                                                                                                                                                                                                                                       |
| `daemon`    | start/stop/status                                                                                                                                                                                                                                   |
| `db`        | vacuum: prune an account's cache and give its free space back to the disk; migrate: finish its background migrations                                                                                                                                |
| `sql`       | read-only cache queries                                                                                                                                                                                                                             |
| `telemetry` | status, on, off: [usage stats](configuration.md#usage-stats)                                                                                                                                                                                        |
| `skill`     | install (the agent skill into `--dir`), validate: [agent skill](api-design.md#agent-skill)                                                                                                                                                          |
| `feedback`  | send a report to the maintainer; agent status, on, off: [feedback](#feedback)                                                                                                                                                                       |

## Global Flags

Available on the root command:

| Flag        | Short | Description                              | Default |
| ----------- | ----- | ---------------------------------------- | ------- |
| `--format`  | `-f`  | Output format: `json`, `pretty`, `quiet` | `json`  |
| `--verbose` | `-v`  | Verbose logging                          | Off     |
| `--quiet`   | `-q`  | Minimal output                           | Off     |

> `--account` and `--fresh` are **per-command** options where supported. `--account` accepts an ID, `@username`, or label,
> and picks the account whose cache the command reads and writes: each account has its own,
> `accounts/<id>/cache.db`. Without it a command uses the active account, else the only one;
> see [configuration.md](configuration.md#which-account-a-command-uses) for the errors.

## Core Commands

### Authentication

```bash
tg auth login --phone +15551234567
tg auth login-qr          # QR code on stderr, JSON result on stdout
tg auth logout
tg auth status
```

### Accounts

```bash
tg accounts list
tg accounts switch --id 1
tg accounts remove --id 1
tg accounts info --id 1
```

### Contacts

```bash
tg contacts list --limit 50 --offset 0
tg contacts search --query "John"
tg contacts get --id @username
```

### Chats

```bash
tg chats list --type private --limit 50
tg chats list --unread            # only chats with unread messages
tg chats search --query "team"   # cache-only
tg chats get --id @username       # or the ID of a cached chat (cache-only, no credentials)
tg chats sync @examplenews        # sync this chat in the background
```

`--type` takes `private`, `group`, `supergroup`, `channel` or `community` (a Telegram
community, a collection of linked chats). `--type community` lists the communities the
account joined once a daemon start or `tg chats list --fresh` has cached them.

The `data` of `tg chats list`:

<!-- prettier-ignore-start -->
<!-- output: chats list -->
| Field | Type | Description |
|---|---|---|
| `items` | array | The page of chats, newest message first |
| `items[].id` | integer | Marked peer ID: the user ID, `-N` for a basic group, `-100…` for a supergroup, channel or community |
| `items[].type` | `private`, `group`, `supergroup`, `channel` or `community` | Chat type |
| `items[].title` | string | Chat title or the user's name; empty when Telegram gave none |
| `items[].username` | string or `null` | Public username, without `@` |
| `items[].memberCount` | integer or `null` | Members of a group or channel; `null` when unknown |
| `items[].lastMessageAt` | integer or `null` | Time of the newest message, Unix milliseconds |
| `items[].isCreator` | boolean | The account created the chat |
| `items[].isAdmin` | boolean | The account is an admin of the chat |
| `items[].unreadCount` | integer or `null` | Unread incoming messages as Telegram counts them; `null` before a dialog list has the chat (a daemon start or `--fresh`) |
| `items[].syncEnabled` | boolean | Whether the daemon syncs the chat's messages: its mode allows it and, in a group, the account takes part in it |
| `items[].syncReason` | `dm`, `bot`, `deleted_account`, `small_group`, `medium_group`, `large_group`, `unknown_size`, `channel`, `community`, `on_by_hand`, `off_by_hand`, `group_participation_required`, `group_participation_unknown` or `null` | Why: the policy's reason (`medium_group` is the default; `large_group`, `unknown_size`, `channel` and `community` are off), `on_by_hand` / `off_by_hand` from `tg chats sync`, or `group_participation_required` / `group_participation_unknown` for a group that takes no new messages because the account sent none there in the last 90 days, or isn't checked yet ([sync-strategy.md](sync-strategy.md#group-participation)); `null` for a chat without sync state that takes messages: an archived chat that hasn't synced yet, or one no daemon start has seen |
| `items[].lastOwnMessageAt` | integer or `null` | A group's newest own message known, Unix milliseconds; `null` in other chats or when none is known |
| `total` | integer | Chats that match the filters |
| `offset` | integer | `--offset` |
| `limit` | integer | `--limit` |
| `hasMore` | boolean | More chats follow this page |
| `source` | `cache` or `api` | `cache`, or `api` with `--fresh` or when the cache has no matching chat |
| `stale` | boolean | A matching cached chat is older than `cache.staleness.dialogs`; always `false` from the API |
<!-- /output -->
<!-- prettier-ignore-end -->

`--unread` lists only chats with unread messages, in the same order; it answers from the cache
once a dialog list has given the chats their counts, and otherwise reads the dialog list from
Telegram, as `--fresh` does. How fresh the count is: [real-time.md](real-time.md#unread-counts).

`tg chats list` and `tg contacts list` page with `--offset`; while `hasMore` is true, `next` has
the command for the following page ([Next commands](#next-commands)). `tg chats search` reads
only the cache: with no result it keeps its `message` and adds `next` with
`tg chats list --fresh` and then the same search.

`tg chats get --id` reads an ID like `tg chats sync` does. A bare 0.2.0 ID that names both a
cached basic group and a cached channel is `INVALID_ARGS` (exit 3) with
`details: { identifier, candidates }`.

### Chat sync

The daemon syncs DMs and groups of up to 100 members by default, a group only while you take
part in it ([group participation](sync-strategy.md#group-participation)). A bot or a deleted account
gets its newest 100 messages and new ones, but no older history unless you turn it on with
`tg chats sync`; messages already cached stay. Archived ones start when a
message arrives in them live, or with `tg chats sync`. A community has no messages of its own,
so `tg chats sync <community>` refuses to turn it on (see the errors below); the chats linked to
it are ordinary supergroups and channels and sync as such. Groups of unknown size or over 100
members and channels get catch-up and history only on request:

```bash
tg chats sync @examplenews        # turn sync on
tg chats sync -1001234567890      # the ID tg chats list shows (-100… for channels, -N for basic groups)
tg chats sync 1234567890          # the bare ID 0.2.0 showed works too
tg chats sync @examplenews --off  # stop catch-up and history for it
tg chats sync @examplenews --auto # follow the default policy again
```

- The choice is stored in `chat_sync_state.sync_mode` and kept across daemon restarts and
  dialog passes.
- `--off` and the default policy control catch-up, first pages and history. While the daemon
  runs, it caches every message that arrives live, in any chat (a group only while you take
  part in it), and each dialog pass caches the newest message of a chat that is off; Telegram
  may push few posts of a channel that is off (see [real-time.md](real-time.md#channels)).
- `syncEnabled` is whether the daemon syncs the chat now: the mode allows it and, in a group,
  you take part in it. `mode` stays the choice you made.
- `id` and `peerId` are the same marked ID; `peerId` stays for scripts written against 0.2.0,
  where `id` was the bare one. A positive ID is a user's DM first, as in `tg send --to`: the
  bare group or channel ID counts only when the cache doesn't know user N. A bare ID that names
  both a cached basic group and a cached channel is `INVALID_ARGS` (exit 3) with
  `details: { chat, candidates }`, `candidates` being both marked IDs.
- Cache-only: the chat must be in `chats_cache` or have sync state from the daemon. No Telegram
  credentials needed. A daemon start caches every chat, archived ones and joined communities
  too; `tg chats get --id @username` caches one chat; `tg chats list --fresh` caches the 200
  newest dialogs that aren't archived and every joined community.
- A chat that isn't found fails with `INVALID_ARGS` (exit 3) and the suggestion to start the
  daemon or run `tg chats get --id @username`. `--off` with `--auto` is `INVALID_ARGS` too.
- Turning on a community (no flag) is `INVALID_ARGS` (exit 3) with
  `details: { chat, id, type: 'community', account_id }` and a suggestion that points at its
  linked supergroups and channels. The command writes nothing and queues no jobs. `--off` and
  `--auto` still work: they match the default policy, which leaves a community off. If an
  earlier version turned the community on, the suggestion also says that `--auto` turns it off
  and clears its failed jobs.
- A running daemon applies the change at its next refresh (30 seconds or less). A chat turned
  on gets its first page ahead of other first pages. A changed mode cancels the chat's pending
  jobs; a job that is running finishes.
- In any mode, and even when the mode didn't change, the command deletes the chat's failed
  sync jobs (`clearedFailedJobs` counts them). A failed job keeps the daemon from queueing its
  chat again until it is cleaned up a day later, so running the command again with the chat's
  current mode retries it at the next refresh: `--auto` for a chat that follows the policy (the
  default), no flag for one turned on. Without a flag the command turns the chat on.
- `syncReason` says why the chat syncs or not, as in `tg chats list`. A bot turned on gets
  its full history; `--auto` gives it the newest page only again.
  `tg status` prints the command for each failed job.
- `--account` picks the account whose sync state changes; another account's chats aren't in
  its cache, so the command reports them as not found (`details.account_id` names the account).
- A chat you haven't joined, such as a public channel cached by `tg chats get --id @username`,
  gets its first page and history, but new messages only on daemon start and after reconnects:
  Telegram sends no live updates for it.

```json
{
  "success": true,
  "data": {
    "id": -1001234567890,
    "peerId": -1001234567890,
    "type": "channel",
    "title": "Example News",
    "username": "examplenews",
    "mode": "on",
    "syncEnabled": true,
    "syncReason": "on_by_hand",
    "lastOwnMessageAt": null,
    "historyComplete": false,
    "syncedMessages": 0,
    "changed": true,
    "clearedFailedJobs": 0
  }
}
```

### Messages

```bash
tg messages list --chat @username                  # the newest 20, newest first
tg messages list --chat @username --before 1200    # the page older than message 1200
tg messages list --chat -1001234567890 --after 0   # from the first message on
tg messages list --chat me --limit 5 --fresh       # from Telegram, then cached
tg messages list --chat @username --type voice,round   # every voice note and round video
tg messages list --chat @username --since 2026-11-16   # since Monday, local midnight
tg messages list --chat @username --type photo --since 7d --until 1d
tg messages get --chat @username --id 1200 --context 3   # 3 newer and 3 older around it
tg messages search --query "hello world"           # both words, any order
tg messages search --query '"hello world"'         # the exact phrase (or --phrase)
tg messages search --query "error OR timeout" --chat @teamchat --sender @alice
tg messages search --query "todo" --chat me        # Saved Messages; --sender me: your own
tg messages search --query "квартир*" --includeDeleted   # every word that starts so
tg messages search --query "квартира" --forms      # its other forms: квартиру, квартирой…
tg messages search --query "deploy" --since 7d --sort relevance --count --snippet
tg messages wait --chat @username --after 1200     # the next reply after message 1200
tg messages wait --timeout 300 --settle 3          # any chat; then 3 quiet seconds
tg messages watch --chat @teamchat                 # one JSON line per new message
tg messages unread                                 # unread messages of every chat
tg messages unread --chat @username --limit 50     # of one chat
tg messages unread --fresh                         # counts and missing messages from Telegram
tg messages read --chat @username                  # mark the whole chat read
tg messages read --chat @username --max-id 1200    # only up to message 1200
tg messages edit --chat @username --id 1200 --message "New text"   # replace a sent message's text
tg messages edit --chat me --id 1200 --markdown -m "$(cat report.md)"   # make it a rich message
tg messages delete --chat @username --id 1200 --id 1201 --revoke   # delete for everyone
tg messages forward --from @alice --to me --id 1200 --id 1201   # copy two messages into Saved Messages
tg messages pin --chat @teamchat --id 1200 --silent   # pin without notifying the members
tg messages unpin --chat @teamchat --id 1200       # unpin it
```

`tg messages list` reads one chat, newest first. `--chat` takes the same forms as `tg send --to`:
`@username`, a user or chat ID as `tg chats list` or `tg messages search` prints it, a phone
number with `+`, or `me`. A bare 0.2.0 ID that names both a cached basic group and a cached
channel is `INVALID_ARGS` (exit 3) with `details: { chat, candidates }` in `list` and `get`.
To page back, pass `nextBefore` as `--before`; to page forward, pass `nextAfter` as `--after`;
stop when `items` is empty. Both bounds are exclusive message IDs, `--after 0` starts at the
first message, and with both set the page is the one right after `--after`. `--limit` is 1-100
(default 20). After a full page the answer's `next` has the command for the following page in
the same direction, with the chat, account and flags kept ([Next commands](#next-commands)).

```json
{ "chatId": -1001234567890, "items": [ … ], "limit": 20, "before": null, "after": null,
  "nextBefore": 1181, "nextAfter": 1200, "source": "cache", "stale": false }
```

The cache answers when it holds the whole window without a gap: every page the daemon or `tg`
caches records the message IDs it covers, and the cache serves a window only inside one such
range, when that range holds `--limit` messages of it or reaches the chat's first message
(paging back) or `--before` (paging forward). Otherwise `tg` fetches that window from Telegram,
caches it and returns `source: "api"`, which needs credentials and a connection. So a page
never skips messages the cache lacks, and a short page past the newest cached message, such as
the last one when paging forward, asks Telegram. Messages that live updates or `tg send` cached
are read from Telegram until a page covers them, so while the daemon runs, the newest page of an
active chat asks Telegram. The newest page comes from the cache when a range holds it, so
without a running daemon it can miss recent messages. See
[caching.md](caching.md#chat-history). `--fresh` always reads the window from Telegram. In a
group you don't take part in, the page comes from Telegram
as usual but its new messages aren't cached.

#### Filtering a chat

`--type`, `--since` and `--until` narrow `tg messages list` to some messages of the chat:

- `--type` takes one or more of `text`, `photo`, `video`, `round`, `animation`, `document`,
  `sticker`, `voice`, `audio`, `poll`, `contact`, `location`, `venue`, `game`, `invoice`,
  `webpage`, `dice`, `service` and `unknown`, comma-separated (`--type voice,round`) or repeated.
  Each is an item's `messageType`, except `round` and `animation`: round video messages and GIFs
  have `messageType: "video"` and are matched by their `attachment.kind`, so `video` covers them
  too. Any other value is `INVALID_ARGS` (exit 3).
- `--since` (sent at or after) and `--until` (sent before) take the forms of
  `tg messages search`: a date, a date and time, or a duration back from now (`24h`, `7d`).
- Paging works as without filters: `nextBefore` and `nextAfter` page through the filtered list,
  and a filter that matches nothing is an empty page.

A filtered page reads only the cache and never asks Telegram for messages: Telegram's history
has no such filters, so `--fresh` with a filter is `INVALID_ARGS`. Resolving `--chat` and the
[`allowedChats`](configuration.md#read-only-mode-and-allowed-chats) check read only the cache
too, so a chat the cache knows, by ID or by a cached `@username`, needs no credentials and no
connection. A name the cache can't resolve is `INVALID_ARGS` that says so: pass the chat's ID
as `tg chats list` prints it. The page lists every cached match and adds four keys:

```json
{ "chatId": -1001234567890, "items": [ … ], "limit": 20, "before": null, "after": null,
  "nextBefore": 45, "nextAfter": 60, "source": "cache", "stale": false,
  "complete": false, "missing": ["history"], "missingBefore": null,
  "suggestion": "This page may lack matches: the cache lacks messages 61-62: next fetches them, then reads this page again (tg chats sync turns on history sync for a long gap)." }
```

What a filtered page promises:

1. **The span.** The page vouches for a span of message IDs: from the chat's newest known
   message (the newest cached one, or the newest one the dialog list or the daemon's sync state
   reported, whichever is higher), or the one below `--before`, down to message 1 or the one
   above `--after`; a full page vouches only down to its last item (up to it, paging forward).
   A cached message sent at or after `--until` (before `--since`) ends the span there only when
   the cache knows every message ID beyond it (each is cached or inside a recorded range): the
   date of a missing message is never guessed, since dates can fall out of ID order. With
   `--since`, the first page can already show all matches while `complete` stays false.
   Confirming a short page can require fetching older history back to the start of the chat.
2. **`complete: true`** means one recorded history range covers the whole span and, with
   `--type`, every cached message in it has its type: no message of the chat that matches is
   missing from the page, as of the chat's newest known message. An empty complete page is a
   real zero. The rows, the ranges, the newest known message and the type state are read in one
   SQLite read transaction, so a sync writing meanwhile can't make the page look complete.
3. **`missing`** says why a page is incomplete, empty when it is complete: `history` when the
   cache lacks messages of the span (a gap, or messages that arrived live since the last
   catch-up), `types` with `--type` while some cached messages have no type to filter on yet
   (the background migration that types messages of older versions is unfinished, or a media
   message is waiting for a refetch of its raw message).
4. **`missingBefore`** is where the newest gap ends: the `--before` of the unfiltered page that
   fills it. It is `null` when the gap reaches the chat's newest message (the newest page fills
   it) or when only `types` is missing.
5. **`next` of an incomplete page fills first, then reads the same page again**, since filling
   can add matches to it: `tg messages list --chat=… --limit=100 [--before=<missingBefore>]
--fresh` caches that page from Telegram (it needs credentials and a connection), `tg db
migrate` finishes the type migration, and the last command is this page again. Repeat until
   the page is complete; each round fills up to 100 more messages. When only a media message’s
   type is missing, the list omits `next` even if it returned `--limit` known matches. The
   `suggestion` gives a `tg messages list --fresh` command to try once. Repeat the original
   query after fetching. If Telegram no longer returns the message, the page stays incomplete.
   Every command keeps `--account`. `next` of a complete page is the next page, as without filters, so `next` never
   steps over a gap. `nextBefore` and `nextAfter` still page through the cached matches when you
   choose to read past a gap. A group keeps its messages from a time you didn't take part in it
   out of the cache ([group participation](sync-strategy.md#group-participation)), so a gap of
   that time, or any gap while you don't take part, can't be filled: `next` is then the next page
   and `suggestion` says to read the chat unfiltered.
6. **Time bounds are pinned.** `next` carries `--since` and `--until` resolved to UTC seconds
   (`--since=2026-11-11T14:59:53Z`), so a relative bound such as `60s` keeps the window of the
   first page. Bounds with milliseconds round up to the next second, as message dates are whole
   seconds: `--until 00:01:40.500Z` keeps a message sent at `00:01:40`.

`suggestion` is one sentence on what the page lacks, `null` when it is complete; the commands
are in `next`. A deleted newest message that the daemon hasn't settled yet
([sync strategy](sync-strategy.md#when-catch-up-runs)) can keep the newest page incomplete
until its next catch-up.

`tg messages search --type` keeps the same types among the search hits; `filters.type` echoes
it (`null` without the flag). Search vouches for nothing about history: it finds what the cache
holds. `typesPending` is `true` when `--type` may miss cached matches that have no type yet (the
migration is unfinished, or a matching media message waits for its raw message). `next` then
starts with `tg db migrate` while the migration is pending. Otherwise `suggestion` names the `tg
messages list --fresh` that fetches the newest such message, and the messages below it, again
from Telegram, as the migration can't type a message whose raw message the cache lacks; run it
once, since a message Telegram no longer returns keeps its type unknown. `suggestion` is `null`
otherwise. Without `--type` `typesPending` is `false`.

`tg messages get` returns one message with up to `--context` messages (0-49, default 0) on each
side: `{ chatId, message, newer, older, source, stale }`. `newer` and `older` are newest first,
so `[...newer, message, ...older]` reads like a `list` page. The cache answers when it holds the
message and, with `--context`, each side whole, as `list` would serve that side next to the
message. Otherwise one call fetches the message with both sides, caches them and returns
`source: "api"`. So the context of a chat's newest message always asks Telegram. The context of
a cached deleted message comes from the cache as its ranges hold it. If the message is cached
and that call fails (no credentials or connection, a flood wait, a chat Telegram refuses) or
Telegram no longer returns the message, the cached message comes back with the context the
cache holds and `source: "cache"`, so a cached search hit always opens (`--verbose` logs the
error). `--fresh` fetches all of it from Telegram and reports a failed call. A missing message
is a `TELEGRAM_ERROR` with `details: { chatId, messageId }`. A deleted message that is cached is
returned with `isDeleted: true`.

Items are exactly the objects `tg messages search` prints. Deleted messages are left out unless
`--includeDeleted` is set.

Every item has `attachment`, the message's file (`kind`, `source`, `fileName`, `mimeType`,
`size`, `duration`, `width`, `height`, `uniqueFileId`, `groupedId`), or `null` when it has
none. It is read from the message's `raw_json`, so messages cached by older versions have it
too ([media.md](media.md#attachments)).

Every item also has `action`: what a service message did, or `null` for any other message.
Service messages (`messageType: "service"`) have no text, so `action` is the only thing that
says what happened. It is read from `raw_json` too, and `type` is always set:

```json
{ "type": "phone_call", "video": false, "duration": 1834, "reason": "hangup" }
```

| `type`                                              | Other fields                                                                                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phone_call`                                        | `video`; `duration` in seconds, `null` for a call nobody answered; `reason` it ended: `missed`, `busy` (declined), `hangup`, `disconnect`, or `null` |
| `group_call`                                        | `duration`: `null` when the video chat started, seconds when it ended                                                                                |
| `pin_message`                                       | `messageId`, the pinned message (`null` if Telegram didn't say)                                                                                      |
| `chat_create`                                       | `title`, `userIds`                                                                                                                                   |
| `channel_create`, `chat_edit_title`, `topic_create` | `title`, the new title                                                                                                                               |
| `chat_add_user`                                     | `userIds` added (a user who joined adds themself)                                                                                                    |
| `chat_delete_user`                                  | `userId` removed (the sender, when they left)                                                                                                        |
| `chat_joined_by_link`                               | `inviterId`, who made the link                                                                                                                       |

Any other action has only `type`, its Telegram name in snake case without `messageAction`
(`chat_edit_photo`, `screenshot_taken`, `history_clear`…), so nothing is dropped. Search doesn't
index actions: `tg messages search` finds a service message only by its text, which is empty.

A rich message (a heading, a table, lists, a report: page blocks instead of a text) has
`messageType: "text"` like any other text message, and its `text` is the blocks written in
Telegram's rich Markdown, the syntax a rich message is sent with
([Bot API](https://core.telegram.org/bots/api#rich-messages)):

```markdown
# Garden report

Harvest is **on track**

| Crop     |  Kg |
| -------- | --: |
| Zucchini |  12 |
```

Headings are `#`, styles `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==marked==`,
`||spoiler||` and `[links](https://example.com)`; code blocks are fenced with their language;
lists are `-`, `1.`, `- [ ]` and `- [x]`; quotations `>`; dividers `---`; tables are pipe
tables with an alignment row; formulas `$…$` and `$$…$$`; footnotes `[^id]` and `[^id]: text`.
Where Markdown has no syntax it uses Telegram's HTML tags: `<u>`, `<sub>`, `<sup>`,
`<details><summary>…</summary>…</details>`, `<aside>` for a pull quote, `<cite>` for a
quotation's author, `<tg-collage>` and `<tg-slideshow>` around their media. Media, maps, embeds
and buttons can't be text, so each is a placeholder with its caption or label: `[photo: The
lake]`, `[video]`, `[document plan.pdf: The plan]`, `[map 41.9, 12.5: Meeting point]`,
`[embed https://example.com/widget]`, `[button: Open (https://example.com)]`. A block Telegram
adds later shows its text, or `[pageBlockName]` when it has none. Search matches every word of
the rendered text, a table cell's too. Messages cached by 0.13.1 and older have it as well:
list, get, search, unread, wait and watch render it from `raw_json`, and the background
migration `messages_rich_text` stores it so search finds them
([tg db migrate](#tg-db-migrate)).

`tg messages search` reads only the cache. A plain query matches messages that contain every
word, in any order; a query with FTS5 syntax (`"phrase"`, `OR`, `NOT`, `sender:alice`,
`chat:team`, `word*`) goes to FTS5 as written, and `--phrase` matches the whole query as one
phrase. A query FTS5 can't parse is `INVALID_ARGS` (exit 3) with a suggestion. `--chat` and
`--sender` take an ID, an `@username` or `me` (the account's own user ID, read without a
Telegram call: Saved Messages as a chat, your own messages as a sender); any other value is
`INVALID_ARGS`, and so is `me` when the account doesn't know its ID yet (run `tg me`). `--since` and
`--until` take a date, a date and time or a duration back from now (`24h`, `7d`); `--sort
relevance` puts the best matches first (bm25); `--count` adds `count`, every match over all
pages, while `total` stays the size of the page; `--snippet` adds `snippet` to each item, the
text around the first match with matched words in `**`. When another page has matches, `next`
has the same search with the following `--offset` and `--since`/`--until` resolved to UTC
seconds, so a relative bound keeps its window ([Next commands](#next-commands)). Search reads
only the cache, so `--fresh` is `INVALID_ARGS` (exit 3), not a cached answer that looks fresh:
fetch the chat with `tg messages list --chat <chat> --fresh` first. The rules and examples are in
[search.md](search.md#query-rules).

Without flags each word matches only as typed. `--forms` makes each plain word also match its
other forms in the cache: Russian case forms (`квартира`, `квартиру`, `квартирой`), English
plurals (`meeting`, `meetings`), with `ё` read as `е`. A query with FTS5 syntax or `--phrase`
with `--forms` is `INVALID_ARGS` (exit 3). While `allowedChats` is set, `--forms` matches words
only as typed (`forms` is `null`): the forms come from the whole cache and could show words of
other chats. The answer's `forms` lists, for each query word as typed, the index words searched
for (`words`) and whether more were left out (`cut`, past 30); it is `null` without `--forms`,
and `filters.forms` says whether `--forms` was given. `next` keeps `--forms`. How it works, its
limits and its measured quality: [search.md](search.md#word-forms). From a made-up cache, with
each result trimmed to its ID and text:

```bash
tg messages search --query квартира --forms --limit 3 --snippet
```

```json
{
  "success": true,
  "data": {
    "query": "квартира",
    "filters": {
      "chat": null,
      "sender": null,
      "includeDeleted": false,
      "phrase": false,
      "forms": true,
      "since": null,
      "until": null
    },
    "sort": "date",
    "forms": {
      "квартира": {
        "words": ["квартира", "квартирах", "квартирой", "квартиру", "квартиры"],
        "cut": false
      }
    },
    "results": [
      { "messageId": 1, "text": "Сдаю квартиру у парка", "snippet": "Сдаю **квартиру** у парка", … },
      { "messageId": 2, "text": "Квартира ещё свободна?", "snippet": "**Квартира** ещё свободна?", … },
      { "messageId": 3, "text": "Поговорим о квартирах и ценах", "snippet": "Поговорим о **квартирах** и ценах", … }
    ],
    "total": 3,
    "count": null,
    "limit": 3,
    "offset": 0,
    "source": "cache",
    "stale": false
  },
  "next": [
    {
      "command": "tg messages search --query='квартира' --forms --limit=3 --offset=3 --snippet",
      "why": "The next page of results."
    }
  ]
}
```

Without `--forms` the same query finds only message 2, the one with `квартира` itself, and
there is no next page:

```bash
tg messages search --query квартира --limit 3 --snippet
```

```json
{
  "success": true,
  "data": {
    "query": "квартира",
    "filters": {
      "chat": null,
      "sender": null,
      "includeDeleted": false,
      "phrase": false,
      "forms": false,
      "since": null,
      "until": null
    },
    "sort": "date",
    "forms": null,
    "results": [
      { "messageId": 2, "text": "Квартира ещё свободна?", "snippet": "**Квартира** ещё свободна?", … }
    ],
    "total": 1,
    "count": null,
    "limit": 3,
    "offset": 0,
    "source": "cache",
    "stale": false
  }
}
```

#### Waiting for new messages

`tg messages wait [--chat <peer>] [--after <id>] [--timeout 60] [--settle 0]` blocks until the
daemon stores a new message, then prints the new messages oldest first, as items of the same
shape as `tg messages list`; deleted ones are left out. `tg messages watch [--chat <peer>]`
prints each new message as one JSON line (NDJSON) as it is stored, until SIGINT or SIGTERM, and
then exits 0. Both read only the account's cache, which they check every 200 ms, so a message
comes back within about a second of the daemon storing it. They open no Telegram connection
(only resolving a `--chat` the cache doesn't know asks Telegram, as in `tg messages list`), and
the daemon stays read-only. What the daemon stores live: [real-time.md](real-time.md#how-fresh-wait-and-watch-are).

- New means stored after the command started and newer than every message of its chat already
  in the cache, so history the daemon backfills meanwhile doesn't count. Messages you send, from
  `tg send` or another device, count too: `isOutgoing` tells them apart.
- `--chat` takes the same forms as in `tg messages list` and keeps only that chat.
- `--after <id>` needs `--chat` (message IDs are per chat; `INVALID_ARGS`, exit 3, otherwise).
  The chat's cached messages newer than it come back at once; with none, `wait` waits for one.
  To never miss a reply, pass the ID of the last message you have read or sent: a reply stored
  before `wait` started is still returned. With `--chat`, an answer with messages has `next`:
  the same wait with `--after` the newest of them ([Next commands](#next-commands)).
- `--timeout` is in seconds (default 60, `0` checks once).
- `--settle N`: after the first new message, keep collecting until N seconds pass without
  another (default 0: return at once), never past `--timeout`.

```json
{ "success": true, "data": { "messages": [ … ], "timedOut": false } }
```

When `--timeout` passes with no new message, the result is still a success (exit 0):

```json
{ "success": true, "data": { "messages": [], "timedOut": true } }
```

Both need the daemon running for the account (`tg daemon start`), since nothing else stores new
messages. Without it they fail at once with `DAEMON_NOT_RUNNING` (exit 1),
`details: { account_id }` and a suggestion to start it.

#### Unread messages

`tg messages unread` prints the unread messages of every chat with unread messages, in
`tg chats list --unread` order, or of one chat with `--chat`. A chat's unread messages are the
incoming ones above its read boundary (`readInboxMaxId`); outgoing and deleted messages are
left out. For each chat it returns its oldest unread messages the cache holds, at most
`--limit` (1-100, default 20) and newest first like a `list` page, so they read on from where
the chat was last read:

```json
{ "chats": [
    { "chat": { "id": -1001234567890, "title": "Team Chat", "username": "teamchat",
                "type": "supergroup" },
      "unreadCount": 5, "readInboxMaxId": 1180, "missing": 3, "returned": 2,
      "nextAfter": 1185, "items": [ … ], "source": "cache" } ],
  "unreadCount": 5, "missing": 3, "returned": 2, "limit": 20, "source": "cache", "stale": false }
```

- `unreadCount` is Telegram's count, from the cache ([real-time.md](real-time.md#unread-counts)
  says how fresh it is); `returned` is the number of `items`; `missing` is how many unread
  messages the cache doesn't hold. The top level sums them over the chats.
- `missing > 0` is usual for chats whose history the daemon doesn't sync (large groups and
  channels; see [sync-strategy.md](sync-strategy.md)): only the messages that came live are
  cached. `--fresh` reads the unread counts from Telegram (the chat's dialog with `--chat`,
  else the 200 newest dialogs, as `tg chats list --fresh` does) and, for each chat that lacks
  some of its unread messages, fetches the first `--limit` messages above its read boundary and
  caches them (`source: "api"`). Without `--fresh` the command reads only the cache, except
  that it reads the counts from Telegram when the cache has none yet: a `--chat` that no dialog
  list has given a count, or a cache no dialog list has filled.
- Items are exactly the objects `tg messages list` prints. To read on past `--limit`, pass
  `nextAfter` to `tg messages list --after`; to mark what you read, pass it to
  `tg messages read --max-id`.

`tg messages read --chat <peer>` marks the chat's incoming messages read on Telegram, all of them
or, with `--max-id`, those up to that ID. It calls `messages.readHistory` for a private chat, a
basic group or Saved Messages and `channels.readHistory` for a supergroup or channel, then reads
the chat's dialog (`messages.getPeerDialogs`) and writes its new unread state to the cache:

```json
{
  "chatId": -1001234567890,
  "maxId": null,
  "method": "channels.readHistory",
  "unreadCount": 0,
  "readInboxMaxId": 1185
}
```

`maxId` is the `--max-id` passed, `null` for everything. Like `tg send`, it is a Telegram
mutation, so it needs credentials and a connection; the daemon never marks anything read.

`tg messages edit --chat <peer> --id <id> --message <text>` (`-m`) replaces the text of a message
you sent, or the caption of a message with a file, through `messages.editMessage`. The new text
is plain: formatting the message had is dropped, and its file stays. With `--markdown` or
`--html` the new text becomes a rich message (headings, tables, lists), parsed by Telegram as
`tg send` describes; both flags together give `INVALID_ARGS` (exit 3). So does a rich edit of a
message with a file or another attachment, checked with one more request before the edit: its
caption can only be plain text, and Telegram would drop the caption it has. A text message with
a link preview can become rich. `format` in the result is `markdown`, `html`, or `null` for
plain text. The command prints the
edited message as `tg messages get` prints it and writes it to the cache at once, as `tg send`
does for a sent message. So `tg messages search` finds the new text, and no longer the old,
without a daemon:

```json
{ "chatId": 10, "messageId": 12, "edited": true, "format": null,
  "message": { "chatId": 10, "messageId": 12, "text": "See you at ten.", "isOutgoing": true,
               "isEdited": true, "editDate": 1760003600, "date": 1760000000, … } }
```

`message` is `null` when the edited message could not be stored in the cache, as in a group
the account hasn't written in for 90 days
([sync-strategy.md](sync-strategy.md#group-participation)); the edit is done either way. An empty `--message` is `INVALID_ARGS`. When Telegram refuses the edit, the error is
`TELEGRAM_ERROR` (exit 5) with Telegram's error name in `details.telegramError`, beside `chatId`
and `messageId`, and the cached message stays as it was:

| `details.telegramError`                       | Meaning                                                 |
| --------------------------------------------- | ------------------------------------------------------- |
| `MESSAGE_NOT_MODIFIED`                        | the message already has this text                       |
| `MESSAGE_ID_INVALID`                          | the chat has no message with this ID that can be edited |
| `MESSAGE_AUTHOR_REQUIRED`                     | someone else sent the message                           |
| `MESSAGE_EDIT_TIME_EXPIRED`                   | the message is too old to edit                          |
| `MESSAGE_TOO_LONG`, `MEDIA_CAPTION_TOO_LONG`  | the text is too long for a message, or for a caption    |
| `CHAT_WRITE_FORBIDDEN`, `CHAT_ADMIN_REQUIRED` | no permission to edit messages in this chat             |
| `RICH_MESSAGE_…`                              | Telegram refused the rich message, as for `tg send`     |

Any other refusal by Telegram is `Failed to edit the message: <Telegram's error>`.

`tg messages delete --chat <peer> --id <id>` deletes messages of a chat. A delete cannot be
undone. Repeat `--id` for several messages, up to 100 per call (more, or an empty list such as
`--no-id`, is `INVALID_ARGS`; a repeated ID counts once). `--revoke` takes no value:
`--revoke false` or `--revoke=no` is `INVALID_ARGS` (exit 3) before anything is sent;
`--revoke=false` and `--no-revoke` leave it off. In a private chat, a basic group or Saved Messages it calls
`messages.deleteMessages`, which deletes only for this account unless `--revoke` deletes for
everyone. In a supergroup or channel it calls `channels.deleteMessages`, which always deletes for
everyone. So there `--revoke` is required: without it the command deletes nothing and returns
`INVALID_ARGS` (exit 3) with the `suggestion` to add it.

The command first fetches the IDs (`messages.getMessages`, or `channels.getMessages` in a
supergroup or channel) and deletes only if every one is a message of `--chat`.
`messages.deleteMessages` names no chat: message IDs of private chats and basic groups are
shared across the account, so an ID would delete whatever message has it. In a supergroup or
channel the check keeps an ID the chat never had from being reported as deleted. Otherwise
nothing is deleted, and the error lists the IDs in `details.missingIds` without saying which
chat holds them:

```json
{
  "success": false,
  "error": {
    "code": "TELEGRAM_ERROR",
    "message": "Chat 10 has no message 40: nothing was deleted",
    "details": { "chatId": 10, "missingIds": [40] },
    "retryable": false
  }
}
```

After Telegram confirms, the command asks Telegram which of the messages are gone and marks
those deleted in the cache, so `tg messages list` and `tg messages search` leave them out unless
`--includeDeleted`:

```json
{
  "chatId": 10,
  "messageIds": [12, 13],
  "deletedCount": 2,
  "deletedIds": [12, 13],
  "unverifiedIds": [],
  "forEveryone": true
}
```

`messageIds` are the IDs asked for. `deletedCount` is the number Telegram reports deleted
(`ptsCount`), which can be lower when Telegram leaves a message in place without an error; the
command still succeeds. `deletedIds` are the IDs Telegram no longer has. If that check fails, for example
on a flood wait, the delete has still happened and the command succeeds with `deletedIds: []`
and every ID in `unverifiedIds`, and the cache stays as it was. `forEveryone` is `true` with
`--revoke`, `false` without it.
When Telegram refuses, the error is `TELEGRAM_ERROR` (exit 5) with Telegram's error name in
`details.telegramError`, beside `chatId` and `messageIds`, and the cache stays as it was:

| `details.telegramError`                | Meaning                                                             |
| -------------------------------------- | ------------------------------------------------------------------- |
| `MESSAGE_DELETE_FORBIDDEN`             | one of the messages can't be deleted, most likely a service message |
| `MESSAGE_ID_INVALID`, `MSG_ID_INVALID` | one of the IDs is invalid in this chat                              |
| `CHAT_ADMIN_REQUIRED`                  | no permission to delete these messages                              |
| `CHANNEL_PRIVATE`                      | you are not a member of the chat                                    |

Any other failure is `Failed to delete the messages: <Telegram's error>`.

`tg messages forward --from <peer> --to <peer> --id <id> [--id <id> ...]` forwards messages of
one chat into another as you, in one `messages.forwardMessages` call. Both chats take the forms
of `--chat`, and `me` is Saved Messages. The copies are new messages, sent as you: this
command can't take them back. Repeat `--id` for up to 100 messages; a repeated ID is forwarded
once, and more than 100, or an ID that isn't a positive integer, is `INVALID_ARGS` (exit 3)
before tg connects. Telegram posts the copies in ascending order of their source IDs, whatever
order the IDs are given in.

The command prints each source ID with the ID of its copy in the target chat and the copy as
`tg messages get` prints it, in the order the IDs were given, and writes the copies to the
cache at once, as `tg send` does for a sent message. So `tg messages get --chat <to>` and
`tg messages search` show them without a daemon. Two messages of `@alice` forwarded to `@bob`
(`--id 13 --id 12`; message items shortened):

```json
{ "fromChatId": 10, "toChatId": 20,
  "forwarded": [
    { "messageId": 13, "newMessageId": 32,
      "message": { "chatId": 20, "messageId": 32, "text": "Forwarded message 13",
                   "isOutgoing": true, "forwardFromId": 10, … } },
    { "messageId": 12, "newMessageId": 31,
      "message": { "chatId": 20, "messageId": 31, "text": "Forwarded message 12",
                   "isOutgoing": true, "forwardFromId": 10, … } } ] }
```

`newMessageId` is `null` when Telegram's response doesn't confirm a copy of that message: it may
have been skipped, so check the target chat before forwarding it again. `message` is `null` when
the copy could not be stored in the cache. When Telegram refuses the forward, the error is `TELEGRAM_ERROR` (exit 5) with Telegram's
error name in `details.telegramError`, beside `fromChatId`, `toChatId` and `messageIds`, and
nothing is cached:

| `details.telegramError`                                                                                                 | Meaning                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `CHAT_FORWARDS_RESTRICTED`                                                                                              | the source chat protects its content                                                      |
| `MESSAGE_ID_INVALID`, `MSG_ID_INVALID`, `MESSAGE_IDS_EMPTY`                                                             | the source chat has no message with one or all of these IDs                               |
| `CHAT_WRITE_FORBIDDEN`, `CHAT_ADMIN_REQUIRED`, `CHAT_RESTRICTED`, `CHAT_GUEST_SEND_FORBIDDEN`, `USER_BANNED_IN_CHANNEL` | no permission to post in the target chat                                                  |
| `CHAT_SEND_<KIND>_FORBIDDEN`                                                                                            | the target chat doesn't allow this kind of message (photos, polls, …)                     |
| `CHANNEL_PRIVATE`                                                                                                       | you aren't a member of one of the chats                                                   |
| `USER_IS_BLOCKED`, `YOU_BLOCKED_USER`                                                                                   | the recipient blocked you, or you blocked them                                            |
| `PEER_ID_INVALID`                                                                                                       | Telegram doesn't know one of the chats: run `tg chats list --fresh` or pass the @username |
| `SLOWMODE_MULTI_MSGS_DISABLED`                                                                                          | slow mode in the target chat allows one message at a time                                 |

Any other failure is `Failed to forward the messages: <Telegram's error>`. Forwarding without
the author or captions, silently, on a schedule or into a forum topic isn't supported yet.

`tg messages pin --chat <peer> --id <id> [--silent]` pins a message and
`tg messages unpin --chat <peer> --id <id>` unpins it, through `messages.updatePinnedMessage`.
A pin is visible to everyone in the chat. In a group, Telegram notifies the members of a pin
unless you pass `--silent`, as its apps do by default; an unpin never notifies, so `unpin` has
no `--silent`. Once Telegram confirms, the command sets the cached message's pinned flag and
stores the service message ("pinned a message") Telegram returns, as `tg send` stores a sent
message. It prints the message as `tg messages get` prints it, read back from the cache:

```json
{ "chatId": -1001234567890, "messageId": 25, "pinned": true,
  "message": { "chatId": -1001234567890, "messageId": 25, "text": "Release notes are in the wiki.",
               "isPinned": true, "date": 1760000000, … } }
```

`pinned` is the message's state after the command. Pinning a message that is already pinned, or
unpinning one that isn't, succeeds and changes nothing. `message` is `null` when the cache does not
hold the message: it is not fetched, and the pin is done either way. When Telegram refuses, the
error is `TELEGRAM_ERROR` (exit 5) with Telegram's error name in `details.telegramError`, beside
`chatId` and `messageId`, and the cache stays as it was:

| `details.telegramError`                                                                   | Meaning                                                             |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `MESSAGE_ID_INVALID`                                                                      | the chat has no message with this ID that can be pinned or unpinned |
| `PIN_RESTRICTED`, `CHAT_ADMIN_REQUIRED`, `CHAT_WRITE_FORBIDDEN`, `USER_BANNED_IN_CHANNEL` | no permission to pin messages in this chat                          |

Any other failure is `Failed to pin the message: <Telegram's error>` (or `unpin`). Pinning a
message only for yourself in a private chat, unpinning every message of a chat and forum topics
still go through `tg api`.

### Media

```bash
tg media download --chat me --id 42                   # into the media cache, prints the path
tg media download --chat @username --id 42 --out ./   # also copy it into this directory
tg media download --chat me --id 42 --out - > report.pdf
tg media download --chat me --id 42 --thumb           # the file's small preview
tg media download --chat me --id 42 --id 43 --out ./media/   # several: one JSON line per file
tg media download --chat me --id 42 --out './media/{chat}/{date}_{id}_{name}'
tg media clean --older-than 30d                       # files not used for 30 days
```

`tg media download` saves a message's file into the account's media cache,
`accounts/<id>/media/<uniqueFileId>/<name>`, and prints `{ path, cachePath, fileName,
mimeType, size, kind, chatId, messageId, uniqueFileId, groupedId, cached, resumedFrom, thumb }`.

- A cached message whose file is in the media cache needs no network and no credentials
  (`cached: true`). Otherwise, or with `--fresh`, the command fetches the message again for a
  fresh file reference, checks its content protection and downloads the file. A partial
  download is kept and the next run resumes it (`resumedFrom`).
- `--out` copies the file into a directory or to a file path; `--out -` writes the bytes to
  stdout with no JSON. An existing target is `FILE_EXISTS` unless `--overwrite` is set.
  A batch also accepts identical bytes. Two different files mapped to the same path within
  one batch conflict even with `--overwrite`.
- `--out` can be a name template with `{chat}`, `{id}`, `{date}` (the message's UTC day),
  `{name}` and `{kind}`; each filled part is made a safe file name, and one that exists as a
  symlink fails that file with `GENERAL_ERROR` instead of being followed.
- Repeat `--id` for several messages of the chat. One run fetches the messages together,
  downloads up to 5 files at a time (2 of 20 MiB or more) and pauses the whole batch for a flood
  wait of up to 5 minutes. It prints one JSON line per file as each finishes, success or error,
  in the shapes above, then `Downloaded N of M files` on stderr. A failed file doesn't stop the
  others; the exit code is 1 when any failed. A directory `--out` names each file
  `{id}_{name}`. `--out -` takes one `--id`.
- Errors, all exit 1: `NO_MEDIA` (no file, or no preview with `--thumb`), `MESSAGE_NOT_FOUND`
  (Telegram has no such message in the chat), `CONTENT_PROTECTED` (`details.reason`:
  `message`, `chat`, `private_chat` or `self_destructing`), `MEDIA_UNSUPPORTED` (a file served
  from Telegram's CDN), `FILE_EXISTS`. A stalled download is `NETWORK_ERROR` (exit 4) and a
  long flood wait `RATE_LIMITED` (exit 5); both keep the partial download. Ctrl-C keeps it too
  and exits 130.

```bash
tg media transcribe --chat me --id 42                 # a voice note or video note to text
tg media transcribe --chat me --id 42 --id 43 --language ru
```

`tg media transcribe` gets each file the way `tg media download` does, converts it with
ffmpeg and runs a speech-to-text program on this machine (whisper.cpp or an
openai-whisper-compatible CLI) once for all of them. It prints `{ chatId, messageId, text,
language, source, runner, model, cached }`; with several `--id`, one JSON line per message in `--id`
order, and exit 1 when any failed. A stored transcript is printed again without running the
program (`cached: true`) unless `--force`. `tg messages` items show it as `transcript`. No
program or ffmpeg found is `TRANSCRIBER_NOT_FOUND` (exit 1); this and every other setup error
carries the commands to fix it in `suggestion`; in a batch it fails only the messages that need
the program. Ctrl-C, SIGTERM or SIGHUP removes the converted audio and exits 130. Setup, providers and
where the audio goes: [media.md](media.md#transcribe).

`tg media clean` removes partial downloads untouched for a day; `--older-than <30d|date>`,
`--chat <peer>` (a file another chat also holds stays, as far as `message_attachments` knows)
and `--all` remove complete files too.
It prints `{ accountId, removedFiles, removedPartialFiles, freedBytes, keptFiles, sharedFiles,
filters }`. The cache layout, protection rules and limits are in [media.md](media.md).

### Send

```bash
tg send --to @username --message "Hello"
tg send --to @username -m "Reply" --reply-to 123
tg send --to me -m "Note to self"   # Saved Messages
tg send --to -1001234567890 -m "Hi" # a chat ID as tg messages search prints it
tg send --to me --file ./report.pdf --caption "Q3"
tg send --to @username --file ./photo.jpg --force-document
tg send --to me --file ./report.pdf --html --caption 'Launch: <a href="https://example.com/post">the post</a>'
tg send --to me --markdown -m "$(cat report.md)"   # a rich message: headings, tables, lists
tg send --to me --html -m "<h1>Report</h1><p>Sales doubled.</p>"
```

`--to` takes an `@username`, a user or chat ID as any `tg` command prints it (`tg chats list`,
`tg messages search` and `tg sql` print the same marked IDs: `-100…` for channels and
supergroups, `-N` for basic groups, the user ID for a private chat), a phone number with `+`
(spaces, dashes and brackets are fine), or `me`. The bare group or channel ID that 0.2.0
printed still works when the cache knows the chat; if it names both a cached basic group and a
cached channel, the command fails with `INVALID_ARGS` (exit 3) and
`details: { to, candidates }`, `candidates` being both marked IDs.

A positive number the cache doesn't know is a user ID, never a basic group (basic group N is
`-N`). `tg` has no access hash for that user, so Telegram may refuse it. An uncached number with
10 or more digits is read only as a phone number, and the command fails if no account has it.
Send to the user's `@username` or `+phone` once: `tg` caches the user, and its ID works after
that, whatever its length.

A sent message goes into the message cache right away, so `tg messages search`
finds it without the daemon.

Choose `--markdown` or `--html` for headings, tables and other rich blocks. Telegram parses
the [Rich Markdown](https://core.telegram.org/bots/api#rich-markdown-style) or
[Rich HTML](https://core.telegram.org/bots/api#rich-html-style) and enforces its
[limits](https://core.telegram.org/bots/api#rich-message-limits). Both flags together,
`--markdown` with a file, or blank message text give `INVALID_ARGS` (exit 3). With a file,
`--html` formats the caption instead ([media.md](media.md#send-a-file)).

Rich sending depends on the account and chat and may require Premium. A rich-message RPC refusal
gives `TELEGRAM_ERROR` (exit 5) with its reason in `details.telegramError`, e.g.
`RICH_MESSAGE_EMPTY` when the parsed markup has no content. The result of a successful send has
`format` set to `markdown`, `html`, or `null` for plain text and plain captions.

Cached reads and search use the returned blocks rendered as Markdown. If Telegram returns a short
acknowledgement, they use the submitted source. If it returns only some blocks, they include
only those blocks until a full message reaches the cache.

`--file` sends one file: JPEG, PNG and WebP images up to 10 MB as a photo, an MP4 or MOV
file as a video that plays in the chat, anything else as a document under its file name
(`--force-document` sends an image or a video as a document too). `--caption` is its text,
plain or, with `--html`, formatted (bold, italic, links, code). `--message` with `--file`,
`--caption` or `--force-document` without it, a second `--file` (albums aren't supported yet),
and a path that isn't a readable, non-empty file are `INVALID_ARGS` (exit 3), checked before
any connection. The result adds
`file: { name, mimeType, size, sentAs }` and `attachment`, whose `uniqueFileId` is the media
cache folder `tg media download` saves the file in ([media.md](media.md#send-a-file)).

### API

```bash
tg api account.checkUsername --username myuser
tg api messages.getHistory --peer @username --limit 10
tg api messages.sendMessage --json '{"peer":"@user","message":"Hi"}'
tg api users.getFullUser --id me
```

Where the method takes a chat (InputPeer, InputUser or InputChannel), pass it as `tg send --to`
takes it: `me`, `@username`, `+phone` or a marked ID. Required numbers you leave out are 0
(`offsetId`, `maxId`, `hash`…), and a required `randomId` is random. Write `bytes` as base64 and
integers above 2^53 as strings. A value of the wrong type is `INVALID_ARGS` with its path, such as
`location.fileReference`. Details: [API design](api-design.md#argument-types).

Read-only mode lets only `get…`, `search…`, `resolve…` and `check…` methods through. With an
allowlist a request runs only when it names at least one chat and all it names are in the list
([allowed chats](configuration.md#read-only-mode-and-allowed-chats)).

### Daemon / Status / SQL

```bash
tg daemon start
tg daemon stop --timeout 10
tg daemon status

tg status
tg status --account work        # only this account's figures
tg status --sizes               # add each table's size and the media cache's (reads the whole cache)

tg sql --query "SELECT * FROM users_cache LIMIT 10"
tg sql --query "SELECT COUNT(*) AS n FROM messages_cache" --account 2
tg sql print-schema --table=users_cache
tg sql print-schema --table=users_cache --output=sql  # Annotated DDL
```

`tg status` reads every account's cache, so it works without Telegram credentials and needs no
active account; it never creates a cache. Its totals are sums over the accounts. Its `sync`
part counts the daemon's sync jobs and lists some of them:

- `pending_jobs` includes the jobs waiting for a retry, `running_jobs`, `failed_jobs` (jobs that
  failed for good) and `retrying_jobs` (pending jobs that failed at least once).
- `jobs` lists, for each account in ID order, the running jobs, the next 5 pending ones and the
  5 newest failed ones, each with `account_id` (whose cache holds it), `attempts`, `error` (the last error, or `null`), `next_run_at` (when a waiting job runs
  again, or `null` if it is due) and `sync_mode` (the chat's mode, or `null` if the chat has no
  sync state).
- A failed job is retried after `cache.retention.failedJobs` (24 hours by default) or a daemon
  restart. `tg chats sync <chat_id>` with
  the flag of its `sync_mode` (`--auto` for `auto`, none for `on`) deletes the chat's failed
  jobs, so a running daemon retries them at its next refresh (30 seconds or less). Without a
  flag the command turns an `auto` chat on. `--format pretty` shows the same, with a Retrying
  and a Failed row and the command for each chat with a failed job. With several accounts each
  job line carries `acct:<id>` and the command adds `--account <id>`.
- `progress.sample_chats` (the overall top 5) and `rate_limits.active_flood_waits` items carry
  `account_id` too.
- `progress.history` is how far the history backfill is, over the chats with sync on.
  Telegram gives each chat's message count on the sync pages (`chat_sync_state.total_messages`):
  `messages_known` sums the counts, `messages_cached` the messages cached in those chats (at
  most the count each), and `messages_left` what pending chats still miss; a complete chat
  without a count (synced by an older version: catch-up pages give none) counts its cached
  messages as known. `chats_pending` is the chats whose history isn't complete,
  `chats_without_count` the pending ones with no count yet (no first or history page so far;
  their messages are in none of the sums). `messages_per_minute` is the pace
  of the daemon's history pages over the last 15 minutes and `eta_seconds` the time
  `messages_left` takes at it; both are `null` without two history pages in those 15 minutes,
  and `eta_seconds` also with nothing left. Over several accounts the pace is their sum and
  `eta_seconds` the longest account's, or `null` while an account with messages left has no
  pace. `largest_pending` lists the 5 pending chats with the most messages left, each with
  `account_id`, `chat_id`, `chat_type`, `messages_cached`, `messages_known` and
  `messages_left`. `calls_per_second` is the account's `messages.getHistory` calls per second
  over the last 5 minutes, from `api_activity` (the retry after a FLOOD_WAIT and CLI calls
  included), or `null` without two calls in that span. `pacing` is the live daemon's pace
  ([rate-limiting.md](rate-limiting.md#pacing)), or `null` without one: `mode` (`history`
  while first or history pages are due, else `calm`), `target_calls_per_second` and
  `flood_waits` (on `messages.getHistory`) since the daemon started. Over several accounts both rates and the FLOOD_WAITs
  are sums, and `mode` is `history` if any account's is. Pretty output shows History Cached,
  History Left with the time left, History Pace (measured, then the target, the mode and any
  FLOOD_WAITs), and the chats.
- `progress.senders` counts the users who sent cached messages but have no `users_cache` row
  (#143), leaving out those whose every cached message is deleted (nothing is left to ask for, and
  search doesn't show those messages by default): `missing`, and `not_found`, those of them Telegram was asked for and didn't return
  (asked again 30 days later). Their messages show the sender's ID only and `sender:name`
  misses them until the daemon fetches them ([daemon.md](daemon.md#missing-senders)).
  Channels that post as themselves aren't counted. Pretty output shows a Senders Missing row
  while any are missing.
- `rate_limits.api_calls_last_minute` and `calls_by_method` count the API calls of the last 60
  seconds, from the `api_activity` log: the CLI's calls and every request of the daemon (sync
  pages, contacts checks, dialog passes, `getMe` health checks, mtcute's update requests). A
  daemon older than this version logs none of its calls.
- `accounts.accounts[]` gives each account its own figures: `cache` (`status`: `ok`,
  `missing` for an account with no cache yet, which `tg status` never creates, or `error` with
  `error` for a cache that fails to open or to answer a query; its figures are then zero and
  the other accounts still report), `connection` (`{ status, last_error, last_catch_up }` from a live daemon, else `null`;
  `last_catch_up` is the daemon's last dialog pass after a reconnect or a wake, `{ at,
reason, offline_ms, chats }` with `reason` `reconnect`, `wake` or `new_client` and `chats`
  the chats it left to catch up, or `null` before the first), `sync`
  (`pending_jobs`, `running_jobs`, `failed_jobs`, `retrying_jobs`), `progress`
  (`chats_enabled`, `chats_history_complete`, `chats_history_pending`, `messages_cached`,
  `history`, the account's `progress.history` without `largest_pending`, and `senders`) and
  `rate_limits` (`api_calls_last_minute`, `active_flood_waits`, a count). With several
  accounts, pretty output prints a line with these under each account.
- `accounts.accounts[].cache.size` is the cache's size, or `null` for a missing cache or one
  that failed: `file_bytes` (the database file), `wal_bytes` (its `-wal` file, 0 when there is
  none), `page_size`, `page_count`, `free_pages` and `free_bytes` (pages inside the file that
  hold no data, which `tg db vacuum` gives back to the disk) and `auto_vacuum` (`none`, `full`
  or `incremental`). With `--sizes` it adds `tables`: bytes per table, its indexes and FTS5
  shadow tables counted with it (`message_search` holds the search index), or `null` when
  SQLite has no `dbstat`. `--sizes` reads every page of the cache, which on a large cache
  read cold from disk takes a while, so plain `tg status` leaves it out. Pretty output shows a
  Cache Size section with a line per account (the total, the WAL, the free space and, with
  `--sizes`, the three largest tables) and the `tg db vacuum --account <id>` command for each
  account whose free pages are over 10% of its file, or over 1% once a background migration
  has rewritten its rows. For a cache without auto_vacuum while the daemon runs, the command
  stops the daemon first: `tg daemon stop && tg db vacuum --account <id> && tg daemon start`.
  When that command would run a full vacuum and the disk is short of what it needs, the hint
  says so: `needs 3.5 GB of free disk, 1.2 GB free`.
- `migrations` lists the unfinished [background migrations](database-schema.md#background-migrations)
  of the accounts in scope, each with `account_id`, `name`, `description`, `state` (`pending`
  before it starts, `running` once it has), `done` and `total` rows (`total` is `null` until it
  starts), `started_at`, `updated_at`, `finished_at` and `last_error`, the error of its last
  failed batch. `accounts.accounts[].migrations` lists every migration of the account, finished
  ones (`done`) included. Pretty output shows a Migrations section while one is unfinished, with
  its progress, and `tg db migrate --account <id>` for each such account when the daemon isn't
  running.
- `--account <selector>` scopes the totals, the lists and `accounts.accounts` to one account;
  `account_id` says which (`null` without the flag). The `daemon` section always covers the
  whole daemon, and `accounts.total` and the `active_*` fields stay those of every account.
  Pretty output says which account the figures cover in a line under the title, and still
  prints that account's line.
- `storage.cache_bytes` is the sum of `file_bytes` and `wal_bytes` over the accounts in scope
  (only `--account`'s with the flag).
- With `--sizes`, `accounts.accounts[].media` is the account's media cache,
  `{ bytes, files, partial_bytes, partial_files }` (partial downloads counted apart), and
  `storage.media_bytes` the sum over the accounts in scope, partial downloads included. Both are
  `null` without `--sizes`: the media cache is counted apart from `cache_bytes`. Pretty output
  adds a Media Cache section with a line per account.
- `storage` also reports the shared cache of 0.3 and older: `legacy_caches` lists the files set
  aside as `shared-cache*.db` (`path`, `size_bytes`), and `migration` is `null` or
  `{ reason, path, suggestion }` while the move waits (see
  [configuration.md](configuration.md#upgrading-to-per-account-caches)). Pretty output shows a
  Storage section only when there is something in it. `tg daemon status` of a running daemon
  returns the same `storage`, without `cache_bytes` (see [daemon.md](daemon.md#status-output)).

```json
{
  "pending_jobs": 1,
  "running_jobs": 0,
  "failed_jobs": 1,
  "retrying_jobs": 1,
  "jobs": [
    {
      "account_id": 1,
      "id": 41,
      "chat_id": 1234567890,
      "type": "backward_history",
      "status": "pending",
      "messages_fetched": 0,
      "attempts": 2,
      "error": "connection reset",
      "next_run_at": "2026-01-01T00:04:00.000Z",
      "sync_mode": "auto"
    },
    {
      "account_id": 1,
      "id": 42,
      "chat_id": -1001234567890,
      "type": "initial_load",
      "status": "failed",
      "messages_fetched": 0,
      "attempts": 1,
      "error": "Telegram API error 400: CHANNEL_PRIVATE",
      "next_run_at": null,
      "sync_mode": "auto"
    }
  ]
}
```

The `daemon` part of `tg status` says which version the running daemon is, so you can tell
when it needs a restart after an upgrade:

- `daemon.version` is the version the running daemon recorded in the accounts' caches when it
  started. It is `null` when the daemon is stopped or still starting.
- `daemon.version_mismatch` is `true` when a running daemon's version differs from
  `cli_version`, or when its rows record none. It is `false` while the daemon is stopped or
  still starting.
- A daemon of tg 0.3 or older writes nothing to `accounts/<id>/cache.db`, so it reads as still
  starting (`version` `null`, `version_mismatch` `false`). While it holds the shared cache of
  that version, `storage.migration` says so (`shared_cache_in_use`) and to stop it.
- `cli_version` is this tg's version.
- A daemon keeps the code it started with, so after an upgrade restart it (`tg daemon stop`,
  then `tg daemon start`). If `version` is newer than `cli_version`, this tg is the older
  install: use the newer one rather than restarting the daemon with this one.
- `--format pretty` shows a Version row and the same advice.

```json
{
  "daemon": {
    "status": "running",
    "pid": 4242,
    "version": "0.3.1",
    "version_mismatch": true,
    "uptime_seconds": 86400,
    ...
  },
  ...
  "cli_version": "0.3.2"
}
```

### Cache maintenance

```bash
tg db vacuum                    # the active account's cache
tg db vacuum --account 2
```

`tg db vacuum` works on one account's cache (`--account`, else the active account, else the
only one) and needs no Telegram credentials. It first prunes the bookkeeping tables by
`cache.retention.*`, as the daemon does ([daemon.md](daemon.md#cache-pruning)), so it prunes
without a daemon too, then gives the cache's free pages back to the disk:

- **`full`**, while the daemon is stopped: a `VACUUM` rewrites the file without its free pages
  and switches it to incremental auto_vacuum. It waits up to a minute for another process's
  write lock. A VACUUM may renumber the rows of `messages_cache`; if it did, the search index is
  rebuilt. Don't start the daemon while it runs: the daemon would wait for the rewrite.
  First it checks the free disk of the file system that holds the cache: it needs 2.2 times the
  cache file plus 64 MB ([storage.md](storage.md#6-big-caches)). When the disk is short it
  fails at once and changes nothing (see Errors below).
- **`incremental`**, while the daemon runs, on a cache with incremental auto_vacuum (every cache
  this version creates, and every one that had a full vacuum): the free pages are released in
  steps of 1,024 pages, each a short write, so the daemon keeps writing in between.
- A cache of an older version, without auto_vacuum, needs one full vacuum: while the daemon
  runs the command fails with `DAEMON_ALREADY_RUNNING` (exit 1), `details`
  `{ account_id, auto_vacuum: "none" }` and the suggestion
  `tg daemon stop && tg db vacuum --account <id> && tg daemon start`, and changes nothing.
- **`skipped`**: the account has no cache file yet; none is created.

Both modes end with a checkpoint that empties the WAL (`checkpointed: false` when another
process was reading it; the next checkpoint empties it). While the daemon runs, the checkpoint
never waits for a reader, so it doesn't hold up the daemon's writes. A full vacuum needs free disk space of
about twice the cache: a copy of it in the temporary directory and a WAL as big as the cache.
Output:

```json
{
  "account_id": 1,
  "mode": "full",
  "bytes_before": 52428800,
  "bytes_after": 31457280,
  "freed_bytes": 20971520,
  "free_pages_after": 0,
  "auto_vacuum": "incremental",
  "pruned": { "api_activity": 1200, "rate_limits": 40, "completed_jobs": 12, "failed_jobs": 0 },
  "checkpointed": true
}
```

`bytes_before` and `bytes_after` count the file and its WAL. Errors: `GENERAL_ERROR` with
`details.reason` `cache_busy` when another process held the write lock past the wait (try again),
or `disk_full` when the disk filled up (free space first). The VACUUM is rolled back and the
messages are intact, but the prune commits as it goes, so rows past their retention may already
be gone; `details.pruned` has the counts, or `null` when the prune itself failed.

When the check before a full vacuum finds too little free disk, the command fails before it
prunes or writes anything: `GENERAL_ERROR` (exit 1) with `details`
`{ account_id, reason: "disk_full", needed_bytes, free_bytes }` (free disk, not the cache's free
pages). The suggestion is to free some space, or, for a cache with incremental auto_vacuum, to
start the daemon and run `tg db vacuum` again: the incremental mode releases the free pages in
place and needs no free disk.

### tg db migrate

```bash
tg db migrate                   # the active account's cache
tg db migrate --account 2
```

Some upgrades rewrite every row of a table: re-encoding `raw_json`, filling
`message_attachments`. Those run as [background migrations](database-schema.md#background-migrations):
in small batches, each a short write, resuming where the last one stopped. The daemon runs
them on its own, a little each second ([daemon.md](daemon.md#background-migrations)).
`tg db migrate` runs the pending ones of one account's cache (`--account`, else the active
account, else the only one) in the foreground until they are done, and needs no Telegram
credentials. `messages_refetch_empty_raw_json` only queues sync jobs for messages cached with
an empty `raw_json`; the daemon fetches them again (#130). `messages_rich_text` gives rich
messages cached by 0.13.1 and older their text, so search finds them. Then it re-indexes the messages of
senders and chats whose names changed ([search.md](search.md#names-after-a-rename)), so a
search by a new name finds older messages without the daemon; `rows` counts those messages
too. Last it merges the search index, which a cache written by 0.11.1 or older needs once
([search.md](search.md#keeping-the-index-merged)): 2.6 s on a 1M-message cache that 0.11.1 had
re-indexed; `rows` doesn't count it. With the daemon stopped it pauses 150 ms after each
second of work, so another `tg` command that writes the cache meanwhile (`tg messages list`
caching a page, `tg send` caching the sent message) gets in within about a second, well inside
its 5-second `busy_timeout`. The pauses make the run up to 15% longer: on a 1M-message cache
written by 0.5.0, 3,003,001 rows took 60 to 64 s without them and 69 to 70 s with them
([storage.md](storage.md#6-big-caches)). It works while the daemon runs too, and then gives
way to the daemon's writes: each batch is followed by a 150 ms pause, so a daemon write waits
for one batch at most. A migration batch takes at most 50 ms; one step of an index merge can't
be cut short and takes up to about 200 ms on a 1M-message cache (a common word). That makes
the run three to four times as long as with the daemon stopped: it works 50 ms of every 200
instead of a second of every 1.15. Stopping it
(Ctrl-C) loses nothing; the next run, or the daemon, goes on from there. Reads give the same
answers before, during and after.

On a terminal, stderr shows a line per batch, `messages_raw_json_v2 42% 12000 / 28571 rows`.
Output, after which `migrations` holds every migration of the cache:

```json
{
  "account_id": 1,
  "rows": 28576,
  "migrations": [
    {
      "name": "messages_raw_json_v2",
      "description": "Re-encode raw_json of cached messages, fill their attachments and message types",
      "state": "done",
      "done": 28571,
      "total": 28571,
      "started_at": "2026-10-29T10:00:00.000Z",
      "updated_at": "2026-10-29T10:00:02.000Z",
      "finished_at": "2026-10-29T10:00:02.000Z",
      "last_error": null
    }
  ]
}
```

`rows` counts the rows this run did, 0 when nothing was pending. An account with no cache file
yet returns `rows: 0` and no migrations; none is created. Errors: `GENERAL_ERROR` with
`details.reason` `cache_busy` when another process held the write lock for over 5 seconds, or
with `details.migrations` when a batch failed; the batch rolled back, and running the command
again resumes. A migration frees space inside the file; `tg db vacuum` gives it back to the disk.

### Usage stats

```bash
tg telemetry status [--json]   # on or off, the rule that decided, the install ID, the state file
tg telemetry off               # off, and the install ID is deleted
tg telemetry on                # on, and the notice counts as seen
```

`tg telemetry` needs no credentials, reads no config key and is not itself recorded. `status`
prints a summary with `--format pretty`, else JSON:

```json
{
  "enabled": false,
  "debug": false,
  "reason": "state",
  "id": null,
  "stateFile": "/home/user/.telegram-sync-cli/telemetry.json",
  "endpoint": "https://usage.sergeybaus.com/i/v0/e/",
  "channel": "homebrew"
}
```

`reason` is the rule that decided: `no-endpoint` (a source checkout), `do-not-track`, `env`
(`TELEGRAM_SYNC_CLI_TELEMETRY`), `ci`, `test`, `dev-version`, `state` (`tg telemetry on|off`)
or `default`. `on` and `off` print the same object after the change, and fail with
`GENERAL_ERROR` when the data directory can't be written. What is sent and when:
[configuration.md](configuration.md#usage-stats).

### Feedback

```bash
tg feedback send "<what happened>" [--category friction|bug|feature|thanks|frustration] [--contact <how to reach you>] [--agent] [--key <uuid>]
tg feedback agent status   # whether agents may send their own reports
tg feedback agent on       # the user confirms with a typed yes; refused without a terminal
tg feedback agent off      # take it back: agents get drafts again
```

`tg feedback` needs no credentials, no login and no daemon, and doesn't read `config.json`.
`send` posts JSON to the maintainer's receiver, `https://www.sergeybaus.com/api/feedback`, with an
`Idempotency-Key` header (a new UUID, or `--key`):

```json
{
  "product": "telegram-sync-cli",
  "message": "Couldn't find a date filter, so I exported the whole chat and filtered it myself",
  "source": "human",
  "category": "friction",
  "version": "0.19.0"
}
```

`source` is `human` for a report a person asked to send and `agent` with `--agent`. `category`
and `contact` are sent only when given. A message longer than 4000 characters or a contact longer
than 200 fails with `INVALID_ARGS` (exit 3) before anything is sent. The receiver also takes at
most 10 reports in 10 minutes from one address; above that it answers 429. A 2xx answer with `{"id": "…"}` prints
`{"accepted": true, "id": "…", "key": "…", "source": "human", "category": "friction"}`
(`--format pretty` prints the receipt ID). Anything else exits non-zero with `details.key`, and
`details.delivered` says what is known: `null` when the report may have been saved but no receipt
came back, `false` when it was not saved.

| Result                                        | Code                   | `delivered` | Exit | Retry                    |
| --------------------------------------------- | ---------------------- | ----------- | ---- | ------------------------ |
| no connection, timeout, 5xx, 2xx with no `id` | `NETWORK_ERROR`        | `null`      | 4    | `details.retry`          |
| 408, 429                                      | `NETWORK_ERROR`        | `false`     | 4    | `details.retry`, later   |
| other 4xx (`details.status`, `response`)      | `FEEDBACK_REJECTED`    | `false`     | 1    | no                       |
| `--agent` while agents' reports are off       | `FEEDBACK_NOT_ALLOWED` | `false`     | 1    | no: show `details.draft` |

`details.retry` is the same command with `--key <key>`, ready to run. The receiver keeps one
report per key, so the retry of a report that was saved returns its receipt ID instead of a
second report.
`--agent` refuses `--contact` and the `thanks` and `frustration` categories: an agent's own
report never speaks for the user. The permission lives in `<dataDir>/feedback.json`
(`{"agentReports": true, "allowedAt": "…"}`); `agent on` asks for a typed `yes` and fails with `INVALID_ARGS` (exit 3) when stdin or stderr isn't
a terminal. The question confirms the user's intent; it can't tell a person from a program that
drives a terminal.
`TELEGRAM_SYNC_CLI_FEEDBACK_URL` points `send` at another receiver, as the tests do.

## Read-only mode and allowed chats

```bash
TELEGRAM_SYNC_CLI_READ_ONLY=1 tg send --to me -m hi       # READ_ONLY, exit 1
TELEGRAM_SYNC_CLI_ALLOWED_CHATS=@teamchat tg chats list   # only @teamchat
TELEGRAM_SYNC_CLI_ALLOWED_CHATS=@teamchat tg messages list --chat @alice   # CHAT_NOT_ALLOWED
```

`readOnly` refuses `tg send`, `tg messages read`, `edit`, `delete`, `forward`, `pin` and `unpin`, `tg api` methods that aren't `get…`,
`search…`, `resolve…` or `check…`, and `tg auth login`, `login-qr` and `logout` with
`READ_ONLY`. `allowedChats` makes commands that name a chat refuse others with
`CHAT_NOT_ALLOWED`, makes `tg chats list`, `tg chats search`, `tg messages search`, `wait`,
`watch` and `unread` show only allowed chats, lets `tg api` run only a request whose every chat is in the list and that names at least one, and turns `tg sql` off. Contacts commands aren't limited. Both are guards against mistakes, not a security
boundary; keys, variables and the full list: [configuration.md](configuration.md#read-only-mode-and-allowed-chats).

## Output Shape

All commands use a consistent wrapper in JSON mode:

```json
{
  "success": true,
  "data": { ... }
}
```

Errors:

```json
{
  "success": false,
  "error": {
    "code": "INVALID_ARGS",
    "message": "...",
    "details": {},
    "suggestion": "...",
    "retryable": false
  }
}
```

`details` and `suggestion` are optional. `retryable` is always there: whether the same command,
run again unchanged, can succeed (`RATE_LIMITED` after `details.wait_seconds`). See
[api-design.md](api-design.md#error-handling).

### Next commands

A success answer may add `next`, the commands that continue the read, beside `data`:

```json
{
  "success": true,
  "data": { "chatId": -1001234567890, "items": [ … ], "nextBefore": 1181, … },
  "next": [
    {
      "command": "tg messages list --chat=-1001234567890 --limit=50 --before=1181 --account=2",
      "why": "The next page of older messages."
    }
  ]
}
```

- `command` is a complete command line that runs as written in a POSIX shell. It carries the
  `--account` and every flag the command was given, except the ones the next page changes and
  the ones at their default; each value is written as `--name=value` and single-quoted when the
  shell would change it, so a query with spaces, quotes or `$`, or a value that starts with
  `-`, stays one argument. It never carries the global `--format`, `--verbose` or `--quiet`.
- `why` is one sentence for whoever decides whether to run it.
- `next` is absent when there is nothing to suggest, and it never suggests a command that
  read-only mode or `allowedChats` would refuse: only reads, of the chat the command already read,
  and `tg db migrate`, which changes only the local cache.
- `--format pretty` prints each suggestion on stderr as `Next: <why>` and the command on the
  line below, so stdout stays the data's JSON; `--quiet` prints nothing.

| Command                             | `next`                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tg messages list`                  | after a full page: `--before <nextBefore>` (older), or with `--after`, `--after <nextAfter>` (newer); none past message 1. With `--type`, `--since` or `--until`, `--since`/`--until` are resolved to UTC seconds, and an incomplete page suggests instead what fills it (`tg messages list --fresh`, `tg db migrate`) and then the same page ([Filtering a chat](#filtering-a-chat)) |
| `tg messages search`                | when another page has matches: `--offset <offset + limit>`, with `--since`/`--until` resolved to UTC seconds; with `typesPending`, first `tg db migrate`                                                                                                                                                                                                                              |
| `tg chats list`, `tg contacts list` | when `hasMore`: `--offset <offset + limit>`; `--fresh` is kept, so the page comes from the same list                                                                                                                                                                                                                                                                                  |
| `tg messages wait --chat`           | after new messages: the same wait with `--after` the newest of them                                                                                                                                                                                                                                                                                                                   |
| `tg chats search`                   | with no result: `tg chats list --fresh`, then the same search                                                                                                                                                                                                                                                                                                                         |

The cursors (`nextBefore`, `nextAfter`, `hasMore`, `offset`) and `message` stay as they were;
`next` only spells out the command they lead to.
