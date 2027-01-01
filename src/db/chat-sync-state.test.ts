import { beforeEach, describe, expect, it } from "bun:test";
import { type ChatSyncStateService, createChatSyncStateService } from "./chat-sync-state";
import { SyncPriority } from "./sync-schema";
import { createAccountCacheDb } from "../test/cache-db.test-utils";

describe("ChatSyncStateService", () => {
  let service: ChatSyncStateService;

  beforeEach(() => {
    service = createChatSyncStateService(createAccountCacheDb());
  });

  describe("upsert member_count", () => {
    it("keeps the stored count when the update has none", () => {
      service.upsert({
        chat_id: -4001,
        chat_type: "group",
        member_count: 42,
        sync_priority: SyncPriority.Medium,
        sync_enabled: true,
      });

      service.upsert({
        chat_id: -4001,
        chat_type: "group",
        sync_priority: SyncPriority.Medium,
        sync_enabled: true,
      });
      expect(service.get(-4001)?.member_count).toBe(42);

      service.upsert({
        chat_id: -4001,
        chat_type: "group",
        member_count: 12,
        sync_priority: SyncPriority.High,
        sync_enabled: true,
      });
      expect(service.get(-4001)?.member_count).toBe(12);
    });
  });

  describe("setSyncMode", () => {
    const CHANNEL = -1001234567890;

    beforeEach(() => {
      service.upsert({
        chat_id: CHANNEL,
        chat_type: "channel",
        member_count: 5000,
        sync_priority: SyncPriority.Low,
        sync_enabled: false,
      });
    });

    const passUpsert = (enabled: boolean, memberCount?: number) =>
      service.upsert({
        chat_id: CHANNEL,
        chat_type: "supergroup",
        member_count: memberCount,
        sync_priority: enabled ? SyncPriority.High : SyncPriority.Low,
        sync_enabled: enabled,
      });

    it("writes the sync_enabled and sync_priority each mode means", () => {
      service.setSyncMode(CHANNEL, "on");
      expect(service.get(CHANNEL)).toMatchObject({
        sync_mode: "on",
        sync_enabled: 1,
        sync_priority: SyncPriority.High,
      });

      service.setSyncMode(CHANNEL, "off");
      expect(service.get(CHANNEL)).toMatchObject({
        sync_mode: "off",
        sync_enabled: 0,
      });

      service.setSyncMode(CHANNEL, "auto");
      expect(service.get(CHANNEL)).toMatchObject({
        sync_mode: "auto",
        sync_enabled: 0,
        sync_priority: SyncPriority.Low,
      });
    });

    it("keeps a chat turned on or off through a dialog pass", () => {
      service.setSyncMode(CHANNEL, "on");
      passUpsert(false, 6000);
      expect(service.get(CHANNEL)).toMatchObject({
        sync_mode: "on",
        sync_enabled: 1,
        sync_priority: SyncPriority.High,
        chat_type: "supergroup",
        member_count: 6000,
      });

      service.setSyncMode(CHANNEL, "off");
      passUpsert(true, 10);
      expect(service.get(CHANNEL)).toMatchObject({
        sync_mode: "off",
        sync_enabled: 0,
        member_count: 10,
      });
    });

    it("lets the policy decide under auto", () => {
      passUpsert(true, 10);
      expect(service.get(CHANNEL)).toMatchObject({
        sync_enabled: 1,
        sync_priority: SyncPriority.High,
      });

      passUpsert(false);
      expect(service.get(CHANNEL)).toMatchObject({
        sync_enabled: 0,
        sync_priority: SyncPriority.Low,
      });
    });
  });

  describe("top_message_id", () => {
    beforeEach(() => {
      service.upsert({
        chat_id: 100,
        chat_type: "private",
        sync_priority: SyncPriority.High,
        sync_enabled: true,
        forward_cursor: 1000,
      });
    });

    const due = () => service.getCatchupDue().map((chat) => chat.chat_id);

    it("is due while the top is unknown or above the cursor, for enabled chats with a cursor", () => {
      service.upsert({
        chat_id: 200,
        chat_type: "private",
        sync_priority: SyncPriority.High,
        sync_enabled: true,
      });
      service.upsert({
        chat_id: 300,
        chat_type: "channel",
        sync_priority: SyncPriority.Low,
        sync_enabled: false,
        forward_cursor: 10,
      });
      expect(service.get(100)?.top_message_id).toBeNull();
      expect(due()).toEqual([100]);

      service.raiseTopMessageId(100, 1000);
      expect(due()).toEqual([]);
    });

    it("only rises", () => {
      service.raiseTopMessageId(100, 1150);
      service.raiseTopMessageId(100, 1100);
      expect(service.get(100)?.top_message_id).toBe(1150);
      expect(due()).toEqual([100]);
    });
  });
});
