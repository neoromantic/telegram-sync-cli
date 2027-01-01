import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { fakeDialog } from "./fake-dialogs.test-utils";
import { takePartIn } from "./participation.test-utils";
import { main } from "../cli";
import { COMMAND_ACCESS, runnableCommands } from "../commands/access";
import { dialogToCacheInput } from "../commands/chats/helpers";
import { parseRawMessage } from "../daemon/sync-worker-real-helpers";
import { createChatsCache } from "../db/chats-cache";
import { createDaemonStatusService } from "../db/daemon-status";
import { createMessagesCache } from "../db/messages-cache";
import { createUsersCache } from "../db/users-cache";
import { toPeerIdFromRawPeer } from "../utils/telegram-peer-ids";
import { NO_CREDENTIALS, runCli, runCliSuccess, spawnCli } from "./cli.test-utils";
import { FAKE_CLIENT_CLI } from "./fake-client-cli.test-utils";
import { createTestEnvironment, type TestEnvironment } from "./e2e-setup.test-utils";

const SELF_ID = 999;
const TEAM_ID = -1001234567890;
const CLUB_ID = -4242;
const ALICE_ID = 10;

const TEAM_PEER = { _: "peerChannel", channelId: 1234567890 } as const;
const CLUB_PEER = { _: "peerChat", chatId: 4242 } as const;
const ALICE_PEER = { _: "peerUser", userId: ALICE_ID } as const;

function message(
  peer: typeof TEAM_PEER | typeof CLUB_PEER | typeof ALICE_PEER,
  id: number,
  text: string,
) {
  return parseRawMessage(
    {
      _: "message",
      id,
      peerId: peer,
      message: text,
      date: Math.floor(Date.now() / 1000) - 3600 + id * 60,
    },
    toPeerIdFromRawPeer(peer)!,
  )!;
}

const UNREAD = { unreadCount: 1, readInboxMaxId: 0 };

interface CommandArg {
  type?: string;
  required?: boolean;
}

function argv(path: string, chat?: string) {
  const node = runnableCommands(main).find((c) => c.path === path)?.node as {
    args?: Record<string, CommandArg>;
  };
  const chatArgs = COMMAND_ACCESS[path]?.chatArgs ?? [];
  const out = path.split(" ");
  for (const [name, def] of Object.entries(node.args ?? {})) {
    const value =
      chat !== undefined && chatArgs.includes(name) ? chat : def.required ? "1" : undefined;
    if (value === undefined) continue;
    out.push(...(def.type === "positional" ? [value] : [`--${name}`, value]));
  }
  return out;
}

const PATHS = runnableCommands(main).map(({ path }) => path);

interface ErrorJson {
  success: false;
  error: { code: string; details?: Record<string, unknown> };
}

describe("E2E: read-only mode and allowedChats", () => {
  let env: TestEnvironment;

  beforeAll(() => {
    env = createTestEnvironment("access");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: SELF_ID, is_active: true }]);
    const db = env.openCacheDb(1);
    createUsersCache(db).upsert({
      user_id: String(ALICE_ID),
      username: "alice",
      first_name: "Alice",
      access_hash: "777",
      fetched_at: Date.now(),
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
          ...UNREAD,
        }),
        fakeDialog({ kind: "group", id: 4242, title: "Book Club", ...UNREAD }),
        fakeDialog({
          kind: "user",
          id: ALICE_ID,
          title: "Alice Able",
          ...UNREAD,
        }),
      ].map(dialogToCacheInput),
    );
    takePartIn(db, TEAM_ID, CLUB_ID);
    createMessagesCache(db).upsertBatch([
      message(TEAM_PEER, 1, "hello team"),
      message(CLUB_PEER, 2, "hello club"),
      message(ALICE_PEER, 3, "hello from Alice"),
    ]);
  });

  afterAll(() => {
    env.cleanup();
  });

  function options(vars: Record<string, string> = {}) {
    return { env: { ...env.getCliOptions().env, ...NO_CREDENTIALS, ...vars } };
  }

  async function refusal(args: string[], vars: Record<string, string>) {
    const result = await runCli(args, options(vars));
    return { exitCode: result.exitCode, json: result.json as ErrorJson };
  }

  it("refuses an undeclared flag and a value it would drop, before connecting", async () => {
    for (const extra of [["--acount", "2"], ["--silent", "false"], ["--silent=no"]]) {
      const { exitCode, json } = await refusal(["send", "--to", "me", "-m", "hi", ...extra], {});
      expect(json.error.code).toBe("INVALID_ARGS");
      expect(exitCode).toBe(3);
    }
  });

  describe("read-only", () => {
    const READ_ONLY = { TELEGRAM_SYNC_CLI_READ_ONLY: "1" };
    const writes = PATHS.filter((path) => COMMAND_ACCESS[path]?.write === true);

    it("enumerates the write commands from the tree", () => {
      expect(writes).toEqual(
        expect.arrayContaining([
          "send",
          "messages read",
          "messages edit",
          "messages delete",
          "messages forward",
          "messages pin",
          "messages unpin",
          "auth logout",
          "auth login",
        ]),
      );
    });

    for (const path of writes) {
      it(`refuses tg ${path} before connecting, with exit 1`, async () => {
        const { exitCode, json } = await refusal(argv(path), READ_ONLY);
        expect(json.error.code).toBe("READ_ONLY");
        expect(json.error.details).toEqual({ command: path });
        expect(exitCode).toBe(1);
      });
    }

    it("refuses a tg api method that is not a read", async () => {
      const { json } = await refusal(["api", "messages.readHistory", "--peer", "me"], READ_ONLY);
      expect(json.error).toMatchObject({
        code: "READ_ONLY",
        details: { command: "api", method: "messages.readHistory" },
      });
    });

    it("runs a tg api read method", async () => {
      const result = await runCli(["api", "help.getConfig"], {
        ...options(READ_ONLY),
        entry: FAKE_CLIENT_CLI,
      });
      expect(result.exitCode).toBe(0);
    });

    it("runs cache reads, and readOnly in config.json turns it on too", async () => {
      await runCliSuccess(["chats", "list"], options(READ_ONLY));
      await runCliSuccess(["messages", "search", "--query", "hello"], options(READ_ONLY));
      await Bun.write(`${env.dataDir}/config.json`, JSON.stringify({ readOnly: true }));
      try {
        const { json } = await refusal(["send", "--to", "me", "-m", "hi"], {});
        expect(json.error.code).toBe("READ_ONLY");
        const status = await runCliSuccess(["status"], options());
        expect((status.json as { data: { access: unknown } }).data.access).toEqual({
          read_only: true,
          allowed_chats: null,
        });
      } finally {
        await Bun.write(`${env.dataDir}/config.json`, "{}");
      }
    });
  });

  describe("allowedChats", () => {
    const ALLOWED = { TELEGRAM_SYNC_CLI_ALLOWED_CHATS: "@teamchat,me" };
    const scoped = PATHS.filter((path) => COMMAND_ACCESS[path]?.chatArgs);

    it("enumerates the chat-scoped commands from the tree", () => {
      expect(scoped).toEqual(
        expect.arrayContaining([
          "send",
          "chats get",
          "chats sync",
          "messages list",
          "messages get",
          "messages search",
          "messages wait",
          "messages watch",
          "messages unread",
          "messages read",
          "messages edit",
          "messages delete",
          "messages forward",
          "messages pin",
          "messages unpin",
          "media download",
        ]),
      );
    });

    for (const path of scoped) {
      it(`tg ${path} refuses a chat outside the list`, async () => {
        const write = COMMAND_ACCESS[path]?.write === true;
        const result = await runCli(argv(path, String(CLUB_ID)), {
          ...options(ALLOWED),
          ...(write && { entry: FAKE_CLIENT_CLI }),
        });
        const { exitCode } = result;
        const json = result.json as ErrorJson;
        expect(json.error).toMatchObject({
          code: "CHAT_NOT_ALLOWED",
          details: { chat: String(CLUB_ID), id: CLUB_ID },
        });
        expect(exitCode).toBe(1);
      });
    }

    it("tg messages forward needs both chats in the list", async () => {
      for (const [from, to] of [
        ["@teamchat", String(CLUB_ID)],
        [String(CLUB_ID), "me"],
      ] as const) {
        const result = await runCli(
          ["messages", "forward", "--from", from, "--to", to, "--id", "1"],
          { ...options(ALLOWED), entry: FAKE_CLIENT_CLI },
        );
        expect((result.json as ErrorJson).error).toMatchObject({
          code: "CHAT_NOT_ALLOWED",
          details: { chat: String(CLUB_ID), id: CLUB_ID },
        });
      }
    });

    it("takes @username and its marked ID as one chat, and me as the own ID", async () => {
      for (const id of ["@teamchat", String(TEAM_ID)]) {
        const result = await runCliSuccess(["chats", "get", "--id", id], options(ALLOWED));
        expect((result.json as { data: { id: number } }).data.id).toBe(TEAM_ID);
      }
      await runCliSuccess(
        ["messages", "search", "--query", "hello", "--chat", String(SELF_ID)],
        options(ALLOWED),
      );
      const { json } = await refusal(["messages", "list", "--chat", "@alice"], ALLOWED);
      expect(json.error.details).toEqual({ chat: "@alice", id: ALICE_ID });
    });

    it("lists and searches only allowed chats", async () => {
      const list = await runCliSuccess(["chats", "list"], options(ALLOWED));
      const listed = (list.json as { data: { items: { id: number }[] } }).data;
      expect(listed.items.map((chat) => chat.id)).toEqual([TEAM_ID]);

      const chats = await runCliSuccess(["chats", "search", "--query", "C"], options(ALLOWED));
      const found = (chats.json as { data: { results: { id: number }[] } }).data;
      expect(found.results.map((chat) => chat.id)).toEqual([TEAM_ID]);

      const messages = await runCliSuccess(
        ["messages", "search", "--query", "hello", "--count"],
        options(ALLOWED),
      );
      const data = (
        messages.json as {
          data: { results: { chatId: number }[]; count: number };
        }
      ).data;
      expect(data.results.map((m) => m.chatId)).toEqual([TEAM_ID]);
      expect(data.count).toBe(1);
    });

    it("lists unread messages and chats of allowed chats only", async () => {
      const list = await runCliSuccess(["chats", "list", "--unread"], options(ALLOWED));
      const listed = (list.json as { data: { items: { id: number }[] } }).data;
      expect(listed.items.map((chat) => chat.id)).toEqual([TEAM_ID]);

      const unread = await runCliSuccess(["messages", "unread"], options(ALLOWED));
      const data = (
        unread.json as {
          data: {
            chats: { chat: { id: number }; items: { messageId: number }[] }[];
          };
        }
      ).data;
      expect(data.chats.map((chat) => [chat.chat.id, chat.items.map((m) => m.messageId)])).toEqual([
        [TEAM_ID, [1]],
      ]);
    });

    it("tg messages wait without --chat returns only an allowed chat new message", async () => {
      const pidPath = join(env.dataDir, "daemon.pid");
      await Bun.write(pidPath, String(process.pid));
      createDaemonStatusService(env.openCacheDb(1)).setDaemonRunning(process.pid, "test");
      try {
        const proc = spawnCli(["messages", "wait", "--timeout", "10"], {
          env: { ...options(ALLOWED).env, VERBOSE: "1" },
        });
        const stdout = new Response(proc.stdout).text();
        const reader = proc.stderr.getReader();
        let stderr = "";
        while (!stderr.includes("Waiting for messages")) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`wait exited: ${stderr}`);
          stderr += new TextDecoder().decode(value);
        }
        takePartIn(env.openCacheDb(1), TEAM_ID, CLUB_ID);
        createMessagesCache(env.openCacheDb(1)).upsertBatch([
          message(CLUB_PEER, 20, "club news"),
          message(TEAM_PEER, 21, "team news"),
        ]);
        expect(await proc.exited).toBe(0);
        const result = JSON.parse(await stdout) as {
          data: { messages: { chatId: number; messageId: number }[] };
        };
        expect(result.data.messages.map((m) => [m.chatId, m.messageId])).toEqual([[TEAM_ID, 21]]);
      } finally {
        rmSync(pidPath, { force: true });
      }
    });

    it("refuses tg sql while the list is set", async () => {
      const { json } = await refusal(["sql", "--query", "SELECT 1"], ALLOWED);
      expect(json.error).toMatchObject({
        code: "CHAT_NOT_ALLOWED",
        details: { command: "sql" },
      });
    });

    it("tg api runs when every chat of the request is in the list", async () => {
      for (const args of [
        ["messages.getHistory", "--peer", "@teamchat", "--limit", "1"],
        ["messages.getHistory", "--peer", String(SELF_ID), "--limit", "1"],
        [
          "messages.forwardMessages",
          "--json",
          '{"fromPeer":"@teamchat","toPeer":"me","id":[1],"randomId":["5"]}',
        ],
      ]) {
        const result = await runCli(["api", ...args], {
          ...options(ALLOWED),
          entry: FAKE_CLIENT_CLI,
        });
        expect(result.exitCode).toBe(0);
      }
    });

    it("tg api refuses a chat outside the list and a request without a chat", async () => {
      for (const [args, id] of [
        [["messages.getHistory", "--peer", "@alice"], ALICE_ID],
        [["messages.sendMessage", "--peer", String(CLUB_ID), "--message", "hi"], CLUB_ID],
        [["messages.forwardMessages", "--fromPeer", "me", "--toPeer", "@alice"], ALICE_ID],
        [["help.getConfig"], undefined],
        [["messages.getDialogs", "--limit", "5"], undefined],
      ] as const) {
        const result = await runCli(["api", ...args], {
          ...options(ALLOWED),
          entry: FAKE_CLIENT_CLI,
        });
        const { error } = result.json as ErrorJson;
        expect(error.code).toBe("CHAT_NOT_ALLOWED");
        expect(error.details).toEqual({
          command: "api",
          method: args[0],
          ...(id !== undefined && { id }),
        });
        expect(result.exitCode).toBe(1);
      }
    });

    it("TELEGRAM_SYNC_CLI_ALLOWED_CHATS replaces the list in config.json", async () => {
      await Bun.write(
        `${env.dataDir}/config.json`,
        JSON.stringify({ allowedChats: [String(CLUB_ID)] }),
      );
      try {
        await runCliSuccess(["chats", "get", "--id", String(CLUB_ID)], options());
        const { json } = await refusal(["chats", "get", "--id", String(CLUB_ID)], ALLOWED);
        expect(json.error.code).toBe("CHAT_NOT_ALLOWED");
        const status = await runCliSuccess(["status"], options(ALLOWED));
        expect((status.json as { data: { access: unknown } }).data.access).toEqual({
          read_only: false,
          allowed_chats: ["@teamchat", "me"],
        });
      } finally {
        await Bun.write(`${env.dataDir}/config.json`, "{}");
      }
    });
  });
});
