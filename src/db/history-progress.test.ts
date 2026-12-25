import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { createChatSyncStateService } from "./chat-sync-state";
import { readHistoryProgress } from "./history-progress";
import { createMessagesCache } from "./messages-cache";
import { SyncPriority } from "./sync-schema";
import { createAccountCacheDb } from "../test/cache-db.test-utils";
import { takePartIn } from "../test/participation.test-utils";

const NOW = 1_760_000_000_000;

let db: Database;

beforeEach(() => {
  db = createAccountCacheDb();
  takePartIn(db, -4242);
});

afterEach(() => {
  db.close();
});

function seedChat(
  chatId: number,
  options: {
    total: number | null;
    cached: number;
    complete?: boolean;
    enabled?: boolean;
  },
) {
  const state = createChatSyncStateService(db);
  state.upsert({
    chat_id: chatId,
    chat_type: chatId < 0 ? "group" : "private",
    sync_priority: SyncPriority.High,
    sync_enabled: options.enabled ?? true,
  });
  if (options.total !== null) state.setTotalMessages(chatId, options.total);
  if (options.complete) state.markHistoryComplete(chatId);
  createMessagesCache(db).upsertBatch(
    Array.from({ length: options.cached }, (_, i) => ({
      chat_id: chatId,
      message_id: i + 1,
      text: `made-up note ${i + 1}`,
      message_type: "text",
      date: 1_700_000_000 + i,
      raw_json: "{}",
    })),
  );
}

describe("readHistoryProgress", () => {
  it("sums messages cached of the counts, for the chats with sync on", () => {
    seedChat(101, { total: 10, cached: 4 });
    seedChat(102, { total: 5, cached: 5, complete: true });
    seedChat(-4242, { total: 3, cached: 6, complete: true });
    seedChat(103, { total: null, cached: 2 });
    seedChat(105, { total: null, cached: 7, complete: true });
    seedChat(104, { total: 50, cached: 0, enabled: false });

    expect(readHistoryProgress(db, { now: NOW })).toEqual({
      chats_pending: 2,
      chats_without_count: 1,
      messages_cached: 19,
      messages_known: 25,
      messages_left: 6,
      messages_per_minute: null,
      eta_seconds: null,
      calls_per_second: null,
      largest_pending: [
        {
          chat_id: 101,
          chat_type: "private",
          messages_cached: 4,
          messages_known: 10,
          messages_left: 6,
        },
      ],
    });
  });
});
