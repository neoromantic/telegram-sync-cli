import { describe, expect, it } from "bun:test";

import { CHAT_TYPE_VALUES } from "./chats/helpers";
import { applyQueryLimit, hasSeveralStatements, isReadOnlyQuery } from "./sql/helpers";
import { formatSchemaAsSql } from "./sql/schema-text";
import {
  getColumnAnnotation,
  getColumnNames,
  getTableAnnotation,
  getTableNames,
} from "../db/schema-annotations";
import { stringify as stringifyCsv } from "../utils/csv";
import { createAccountCacheDb } from "../test/cache-db.test-utils";

describe("SQL Command", () => {
  describe("isReadOnlyQuery", () => {
    it("allows SELECT statements", () => {
      expect(isReadOnlyQuery("SELECT * FROM users_cache")).toBe(true);
    });

    it("allows SELECT with mixed case", () => {
      expect(isReadOnlyQuery("Select * From users_cache")).toBe(true);
    });

    it("allows SELECT with CTE", () => {
      expect(
        isReadOnlyQuery(
          "WITH recent AS (SELECT * FROM messages_cache LIMIT 10) SELECT * FROM recent",
        ),
      ).toBe(true);
    });

    it("refuses setting a pragma", () => {
      expect(isReadOnlyQuery("PRAGMA user_version = 0")).toBe(false);
      expect(isReadOnlyQuery("pragma main.journal_mode=DELETE")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA query_only = OFF")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA user_version")).toBe(true);
    });

    it("refuses a pragma that sets a value with an argument", () => {
      expect(isReadOnlyQuery("PRAGMA writable_schema(1)")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA journal_mode(OFF)")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA main.user_version (0)")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA table_info(messages_cache)")).toBe(true);
      expect(isReadOnlyQuery("pragma main.index_list(messages_cache)")).toBe(true);
      expect(isReadOnlyQuery("PRAGMA integrity_check(10)")).toBe(true);
    });

    it("finds a second statement outside strings and comments", () => {
      expect(hasSeveralStatements("SELECT 1; PRAGMA user_version = 0")).toBe(true);
      expect(hasSeveralStatements("SELECT 1;SELECT 2")).toBe(true);
      expect(hasSeveralStatements("SELECT 1;")).toBe(false);
      expect(hasSeveralStatements("SELECT 1; -- done")).toBe(false);
      expect(hasSeveralStatements("SELECT 'a; b', \"c;d\" FROM t")).toBe(false);
      expect(hasSeveralStatements("SELECT 'it''s; ok' /* ; */")).toBe(false);
    });

    it("blocks a statement that is not SELECT, WITH or PRAGMA", () => {
      expect(isReadOnlyQuery("BEGIN IMMEDIATE")).toBe(false);
    });

    it.each([
      "INSERT INTO users_cache VALUES (1)",
      "UPDATE users_cache SET username = 'new' WHERE user_id = '1'",
      "DROP TABLE users_cache",
      "ALTER TABLE users_cache ADD COLUMN test TEXT",
      "CREATE TABLE test (id INTEGER)",
      "ATTACH 'other.db' AS other",
      "DETACH other",
      "VACUUM",
      "REINDEX users_cache",
      "REPLACE INTO users_cache VALUES ('1', 'test')",
    ])("blocks %s after a SELECT", (statement) => {
      expect(isReadOnlyQuery(`SELECT 1; ${statement}`)).toBe(false);
    });

    it("blocks DELETE in CTE", () => {
      expect(
        isReadOnlyQuery(
          "WITH deleted AS (DELETE FROM users_cache RETURNING *) SELECT * FROM deleted",
        ),
      ).toBe(false);
    });
  });

  describe("applyQueryLimit", () => {
    it("appends a limit when none is present", () => {
      expect(applyQueryLimit("SELECT * FROM users_cache", 100)).toBe(
        "SELECT * FROM users_cache LIMIT 100",
      );
    });

    it("does not append when a LIMIT already exists", () => {
      expect(applyQueryLimit("SELECT * FROM users_cache LIMIT 5", 100)).toBe(
        "SELECT * FROM users_cache LIMIT 5",
      );
    });

    it("detects LIMIT across newlines", () => {
      expect(applyQueryLimit("SELECT * FROM users_cache\nLIMIT 5", 100)).toBe(
        "SELECT * FROM users_cache\nLIMIT 5",
      );
    });

    it("strips trailing semicolons before appending", () => {
      expect(applyQueryLimit("SELECT * FROM users_cache;", 10)).toBe(
        "SELECT * FROM users_cache LIMIT 10",
      );
    });
  });

  describe("Schema Annotations", () => {
    it("returns all table names", () => {
      const tables = getTableNames();
      expect(tables).toContain("users_cache");
      expect(tables).toContain("chats_cache");
      expect(tables).toContain("messages_cache");
      expect(tables).toContain("sync_state");
    });

    it("describes every column of history_ranges", () => {
      const db = createAccountCacheDb();
      const columns = (
        db.query("PRAGMA table_info(history_ranges)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      db.close();

      expect(getColumnNames("history_ranges").sort()).toEqual(columns.sort());
    });

    it("describes every column of message_attachments, with its index", () => {
      const db = createAccountCacheDb();
      const columns = (
        db.query("PRAGMA table_info(message_attachments)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      const indexes = (
        db.query("PRAGMA index_list(message_attachments)").all() as Array<{
          name: string;
        }>
      )
        .map((index) => index.name)
        .filter((name) => !name.startsWith("sqlite_"));
      const sql = formatSchemaAsSql(
        "message_attachments",
        getTableAnnotation("message_attachments")!,
        db,
      );
      db.close();

      expect(sql).toContain("CREATE TABLE message_attachments");
      expect(sql).toContain("idx_message_attachments_unique_file_id");
      expect(getTableNames()).toContain("message_attachments");
      expect(getColumnNames("message_attachments")).toEqual(columns);
      expect(Object.keys(getTableAnnotation("message_attachments")?.indexes ?? {})).toEqual(
        indexes,
      );
      expect(getColumnAnnotation("message_attachments", "kind")?.enumValues).toContain("round");
    });

    it("describes every column of chat_content_protection", () => {
      const db = createAccountCacheDb();
      const columns = (
        db.query("PRAGMA table_info(chat_content_protection)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      db.close();

      expect(getTableNames()).toContain("chat_content_protection");
      expect(getColumnNames("chat_content_protection")).toEqual(columns);
      expect(getColumnAnnotation("chat_content_protection", "reason")?.enumValues).toEqual([
        "chat",
        "private_chat",
      ]);
    });

    it("describes every column of message_transcripts, with its index", () => {
      const db = createAccountCacheDb();
      const columns = (
        db.query("PRAGMA table_info(message_transcripts)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      db.close();

      expect(getColumnNames("message_transcripts")).toEqual(columns);
      expect(Object.keys(getTableAnnotation("message_transcripts")?.indexes ?? {})).toEqual([
        "idx_message_transcripts_unique_file_id",
      ]);
    });

    it("describes every column of the message_search_text view, in order", () => {
      const db = createAccountCacheDb();
      const columns = (
        db.query("PRAGMA table_info(message_search_text)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name);
      const sql = formatSchemaAsSql(
        "message_search_text",
        getTableAnnotation("message_search_text")!,
        db,
      );
      db.close();

      expect(getColumnNames("message_search_text")).toEqual(columns);
      expect(sql).toContain("CREATE VIEW message_search_text (");
    });

    it("describes every column of the vocabulary tables, in order", () => {
      const db = createAccountCacheDb();
      for (const table of ["message_search_vocab", "transcript_search_vocab"]) {
        const columns = (
          db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
        ).map((column) => column.name);
        expect(columns).toEqual(["term", "doc", "cnt"]);
        expect(getColumnNames(table)).toEqual(columns);
      }
      db.close();
    });

    it("returns column names for table", () => {
      const columns = getColumnNames("users_cache");
      expect(columns).toContain("user_id");
      expect(columns).toContain("username");
      expect(columns).toContain("first_name");
    });

    it("lists every chat type in the schema annotations", () => {
      expect(getColumnAnnotation("chats_cache", "type")?.enumValues).toEqual([...CHAT_TYPE_VALUES]);
      expect(getColumnAnnotation("chat_sync_state", "chat_type")?.enumValues).toEqual([
        ...CHAT_TYPE_VALUES,
      ]);
    });
  });

  describe("CSV Formatting", () => {
    it("formats simple data", () => {
      const data = [
        { id: 1, name: "Alice" },
        { id: 2, name: "Bob" },
      ];
      const csv = stringifyCsv(data);
      expect(csv).toBe("id,name\n1,Alice\n2,Bob");
    });

    it("escapes quotes in values", () => {
      const data = [{ text: 'Hello "world"' }];
      const csv = stringifyCsv(data);
      expect(csv).toContain('"Hello ""world"""');
    });

    it("quotes values with commas", () => {
      const data = [{ text: "hello, world" }];
      const csv = stringifyCsv(data);
      expect(csv).toContain('"hello, world"');
    });

    it("quotes values with newlines", () => {
      const data = [{ text: "line1\nline2" }];
      const csv = stringifyCsv(data);
      expect(csv).toContain('"line1\nline2"');
    });

    it("handles NULL values as empty", () => {
      const data = [{ name: null }];
      const csv = stringifyCsv(data);
      expect(csv).toBe("name\n");
    });

    it("handles undefined values as empty", () => {
      const data = [{ name: undefined }];
      const csv = stringifyCsv(data);
      expect(csv).toBe("name\n");
    });

    it("respects column order", () => {
      const data = [{ b: 2, a: 1 }];
      const csv = stringifyCsv(data, ["a", "b"]);
      expect(csv).toBe("a,b\n1,2");
    });

    it("can skip header row", () => {
      const data = [{ id: 1 }];
      const csv = stringifyCsv(data, undefined, { includeHeader: false });
      expect(csv).toBe("1");
    });

    it("can use custom delimiter", () => {
      const data = [{ a: 1, b: 2 }];
      const csv = stringifyCsv(data, undefined, { delimiter: "\t" });
      expect(csv).toBe("a\tb\n1\t2");
    });

    it("returns empty string for empty data", () => {
      const csv = stringifyCsv([]);
      expect(csv).toBe("");
    });

    it("returns just headers for empty data with columns", () => {
      const csv = stringifyCsv([], ["id", "name"]);
      expect(csv).toBe("id,name");
    });
  });
});
