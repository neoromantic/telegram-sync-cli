import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createRateLimitsService, type RateLimitsService } from "./rate-limits";
import { trackApiCall } from "../utils/telegram-rate-limits";
import { createAccountCacheDb } from "../test/cache-db.test-utils";

describe("RateLimitsService", () => {
  let db: Database;
  let service: RateLimitsService;

  beforeEach(() => {
    db = createAccountCacheDb();
    service = createRateLimitsService(db);
  });

  afterEach(() => {
    setSystemTime();
    db.close();
  });

  function mockTime(timestampMs: number) {
    setSystemTime(timestampMs);
  }

  function nowSeconds() {
    return Math.floor(Date.now() / 1000);
  }

  function activityRows() {
    return db
      .query(
        "SELECT timestamp, method, success, error_code, response_ms, context FROM api_activity ORDER BY id",
      )
      .all();
  }

  describe("setFloodWait", () => {
    it("keeps the longest outstanding wait from concurrent calls", () => {
      mockTime(1700000000000);
      service.setFloodWait("upload.getFile", 60);
      service.setFloodWait("upload.getFile", 10);
      expect(service.getWaitTime("upload.getFile")).toBe(60);
    });

    it("should allow multiple methods to be blocked", () => {
      const baseTime = 1700000000000;
      mockTime(baseTime);

      service.setFloodWait("messages.sendMessage", 30);
      service.setFloodWait("contacts.getContacts", 60);

      const floodWait1 = service.getFloodWait("messages.sendMessage");
      const floodWait2 = service.getFloodWait("contacts.getContacts");

      expect(floodWait1).not.toBeNull();
      expect(floodWait2).not.toBeNull();
      expect(floodWait1?.blockedUntil).toBe(nowSeconds() + 30);
      expect(floodWait2?.blockedUntil).toBe(nowSeconds() + 60);
    });
  });

  describe("isBlocked", () => {
    it("should return false after flood wait expires", () => {
      const baseTime = 1700000000000;
      mockTime(baseTime);

      service.setFloodWait("messages.sendMessage", 30);

      mockTime(baseTime + 35000);

      expect(service.isBlocked("messages.sendMessage")).toBe(false);
    });

    it("should track blocking status per method independently", () => {
      const baseTime = 1700000000000;
      mockTime(baseTime);

      service.setFloodWait("messages.sendMessage", 30);

      expect(service.isBlocked("messages.sendMessage")).toBe(true);
      expect(service.isBlocked("contacts.getContacts")).toBe(false);
    });
  });

  describe("getWaitTime", () => {
    it("should return correct remaining seconds", () => {
      const baseTime = 1700000000000;
      mockTime(baseTime);

      service.setFloodWait("messages.sendMessage", 60);

      mockTime(baseTime + 20000);

      const waitTime = service.getWaitTime("messages.sendMessage");
      expect(waitTime).toBe(40);
    });
  });

  describe("logActivity", () => {
    it("should store activity with error details", () => {
      const baseTime = 1700000000000;

      service.logActivity({
        timestamp: baseTime,
        method: "messages.sendMessage",
        success: 0,
        error_code: 420,
        context: "FLOOD_WAIT_30",
      });

      expect(activityRows()).toEqual([
        {
          timestamp: baseTime,
          method: "messages.sendMessage",
          success: 0,
          error_code: "420",
          response_ms: null,
          context: "FLOOD_WAIT_30",
        },
      ]);
    });
  });

  describe("getStatus", () => {
    it("lists every method still waiting and no expired wait", () => {
      const baseTime = 1700000000000;
      mockTime(baseTime);

      service.setFloodWait("messages.sendMessage", 10);
      service.setFloodWait("contacts.getContacts", 100);
      service.setFloodWait("messages.getHistory", 200);

      mockTime(baseTime + 15000);

      const status = service.getStatus();

      expect(status.activeFloodWaits.map((wait) => wait.method)).toEqual([
        "contacts.getContacts",
        "messages.getHistory",
      ]);
    });

    it("counts the last 60 seconds across a rate window boundary", async () => {
      const minute = 1_700_000_000_000 - (1_700_000_000_000 % 60_000);
      let now = minute + 50_000;
      const clocked = createRateLimitsService(db, { now: () => now });
      const callAt = (at: number) => {
        now = at;
        return trackApiCall(clocked, "messages.getHistory", async () => {
          now += 250;
          return null;
        });
      };

      await callAt(minute - 10_000);
      await callAt(minute + 50_000);
      await callAt(minute + 70_000);
      now = minute + 90_000;

      const status = clocked.getStatus();
      expect(status.totalCalls).toBe(2);
      expect(status.callsByMethod).toEqual({ "messages.getHistory": 2 });

      const windows = db
        .query("SELECT window_start, call_count FROM rate_limits ORDER BY window_start")
        .all();
      expect(windows.at(-1)).toEqual({
        window_start: (minute + 60_000) / 1000,
        call_count: 1,
      });
    });
  });
});
