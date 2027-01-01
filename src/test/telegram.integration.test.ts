import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runCli, runCliSuccess, spawnCli } from "./cli.test-utils";
import { VERSION } from "../version";
import {
  createIntegrationEnvironment,
  type IntegrationEnvironment,
} from "./integration-setup.test-utils";

const TEST_ACCOUNT = process.env.TELEGRAM_TEST_ACCOUNT;
const TEST_SESSION_PATH =
  process.env.TELEGRAM_TEST_SESSION_PATH ?? process.env.TELEGRAM_TEST_SESSION;
const API_ID = process.env.TELEGRAM_TEST_API_ID;
const API_HASH = process.env.TELEGRAM_TEST_API_HASH;
const SHOULD_RUN = Boolean(TEST_ACCOUNT && TEST_SESSION_PATH && API_ID && API_HASH);
const CAN_RUN_DAEMON = SHOULD_RUN && process.env.TELEGRAM_API_REPLAY !== "1";

const API_TIMEOUT_MS = 30_000;
const DAEMON_TEST_TIMEOUT_MS = 420_000;
const SMOKE_FILE_SIZE = 700_000;

type Envelope<T> = { success: boolean; data: T };

function uniqueMarker() {
  return `tgsmoke${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
}

function smokeBytes(length: number) {
  const bytes = new Uint8Array(length);
  let state = 0x2545f491;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 0xff;
  }
  return bytes;
}

function collectOutput(stream: ReadableStream<Uint8Array>) {
  let text = "";
  const decoder = new TextDecoder();
  const done = (async () => {
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true });
    }
  })();
  return {
    done,
    get text() {
      return text;
    },
  };
}

async function waitFor<T>(check: () => Promise<T | null>, timeoutMs: number, what: string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== null) return value;
    await Bun.sleep(1000);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
}

describe.skipIf(!SHOULD_RUN)("Smoke: tg against the real Telegram API", () => {
  let env: IntegrationEnvironment;
  const sentMessageIds: number[] = [];

  function cli(timeout = API_TIMEOUT_MS) {
    return {
      ...env.getCliOptions({
        TELEGRAM_API_ID: API_ID!,
        TELEGRAM_API_HASH: API_HASH!,
      }),
      timeout,
    };
  }

  async function sendToSavedMessages(text: string) {
    const result = await runCliSuccess(
      ["send", "--to", "me", "--message", text, "--silent"],
      cli(),
    );
    const payload = result.json as Envelope<{
      sent: boolean;
      messageId: number;
    }>;
    expect(payload.data.sent).toBe(true);
    expect(typeof payload.data.messageId).toBe("number");
    sentMessageIds.push(payload.data.messageId);
    return payload.data.messageId;
  }

  beforeEach(async () => {
    env = createIntegrationEnvironment("smoke");
    await env.initFromSession({
      phone: TEST_ACCOUNT!,
      sessionPath: TEST_SESSION_PATH!,
    });
  });

  afterEach(async () => {
    if (sentMessageIds.length > 0) {
      const ids = sentMessageIds.splice(0);
      await runCli(
        ["api", "messages.deleteMessages", "--json", JSON.stringify({ id: ids, revoke: true })],
        cli(),
      );
    }
    env.cleanup();
  });

  it(
    "auth status and me confirm the session and cache the profile",
    async () => {
      const status = await runCliSuccess(["auth", "status"], cli());
      expect(status.json).toMatchObject({
        success: true,
        data: { authenticated: true, account: { phone: TEST_ACCOUNT } },
      });

      const fresh = await runCliSuccess(["me", "--fresh"], cli());
      const freshUser = (fresh.json as Envelope<{ user: { id: number } }>).data.user;
      expect(typeof freshUser.id).toBe("number");

      const cached = await runCliSuccess(["me"], cli());
      expect((cached.json as Envelope<{ user: { id: number } }>).data.user.id).toBe(freshUser.id);
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "chats and contacts are fetched from the API and served from the cache",
    async () => {
      const fresh = await runCliSuccess(["chats", "list", "--fresh", "--limit", "5"], cli());
      const freshChats = fresh.json as Envelope<{
        items: unknown[];
        total: number;
      }>;
      expect(freshChats.data.items.length).toBeGreaterThan(0);

      const cached = await runCliSuccess(["chats", "list", "--limit", "5"], cli());
      expect(cached.json).toMatchObject({
        success: true,
        data: { source: "cache" },
      });

      const contacts = await runCliSuccess(["contacts", "list", "--fresh", "--limit", "1"], cli());
      expect(contacts.json).toMatchObject({
        success: true,
        data: { source: "api" },
      });
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "send to Saved Messages round-trips through the raw API",
    async () => {
      const marker = uniqueMarker();
      const messageId = await sendToSavedMessages(`tg smoke test ${marker}`);

      const result = await runCliSuccess(
        [
          "api",
          "messages.getMessages",
          "--json",
          JSON.stringify({ id: [{ _: "inputMessageID", id: messageId }] }),
        ],
        cli(),
      );
      const payload = result.json as Envelope<{
        result: { messages: Array<{ id: number; message?: string }> };
      }>;
      const message = payload.data.result.messages.find((m) => m.id === messageId);
      expect(message?.message).toContain(marker);
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "send to Saved Messages caches the message for search without a daemon",
    async () => {
      const marker = uniqueMarker();
      const messageId = await sendToSavedMessages(`tg smoke test ${marker}`);

      const result = await runCliSuccess(["messages", "search", "--query", marker], cli());
      const payload = result.json as Envelope<{
        results: Array<{
          chatId: number;
          messageId: number;
          fromId: number | null;
          text: string;
        }>;
      }>;
      expect(payload.data.results).toHaveLength(1);
      expect(payload.data.results[0]?.text).toContain(marker);

      const me = await runCliSuccess(["me"], cli());
      const userId = (me.json as Envelope<{ user: { id: number } }>).data.user.id;
      expect(payload.data.results[0]).toMatchObject({
        chatId: userId,
        messageId,
        fromId: userId,
      });
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "messages edit changes the text on Telegram and in the cache",
    async () => {
      const before = uniqueMarker();
      const after = uniqueMarker();
      const messageId = await sendToSavedMessages(`tg smoke test ${before}`);

      const edit = await runCliSuccess(
        [
          "messages",
          "edit",
          "--chat",
          "me",
          "--id",
          String(messageId),
          "--message",
          `tg smoke test ${after}`,
        ],
        cli(),
      );
      expect(edit.json).toMatchObject({
        success: true,
        data: {
          messageId,
          edited: true,
          message: { text: `tg smoke test ${after}`, isEdited: true },
        },
      });

      const raw = await runCliSuccess(
        [
          "api",
          "messages.getMessages",
          "--json",
          JSON.stringify({ id: [{ _: "inputMessageID", id: messageId }] }),
        ],
        cli(),
      );
      const message = (
        raw.json as Envelope<{
          result: { messages: Array<{ id: number; message?: string }> };
        }>
      ).data.result.messages.find((m) => m.id === messageId);
      expect(message?.message).toBe(`tg smoke test ${after}`);

      const count = async (marker: string) => {
        const result = await runCliSuccess(["messages", "search", "--query", marker], cli());
        return (result.json as Envelope<{ results: unknown[] }>).data.results.length;
      };
      expect(await count(after)).toBe(1);
      expect(await count(before)).toBe(0);
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "messages delete removes the message on Telegram and hides it in the cache",
    async () => {
      const marker = uniqueMarker();
      const messageId = await sendToSavedMessages(`tg smoke test ${marker}`);

      const result = await runCliSuccess(
        ["messages", "delete", "--chat", "me", "--id", String(messageId)],
        cli(),
      );
      expect(result.json).toMatchObject({
        success: true,
        data: { messageIds: [messageId], deletedIds: [messageId], forEveryone: false },
      });

      const raw = await runCliSuccess(
        [
          "api",
          "messages.getMessages",
          "--json",
          JSON.stringify({ id: [{ _: "inputMessageID", id: messageId }] }),
        ],
        cli(),
      );
      const messages = (raw.json as Envelope<{ result: { messages: Array<{ _: string }> } }>).data
        .result.messages;
      expect(messages.map((m) => m._)).toEqual(["messageEmpty"]);

      const search = async (extra: string[] = []) => {
        const found = await runCliSuccess(
          ["messages", "search", "--query", marker, ...extra],
          cli(),
        );
        return (
          found.json as Envelope<{
            results: Array<{ messageId: number; isDeleted: boolean }>;
          }>
        ).data.results;
      };
      expect(await search()).toEqual([]);
      expect(await search(["--includeDeleted"])).toMatchObject([{ messageId, isDeleted: true }]);
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "messages forward copies a message on Telegram and into the cache",
    async () => {
      const marker = uniqueMarker();
      const messageId = await sendToSavedMessages(`tg smoke test ${marker}`);

      const forward = await runCliSuccess(
        ["messages", "forward", "--from", "me", "--to", "me", "--id", String(messageId)],
        cli(),
      );
      const data = (
        forward.json as Envelope<{
          fromChatId: number;
          toChatId: number;
          forwarded: Array<{
            messageId: number;
            newMessageId: number | null;
            message: { text: string } | null;
          }>;
        }>
      ).data;
      const newMessageId = data.forwarded[0]?.newMessageId;
      if (typeof newMessageId === "number") sentMessageIds.push(newMessageId);
      expect(data.fromChatId).toBe(data.toChatId);
      expect(data.forwarded).toHaveLength(1);
      expect(data.forwarded[0]).toMatchObject({
        messageId,
        message: { text: `tg smoke test ${marker}` },
      });
      expect(newMessageId).toBeGreaterThan(messageId);

      const raw = await runCliSuccess(
        [
          "api",
          "messages.getMessages",
          "--json",
          JSON.stringify({ id: [{ _: "inputMessageID", id: newMessageId }] }),
        ],
        cli(),
      );
      const copy = (
        raw.json as Envelope<{
          result: {
            messages: Array<{ id: number; message?: string }>;
          };
        }>
      ).data.result.messages.find((m) => m.id === newMessageId);
      expect(copy?.message).toBe(`tg smoke test ${marker}`);

      const cached = await runCliSuccess(
        ["messages", "get", "--chat", "me", "--id", String(newMessageId)],
        cli(),
      );
      expect(cached.json).toMatchObject({
        success: true,
        data: {
          source: "cache",
          message: {
            messageId: newMessageId,
            text: `tg smoke test ${marker}`,
          },
        },
      });
    },
    API_TIMEOUT_MS * 3,
  );

  it(
    "messages pin and unpin change the pinned state on Telegram and in the cache",
    async () => {
      const messageId = await sendToSavedMessages(`tg smoke test ${uniqueMarker()}`);

      const pinnedOnTelegram = async () => {
        const raw = await runCliSuccess(
          [
            "api",
            "messages.getMessages",
            "--json",
            JSON.stringify({ id: [{ _: "inputMessageID", id: messageId }] }),
          ],
          cli(),
        );
        const message = (
          raw.json as Envelope<{
            result: { messages: Array<{ id: number; pinned?: boolean }> };
          }>
        ).data.result.messages.find((m) => m.id === messageId);
        expect(message).toBeDefined();
        return message?.pinned === true;
      };
      const pinnedInCache = async () => {
        const result = await runCliSuccess(
          ["messages", "get", "--chat", "me", "--id", String(messageId)],
          cli(),
        );
        return (result.json as Envelope<{ message: { isPinned: boolean } }>).data.message.isPinned;
      };

      try {
        const pin = await runCliSuccess(
          ["messages", "pin", "--chat", "me", "--id", String(messageId), "--silent"],
          cli(),
        );
        expect(pin.json).toMatchObject({
          success: true,
          data: { messageId, pinned: true, message: { isPinned: true } },
        });
        expect(await pinnedOnTelegram()).toBe(true);
        expect(await pinnedInCache()).toBe(true);

        const unpin = await runCliSuccess(
          ["messages", "unpin", "--chat", "me", "--id", String(messageId)],
          cli(),
        );
        expect(unpin.json).toMatchObject({
          success: true,
          data: { messageId, pinned: false, message: { isPinned: false } },
        });
        expect(await pinnedOnTelegram()).toBe(false);
        expect(await pinnedInCache()).toBe(false);
      } finally {
        const history = await runCli(
          ["api", "messages.getHistory", "--peer", "me", "--limit", "10"],
          cli(),
        );
        const messages =
          (
            history.json as Envelope<{
              result: {
                messages: Array<{
                  id: number;
                  action?: { _: string };
                  replyTo?: { replyToMsgId?: number };
                }>;
              };
            }> | null
          )?.data?.result?.messages ?? [];
        for (const m of messages) {
          if (m.action?._ === "messageActionPinMessage" && m.replyTo?.replyToMsgId === messageId) {
            sentMessageIds.push(m.id);
          }
        }
      }
    },
    API_TIMEOUT_MS * 6,
  );

  it(
    "messages list and get read Saved Messages from Telegram, then from the cache",
    async () => {
      type Item = {
        chatId: number;
        messageId: number;
        fromId: number | null;
        text: string | null;
      };
      type ListData = { chatId: number; items: Item[]; source: string };
      type GetData = {
        message: Item;
        newer: Item[];
        older: Item[];
        source: string;
      };
      const list = async (...args: string[]) =>
        (
          (await runCliSuccess(["messages", "list", "--chat", "me", ...args], cli()))
            .json as Envelope<ListData>
        ).data;
      const get = async (...args: string[]) =>
        (
          (await runCliSuccess(["messages", "get", "--chat", "me", ...args], cli()))
            .json as Envelope<GetData>
        ).data;

      const markerA = uniqueMarker();
      const markerB = uniqueMarker();
      const idA = await sendToSavedMessages(`tg smoke test ${markerA}`);
      const idB = await sendToSavedMessages(`tg smoke test ${markerB}`);

      const cacheDb = new Database(env.cachePath());
      cacheDb.run("DELETE FROM messages_cache WHERE message_id IN (?, ?)", [idA, idB]);
      cacheDb.close();

      const fresh = await list("--fresh", "--limit", "5");
      const me = await runCliSuccess(["me"], cli());
      const userId = (me.json as Envelope<{ user: { id: number } }>).data.user.id;
      expect(fresh.source).toBe("api");
      expect(fresh.chatId).toBe(userId);
      expect(fresh.items.slice(0, 2).map((item) => item.messageId)).toEqual([idB, idA]);
      expect(fresh.items[1]?.text).toContain(markerA);
      expect(fresh.items.slice(0, 2).map((item) => item.fromId)).toEqual([userId, userId]);

      const cached = await list("--limit", "5");
      expect(cached.source).toBe("cache");
      expect(cached.items.slice(0, 2)).toEqual(fresh.items.slice(0, 2));

      const after = await list("--after", String(idA), "--fresh");
      expect(after.items.map((item) => item.messageId)).toEqual([idB]);

      const around = await get("--id", String(idA), "--context", "1", "--fresh");
      expect(around.source).toBe("api");
      expect(around.message.messageId).toBe(idA);
      expect(around.newer[0]?.messageId).toBe(idB);

      const fromCache = await get("--id", String(idA));
      expect(fromCache.source).toBe("cache");
      expect(fromCache.message).toEqual(around.message);

      const wide = await get("--id", String(idA), "--context", "2");
      expect(wide.message).toEqual(around.message);
      expect(wide.message.text).toContain(markerA);
      expect(wide.newer.map((item) => item.messageId)).toEqual([idB]);
      expect(wide.older.length).toBeLessThanOrEqual(2);
      expect(wide.older.every((item) => item.messageId < idA && item.chatId === userId)).toBe(true);
    },
    API_TIMEOUT_MS * 6,
  );

  it(
    "send --file uploads to Saved Messages and media download brings it back",
    async () => {
      const marker = uniqueMarker();
      const fileName = `tg-smoke-${marker}.bin`;
      const source = join(env.dataDir, fileName);
      const bytes = smokeBytes(SMOKE_FILE_SIZE);
      await Bun.write(source, bytes);

      const sent = await runCliSuccess(
        [
          "send",
          "--to",
          "me",
          "--file",
          source,
          "--caption",
          `tg smoke test ${marker}`,
          "--silent",
        ],
        cli(),
      );
      const sentData = (
        sent.json as Envelope<{
          sent: boolean;
          messageId: number;
          file: { name: string; size: number; sentAs: string };
          attachment: { uniqueFileId: string } | null;
        }>
      ).data;
      expect(typeof sentData.messageId).toBe("number");
      sentMessageIds.push(sentData.messageId);
      expect(sentData.sent).toBe(true);
      expect(sentData.file).toMatchObject({
        name: fileName,
        size: SMOKE_FILE_SIZE,
        sentAs: "document",
      });
      const uniqueFileId = sentData.attachment?.uniqueFileId;
      expect(uniqueFileId).toEqual(expect.any(String));

      type DownloadData = {
        path: string;
        fileName: string;
        size: number;
        kind: string;
        messageId: number;
        uniqueFileId: string;
        cached: boolean;
        resumedFrom: number | null;
      };
      const download = async () =>
        (
          (
            await runCliSuccess(
              ["media", "download", "--chat", "me", "--id", String(sentData.messageId)],
              cli(),
            )
          ).json as Envelope<DownloadData>
        ).data;

      const fresh = await download();
      expect(fresh).toMatchObject({
        path: join(
          env.dataDir,
          "accounts",
          String(env.accountId),
          "media",
          uniqueFileId!,
          fileName,
        ),
        fileName,
        size: SMOKE_FILE_SIZE,
        kind: "document",
        messageId: sentData.messageId,
        uniqueFileId,
        cached: false,
        resumedFrom: null,
      });
      const downloaded = new Uint8Array(await Bun.file(fresh.path).arrayBuffer());
      expect(Buffer.compare(downloaded, bytes)).toBe(0);

      const cached = await download();
      expect(cached).toMatchObject({
        path: fresh.path,
        size: SMOKE_FILE_SIZE,
        cached: true,
      });
    },
    API_TIMEOUT_MS * 4,
  );

  it.skipIf(!CAN_RUN_DAEMON)(
    "daemon connects, bootstraps dialogs, syncs history and stops cleanly",
    async () => {
      const daemon = spawnCli(["daemon", "start"], cli());
      const logs = collectOutput(daemon.stdout);
      const errors = collectOutput(daemon.stderr);

      try {
        await waitFor(
          async () => (logs.text.includes("Real-time updates active") ? true : null),
          60_000,
          "the daemon to start real-time updates",
        );

        await waitFor(
          async () => (/Bootstrapped \d+ dialogs/.test(logs.text) ? true : null),
          150_000,
          "the dialog bootstrap",
        );

        expect(existsSync(join(env.dataDir, "cache.db"))).toBe(false);
        const cacheFile = new Database(env.cachePath(), {
          readonly: true,
        });
        try {
          expect(
            cacheFile
              .query(
                "SELECT chat_id, type FROM chats_cache WHERE type <> 'private' AND CAST(chat_id AS INTEGER) > 0",
              )
              .all(),
          ).toEqual([]);
          expect(
            cacheFile
              .query(
                `
                SELECT s.chat_id, s.chat_type FROM chat_sync_state s
                WHERE s.chat_type <> 'private'
                  AND NOT EXISTS (
                    SELECT 1 FROM chats_cache c
                    WHERE c.chat_id = CAST(s.chat_id AS TEXT)
                  )
              `,
              )
              .all(),
          ).toEqual([]);
        } finally {
          cacheFile.close();
        }

        const chats = await runCliSuccess(["chats", "list", "--limit", "1"], cli());
        const cachedChats = chats.json as Envelope<{
          source: string;
          total: number;
        }>;
        expect(cachedChats.data.source).toBe("cache");
        expect(cachedChats.data.total).toBeGreaterThan(0);

        await waitFor(
          async () => {
            const result = await runCli(
              ["sql", "--query", "SELECT COUNT(*) AS n FROM messages_cache"],
              cli(),
            );
            const payload = result.json as Envelope<{
              rows: Array<{ n: number }>;
            }>;
            const count = payload?.data?.rows?.[0]?.n ?? 0;
            return count > 0 ? count : null;
          },
          60_000,
          "sync jobs to cache messages",
        );

        const sqlCount = async (query: string) => {
          const result = await runCli(["sql", "--query", query], cli());
          const payload = result.json as Envelope<{
            rows: Array<{ n: number }>;
          }>;
          return payload?.data?.rows?.[0]?.n ?? 0;
        };
        const groups = await sqlCount(
          "SELECT COUNT(*) AS n FROM chats_cache WHERE type IN ('group', 'supergroup')",
        );
        if (groups > 0) {
          await waitFor(
            async () => {
              const checked = await sqlCount(
                "SELECT COUNT(*) AS n FROM group_participation WHERE initialized_at IS NOT NULL",
              );
              return checked > 0 ? checked : null;
            },
            120_000,
            "a group participation check to answer",
          );
        }

        await waitFor(
          async () => {
            const result = await runCli(
              [
                "sql",
                "--query",
                "SELECT COUNT(*) AS n FROM sync_jobs WHERE job_type = 'initial_load' AND status = 'completed'",
              ],
              cli(),
            );
            const payload = result.json as Envelope<{
              rows: Array<{ n: number }>;
            }>;
            const count = payload?.data?.rows?.[0]?.n ?? 0;
            return count > 0 ? count : null;
          },
          90_000,
          "a completed initial_load job",
        );

        const status = await runCliSuccess(["status"], cli());
        expect(status.json).toMatchObject({
          success: true,
          data: {
            daemon: {
              status: "running",
              version: VERSION,
              version_mismatch: false,
            },
            sync: { failed_jobs: expect.any(Number) },
            cli_version: VERSION,
          },
        });

        await waitFor(
          async () => {
            const result = await runCli(
              [
                "sql",
                "--query",
                "SELECT COUNT(*) AS n FROM sync_jobs WHERE status IN ('pending', 'running')",
              ],
              cli(),
            );
            const payload = result.json as Envelope<{
              rows: Array<{ n: number }>;
            }>;
            const count = payload?.data?.rows?.[0]?.n ?? 0;
            return count > 0 ? count : null;
          },
          30_000,
          "queued sync jobs",
        );

        const stop = await runCliSuccess(["daemon", "stop"], cli());
        expect(stop.json).toMatchObject({ success: true });
        expect(await daemon.exited).toBe(0);
        await Promise.all([logs.done, errors.done]);
        expect(logs.text.match(/Received SIGTERM/g)).toHaveLength(1);
        expect(logs.text).not.toMatch(
          /updates loop encountered error|failed to write pending updates|Database has closed|closed database/,
        );
        expect(errors.text).not.toMatch(
          /Failed to close client|Database has closed|closed database/,
        );
        const running = await runCliSuccess(
          ["sql", "--query", "SELECT COUNT(*) AS n FROM sync_jobs WHERE status = 'running'"],
          cli(),
        );
        expect((running.json as Envelope<{ rows: Array<{ n: number }> }>).data.rows[0]?.n).toBe(0);
        expect(logs.text).not.toMatch(/DaemonStopError|AbortError/);
        expect(errors.text).not.toMatch(/DaemonStopError|AbortError/);
      } finally {
        daemon.kill();
      }
    },
    DAEMON_TEST_TIMEOUT_MS,
  );
});
