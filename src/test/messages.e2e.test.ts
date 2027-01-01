import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { chatRow } from "./cache-db.test-utils";
import { FAKE_CLIENT_CLI, FAKE_HISTORY_ENV } from "./fake-client-cli.test-utils";
import { fakeDialog } from "./fake-dialogs.test-utils";
import { range } from "./fake-history.test-utils";
import { LEGACY } from "./legacy-cache.test-utils";
import { roundMessage, videoMessage, voiceMessage } from "./media-messages.test-utils";
import { takePartIn } from "./participation.test-utils";
import { assertPeerIdInvariants } from "./peer-id-invariants.test-utils";
import { photoMessage } from "./photo-message.test-utils";
import { cell, plain, REPORT_BLOCKS, REPORT_TEXT, richTlMessage } from "./rich-message.test-utils";
import { seedInChild } from "./seed-in-child.test-utils";
import { dialogToCacheInput } from "../commands/chats/helpers";
import { parseRawMessage } from "../daemon/sync-worker-real-helpers";
import { createChatsCache } from "../db/chats-cache";
import { createHistoryRanges } from "../db/history-ranges";
import { createMessagesCache } from "../db/messages-cache";
import { PEER_ID_USER_VERSION } from "../db/peer-id-migration";
import { createUsersCache } from "../db/users-cache";
import type { MessageSearchItem } from "../types";
import { extractAttachment } from "../utils/attachment";
import { toRawJson } from "../utils/raw-json";
import { toPeerIdFromRawPeer } from "../utils/telegram-peer-ids";
import { NO_CREDENTIALS, runCli, runCliSuccess, runShellCommand } from "./cli.test-utils";
import { createTestEnvironment, type TestEnvironment } from "./e2e-setup.test-utils";

describe("E2E: Messages Search", () => {
  let env: TestEnvironment;

  beforeEach(() => {
    env = createTestEnvironment("messages-search");
    env.initDatabase();
    env.seedAccounts([{ phone: "+1111111111", name: "Test Account", is_active: true }]);

    seedCacheData(env.openCacheDb(1));
  });

  afterEach(() => {
    env.cleanup();
  });

  it("gives a filtered hit its sender username", async () => {
    const result = await runCliSuccess(
      ["messages", "search", "--query", "hello", "--chat", "@teamchat", "--sender", "@alice"],
      env.getCliOptions(),
    );

    const response = result.json as {
      data: {
        results: Array<{
          sender: { username: string | null };
        }>;
      };
    };

    expect(response.data.results[0]?.sender.username).toBe("alice");
  });

  async function search(...args: string[]) {
    const result = await runCliSuccess(["messages", "search", ...args], env.getCliOptions());
    return (result.json as { data: { results: MessageSearchItem[] } }).data.results;
  }

  it("returns the chat of a supergroup message", async () => {
    const results = await search("--query", "hello");
    const hit = results.find((item) => item.chatId === TEAM_CHAT_ID);

    expect(hit?.chat).toEqual({
      id: TEAM_CHAT_ID,
      title: "Team Chat",
      username: "teamchat",
      type: "supergroup",
    });

    const filtered = await search("--query", "hello", "--chat", "@teamchat");
    expect(filtered.map((item) => [item.chatId, item.messageId])).toEqual([[TEAM_CHAT_ID, 1]]);
  });

  it("names the sender of each result", async () => {
    const results = await search("--query", "hello");

    const fromAlice = results.filter((item) => item.fromId === ALICE_ID);
    expect(fromAlice.map((item) => item.sender.firstName)).toEqual(["Alice", "Alice"]);
    expect(results.find((item) => item.chatId === NEWS_ID)?.fromId).toBe(NEWS_ID);
  });

  it("prints each chat under the ID that tg chats list prints", async () => {
    const list = await runCliSuccess(["chats", "list"], env.getCliOptions());
    const listed = (list.json as { data: { items: Array<{ id: number; type: string }> } }).data
      .items;
    const results = await search("--query", "hello");

    expect(listed.map((chat) => chat.type).sort()).toEqual([
      "channel",
      "group",
      "private",
      "supergroup",
    ]);
    for (const chat of listed) {
      const hit = results.find((item) => item.chat.type === chat.type);
      expect([hit?.chatId, hit?.chat.id]).toEqual([chat.id, chat.id]);
    }
  });

  it("finds a message by the title of its chat", async () => {
    const results = await search("--query", "Book Club");

    expect(results.map((item) => [item.chatId, item.text])).toEqual([[BOOK_CLUB_ID, "hello club"]]);
  });
});

describe("E2E: Messages Search on a cache from 0.2.0", () => {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-search-legacy");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", name: "Test Account", is_active: true }]);
    seedInChild(join(env.dataDir, "cache.db"), "legacySharedCache");
  });

  afterAll(() => {
    env.cleanup();
  });

  const options = () => ({
    env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
  });

  async function search(query: string) {
    const result = await runCliSuccess(["messages", "search", "--query", query], options());
    return (result.json as { data: { results: MessageSearchItem[] } }).data.results;
  }

  it("shows group and channel titles on the first run", async () => {
    const results = await search("hello");

    expect(results.map((item) => [item.chatId, item.chat.title, item.chat.type])).toEqual(
      expect.arrayContaining([
        [LEGACY.teamChat.marked, "Team Chat", "supergroup"],
        [LEGACY.bookClub.marked, "Book Club", "group"],
        [LEGACY.news.marked, "Example News", "channel"],
        [LEGACY.alice.id, "Alice Able", "private"],
      ]),
    );
    expect(results).toHaveLength(4);
  });

  it("lists the chats under their marked IDs", async () => {
    const list = await runCliSuccess(["chats", "list"], options());
    const ids = (list.json as { data: { items: Array<{ id: number }> } }).data.items;

    expect(ids.map((chat) => chat.id).sort()).toEqual(
      [LEGACY.alice.id, LEGACY.teamChat.marked, LEGACY.bookClub.marked, LEGACY.news.marked].sort(),
    );
  });

  it("prints a channel that posts as itself under its marked ID", async () => {
    const [hit] = await search("weekly digest");

    expect(hit).toMatchObject({
      fromId: LEGACY.senderChannel.marked,
      sender: { id: LEGACY.senderChannel.marked, firstName: null },
    });
  });

  it("joins every cached message to its chat in SQL", async () => {
    const result = await runCliSuccess(
      [
        "sql",
        "--query",
        "SELECT COUNT(DISTINCT m.chat_id) AS orphans FROM messages_cache m LEFT JOIN chats_cache c ON c.chat_id = CAST(m.chat_id AS TEXT) WHERE c.chat_id IS NULL",
      ],
      options(),
    );

    expect(result.json).toMatchObject({ data: { rows: [{ orphans: 0 }] } });
    expect(existsSync(join(env.dataDir, "cache.db"))).toBe(false);

    const db = new Database(env.cachePath(1));
    try {
      expect(db.query("PRAGMA user_version").get()).toEqual({
        user_version: PEER_ID_USER_VERSION,
      });
      assertPeerIdInvariants(db);
    } finally {
      db.close();
    }
  });
});

const TEAM_CHAT_PEER = { _: "peerChannel", channelId: 1234567890 } as const;
const BOOK_CLUB_PEER = { _: "peerChat", chatId: 4242 } as const;
const NEWS_PEER = { _: "peerChannel", channelId: 2222222222 } as const;
const ALICE_PEER = { _: "peerUser", userId: 10 } as const;
const BOB_PEER = { _: "peerUser", userId: 11 } as const;

function syncedMessage(
  peer: Parameters<typeof toPeerIdFromRawPeer>[0] & object,
  id: number,
  text: string,
  from?: typeof ALICE_PEER | typeof BOB_PEER,
) {
  return parseRawMessage(
    {
      _: "message",
      id,
      peerId: peer,
      ...(from ? { fromId: from } : {}),
      message: text,
      date: Math.floor(Date.now() / 1000) - 3600 + id * 60,
    },
    toPeerIdFromRawPeer(peer)!,
  )!;
}

function seedCacheData(db: Database) {
  const now = Date.now();
  const usersCache = createUsersCache(db);

  usersCache.upsert({
    user_id: "10",
    username: "alice",
    first_name: "Alice",
    last_name: "Able",
    fetched_at: now,
    raw_json: "{}",
  });

  usersCache.upsert({
    user_id: "11",
    username: "bob",
    first_name: "Bob",
    last_name: "Baker",
    fetched_at: now,
    raw_json: "{}",
  });

  createChatsCache(db).upsertMany(
    [
      fakeDialog({
        kind: "supergroup",
        id: 1234567890,
        title: "Team Chat",
        username: "teamchat",
        membersCount: 3,
      }),
      fakeDialog({ kind: "group", id: 4242, title: "Book Club" }),
      fakeDialog({
        kind: "channel",
        id: 2222222222,
        title: "Example News",
        username: "examplenews",
      }),
      fakeDialog({ kind: "user", id: 10, title: "Alice Able" }),
    ].map(dialogToCacheInput),
  );

  takePartIn(db, -4242, -1001234567890);

  createMessagesCache(db).upsertBatch([
    syncedMessage(TEAM_CHAT_PEER, 1, "hello team", ALICE_PEER),
    {
      ...syncedMessage(TEAM_CHAT_PEER, 2, "hello deleted", BOB_PEER),
      is_deleted: true,
    },
    syncedMessage(BOOK_CLUB_PEER, 3, "hello club", BOB_PEER),
    syncedMessage(NEWS_PEER, 4, "hello subscribers"),
    syncedMessage(ALICE_PEER, 5, "hello from Alice"),
  ]);
}

interface ListData {
  chatId: number;
  items: MessageSearchItem[];
  limit: number;
  before: number | null;
  after: number | null;
  nextBefore: number | null;
  nextAfter: number | null;
  source: "cache" | "api";
  stale: boolean;
}

interface ErrorData {
  success: false;
  error: { code: string; message: string };
}

const SELF_ID = 999;
const SECOND_SELF_ID = 998;
const SECOND_ACCOUNT_ID = 2;
const ALICE_ID = 10;
const TEAM_CHAT_ID = -1001234567890;
const BOOK_CLUB_ID = -4242;
const NEWS_ID = -1002222222222;
const BOB_ID = 11;
const NEW_DM_ID = 7_000_000_001;

function useSeededHistory(name: string) {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment(name);
    env.initDatabase();
    env.seedAccounts([
      {
        phone: "+15550000000",
        user_id: SELF_ID,
        name: "Test Account",
        is_active: true,
      },
      {
        phone: "+15550000001",
        user_id: SECOND_SELF_ID,
        name: "Second Account",
        is_active: false,
      },
    ]);

    seedHistory(env.openCacheDb(1));
    seedSecondAccount(env.openCacheDb(SECOND_ACCOUNT_ID));
  });

  afterAll(() => {
    env.cleanup();
  });

  return () => ({ env: { ...env.getCliOptions().env, ...NO_CREDENTIALS } });
}

describe("E2E: Messages List", () => {
  const options = useSeededHistory("messages-list");

  async function list(...args: string[]) {
    const result = await runCliSuccess(["messages", "list", ...args], options());
    return (result.json as { data: ListData }).data;
  }

  async function ids(...args: string[]) {
    return (await list(...args)).items.map((item) => item.messageId);
  }

  async function listFailure(...args: string[]) {
    const result = await runCli(["messages", "list", ...args], options());
    return { exitCode: result.exitCode, json: result.json as ErrorData };
  }

  it("pages back with --before until the page is empty", async () => {
    const pages = [await ids("--chat", "@alice", "--limit", "3")];
    let data = await list("--chat", "@alice", "--limit", "3", "--before", "5");
    pages.push(data.items.map((item) => item.messageId));
    expect(pages[1]).toEqual([4, 3, 2]);

    data = await list("--chat", "@alice", "--limit", "3", "--before", String(data.nextBefore));
    pages.push(data.items.map((item) => item.messageId));
    expect(pages[2]).toEqual([1]);

    const end = await list("--chat", "@alice", "--limit", "3", "--before", "1");
    expect(end.items).toEqual([]);
    expect(end.source).toBe("cache");
    expect(end.nextBefore).toBeNull();

    expect(pages.flat().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("asks Telegram with --fresh even when the cache holds the page", async () => {
    expect((await list("--chat", "@alice")).source).toBe("cache");

    const { exitCode, json } = await listFailure("--chat", "@alice", "--fresh");

    expect(exitCode).toBe(3);
    expect(json.error.code).toBe("INVALID_ARGS");
    expect(json.error.message).toContain("TELEGRAM_API_ID");
  });

  it("reads Saved Messages of the account that --account selects", async () => {
    const data = await list("--chat", "me", "--account", String(SECOND_ACCOUNT_ID));

    expect(data.chatId).toBe(SECOND_SELF_ID);
    expect(data.items.map((item) => item.messageId)).toEqual([5]);
  });

  it("skips deleted messages unless --includeDeleted", async () => {
    expect(await ids("--chat", "@alice")).not.toContain(8);

    const data = await list("--chat", "@alice", "--includeDeleted", "--limit", "3");
    expect(data.items.map((item) => item.messageId)).toEqual([8, 7, 6]);
    expect(data.items[0]?.isDeleted).toBe(true);
  });

  it("prints exactly the items that messages search prints", async () => {
    const listed = await list("--chat", "@teamchat");
    const search = await runCliSuccess(["messages", "search", "--query", "pineapple"], options());
    const [hit] = (search.json as { data: { results: MessageSearchItem[] } }).data.results;

    expect(hit).toBeDefined();
    expect(listed.items.find((item) => item.messageId === 2)).toEqual(hit!);
  });

  it.each(["--before 2147483648", "--after 5 --before 5"])(
    "rejects %p with INVALID_ARGS",
    async (flags) => {
      const { exitCode, json } = await listFailure("--chat", "@alice", ...flags.split(" "));
      expect(exitCode).toBe(3);
      expect(json.error.code).toBe("INVALID_ARGS");
      expect(json.error.message).not.toContain("TELEGRAM_API_ID");
      expect(json.error.message).toMatch(
        /^Invalid --(limit|before|after):|must be smaller than --before/,
      );
    },
  );

  it.each(["--chat=", "--chat=-12.5"])(
    "rejects the malformed chat %p with INVALID_ARGS",
    async (flag) => {
      const result = await runCli(["messages", "list", flag], options());
      const json = result.json as ErrorData;

      expect(result.exitCode).toBe(3);
      expect(json.error.code).toBe("INVALID_ARGS");
      expect(json.error.message).toStartWith("Invalid --chat:");
    },
  );
});

interface GetData {
  chatId: number;
  message: MessageSearchItem;
  newer: MessageSearchItem[];
  older: MessageSearchItem[];
  source: "cache" | "api";
  stale: boolean;
}

describe("E2E: Messages Get", () => {
  const options = useSeededHistory("messages-get");

  async function get(...args: string[]) {
    const result = await runCliSuccess(["messages", "get", ...args], options());
    return (result.json as { data: GetData }).data;
  }

  function ids(items: MessageSearchItem[]) {
    return items.map((item) => item.messageId);
  }

  async function getFailure(...args: string[]) {
    const result = await runCli(["messages", "get", ...args], options());
    return { exitCode: result.exitCode, json: result.json as ErrorData };
  }

  it("serves the context the cache holds when Telegram cannot be asked", async () => {
    const data = await get("--chat", "@alice", "--id", "7", "--context", "2");

    expect(data.message.messageId).toBe(7);
    expect(data.newer).toEqual([]);
    expect(ids(data.older)).toEqual([6, 5]);
    expect(data.source).toBe("cache");
  });

  it("asks Telegram with --fresh even when the message is cached", async () => {
    expect((await get("--chat", "@alice", "--id", "4")).source).toBe("cache");

    const { exitCode, json } = await getFailure("--chat", "@alice", "--id", "4", "--fresh");

    expect(exitCode).toBe(3);
    expect(json.error.code).toBe("INVALID_ARGS");
    expect(json.error.message).toContain("TELEGRAM_API_ID");
  });

  it("returns no context by default", async () => {
    const data = await get("--chat", "@alice", "--id", "4");

    expect(data.message.messageId).toBe(4);
    expect(data.newer).toEqual([]);
    expect(data.older).toEqual([]);
  });

  it("prints the same item as tg messages list", async () => {
    const data = await get("--chat", "-1001234567890", "--id", "2");
    const listed = await runCliSuccess(["messages", "list", "--chat", "@teamchat"], options());
    const items = (listed.json as { data: ListData }).data.items;

    expect(data.chatId).toBe(TEAM_CHAT_ID);
    expect(data.message).toEqual(items.find((item) => item.messageId === 2)!);
  });

  it.each(["--id 0", "--id 4 --context 50"])("rejects %p with INVALID_ARGS", async (flags) => {
    const { exitCode, json } = await getFailure("--chat", "@alice", ...flags.split(" "));
    expect(exitCode).toBe(3);
    expect(json.error.code).toBe("INVALID_ARGS");
    expect(json.error.message).not.toContain("TELEGRAM_API_ID");
    expect(json.error.message).toMatch(/^Invalid --(id|context):/);
  });
});

const LAKE_CLUB_RAW_ID = 1_555_000_001;
const LAKE_CLUB_ID = -1_001_555_000_001;

describe("E2E: Message attachments", () => {
  const peerId = { _: "peerChannel" as const, channelId: LAKE_CLUB_RAW_ID };
  const text = {
    _: "message",
    id: 1,
    peerId,
    date: 1_760_000_001,
    message: "welcome to the lake club",
  };
  const photo = photoMessage(peerId, 2);
  const video = { ...videoMessage(peerId, 3), message: "the lake at dawn" };
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-attachments");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: SELF_ID, is_active: true }]);
    const db = env.openCacheDb(1);
    createChatsCache(db).upsertMany([
      dialogToCacheInput(
        fakeDialog({
          kind: "supergroup",
          id: LAKE_CLUB_RAW_ID,
          title: "Lake Club",
          username: "lakeclub",
        }),
      ),
    ]);
    const [textInput, photoInput, videoInput] = [text, photo, video].map((raw) =>
      parseRawMessage(raw, LAKE_CLUB_ID)!,
    );
    takePartIn(db, LAKE_CLUB_ID);
    createMessagesCache(db).upsertBatch([
      textInput!,
      photoInput!,
      {
        ...videoInput!,
        message_type: "document",
        raw_json: JSON.stringify(video),
      },
    ]);
    db.run("DELETE FROM message_attachments WHERE message_id = 3");
    createHistoryRanges(db).add(LAKE_CLUB_ID, { low: 1, high: 3 });
  });

  afterAll(() => {
    env.cleanup();
  });

  const options = () => ({
    env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
  });

  it("gives every listed message its attachment, older rows included", async () => {
    const result = await runCliSuccess(["messages", "list", "--chat", "@lakeclub"], options());
    const { items, source } = (result.json as { data: ListData }).data;

    expect(source).toBe("cache");
    expect(items.map((item) => [item.messageId, item.attachment])).toEqual([
      [3, extractAttachment(video)],
      [2, extractAttachment(photo)],
      [1, null],
    ]);
    expect(items[0]?.attachment).toMatchObject({
      kind: "video",
      fileName: "example-lake.mp4",
      mimeType: "video/mp4",
      size: 4_000_000,
      duration: 12.5,
      width: 1280,
      height: 720,
    });
  });
});

const PIER_CLUB_RAW_ID = 1_555_000_003;
const PIER_CLUB_ID = -1_001_555_000_003;
const DOCK_CLUB_RAW_ID = 1_555_000_004;
const DOCK_CLUB_ID = -1_001_555_000_004;
const PIER_START = Date.UTC(2025, 9, 10) / 1000;

type FilteredListData = ListData & {
  complete: boolean;
  missing: Array<"history" | "types">;
  missingBefore: number | null;
  suggestion: string | null;
};

interface FilteredAnswer {
  data: FilteredListData;
  next?: Array<{ command: string; why: string }>;
}

describe("E2E: Messages List filters", () => {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-list-filters");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: SELF_ID, is_active: true }]);
    const db = env.openCacheDb(1);
    takePartIn(db, PIER_CLUB_ID, DOCK_CLUB_ID);
    createChatsCache(db).upsertMany(
      [
        fakeDialog({
          kind: "supergroup",
          id: PIER_CLUB_RAW_ID,
          title: "Pier Club",
          username: "pierclub",
        }),
        fakeDialog({
          kind: "supergroup",
          id: DOCK_CLUB_RAW_ID,
          title: "Dock Club",
          username: "dockclub",
        }),
      ].map(dialogToCacheInput),
    );

    const pier = { _: "peerChannel" as const, channelId: PIER_CLUB_RAW_ID };
    const kinds = "voice round text video voice photo round text voice video round voice";
    const pierMessages = kinds.split(" ").map((kind, index) => {
      const id = index + 1;
      const date = PIER_START + index * 12 * 3600;
      const raw =
        kind === "voice"
          ? voiceMessage(pier, id)
          : kind === "round"
            ? roundMessage(pier, id)
            : kind === "video"
              ? videoMessage(pier, id)
              : kind === "photo"
                ? photoMessage(pier, id)
                : { _: "message", id, peerId: pier, message: `note ${id}` };
      return parseRawMessage({ ...raw, date }, PIER_CLUB_ID)!;
    });

    const dock = { _: "peerChannel" as const, channelId: DOCK_CLUB_RAW_ID };
    const now = Math.floor(Date.now() / 1000);
    const dockMessages = range(41, 62).map((id) => {
      const date = now - (62 - id) * 3600;
      const raw =
        id % 5 === 0
          ? voiceMessage(dock, id)
          : { _: "message", id, peerId: dock, message: `note ${id}` };
      return parseRawMessage({ ...raw, date }, DOCK_CLUB_ID)!;
    });

    createMessagesCache(db).upsertBatch([...pierMessages, ...dockMessages]);
    createHistoryRanges(db).add(PIER_CLUB_ID, { low: 1, high: 12 });
    createHistoryRanges(db).add(DOCK_CLUB_ID, { low: 41, high: 60 });
  });

  afterAll(() => {
    env.cleanup();
  });

  const options = () => ({
    env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
  });

  async function answer(...args: string[]) {
    const result = await runCliSuccess(["messages", "list", ...args], options());
    return result.json as FilteredAnswer;
  }

  async function list(...args: string[]) {
    return (await answer(...args)).data;
  }

  const ids = (data: ListData) => data.items.map((item) => item.messageId);
  const WINDOW = ["--since", "2025-10-12T00:00Z", "--until", "2025-10-14T00:00Z"];

  it("takes several types, round video messages among them", async () => {
    const data = await list("--chat", "@pierclub", "--type", "voice,round");

    expect(ids(data)).toEqual([12, 11, 9, 7, 5, 2, 1]);
    expect(await list("--chat", "@pierclub", "--type", "voice", "--type", "round")).toEqual(data);
    expect(ids(await list("--chat", "@pierclub", "--type", "video"))).toEqual([11, 10, 7, 4, 2]);
  });

  it("combines type and date", async () => {
    const data = await list("--chat", "@pierclub", "--type", "voice,round", ...WINDOW);

    expect(ids(data)).toEqual([7, 5]);
    expect(data.complete).toBe(true);
  });

  it("pages through the filtered list with the cursors", async () => {
    const filter = ["--chat", "@pierclub", "--type", "voice,round", "--limit", "3"];

    const back: number[][] = [];
    let before: string | undefined;
    for (;;) {
      const data = await list(...filter, ...(before ? ["--before", before] : []));
      expect(data.complete).toBe(true);
      if (data.items.length === 0) break;
      back.push(ids(data));
      before = String(data.nextBefore);
    }
    expect(back).toEqual([[12, 11, 9], [7, 5, 2], [1]]);
  });

  it("keeps a full page in place when a video note may be missing in either direction", async () => {
    const chatId = 7_000_000_207;
    const db = env.openCacheDb(1);
    const messages = createMessagesCache(db);
    const videoNote = (id: number) =>
      parseRawMessage(roundMessage({ _: "peerUser", userId: chatId }, id), chatId)!;
    messages.upsertBatch([videoNote(2), { ...videoNote(3), raw_json: "{}" }, videoNote(4)]);
    createHistoryRanges(db).add(chatId, { low: 1, high: 4 });

    const filter = ["--chat", String(chatId), "--type", "round", "--limit", "1"];
    const windows = [
      { cursor: "--before=4", known: 2 },
      { cursor: "--after=2", known: 4 },
    ];
    for (const { cursor, known } of windows) {
      const { data, next } = await answer(...filter, cursor);
      expect(ids(data)).toEqual([known]);
      expect(data).toMatchObject({
        complete: false,
        missing: ["types"],
        nextBefore: known,
        nextAfter: known,
      });
      expect(data.suggestion).toContain("--before=4 --fresh");
      expect(next).toBeUndefined();
    }

    messages.upsert(videoNote(3));
    for (const { cursor } of windows) {
      const { data, next } = await answer(...filter, cursor);
      expect(ids(data)).toEqual([3]);
      expect(data.complete).toBe(true);
      expect(next).toHaveLength(1);
    }
  });

  it("says the page is incomplete where the cache has gaps", async () => {
    const voices = await answer("--chat", "@dockclub", "--type", "voice");
    expect(ids(voices.data)).toEqual([60, 55, 50, 45]);
    expect(voices.data).toMatchObject({
      complete: false,
      missing: ["history"],
      missingBefore: null,
    });
    expect(voices.next?.map((n) => n.command)).toEqual([
      "tg messages list --chat=@dockclub --limit=100 --fresh",
      "tg messages list --chat=@dockclub --type=voice",
    ]);

    const twoDays = ["--chat", "@dockclub", "--since", "2d", "--until", "90m"];
    const all = await answer(...twoDays, "--limit", "50");
    expect(ids(all.data)).toEqual(range(41, 60).reverse());
    expect(all.data).toMatchObject({ complete: false, missingBefore: 41 });
    expect(all.next?.[0]?.command).toBe(
      "tg messages list --chat=@dockclub --limit=100 --before=41 --fresh",
    );

    const full = await list(...twoDays, "--limit", "20");
    expect(full).toMatchObject({ complete: true, nextBefore: 41 });
    const next = await list(...twoDays, "--before", "41");
    expect(next).toMatchObject({
      items: [],
      complete: false,
      missingBefore: 41,
    });

    const halfDay = await list("--chat", "@dockclub", "--since", "750m", "--until", "90m");
    expect(ids(halfDay)).toEqual(range(50, 60).reverse());
    expect(halfDay).toMatchObject({ complete: false, missingBefore: 41 });
  });

  it("says when search --type may miss messages still being typed", async () => {
    const search = async (...args: string[]) =>
      (
        await runCliSuccess(
          ["messages", "search", "--query", "note", "--chat", "@pierclub", "--count", ...args],
          options(),
        )
      ).json as {
        data: { count: number; typesPending: boolean; suggestion: string | null };
        next?: Array<{ command: string; why: string }>;
      };

    expect((await search("--type", "text")).data).toMatchObject({
      count: 2,
      typesPending: false,
    });
    const db = env.openCacheDb(1);
    db.run("UPDATE cache_migrations SET state = 'pending' WHERE name = 'messages_raw_json_v2'");
    try {
      const pending = await search("--type", "text");
      expect(pending.data.typesPending).toBe(true);
      expect(pending.next?.[0]?.command).toBe("tg db migrate");
      expect((await search()).data.typesPending).toBe(false);
    } finally {
      db.run("UPDATE cache_migrations SET state = 'done' WHERE name = 'messages_raw_json_v2'");
    }

    createMessagesCache(db).upsertBatch([
      {
        chat_id: PIER_CLUB_ID,
        message_id: 13,
        from_id: null,
        text: "note 13",
        message_type: "document",
        has_media: true,
        date: PIER_START + 13 * 12 * 3600,
        raw_json: "{}",
      },
    ]);
    try {
      const awaiting = await search("--type", "round");
      expect(awaiting.data.typesPending).toBe(true);
    } finally {
      db.run("DELETE FROM messages_cache WHERE chat_id = ? AND message_id = 13", [PIER_CLUB_ID]);
    }
  });

  it("rejects --type with --fresh", async () => {
    const result = await runCli(
      ["messages", "list", "--chat", "@pierclub", "--type", "voice", "--fresh"],
      options(),
    );

    expect(result.exitCode).toBe(3);
    const json = result.json as ErrorData;
    expect(json.error.code).toBe("INVALID_ARGS");
    expect(json.error.message).toContain("--fresh");
  });

  it("refuses search --fresh, as search reads only the cache", async () => {
    const result = await runCli(
      ["messages", "search", "--query", "note", "--type", "voice", "--fresh"],
      options(),
    );

    expect(result.exitCode).toBe(3);
    const { error } = result.json as ErrorData & { error: { suggestion?: string } };
    expect(error.code).toBe("INVALID_ARGS");
    expect(error.message).toContain("reads only the cache");
    expect(error.suggestion).toContain("tg messages list --chat <chat> --fresh");
  });
});

const QUAY_CLUB_RAW_ID = 1_555_000_005;
const QUAY_CLUB_ID = -1_001_555_000_005;

describe("E2E: Messages List filters offline and on another account", () => {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-list-filters-accounts");
    env.initDatabase();
    env.seedAccounts([
      { phone: "+15550000000", user_id: SELF_ID, is_active: true },
      { phone: "+15550000001", user_id: SELF_ID + 1, is_active: false },
    ]);
    env.openCacheDb(1);
    const db = env.openCacheDb(2);
    takePartIn(db, QUAY_CLUB_ID);
    createChatsCache(db).upsert(chatRow(QUAY_CLUB_ID, "supergroup", { username: "quayclub" }));
    const quay = { _: "peerChannel" as const, channelId: QUAY_CLUB_RAW_ID };
    createMessagesCache(db).upsertBatch(
      [...range(1, 10), 21].map((id) =>
        parseRawMessage(
          {
            ...(id % 5 === 0 || id === 21
              ? voiceMessage(quay, id)
              : { _: "message", id, peerId: quay, message: `note ${id}` }),
            date: PIER_START + id * 60,
          },
          QUAY_CLUB_ID,
        )!,
      ),
    );
    createHistoryRanges(db).add(QUAY_CLUB_ID, { low: 1, high: 10 });
  });

  afterAll(() => {
    env.cleanup();
  });

  const offline = (allowed?: string) => ({
    env: {
      ...env.getCliOptions().env,
      ...NO_CREDENTIALS,
      TELEGRAM_SYNC_CLI_ALLOWED_CHATS: allowed,
    },
  });

  async function list(...args: string[]) {
    const result = await runCliSuccess(["messages", "list", "--account", "2", ...args], offline());
    return result.json as FilteredAnswer;
  }

  it.each([undefined, "@quayclub", String(QUAY_CLUB_ID)])(
    "reads a chat by a cached username without credentials, allowedChats %p",
    async (allowed) => {
      const voices = ["--chat", "@quayclub", "--type", "voice", "--before", "11"];
      const result = await runCliSuccess(
        ["messages", "list", "--account", "2", ...voices],
        offline(allowed),
      );
      const { data } = result.json as FilteredAnswer;
      expect(data.items.map((item) => item.messageId)).toEqual([10, 5]);
      expect(data.complete).toBe(true);

      const search = await runCliSuccess(
        ["messages", "search", "--query", "note", "--chat", "@quayclub", "--account", "2"],
        offline(allowed),
      );
      expect((search.json as { data: { total: number } }).data.total).toBeGreaterThan(0);
    },
  );

  it("refuses a chat outside allowedChats without credentials", async () => {
    const result = await runCli(
      ["messages", "list", "--account", "2", "--chat", "@quayclub", "--type", "voice"],
      offline("-1001555000999"),
    );

    expect(result.exitCode).toBe(1);
    expect((result.json as ErrorData).error.code).toBe("CHAT_NOT_ALLOWED");
  });

  it("explains a name the cache can't resolve and takes the numeric ID", async () => {
    const result = await runCli(
      ["messages", "list", "--account", "2", "--chat", "@nobodycached", "--type", "voice"],
      offline(),
    );

    expect(result.exitCode).toBe(3);
    const { error } = result.json as ErrorData & { error: { suggestion?: string } };
    expect(error).toMatchObject({ code: "INVALID_ARGS", details: { chat: "@nobodycached" } });
    expect(error.message).toContain("@nobodycached is not in the cache");
    expect(error.suggestion).toContain("numeric ID");
  });

  it("points to allowedChats when a configured name is missing from the cache", async () => {
    const result = await runCli(
      ["messages", "search", "--account", "2", "--query", "note"],
      offline("@nobodycached"),
    );

    expect(result.exitCode).toBe(3);
    const { error } = result.json as ErrorData & { error: { suggestion?: string } };
    expect(error).toMatchObject({ code: "INVALID_ARGS", details: { chat: "@nobodycached" } });
    expect(error.suggestion).toContain("allowedChats");
  });

  it("suggests the migration of its own account while types are pending", async () => {
    const db = env.openCacheDb(2);
    db.run("UPDATE cache_migrations SET state = 'pending' WHERE name = 'messages_raw_json_v2'");
    try {
      const { data, next } = await list("--chat", "@quayclub", "--type", "voice", "--before", "11");
      expect(data).toMatchObject({ complete: false, missing: ["types"] });
      expect(next?.map((n) => n.command)).toEqual([
        "tg db migrate --account=2",
        "tg messages list --chat=@quayclub --before=11 --type=voice --account=2",
      ]);
    } finally {
      db.run("UPDATE cache_migrations SET state = 'done' WHERE name = 'messages_raw_json_v2'");
    }
  });
});

const SHORE_ID = 7_000_000_201;
const REEF_ID = 7_000_000_202;
const COVE_ID = 7_000_000_203;
const BAY_ID = 7_000_000_204;
const CAPE_ID = 7_000_000_205;
const DUNE_ID = 7_000_000_206;

describe("E2E: Messages List filters, filled from Telegram", () => {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-list-filters-fill");
    env.initDatabase();
    env.seedAccounts([
      { phone: "+15550000000", user_id: SELF_ID, is_active: true },
      { phone: "+15550000001", user_id: SELF_ID + 1, is_active: false },
    ]);
    env.openCacheDb(1);
    const db = env.openCacheDb(2);
    const chats = createChatsCache(db);
    const dms: Array<[number, number | null, number[]]> = [
      [SHORE_ID, 30, [1, 10]],
      [REEF_ID, null, [1, 10]],
      [COVE_ID, 30, []],
      [BAY_ID, null, []],
      [CAPE_ID, 30, range(1, 10)],
      [DUNE_ID, 3, [1, 3]],
    ];
    for (const [chatId, top, ids] of dms) {
      chats.upsert(chatRow(chatId, "private", { last_message_id: top }));
      createMessagesCache(db).upsertBatch(
        ids.map((id) =>
          parseRawMessage(
            {
              _: "message",
              id,
              peerId: { _: "peerUser", userId: chatId },
              message: `note ${id}`,
              date: PIER_START + id * 60,
            },
            chatId,
          )!,
        ),
      );
      if (ids.length > 0) createHistoryRanges(db).add(chatId, { low: 1, high: Math.max(...ids) });
    }
    db.run(
      "INSERT INTO chat_sync_state (chat_id, chat_type, top_message_id) VALUES (?, 'private', 30)",
      [REEF_ID],
    );
    createMessagesCache(db).upsertBatch([
      {
        chat_id: DUNE_ID,
        message_id: 2,
        from_id: null,
        text: "orbit",
        message_type: "video",
        has_media: true,
        date: PIER_START + 2 * 60,
        raw_json: "{}",
      },
    ]);
  });

  afterAll(() => {
    env.cleanup();
  });

  async function run(command: string, serverIds: number[]) {
    const result = await runShellCommand(command, {
      env: { ...env.getCliOptions().env, [FAKE_HISTORY_ENV]: serverIds.join(",") },
      entry: FAKE_CLIENT_CLI,
    });
    expect(result.exitCode).toBe(0);
    return result.json as FilteredAnswer;
  }

  async function fillAndRepeat(command: string, serverIds: number[], fill: string) {
    const first = await run(command, serverIds);
    expect(first.data.complete).toBe(false);
    expect(first.next?.map((n) => n.command)).toEqual([fill, command]);

    await run(fill, serverIds);
    const repeated = await run(command, serverIds);
    expect(repeated.data).toMatchObject({ complete: true, missing: [], suggestion: null });
    expect(repeated.next ?? []).toEqual([]);
    return repeated.data;
  }

  it.each([
    ["the dialog list", SHORE_ID],
    ["the sync state", REEF_ID],
  ])(
    "settles an empty gap in one fetch when only %s knows a newer message",
    async (_name, chat) => {
      const data = await fillAndRepeat(
        `tg messages list --chat=${chat} --before=21 --type=text --account=2`,
        [1, 10, 30],
        `tg messages list --chat=${chat} --limit=100 --before=21 --fresh --account=2`,
      );

      expect(data.items.map((item) => item.messageId)).toEqual([10, 1]);
    },
  );

  it("settles a gap below --before that Telegram shows empty", async () => {
    const data = await fillAndRepeat(
      `tg messages list --chat=${COVE_ID} --before=21 --type=text --account=2`,
      [30],
      `tg messages list --chat=${COVE_ID} --limit=100 --before=21 --fresh --account=2`,
    );

    expect(data.items).toEqual([]);
  });

  it("settles a chat that Telegram shows empty", async () => {
    const data = await fillAndRepeat(
      `tg messages list --chat=${BAY_ID} --type=text --account=2`,
      [],
      `tg messages list --chat=${BAY_ID} --limit=100 --fresh --account=2`,
    );

    expect(data.items).toEqual([]);
  });

  it("offers one manual refetch of a type Telegram can no longer give, not an endless next", async () => {
    const server = [1, 3];
    const retry = `tg messages list --chat=${DUNE_ID} --limit=100 --before=3 --fresh --account=2`;
    const search = `tg messages search --query=orbit --type=round --account=2`;
    const list = `tg messages list --chat=${DUNE_ID} --type=round --account=2`;
    const answers = async () => {
      const found = (await run(search, server)) as unknown as {
        data: { results: unknown[]; typesPending: boolean; suggestion: string | null };
        next?: unknown[];
      };
      const listed = await run(list, server);
      expect([found.next, listed.next]).toEqual([undefined, undefined]);
      expect(found.data).toMatchObject({ results: [], typesPending: true });
      expect(found.data.suggestion).toContain(retry);
      expect(listed.data).toMatchObject({ items: [], complete: false, missing: ["types"] });
      expect(listed.data.suggestion).toContain(retry);
    };

    await answers();
    expect((await run(retry, server)).data.items.map((item) => item.messageId)).toEqual([1]);
    await answers();
  });

  it("settles the top of a chat whose newest messages are gone", async () => {
    const data = await fillAndRepeat(
      `tg messages list --chat=${CAPE_ID} --type=text --account=2`,
      range(1, 10),
      `tg messages list --chat=${CAPE_ID} --limit=100 --fresh --account=2`,
    );

    expect(data.items.map((item) => item.messageId)).toEqual(range(1, 10).reverse());
  });
});

const CALLER_ID = 7_000_000_101;
const HARBOR_RAW_ID = 1_555_000_002;
const HARBOR_ID = -1_001_555_000_002;

describe("E2E: Service message actions", () => {
  const callPeer = { _: "peerUser" as const, userId: CALLER_ID };
  const harborPeer = { _: "peerChannel" as const, channelId: HARBOR_RAW_ID };
  const call = (id: number, action: Record<string, unknown>) => ({
    _: "messageService",
    id,
    peerId: callPeer,
    fromId: callPeer,
    date: 1_760_000_000 + id,
    action: {
      _: "messageActionPhoneCall",
      callId: String(9000 + id),
      ...action,
    },
  });
  const calls = [
    call(1, { reason: { _: "phoneCallDiscardReasonHangup" }, duration: 1834 }),
    call(2, {
      video: true,
      reason: { _: "phoneCallDiscardReasonDisconnect" },
      duration: 95,
    }),
    call(3, { reason: { _: "phoneCallDiscardReasonMissed" } }),
  ];
  const harbor = [
    {
      _: "message",
      id: 1,
      peerId: harborPeer,
      date: 1_760_000_101,
      message: "boats leave at nine",
    },
    {
      _: "messageService",
      id: 2,
      peerId: harborPeer,
      date: 1_760_000_102,
      replyTo: { _: "messageReplyHeader", replyToMsgId: 1 },
      action: { _: "messageActionPinMessage" },
    },
    {
      _: "messageService",
      id: 3,
      peerId: harborPeer,
      date: 1_760_000_103,
      action: { _: "messageActionChatEditTitle", title: "Harbor Crew" },
    },
    {
      _: "messageService",
      id: 4,
      peerId: harborPeer,
      date: 1_760_000_104,
      action: { _: "messageActionScreenshotTaken" },
    },
  ];
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-actions");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: SELF_ID, is_active: true }]);
    const db = env.openCacheDb(1);
    createChatsCache(db).upsertMany([
      dialogToCacheInput(
        fakeDialog({
          kind: "supergroup",
          id: HARBOR_RAW_ID,
          title: "Harbor Crew",
          username: "harborcrew",
        }),
      ),
    ]);
    takePartIn(db, HARBOR_ID);
    const messages = createMessagesCache(db);
    messages.upsertBatch(calls.map((raw) => parseRawMessage(raw, CALLER_ID)!));
    messages.upsertBatch(harbor.map((raw) => parseRawMessage(raw, HARBOR_ID)!));
    createHistoryRanges(db).add(CALLER_ID, { low: 1, high: 3 });
    createHistoryRanges(db).add(HARBOR_ID, { low: 1, high: 4 });
  });

  afterAll(() => {
    env.cleanup();
  });

  const options = () => ({
    env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
  });

  it("says each call was a call, with video, duration and why it ended", async () => {
    const result = await runCliSuccess(
      ["messages", "list", "--chat", String(CALLER_ID)],
      options(),
    );
    const { items, source } = (result.json as { data: ListData }).data;

    expect(source).toBe("cache");
    expect(items.map((item) => [item.messageId, item.messageType])).toEqual([
      [3, "service"],
      [2, "service"],
      [1, "service"],
    ]);
    expect(items.map((item) => item.action)).toEqual([
      { type: "phone_call", video: false, duration: null, reason: "missed" },
      { type: "phone_call", video: true, duration: 95, reason: "disconnect" },
      { type: "phone_call", video: false, duration: 1834, reason: "hangup" },
    ]);
  });

  it("gives pins and group changes their action, and other messages null", async () => {
    const result = await runCliSuccess(
      ["messages", "get", "--chat", "@harborcrew", "--id", "2", "--context", "2"],
      options(),
    );
    const data = (result.json as { data: GetData }).data;

    expect(data.message.action).toEqual({ type: "pin_message", messageId: 1 });
    expect(data.newer.map((item) => item.action)).toEqual([
      { type: "screenshot_taken" },
      { type: "chat_edit_title", title: "Harbor Crew" },
    ]);
    expect(data.older.map((item) => [item.messageId, item.action])).toEqual([[1, null]]);
  });
});

const GARDEN_RAW_ID = 1_555_000_003;
const GARDEN_ID = -1_001_555_000_003;

describe("E2E: Rich messages", () => {
  const peer = { _: "peerChannel" as const, channelId: GARDEN_RAW_ID };
  const olderReport = richTlMessage(peer, 3, [
    {
      _: "pageBlockTable",
      title: { _: "textEmpty" },
      rows: [
        { _: "pageTableRow", cells: [cell("Crop", { header: true })] },
        { _: "pageTableRow", cells: [cell("Pumpkin")] },
      ],
    },
    { _: "pageBlockParagraph", text: plain("Older report") },
  ]);
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("messages-rich");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: SELF_ID, is_active: true }]);
    const db = env.openCacheDb(1);
    createChatsCache(db).upsertMany([
      dialogToCacheInput(
        fakeDialog({
          kind: "supergroup",
          id: GARDEN_RAW_ID,
          title: "Garden Club",
          username: "gardenclub",
        }),
      ),
    ]);
    const plainMessage = {
      _: "message" as const,
      id: 1,
      peerId: peer,
      date: 1_760_000_001,
      message: "report coming",
    };
    takePartIn(db, GARDEN_ID);
    createMessagesCache(db).upsertBatch(
      [plainMessage, richTlMessage(peer, 2, REPORT_BLOCKS)].map((raw) =>
        parseRawMessage(raw, GARDEN_ID)!,
      ),
    );
    db.query(
      `INSERT INTO messages_cache (chat_id, message_id, text, message_type, date, fetched_at, raw_json)
       VALUES (?, 3, NULL, 'text', ?, 0, ?)`,
    ).run(GARDEN_ID, olderReport.date, toRawJson(olderReport));
    createHistoryRanges(db).add(GARDEN_ID, { low: 1, high: 3 });
  });

  afterAll(() => {
    env.cleanup();
  });

  const options = () => ({
    env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
  });

  it("lists a rich message with its text, and one cached before tg read them", async () => {
    const result = await runCliSuccess(["messages", "list", "--chat", "@gardenclub"], options());
    const { items } = (result.json as { data: ListData }).data;

    expect(items.map((item) => [item.messageId, item.messageType, item.text])).toEqual([
      [3, "text", "| Crop |\n|---|\n| Pumpkin |\n\nOlder report"],
      [2, "text", REPORT_TEXT],
      [1, "text", "report coming"],
    ]);
  });
});

function seedHistory(db: Database) {
  const now = Date.now();
  const usersCache = createUsersCache(db);
  takePartIn(db, -4242, -1001234567890);
  const messagesCache = createMessagesCache(db);

  usersCache.upsert({
    user_id: "10",
    username: "alice",
    first_name: "Alice",
    last_name: "Able",
    access_hash: "1111",
    fetched_at: now,
    raw_json: "{}",
  });
  usersCache.upsert({
    user_id: "11",
    username: "bob",
    first_name: "Bob",
    last_name: "Baker",
    fetched_at: now,
    raw_json: "{}",
  });

  createChatsCache(db).upsertMany(
    [
      fakeDialog({
        kind: "user",
        id: ALICE_ID,
        title: "Alice Able",
        username: "alice",
      }),
      fakeDialog({
        kind: "supergroup",
        id: 1234567890,
        title: "Team Chat",
        username: "teamchat",
      }),
      fakeDialog({ kind: "group", id: 4242, title: "Book Club" }),
    ].map(dialogToCacheInput),
  );

  const base = Math.floor(now / 1000) - 3600;
  const message = (
    chatId: number,
    messageId: number,
    fromId: number,
    text: string,
    extra: { is_deleted?: boolean; is_outgoing?: boolean } = {},
  ) => ({
    chat_id: chatId,
    message_id: messageId,
    from_id: fromId,
    text,
    message_type: "text",
    date: base + messageId * 60,
    raw_json: "{}",
    ...extra,
  });

  const aliceChat = [
    "hi!",
    "hi Alice",
    "lunch on Friday?",
    "sure, where?",
    "the noodle place",
    "see you at noon",
    "running late",
    "never mind",
  ].map((text, index) =>
    message(ALICE_ID, index + 1, index % 2 === 0 ? 10 : SELF_ID, text, {
      is_deleted: index === 7,
      is_outgoing: index % 2 === 1,
    }),
  );
  messagesCache.upsertBatch([
    ...aliceChat,
    message(TEAM_CHAT_ID, 1, 10, "standup at ten"),
    message(TEAM_CHAT_ID, 2, 10, "who ordered the pineapple pizza"),
    message(TEAM_CHAT_ID, 3, 11, "guilty"),
    message(BOOK_CLUB_ID, 1, 11, "next book: a short one"),
    message(SELF_ID, 1, SELF_ID, "buy milk", { is_outgoing: true }),
    message(SELF_ID, 2, SELF_ID, "call the dentist", { is_outgoing: true }),
    message(BOB_ID, 1, BOB_ID, "got the tickets"),
    message(NEW_DM_ID, 1, NEW_DM_ID, "one kiwi smoothie, please"),
  ]);

  const ranges = createHistoryRanges(db);
  for (const [chatId, high] of [
    [ALICE_ID, 8],
    [TEAM_CHAT_ID, 3],
    [BOOK_CLUB_ID, 1],
    [SELF_ID, 2],
    [BOB_ID, 1],
  ] as const) {
    ranges.add(chatId, { low: 1, high });
  }
}

function seedSecondAccount(db: Database) {
  createMessagesCache(db).upsertBatch([
    {
      chat_id: SECOND_SELF_ID,
      message_id: 5,
      from_id: SECOND_SELF_ID,
      text: "renew the passport",
      message_type: "text",
      date: Math.floor(Date.now() / 1000) - 3600 + 5 * 60,
      raw_json: "{}",
      is_outgoing: true,
    },
  ]);
  createHistoryRanges(db).add(SECOND_SELF_ID, { low: 1, high: 5 });
}
