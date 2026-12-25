import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { takePartIn } from "./participation.test-utils";
import { photoMessage } from "./photo-message.test-utils";
import { seedInChild } from "./seed-in-child.test-utils";
import { parseRawMessage } from "../daemon/sync-worker-real-helpers";
import { createMessagesCache } from "../db/messages-cache";
import { runCliFailure, runCliSuccess } from "./cli.test-utils";
import { createTestEnvironment, type TestEnvironment } from "./e2e-setup.test-utils";

const MESSAGES_PER_CHAT =
  "SELECT m.chat_id, c.title, c.type, COUNT(*) AS messages FROM messages_cache m LEFT JOIN chats_cache c ON c.chat_id = CAST(m.chat_id AS TEXT) GROUP BY m.chat_id ORDER BY messages DESC, m.chat_id LIMIT 10";

describe("E2E: SQL Command", () => {
  let env: TestEnvironment;

  beforeEach(() => {
    env = createTestEnvironment("sql");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000001", is_active: true }]);
  });

  afterEach(() => {
    env.cleanup();
  });

  it.each([
    ["--query", ["sql", "--query", "SELECT 1 AS one"]],
    ["a positional query", ["sql", "SELECT 1 AS one"]],
    ["a positional query before -f", ["sql", "SELECT 1 AS one", "-f", "json"]],
  ])("runs a query passed as %s", async (_label, args) => {
    const result = await runCliSuccess(args, env.getCliOptions());

    expect(result.json).toEqual({
      success: true,
      data: { columns: ["one"], rows: [{ one: 1 }], rowCount: 1 },
    });
  });

  it("prints a query result as CSV with --output=csv", async () => {
    const result = await runCliSuccess(
      ["sql", "--output=csv", "SELECT 1 AS one"],
      env.getCliOptions(),
    );

    expect(result.stdout).toBe("one\n1");
  });

  it("names an unknown column and where to list the columns", async () => {
    const result = await runCliFailure(
      ["sql", "--query", "SELECT m.foo FROM messages_cache m"],
      1,
      env.getCliOptions(),
    );

    expect(result.json).toMatchObject({
      success: false,
      error: {
        code: "SQL_COLUMN_NOT_FOUND",
        message: "Column 'm.foo' not found.",
        suggestion: expect.stringContaining("tg sql print-schema"),
      },
    });
  });

  it.each([
    ["an incomplete query", "SELECT * FROM", "incomplete input"],
    ["an unclosed quote", "SELECT 'abc", `unrecognized token: "'abc"`],
    ["an unknown function", "SELECT nofn(text) FROM messages_cache", "no such function: nofn"],
  ])("reports %s as SQL_SYNTAX_ERROR", async (_label, query, message) => {
    const result = await runCliFailure(["sql", "--query", query], 1, env.getCliOptions());

    expect(result.json).toMatchObject({
      success: false,
      error: { code: "SQL_SYNTAX_ERROR", message },
    });
  });

  it("rejects an unknown --output for print-schema with INVALID_ARGS", async () => {
    const result = await runCliFailure(
      ["sql", "print-schema", "--output=xml"],
      3,
      env.getCliOptions(),
    );

    expect(result.json).toMatchObject({
      success: false,
      error: { code: "INVALID_ARGS" },
    });
  });

  describe("print-schema", () => {
    it.each([
      ["-o sql before the subcommand", ["sql", "-o", "sql", "print-schema"]],
      ["-f json before the subcommand", ["sql", "-f", "json", "print-schema", "--output=sql"]],
    ])("prints annotated DDL with %s", async (_label, args) => {
      const result = await runCliSuccess(args, env.getCliOptions());

      expect(result.stdout).toContain("CREATE TABLE users_cache (");
      expect(result.stdout).toContain("CREATE TABLE messages_cache (");
    });

    it("prints one table as DDL with --table and --output=sql", async () => {
      const result = await runCliSuccess(
        ["sql", "print-schema", "--table=users_cache", "--output=sql"],
        env.getCliOptions(),
      );

      expect(result.stdout).toContain("CREATE TABLE users_cache (");
      expect(result.stdout).toMatch(/^\s+username\s.*-- \S/m);
      expect(result.stdout).not.toContain("CREATE TABLE messages_cache (");
    });

    it("prints every table as text with --output=text", async () => {
      const result = await runCliSuccess(
        ["sql", "print-schema", "--output=text"],
        env.getCliOptions(),
      );

      expect(result.stdout).toContain("Table: users_cache\n");
      expect(result.stdout).toContain("Table: messages_cache\n");
    });
  });

  it("runs the docs example that lists messages per chat with titles on a cache from 0.2.0", async () => {
    const legacyPath = join(env.dataDir, "cache.db");
    seedInChild(legacyPath, "legacySharedCache");

    const result = await runCliSuccess(["sql", "--query", MESSAGES_PER_CHAT], env.getCliOptions());
    expect(existsSync(legacyPath)).toBe(false);
    expect(existsSync(env.cachePath(1))).toBe(true);

    expect(result.json).toEqual({
      success: true,
      data: {
        columns: ["chat_id", "title", "type", "messages"],
        rows: [
          {
            chat_id: -1001234567890,
            title: "Team Chat",
            type: "supergroup",
            messages: 2,
          },
          {
            chat_id: -1002222222222,
            title: "Example News",
            type: "channel",
            messages: 1,
          },
          { chat_id: -4242, title: "Book Club", type: "group", messages: 1 },
          { chat_id: 10, title: "Alice Able", type: "private", messages: 1 },
        ],
        rowCount: 4,
      },
    });
  });

  it("reads search matches with their text from the message_search_text view", async () => {
    const db = env.openCacheDb(1);
    takePartIn(db, -1001234567890);
    createMessagesCache(db).upsertBatch(
      [
        [1, "the deploy failed"],
        [2, "lunch at noon"],
        [3, "deploy again, deploy now"],
      ].map(([message_id, text]) => ({
        chat_id: -1001234567890,
        message_id: message_id as number,
        from_id: 10,
        text: text as string,
        message_type: "text",
        date: 1_760_000_000 + (message_id as number),
        raw_json: "{}",
      })),
    );

    const result = await runCliSuccess(
      [
        "sql",
        "--query",
        "SELECT message_id, text FROM message_search_text WHERE message_search_text MATCH 'deploy' ORDER BY rank",
      ],
      env.getCliOptions(),
    );

    expect(result.json).toMatchObject({
      success: true,
      data: {
        rows: [
          { message_id: 3, text: "deploy again, deploy now" },
          { message_id: 1, text: "the deploy failed" },
        ],
      },
    });
  });

  describe("message_attachments", () => {
    const photo = photoMessage({ _: "peerUser", userId: 10 }, 1);

    beforeEach(() => {
      createMessagesCache(env.openCacheDb(1)).upsert(parseRawMessage(photo, 10)!);
    });

    it("refuses writes to it", async () => {
      const result = await runCliFailure(
        ["sql", "--query", "DELETE FROM message_attachments"],
        1,
        env.getCliOptions(),
      );
      expect(result.json).toMatchObject({
        success: false,
        error: { code: "SQL_WRITE_NOT_ALLOWED" },
      });

      const count = await runCliSuccess(
        ["sql", "SELECT COUNT(*) AS n FROM message_attachments"],
        env.getCliOptions(),
      );
      expect(count.json).toMatchObject({ data: { rows: [{ n: 1 }] } });
    });
  });

  describe("on a read-only connection", () => {
    function userVersion() {
      const db = new Database(env.cachePath(1), { readonly: true });
      try {
        return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      } finally {
        db.close();
      }
    }

    beforeEach(async () => {
      await runCliSuccess(["sql", "SELECT 1"], env.getCliOptions());
    });

    it("refuses PRAGMA writes and leaves the file unchanged", async () => {
      const before = userVersion();
      expect(before).toBeGreaterThan(0);

      for (const query of ["PRAGMA user_version = 0", "PRAGMA incremental_vacuum"]) {
        const result = await runCliFailure(["sql", "--query", query], 1, env.getCliOptions());
        expect(result.json).toMatchObject({
          success: false,
          error: { code: "SQL_WRITE_NOT_ALLOWED" },
        });
      }
      expect(userVersion()).toBe(before);
    });

    it("refuses a query with more than one statement", async () => {
      const before = userVersion();
      const result = await runCliFailure(
        ["sql", "--query", "SELECT 1; PRAGMA user_version = 0"],
        1,
        env.getCliOptions(),
      );
      expect(result.json).toMatchObject({
        success: false,
        error: { code: "SQL_OPERATION_BLOCKED" },
      });
      expect(userVersion()).toBe(before);
    });
  });
});
