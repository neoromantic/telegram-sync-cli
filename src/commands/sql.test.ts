import { describe, expect, it } from "bun:test";

import { CHAT_TYPE_VALUES } from "./chats/helpers";
import { applyQueryLimit, hasSeveralStatements, isReadOnlyQuery } from "./sql/helpers";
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
      expect(isReadOnlyQuery("pragma main.journal_mode=DELETE")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA query_only = OFF")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA user_version")).toBe(true);
    });

    it("refuses a pragma that sets a value with an argument", () => {
      expect(isReadOnlyQuery("PRAGMA writable_schema(1)")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA main.user_version (0)")).toBe(false);
      expect(isReadOnlyQuery("PRAGMA table_info(messages_cache)")).toBe(true);
      expect(isReadOnlyQuery("pragma main.index_list(messages_cache)")).toBe(true);
      expect(isReadOnlyQuery("PRAGMA integrity_check(10)")).toBe(true);
    });

    it("finds a second statement outside strings and comments", () => {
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
      "DROP TABLE users_cache",
      "ATTACH 'other.db' AS other",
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

    it("strips trailing semicolons before appending", () => {
      expect(applyQueryLimit("SELECT * FROM users_cache;", 10)).toBe(
        "SELECT * FROM users_cache LIMIT 10",
      );
    });
  });

  describe("Schema Annotations", () => {
    it("list exactly the columns and indexes of every annotated table", () => {
      const db = createAccountCacheDb();
      const namesOf = (pragma: string) =>
        (db.query(`PRAGMA ${pragma}`).all() as Array<{ name: string }>).map((row) => row.name);
      for (const table of getTableNames()) {
        expect({ table, columns: getColumnNames(table).sort() }).toEqual({
          table,
          columns: namesOf(`table_info(${table})`).sort(),
        });
        expect({
          table,
          indexes: Object.keys(getTableAnnotation(table)?.indexes ?? {}).sort(),
        }).toEqual({
          table,
          indexes: namesOf(`index_list(${table})`)
            .filter((name) => !name.startsWith("sqlite_"))
            .sort(),
        });
      }
      db.close();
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
  });
});
