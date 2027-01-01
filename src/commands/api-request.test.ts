import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { TelegramClient } from "@mtcute/bun";
import Long from "long";

import { buildApiRequest, requestChats } from "./api";
import { createDmLookup, resolvePeer } from "./send/peer-resolver";
import { createChatsCache } from "../db/chats-cache";
import { createUsersCache } from "../db/users-cache";
import { toLong } from "../utils/long";
import { createAccountCacheDb } from "../test/cache-db.test-utils";

describe("buildApiRequest", () => {
  let db: Database;
  let call: ReturnType<typeof mock>;

  beforeEach(() => {
    db = createAccountCacheDb();
    createUsersCache(db).upsert({
      user_id: "1001",
      username: "alice",
      first_name: "Alice",
      last_name: null,
      phone: "15550001001",
      access_hash: "5555",
      is_contact: 1,
      is_bot: 0,
      is_premium: 0,
      fetched_at: Date.now(),
      raw_json: "{}",
    });
    call = mock(async (request: { _: string }) => {
      if (request._ !== "contacts.resolveUsername") {
        throw new Error(`unexpected API call ${request._}`);
      }
      return {
        _: "contacts.resolvedPeer",
        peer: { _: "peerUser", userId: 2002 },
        users: [{ _: "user", id: 2002, accessHash: toLong("7777") }],
        chats: [],
      };
    });
  });

  function build(method: string, params: Record<string, unknown>) {
    const client = { call } as unknown as Pick<TelegramClient, "call">;
    return buildApiRequest(method, params, async (id) => {
      const peer = await resolvePeer(
        client,
        id,
        createUsersCache(db),
        createChatsCache(db),
        createDmLookup(db),
      );
      return peer.inputPeer;
    });
  }

  it("messages.sendMessage resolves @user through Telegram and adds a random ID", async () => {
    const request = (await build("messages.sendMessage", {
      peer: "@user",
      message: "Hi",
    })) as unknown as Record<string, unknown>;

    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toMatchObject({
      _: "contacts.resolveUsername",
      username: "user",
    });
    const { randomId, ...rest } = request;
    expect(rest).toEqual({
      _: "messages.sendMessage",
      peer: { _: "inputPeerUser", userId: 2002, accessHash: toLong("7777") },
      message: "Hi",
    });
    expect(Long.isLong(randomId)).toBe(true);
  });

  it("keeps a randomId the caller gives, as a Long", async () => {
    const request = (await build("messages.sendMessage", {
      peer: "me",
      message: "Hi",
      randomId: "9007199254740993",
    })) as unknown as Record<string, unknown>;

    expect(request.randomId).toEqual(toLong("9007199254740993"));
  });

  it("turns users.getFullUser --id into an InputUser", async () => {
    expect(await build("users.getFullUser", { id: 1001 })).toEqual({
      _: "users.getFullUser",
      id: { _: "inputUser", userId: 1001, accessHash: toLong("5555") },
    } as never);
  });

  it("turns a marked channel ID into an InputChannel", async () => {
    expect(await build("channels.getFullChannel", { channel: -1001234567890 })).toEqual({
      _: "channels.getFullChannel",
      channel: {
        _: "inputChannel",
        channelId: 1234567890,
        accessHash: toLong(0),
      },
    } as never);
  });

  it("resolves every chat of a vector", async () => {
    expect(await build("users.getUsers", { id: ["me", "@alice"] })).toEqual({
      _: "users.getUsers",
      id: [{ _: "inputUserSelf" }, { _: "inputUser", userId: 1001, accessHash: toLong("5555") }],
    } as never);
  });

  it("gives messages.getDialogs an empty offset peer", async () => {
    expect(await build("messages.getDialogs", { limit: 5 })).toEqual({
      _: "messages.getDialogs",
      limit: 5,
      offsetDate: 0,
      offsetId: 0,
      offsetPeer: { _: "inputPeerEmpty" },
      hash: toLong(0),
    } as never);
  });

  it("leaves optional fields out", async () => {
    expect(await build("contacts.getTopPeers", { correspondents: true })).toEqual({
      _: "contacts.getTopPeers",
      correspondents: true,
      offset: 0,
      limit: 0,
      hash: toLong(0),
    } as never);
  });

  it("types longs, bytes and chats inside objects and vectors", async () => {
    expect(
      await build("messages.sendMultiMedia", {
        peer: "me",
        replyTo: { _: "inputReplyToMessage", replyToMsgId: 7, replyToPeerId: "@alice" },
        multiMedia: [
          {
            _: "inputSingleMedia",
            randomId: "9007199254740993",
            message: "",
            media: {
              _: "inputMediaDocument",
              id: { _: "inputDocument", id: "123", accessHash: -456, fileReference: "AQID" },
            },
          },
        ],
      }),
    ).toEqual({
      _: "messages.sendMultiMedia",
      peer: { _: "inputPeerSelf" },
      replyTo: {
        _: "inputReplyToMessage",
        replyToMsgId: 7,
        replyToPeerId: { _: "inputPeerUser", userId: 1001, accessHash: toLong("5555") },
      },
      multiMedia: [
        {
          _: "inputSingleMedia",
          randomId: toLong("9007199254740993"),
          message: "",
          media: {
            _: "inputMediaDocument",
            id: {
              _: "inputDocument",
              id: toLong(123),
              accessHash: toLong(-456),
              fileReference: new Uint8Array([1, 2, 3]),
            },
          },
        },
      ],
    } as never);
  });

  it("turns base64 of a method's own argument into bytes", async () => {
    expect(
      await build("upload.saveFilePart", { fileId: 1, filePart: 0, bytes: "aGVsbG8=" }),
    ).toEqual({
      _: "upload.saveFilePart",
      fileId: toLong(1),
      filePart: 0,
      bytes: new TextEncoder().encode("hello"),
    } as never);
  });

  it("takes back a long and bytes as tg api prints them", async () => {
    const location = {
      _: "inputDocumentFileLocation",
      id: toLong("-1234567890123456789"),
      accessHash: toLong("9007199254740993"),
      fileReference: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 254, 255]),
      thumbSize: "",
    };

    expect(
      await build("upload.getFile", {
        location: JSON.parse(JSON.stringify(location)),
        offset: 0,
        limit: 4096,
      }),
    ).toEqual({ _: "upload.getFile", location, offset: 0, limit: 4096 } as never);
  });

  const document = { _: "inputDocumentFileLocation", id: "1", accessHash: "2", thumbSize: "" };

  it.each([
    [
      "upload.getFile",
      { location: { ...document, fileReference: "a b" } },
      "location.fileReference: expected bytes",
    ],
    [
      "upload.getFile",
      { location: { ...document, fileReference: [1, 2] } },
      "location.fileReference: expected bytes",
    ],
    [
      "upload.getFile",
      { location: { ...document, fileReference: { 0: 256 } } },
      "location.fileReference: expected bytes",
    ],
    ["upload.getFile", { location: { ...document, id: "1x" } }, "location.id: expected long"],
    [
      "upload.getFile",
      { location: { ...document, id: 2 ** 53 } },
      "location.id: expected long: a 64-bit integer, as a string above 2^53",
    ],
    [
      "upload.getFile",
      { location: { ...document, id: "9223372036854775808" } },
      "location.id: expected long",
    ],
    [
      "upload.getFile",
      { location: { _: "inputPeerSelf" } },
      "location: expected InputFileLocation",
    ],
    ["messages.deleteMessages", { id: "42" }, "id: expected an array of int"],
    ["messages.deleteMessages", { id: [1, "x"] }, "id[1]: expected int"],
    ["messages.deleteMessages", { id: [2 ** 31] }, "id[0]: expected int"],
    ["messages.sendMessage", { peer: "me", message: 42 }, "message: expected string"],
    [
      "messages.sendMessage",
      { peer: "me", message: "Hi", silent: "true" },
      "silent: expected Bool",
    ],
    [
      "messages.sendMessage",
      { peer: "me", message: "Hi", replyTo: 5 },
      "replyTo: expected InputReplyTo",
    ],
    ["messages.sendMessage", { peer: true, message: "Hi" }, "peer: expected InputPeer: a chat or"],
  ])("%s refuses %j", async (method, params, message) => {
    await expect(build(method, params)).rejects.toThrow(`Invalid argument ${message}`);
  });

  const TEAM = { _: "inputPeerChannel", channelId: 1234567890, accessHash: "1" };

  it.each([
    ["messages.getHistory", { peer: "me" }, [999]],
    ["channels.getMessages", { channel: -1001234567890, id: [] }, [-1001234567890]],
    ["messages.forwardMessages", { fromPeer: TEAM, toPeer: "@alice" }, [-1001234567890, 1001]],
    ["messages.getFullChat", { chatId: 4242 }, [-4242]],
    [
      "messages.sendMessage",
      {
        peer: "me",
        message: "Hi",
        replyTo: { _: "inputReplyToMessage", replyToMsgId: 7, replyToPeerId: "@alice" },
        entities: [{ _: "messageEntityMentionName", offset: 0, length: 2, userId: 55 }],
      },
      [999, 1001, 55],
    ],
    [
      "account.setPrivacy",
      {
        key: { _: "inputPrivacyKeyStatusTimestamp" },
        rules: [
          { _: "inputPrivacyValueAllowUsers", users: ["@alice"] },
          { _: "inputPrivacyValueAllowChatParticipants", chats: [4242] },
        ],
      },
      [1001, -4242],
    ],
    [
      "messages.getChatInviteImporters",
      { peer: TEAM, offsetUser: { _: "inputUserEmpty" } },
      [-1001234567890],
    ],
  ])("requestChats finds every chat of %s %j", async (method, params, chats) => {
    const found = await requestChats(await build(method, params), 999);
    expect([...(found ?? [])].sort()).toEqual([...chats].sort());
  });

  it.each([
    ["help.getConfig", {}],
    ["messages.getMessages", { id: [] }],
    ["messages.getDialogs", { offsetPeer: "me" }],
    ["messages.getDialogs", { peer: { _: "inputPeerSelf" } }],
    ["messages.search", { peer: { _: "inputPeerEmpty" }, fromId: "me", q: "hello" }],
    [
      "messages.getPeerDialogs",
      {
        peers: [
          { _: "inputDialogPeer", peer: "me" },
          { _: "inputDialogPeerFolder", folderId: 1 },
        ],
      },
    ],
    ["messages.getChats", { id: [4242] }],
    ["messages.noSuchMethod", { peer: { _: "inputPeerSelf" } }],
  ])("requestChats finds nothing that limits %s %j", async (method, params) => {
    expect(await requestChats(await build(method, params), 999)).toBe(null);
  });

  it("sends a method the schema does not know as given", async () => {
    expect(await build("messages.noSuchMethod", { peer: "me" })).toEqual({
      _: "messages.noSuchMethod",
      peer: "me",
    } as never);
  });
});
