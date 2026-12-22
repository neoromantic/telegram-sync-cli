# Media

> **Status: Implemented**

Create a message with a file using `tg send --file`. Use `tg media download` to save files from
one or more messages to the account's media cache and print their paths. `tg messages list`,
`get` and `search` show each message's attachment. To list cached messages in a chat by
attachment type, use `tg messages list --type voice,round` (or `photo`, `document`…). See
[Filtering a chat](cli-commands.md#filtering-a-chat). Use `tg media transcribe` to recognize a voice or video note locally. Cached messages include its transcript. The daemon never downloads or transcribes the audio.

## Attachments

Every message item has `attachment`: the message's file, or `null` when it has none.

```json
{
  "kind": "document",
  "source": "message",
  "fileName": "report.pdf",
  "mimeType": "application/pdf",
  "size": 482133,
  "duration": null,
  "width": null,
  "height": null,
  "uniqueFileId": "AgADexample42",
  "groupedId": null
}
```

- `kind`: `photo`, `video`, `round` (video note), `animation` (GIF), `voice`, `audio`,
  `sticker` or `document`.
- `source`: `message`, or `webpage` for the photo or file of a link preview.
- `fileName` is the name the sender gave a document; photos have none. `size` is in bytes (a
  photo's largest size), `duration` in seconds.
- `uniqueFileId` is the same for the same file in every chat. `groupedId` is the album ID;
  messages sent as one album share it.

`tg` reads it from the message's `raw_json` when it prints the item, so messages cached by
older versions have it too. Polls, locations, contacts and dice have no file:
`attachment: null`. A voice note or video note also shows its stored text in `transcript`
([Transcribe](#transcribe)).

For `tg sql`, the table `message_attachments` has one row per cached message with a file,
written with the message. Messages cached by 0.6.0 and older get theirs from a
[background migration](database-schema.md#background-migrations), which the daemon or
`tg db migrate` runs. Columns:
[database-schema.md](database-schema.md#table-message_attachments).

## Download

```bash
tg media download --chat me --id 42                      # into the cache, prints the path
tg media download --chat @examplegroup --id 1200 --out ./downloads/
tg media download --chat -1001234567890 --id 77 --out ./photo.jpg
tg media download --chat me --id 42 --out - > report.pdf # the bytes alone on stdout
tg media download --chat me --id 42 --thumb              # the file's small preview
tg media download --chat me --id 42 --id 43 --id 44      # several messages, one line per file
```

`--chat` takes the same forms as `tg messages list`. Output:

```json
{
  "success": true,
  "data": {
    "path": "/path/to/downloads/report.pdf",
    "cachePath": "/path/to/.telegram-sync-cli/accounts/1/media/AgADexample42/report.pdf",
    "fileName": "report.pdf",
    "mimeType": "application/pdf",
    "size": 482133,
    "kind": "document",
    "chatId": 5550001,
    "messageId": 42,
    "uniqueFileId": "AgADexample42",
    "groupedId": null,
    "cached": false,
    "resumedFrom": null,
    "thumb": null
  }
}
```

- `path` is the `--out` copy, or the cached file without `--out`; `cachePath` is always the
  cached file.
- `cached` is `true` when no bytes were downloaded in this run. `resumedFrom` is the byte
  offset a partial download continued from, else `null`.
- With `--thumb`, `path`, `fileName`, `mimeType`, `size` and `uniqueFileId` describe the
  preview, `kind` is `thumbnail` and `thumb` is `{ type, width, height }`.

How a run gets the file:

1. **From the cache.** When the message is cached, its file is in the media cache and the cache
   knows of no content protection, the command needs no network and no Telegram credentials.
   Each such run marks the file as used now, for `tg media clean --older-than`.
2. **From Telegram.** Otherwise, or with `--fresh`, it fetches the message again. That gives a
   fresh file reference and updates the cached message. It checks content protection (below),
   then downloads the file into the cache.

- A download writes to a partial file first. A failed or interrupted run keeps it, and the next
  run continues from its last whole 512 KB part (`resumedFrom`). The complete file is renamed
  into the cache, so the cache never holds half a file.
- A download that receives nothing for 60 seconds ends with `NETWORK_ERROR`,
  `details: { stalled_seconds: 60, downloaded_bytes, resumable: true }`. Run the command again
  to resume.
- Flood waits of up to 10 seconds are slept through. A longer one ends the command with
  `RATE_LIMITED`, `details: { method: "upload.getFile", wait_seconds }`, `retryable: true`,
  recorded for the account like any other call ([rate-limiting.md](rate-limiting.md)). Other
  downloads of the same account then fail the same way until the wait ends, so downloads run
  side by side all report it; run them again after `wait_seconds`, and each resumes its file.
- Ctrl-C or SIGTERM keeps the partial file, prints how much is kept to stderr and exits 130,
  with no JSON.
- Progress goes to stderr, only when stderr is a terminal.
- Two runs that download the same file, such as a file and a forwarded copy, don't write it
  together: the second waits, then serves the finished file from the cache. It waits up to 10
  minutes, then ends with `GENERAL_ERROR`, `details: { lock, pid, waited_seconds }`,
  `retryable: true`. A running
  download refreshes its lock; a lock whose process is gone, or that nobody refreshed for a
  minute (a crashed run), is taken over.

### Several messages

Repeat `--id` to download the files of several messages of one chat in one run:

```bash
tg media download --chat @examplegroup --id 1200 --id 1201 --id 1205 --out ./downloads/
```

- One run resolves `--chat` once, serves the files the cache holds without network, then
  fetches the other messages together (one call per 100 IDs) and checks the chat's content
  protection once. Running one `tg media download` per message in parallel repeats all of
  that in every process, and their flood waits aren't shared.
- Two or more `--id` always run as a batch, even when they repeat one ID; a repeated ID is
  downloaded once.
- Up to 5 files download at a time, of which up to 2 of 20 MiB or more: Telegram's own
  soft limits for parallel downloads from one data center
  ([client configuration](https://core.telegram.org/api/config)).
- A flood wait pauses the whole batch, which then retries the files it stopped. A partial file
  resumes. A wait longer than 5 minutes returns `RATE_LIMITED` for the affected IDs, and so
  does a sixth wait in a row for one file with no part downloaded between the waits, or a
  sixth wait for one page of IDs. A large file that keeps receiving parts between waits, such
  as one throttled by Telegram's download speed limit, never fails on waits. Other pages
  continue.
- stdout gets one JSON line per file as each finishes, in the order they finish: the result of
  a single download (`{"success":true,"data":{…}}`) or its error
  (`{"success":false,"error":{…}}`, with `chatId` and `messageId` in `details`). A failed file
  doesn't stop the others. Both `json` and `pretty` use compact JSON lines.
  On a terminal, stderr shows the completed file count. stderr ends with `Downloaded N of M files`, and says when a flood
  wait pauses the batch.
- The exit code is 0 when every file downloaded, 1 when any failed, 130 on Ctrl-C. An error
  that fails the whole run (an unknown `--chat`, missing credentials) is reported as for one
  message.
- A directory `--out` names each file `{id}_{name}`, so two photos never collide on
  `photo.jpg`. `--out -` takes one `--id`.

To download the files of chosen messages, pass the IDs another command prints, for example
the voice messages the cache knows in a chat:

```bash
tg sql "SELECT message_id FROM message_attachments WHERE chat_id = 5550001 AND kind = 'voice'" \
  | jq -r '.data.rows[] | "--id=\(.message_id)"' \
  | xargs tg media download --chat 5550001 --out ./voice/
```

### `--out`

- A directory (an existing one, or a path ending in `/`): the file is copied there under its
  cached name, or `{id}_{name}` with several `--id`.
- A file path: the file is copied to that path; missing parent directories are created.
- A name template: a path with placeholders, such as `./media/{chat}/{date}_{id}_{name}`.
  Folders are created.
- `-`: the bytes go to stdout with no JSON. Errors still go to stderr as JSON.
- A single ID returns `FILE_EXISTS` (exit 1) for an existing target unless you pass
  `--overwrite`. A batch accepts an existing file with identical bytes. Within one batch,
  the first file written to a path keeps it. Different bytes for that path return
  `FILE_EXISTS` even with `--overwrite`.
- Creating a new export without `--overwrite` uses a hard link to publish the complete copy
  atomically. On a filesystem without hard links (exFAT, FAT, some network shares) it copies
  the file instead, still never over an existing one, but not atomically: until the copy ends,
  another program can see a partial file at the target. Other files in this batch wait for a
  copy to the same target to finish. If the copy fails or is interrupted, the target may hold
  partial bytes. On Ctrl-C, stderr lists the affected output paths. After checking that the target is yours, use `--overwrite` to replace it
  from the media cache.
- A template ending in a slash or expanding to an existing directory uses the directory naming
  rule. Paired braces in output paths denote placeholders.

| Placeholder | Value                                  |
| ----------- | -------------------------------------- |
| `{chat}`    | the chat ID, as `chatId` prints it     |
| `{id}`      | the message ID                         |
| `{date}`    | the message's day in UTC, `2026-10-09` |
| `{name}`    | the cached file name (`fileName`)      |
| `{kind}`    | `photo`, `voice`, `document`… (`kind`) |

Each path part that holds a placeholder is made a safe file name once filled, as cached names
are, so a value never adds a folder. Such a part that already exists as a symlink is never
followed: that file fails with `GENERAL_ERROR`. An unknown placeholder is `INVALID_ARGS`.

### `--thumb`

Downloads the small preview instead of the file: size `m` (320 px) of a photo if it has one,
else its smallest size; the largest preview of a document. It goes into the same cache folder
as `thumb-<type>.jpg` (`.webp` for stickers). A file without a preview is `NO_MEDIA` with
`details.reason: "no_thumbnail"`.

## Transcribe

```bash
tg media transcribe --chat me --id 42                      # one voice note or video note
tg media transcribe --chat @examplegroup --id 7 --id 9 --id 12
tg media transcribe --chat me --id 42 --language ru        # skip language detection
tg media transcribe --chat me --id 42 --force              # transcribe again
```

Output for one `--id`:

```json
{
  "success": true,
  "data": {
    "chatId": 5550001,
    "messageId": 42,
    "text": "Meet me at the harbor at eight.",
    "language": "en",
    "source": "local",
    "runner": "whisper-cli",
    "model": "ggml-large-v3-turbo-q5_0.bin",
    "cached": false
  }
}
```

With several `--id`, one compact JSON line per message, in `--id` order: `{"success":true,
"data":{…}}`, or the error schema with `chatId` and `messageId` in `details`. One message
failing doesn't stop the others; the run exits 1 when any failed and says how many on stderr.

- `cached: true`: the transcript was stored already, by an earlier run or for the same file in
  another message (a forward), and no program ran. A stored transcript counts only for the file
  the message holds now: after the attachment changes, the message is transcribed again, and
  `tg messages` shows no transcript until then. `--force` transcribes again.
- `language` is what the program detected, or `--language` (else `transcribe.language`).
- `runner` is the program that ran and `model` the model it used (for whisper.cpp the model
  file's name), so a slow run says what it ran. `source` is `local`.
- Silent audio (a peak below -60 dB, digital silence) is stored as `text: ""` with `language`,
  `runner` and `model` `null`, without running the program: Whisper models answer silence with
  invented phrases such as "Thank you.". Audio that holds only noise still goes to the program
  and can come back as a short invented phrase.
- Only voice notes (`voice`) and video notes (`round`) are transcribed; any other message is
  `MEDIA_UNSUPPORTED` with `details.reason: "not_speech"`, before any of its file is
  downloaded. A file `tg media download` would refuse, such as a content-protected one, is
  refused with the same error, even when a transcript or the file is stored already. The check
  runs again before a transcript is saved: a message whose file changed meanwhile is
  `GENERAL_ERROR` with `details.reason: "attachment_changed"` (retryable), and one that became
  protected is `CONTENT_PROTECTED`; neither is stored.
- A transcript is stored only for a message in the cache. A message of a group the cache keeps
  out ([sync rules](sync-strategy.md)) is printed and not stored.
- Ctrl-C, SIGTERM or SIGHUP stops the download, ffmpeg or the program, removes the converted
  audio and exits 130, also when the program had just finished: the results of that call are
  not stored or printed. A second Ctrl-C exits at once, still removing the converted audio.
  Transcripts finished before it stay stored.
- Every `tg messages` item has `transcript`: `{ text, language, source, runner, model }` for a voice or
  video note that has one, else `null`. It is `null` too once the cache knows the message or its
  chat is content-protected, by the same offline check `tg media transcribe` makes; the stored
  row stays. For `tg sql` the table is
  [`message_transcripts`](database-schema.md#table-message_transcripts). Search finds words in the displayed transcript by default. A spoken match has `transcriptMatch: true`; `--snippet` shows the matching speech.

### Setup

tg doesn't ship or download a speech-to-text program or model. It runs one you installed, and
needs [ffmpeg](https://ffmpeg.org): Telegram's voice notes are OGG/Opus and video notes MP4,
so tg converts each to 16 kHz mono WAV first.

| Program                                              | Install                               | Model                                                          |
| ---------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------- |
| whisper.cpp (`whisper-cli`), macOS, Linux, Windows   | `brew install whisper-cpp ffmpeg`     | a model file you download and name in `transcribe.local.model` |
| mlx-whisper (`mlx_whisper`), faster on Apple Silicon | `uv tool install mlx-whisper`         | downloads `mlx-community/whisper-large-v3-turbo` on first use  |
| whisper-ctranslate2, openai-whisper (`whisper`)      | `uv tool install whisper-ctranslate2` | downloads `large-v3-turbo` on first use                        |

whisper.cpp is the one native program packaged for all three systems, so it is the first
choice. Its models are on Hugging Face at
[ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp): `ggml-large-v3-turbo-q5_0.bin`
is 574 MB, `ggml-large-v3-turbo.bin` 1.6 GB. tg never downloads one; the errors print the
commands. They put the model in the user's cache directory (`$XDG_CACHE_HOME`, else `~/.cache`),
not in tg's data directory, because other programs can use the same file:

```bash
curl -L --create-dirs -o ~/.cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
tg config set transcribe.local.model ~/.cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin
```

Without `transcribe.local.command`, tg looks on `PATH` for `whisper-cli`, `mlx_whisper`,
`whisper-ctranslate2` and `whisper`, in that order. With it, tg runs that program: one named
`whisper-cli` as whisper.cpp, any other as an openai-whisper-compatible CLI (`-o <dir> -f json`
and `--model`, `--language`). `transcribe.local.model` sets the model for any of them.

Each setup problem is an error whose `suggestion` holds the commands to run:

| Problem                                            | Error                                                                                             | `suggestion`                                                                                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| no program on `PATH`                               | `TRANSCRIBER_NOT_FOUND` (exit 1), `details: { searched, runnerPath: null, ffmpeg }`               | the install command for this OS; for whisper.cpp also the model download and `tg config set transcribe.local.model` (on Apple Silicon, mlx-whisper as the faster option) |
| no ffmpeg                                          | `TRANSCRIBER_NOT_FOUND`, `details.ffmpeg: null`                                                   | `brew install ffmpeg` (Windows: install it and put it on `PATH`)                                                                                                         |
| whisper.cpp, `transcribe.local.model` not set      | `TRANSCRIBER_NOT_FOUND` (exit 1), `details: { runnerPath, model: null }`                          | the `curl` download into `~/.cache/whisper-cli/` and the `tg config set` for that path                                                                                   |
| whisper.cpp, model file missing or unreadable      | `INVALID_ARGS`, `details: { runnerPath, model }`                                                  | the `curl` download to that path                                                                                                                                         |
| the program exited non-zero or wrote no transcript | `GENERAL_ERROR` for that message, `details: { runnerPath, exitCode, stderr }` (the last 20 lines) | none                                                                                                                                                                     |

A setup problem fails each message that still needs the program, and each message the cache
doesn't hold before Telegram is asked for it, with `chatId` and `messageId` in `details`;
messages answered from stored transcripts in the same run are printed as usual.

Example, on Linux with ffmpeg but no program:

```json
{
  "success": false,
  "error": {
    "code": "TRANSCRIBER_NOT_FOUND",
    "message": "No speech-to-text program found on PATH",
    "details": {
      "searched": ["whisper-cli", "mlx_whisper", "whisper-ctranslate2", "whisper"],
      "runnerPath": null,
      "ffmpeg": "/usr/bin/ffmpeg"
    },
    "suggestion": "Install whisper.cpp: brew install whisper-cpp ffmpeg, then download the 574 MB model and point tg at it: curl -L --create-dirs -o /home/example/.cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin && tg config set transcribe.local.model /home/example/.cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin",
    "retryable": false
  }
}
```

A run starts the program once for all its messages, so the model loads once. mlx_whisper is
the exception: it writes every result of one run under the first file's name, so tg runs it
once per file. On an M4 Pro, nine test clips (295 s of English and Russian speech) took 31 s
with mlx-whisper, 38 s with whisper.cpp (large-v3-turbo-q5_0) and 281 s with openai-whisper on
the CPU, each in one process.

### Providers

A source of transcripts is a provider. Every provider implements one protocol
(`src/commands/media/transcription-provider.ts`), and one pipeline
(`transcription-pipeline.ts`) runs the same steps for each, in this order:

1. Eligibility: the message's attachment as it is now, from the cache or fetched from
   Telegram, checked as `tg media download` checks it (content protection), and only voice
   and video notes. A message the cache doesn't hold is fetched only when the provider is
   ready; otherwise it fails with the setup problem.
2. Reuse: a stored transcript of that message for the same file, else of the same file in
   another message.
3. Setup: the provider's readiness; a problem fails the messages still pending.
4. Limits: audio longer than the provider takes is refused before it is fetched.
5. Audio, only for a provider that reads audio: the file through `tg media download`'s path,
   handed over as stored when the provider takes the original, else converted by ffmpeg to
   16 kHz mono WAV in a temporary directory. Digital silence is found in that conversion and
   stored as empty text without calling the provider.
6. The provider, in batches of its size, with up to its number of calls at once.
7. Each result saved as soon as it exists, after the eligibility check runs again.

The temporary directory is removed on success, failure and interrupt.

Before anything runs, a provider declares:

- `sendsTo`: where the audio (or the message reference) goes; `null` keeps it on this machine
- `cost`: `free`, or `paid` when a request can cost money
- `input`: the message itself (no download), or audio in the formats it takes (`original`,
  `wav16k`)
- `batchSize`, `concurrency` and `maxDurationSeconds`
- `engine` and `model`, stored as `runner` and `model`, and its `id`, stored as `source`

A provider answers each request with the text, language and model, or a failure that says
whether trying again can work: `rejected` (it won't as it is; reported as not retryable, whatever
the error), `retry_later` (a rate limit, a result not ready yet; reported as retryable) or
`outcome_unknown` (the request may have been accepted and billed, so it is reported with
`details.outcome: "unknown"`, not retryable, and nothing is stored).

Only the local provider exists: the programs above, which take WAV, cost nothing and send
nothing anywhere. The `transcribe.*` keys configure it.

### Where the audio goes

The file is downloaded from Telegram into the account's media cache, as `tg media download`
does, converted by ffmpeg in a temporary directory that is removed afterwards, and given to
the program on this machine. Nothing leaves the machine, except that mlx-whisper,
whisper-ctranslate2 and openai-whisper download their model from Hugging Face or OpenAI on
first use. tg never downloads a model. Telegram's own transcription and external services are
not used.

## Content protection

Telegram's [content protection](https://core.telegram.org/api/content-protection) forbids saving
media from protected chats and messages. `tg media download` refuses with `CONTENT_PROTECTED`
(exit 1), `details: { chatId, messageId, reason }`:

| `reason`           | When                                                              |
| ------------------ | ----------------------------------------------------------------- |
| `message`          | the message itself forbids saving                                 |
| `chat`             | the group or channel restricts saving content                     |
| `private_chat`     | a private chat where you or the other person turned on protection |
| `self_destructing` | the media has a self-destruct timer                               |

A refused run downloads nothing. A file already cached stays in the cache, but the command
won't serve it either. A protection found online is kept: the message's in its cached row, the
chat's in `chat_content_protection`. Later runs refuse those files offline too, until a newer
online check (`--fresh`, or a download of a file the cache lacks) finds the protection turned off. When
Telegram sends the message without its chat, the protection last known holds. A chat object the
cache got after the last online check, from `tg chats get` or the daemon, counts too. A
protection turned on after that and never seen isn't known offline; `--fresh` checks again.

## Media cache

```
accounts/<id>/media/
└── <uniqueFileId>/
    ├── report.pdf           # the file: one copy per file per account
    ├── .report.pdf.part     # a partial download, continued by the next run
    ├── thumb-m.jpg          # a --thumb preview
    └── .lock                # a download is running: its pid, refreshed while it runs
```

The file keeps the sender's name, made safe for every file system (no folders, control or bidi
characters or reserved names, at most 200 bytes). A file without a name is `<kind>.<ext>`:
`photo.jpg`, `voice.ogg`, `file.pdf`, or `.bin` for a type `tg` doesn't know. The media cache
is counted apart from `cache.db`; `tg status --sizes` shows each account's
(`accounts.accounts[].media`, `storage.media_bytes`).

### `tg media clean`

```bash
tg media clean                      # only partial downloads untouched for a day
tg media clean --older-than 30d     # files not used for 30 days
tg media clean --chat @examplegroup # the files of one chat's messages
tg media clean --all                # everything
```

- Bare, it removes only partial downloads nobody wrote to for 24 hours, so it is always safe.
  Every run also removes those.
- `--older-than` takes a duration back from now (`30d`, `12h`), a date (`2026-10-01`) or a date
  and time (`2026-10-01T09:30`). A file counts as used when it was downloaded or served from
  the cache.
- `--chat` removes the files of that chat's cached messages; a file a message of another chat
  also holds stays (`sharedFiles`). Both come from `message_attachments`, so messages cached by
  0.6.0 and older count once their background migration has reached them (`tg db migrate`
  finishes it); a removed file downloads again. It combines with `--older-than`. `--all` doesn't combine with either
  (`INVALID_ARGS`).
- A folder whose download is running is skipped. The command never writes `cache.db` and opens
  no connection, unless `--chat` names a chat the cache doesn't know.

```json
{
  "accountId": 1,
  "removedFiles": 3,
  "removedPartialFiles": 1,
  "freedBytes": 18350080,
  "keptFiles": 12,
  "sharedFiles": 1,
  "filters": { "all": false, "olderThan": "2026-09-28T09:30:00.000Z", "chat": null }
}
```

## Send a file

```bash
tg send --to me --file ./report.pdf --caption "Q3"
tg send --to @username --file ./photo.jpg               # sent as a photo
tg send --to @username --file ./clip.mp4                # sent as a video that plays in the chat
tg send --to @username --file ./photo.jpg --force-document
tg send --to me --file ./report.pdf --html --caption 'Launch day: <a href="https://example.com/post">the post</a>'
```

- JPEG, PNG and WebP images up to 10 MB go as photos. An MP4 or MOV file goes as a video that
  plays in the chat: `tg` reads its duration and frame size from the file and uploads it as
  it is, without re-encoding. A video without sound stays a video instead of turning into a
  GIF. Everything else, GIFs included, and a video file whose track `tg` can't read, goes as a
  document with its file name. `--force-document` sends an image or a video as a file.
- `--html` formats the caption with Telegram's
  [HTML style](https://core.telegram.org/bots/api#html-style): `<b>`, `<i>`, `<u>`, `<s>`,
  `<a href>`, `<code>`, `<pre>`, `<blockquote>`, `<tg-spoiler>`. Line breaks and indents stay
  as written; other tags are dropped and their text stays. Write `<` as `&lt;`: a tag, quote or
  comment that is cut off is `INVALID_ARGS`. The result has `format: "html"`. `--markdown`
  formats `--message` only, and a link to a user by ID (`tg://user?id=…`) is `INVALID_ARGS`:
  link `https://t.me/<username>`.
- One file per message: a second `--file` is `INVALID_ARGS` (albums aren't supported yet).
  `--caption` is the text sent with the file; `--message` doesn't combine with `--file`.
- `--reply-to` and `--silent` work as for text. The sent message goes into the cache with its
  attachment.
- The result adds `file: { name, mimeType, size, sentAs }` (`sentAs`: `photo`, `video` or
  `document`) and `attachment`; its `uniqueFileId` is the media cache folder `tg media download`
  saves the file in.

## Limits

- Files Telegram serves from its CDN can't be downloaded yet: `MEDIA_UNSUPPORTED`,
  `details: { reason: "cdn" }`.
- `tg send` doesn't send albums, voice messages or video notes yet.
- The daemon downloads nothing.
- Follow-ups: attachment names in search
  ([#94](https://github.com/neoromantic/telegram-sync-cli/issues/94)), background downloads with
  a disk quota ([#99](https://github.com/neoromantic/telegram-sync-cli/issues/99)), Telegram's
  own transcription and additional providers
  ([#102](https://github.com/neoromantic/telegram-sync-cli/issues/102)), text from
  documents and images ([#103](https://github.com/neoromantic/telegram-sync-cli/issues/103)),
  filters for batch downloads (`--type`, `--since`, `--until`, `--limit`) and defaults in
  `config.json` ([#104](https://github.com/neoromantic/telegram-sync-cli/issues/104)) and
  server-side media search ([#105](https://github.com/neoromantic/telegram-sync-cli/issues/105)).
