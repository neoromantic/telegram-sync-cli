import type { GetHistoryRequest } from "./fake-history.test-utils";

/** This file, to pass as runCli's `entry` */
export const FAKE_CLIENT_CLI = import.meta.path;

export const FAKE_CLIENT_DESTROYED = "fake client: destroyed";

export const FAKE_CLIENT_CALL = "fake client: call";

/** Comma-separated message IDs that every chat's history holds behind the fake client */
export const FAKE_HISTORY_ENV = "FAKE_HISTORY_IDS";

/** The newest message of every chat the fake client reads */
export const FAKE_TOP_MESSAGE = 30;

/** The account the fake client is signed in as */
export const FAKE_SELF_ID = 999;

/** A message of someone else: messages.editMessage refuses it */
export const FAKE_FOREIGN_MESSAGE = 14;
/** A message that holds a file, in Saved Messages and in every channel */
export const FAKE_FILE_MESSAGE = 16;

export const FAKE_MESSAGE_DATE = 1_760_000_000;

export const FAKE_EDIT_DATE = 1_760_003_600;

/** The messages messages.getMessages finds: message ID to marked chat ID */
export const FAKE_MESSAGE_CHATS: Record<number, number> = {
  12: 10,
  13: 10,
  9: 10,
  40: 20,
  3: -4242,
  7: FAKE_SELF_ID,
  [FAKE_FILE_MESSAGE]: FAKE_SELF_ID,
};

/** A message delete refuses with MESSAGE_DELETE_FORBIDDEN */
export const FAKE_UNDELETABLE_MESSAGE = 9;

/** A message a supergroup no longer has */
export const FAKE_GONE_MESSAGE = 26;

/** A message a delete leaves in place without an error, and does not count */
export const FAKE_KEPT_MESSAGE = 27;

/** A message a delete removes, but whose fetch Telegram answers with FLOOD_WAIT */
export const FAKE_UNCHECKABLE_MESSAGE = 28;

/** A channel that protects its content: messages.forwardMessages refuses it */
export const FAKE_PROTECTED_CHANNEL = 5555555555;

/** A message messages.updatePinnedMessage refuses with CHAT_ADMIN_REQUIRED */
export const FAKE_UNPINNABLE_MESSAGE = 14;

/** The ID of the service message a pin in a group or supergroup returns */
export const FAKE_PIN_SERVICE_ID = 100;

export const FAKE_PIN_DATE = 1_760_003_600;

/** The method Telegram answers with FLOOD_WAIT_<FAKE_FLOOD_SECONDS> */
export const FAKE_FLOOD_METHOD = "help.getNearestDc";

export const FAKE_FLOOD_SECONDS = 42;

const FAKE_USERNAMES: Record<string, { users: object[]; chats: object[] }> = {
  alice: {
    users: [{ _: "user", id: 10, accessHash: 777, firstName: "Alice", username: "alice" }],
    chats: [],
  },
  bob: {
    users: [{ _: "user", id: 20, accessHash: 777, firstName: "Bob", username: "bob" }],
    chats: [],
  },
  vault: {
    users: [],
    chats: [
      {
        _: "channel",
        id: FAKE_PROTECTED_CHANNEL,
        accessHash: 777,
        title: "Vault",
        username: "vault",
        broadcast: true,
        photo: { _: "chatPhotoEmpty" },
        date: 1_700_000_000,
      },
    ],
  },
  teamchat: {
    users: [],
    chats: [
      {
        _: "channel",
        id: 1234567890,
        accessHash: 777,
        title: "Team Chat",
        username: "teamchat",
        megagroup: true,
        photo: { _: "chatPhotoEmpty" },
        date: 1_700_000_000,
      },
    ],
  },
};

/** Methods Telegram fails on its side, with the error code and text */
export const FAKE_INTERNAL_ERRORS: Record<string, [number, string]> = {
  "help.getAppConfig": [500, "INTERNAL"],
  "help.getCdnConfig": [-503, "Timeout"],
};

/** A made-up help.getConfig result */
export const FAKE_CONFIG = {
  _: "config",
  date: 1700000000,
  expires: 1700003600,
  testMode: false,
  thisDc: 2,
  dcOptions: [],
  chatSizeMax: 200,
};

interface FakeInputPeer {
  _: string;
  userId?: number;
  chatId?: number;
  channelId?: number;
}

function fakePeer(peer: FakeInputPeer | null | undefined) {
  if (peer?._ === "inputPeerChannel") {
    return { _: "peerChannel", channelId: peer.channelId };
  }
  if (peer?._ === "inputPeerChat") {
    return { _: "peerChat", chatId: peer.chatId };
  }
  return { _: "peerUser", userId: peer?.userId ?? FAKE_SELF_ID };
}

interface FakeForwardRequest {
  fromPeer: FakeInputPeer;
  toPeer: FakeInputPeer;
  id: number[];
  randomId: { toString(): string }[];
}

function fakeForward(request: FakeForwardRequest) {
  const channel = request.toPeer._ === "inputPeerChannel";
  const sources = request.id
    .map((id, i) => ({ id, randomId: request.randomId[i] }))
    .sort((a, b) => a.id - b.id);
  return {
    _: "updates",
    updates: sources.flatMap((source, i) => {
      const id = FAKE_TOP_MESSAGE + 1 + i;
      return [
        { _: "updateMessageID", id, randomId: source.randomId },
        {
          _: channel ? "updateNewChannelMessage" : "updateNewMessage",
          message: {
            _: "message",
            id,
            out: true,
            peerId: fakePeer(request.toPeer),
            fromId: { _: "peerUser", userId: FAKE_SELF_ID },
            fwdFrom: {
              _: "messageFwdHeader",
              fromId: fakePeer(request.fromPeer),
              date: FAKE_MESSAGE_DATE - 60,
            },
            date: FAKE_MESSAGE_DATE,
            message: `Forwarded message ${source.id}`,
          },
          pts: id,
          ptsCount: 1,
        },
      ];
    }),
    users: [],
    chats: [],
    date: FAKE_MESSAGE_DATE,
    seq: 0,
  };
}

interface FakePinRequest {
  id: number;
  peer: FakeInputPeer;
  silent?: boolean;
  unpin?: boolean;
}

function fakePinResponse({ id, peer, unpin }: FakePinRequest) {
  const channel = peer._ === "inputPeerChannel";
  const pinned = !unpin;
  const updates: unknown[] = [
    channel
      ? {
          _: "updatePinnedChannelMessages",
          pinned,
          channelId: peer.channelId,
          messages: [id],
          pts: 1,
          ptsCount: 1,
        }
      : {
          _: "updatePinnedMessages",
          pinned,
          peer: fakePeer(peer),
          messages: [id],
          pts: 1,
          ptsCount: 1,
        },
  ];
  if (pinned && (channel || peer._ === "inputPeerChat")) {
    updates.push({
      _: channel ? "updateNewChannelMessage" : "updateNewMessage",
      message: {
        _: "messageService",
        id: FAKE_PIN_SERVICE_ID,
        out: true,
        peerId: fakePeer(peer),
        fromId: { _: "peerUser", userId: FAKE_SELF_ID },
        replyTo: { _: "messageReplyHeader", replyToMsgId: id },
        date: FAKE_PIN_DATE,
        action: { _: "messageActionPinMessage" },
      },
      pts: 2,
      ptsCount: 1,
    });
  }
  return {
    _: "updates",
    updates,
    users: [],
    chats: [],
    date: FAKE_PIN_DATE,
    seq: 0,
  };
}

if (import.meta.main) {
  const { mock } = await import("bun:test");
  const { tl } = await import("@mtcute/bun");
  const telegram = await import("../services/telegram");
  const { paragraph, richMessage } = await import("./rich-message.test-utils");
  const { toInputPeerFromPeerId } = await import("../utils/telegram-peer-ids");
  const { historyPage } = await import("./fake-history.test-utils");
  const historyIds = (process.env[FAKE_HISTORY_ENV] ?? "").split(",").filter(Boolean).map(Number);

  setInterval(() => {}, 60_000);
  let readMaxId = 0;
  const deleted = new Set<number>();
  const client = {
    async call(request: {
      _: string;
      maxId?: number;
      username?: string;
      id?: number | Array<number | { id: number }>;
      revoke?: boolean;
      message?: string;
      richMessage?: { _: string; markdown?: string; html?: string };
      peer?: FakeInputPeer;
      channel?: { channelId: number };
      silent?: boolean;
      unpin?: boolean;
      fromPeer?: FakeInputPeer;
      toPeer?: FakeInputPeer;
      randomId?: { toString(): string }[];
    }) {
      if (request._ === "help.getConfig") return FAKE_CONFIG;
      if (request._ === "messages.getHistory") {
        return {
          ...historyPage(historyIds, request as GetHistoryRequest),
          chats: [],
          users: [],
        };
      }
      const owner = FAKE_USERNAMES[request.username ?? ""];
      if (request._ === "contacts.resolveUsername" && owner) {
        return { _: "contacts.resolvedPeer", ...owner };
      }
      if (
        (request._ === "messages.getMessages" || request._ === "channels.getMessages") &&
        Array.isArray(request.id)
      ) {
        const ids = request.id.map((item) => (typeof item === "number" ? item : item.id));
        console.error(`${FAKE_CLIENT_CALL} ${JSON.stringify({ method: request._, id: ids })}`);
        if (ids.includes(FAKE_UNCHECKABLE_MESSAGE) && deleted.has(FAKE_UNCHECKABLE_MESSAGE)) {
          throw tl.RpcError.fromTl({
            _: "rpc_error",
            errorCode: 420,
            errorMessage: `FLOOD_WAIT_${FAKE_FLOOD_SECONDS}`,
          });
        }
        const channel = request.channel;
        return {
          _: "messages.messages",
          messages: ids.map((id) => {
            const chatId = FAKE_MESSAGE_CHATS[id];
            const found = channel ? id !== FAKE_GONE_MESSAGE : chatId !== undefined;
            if (!found || deleted.has(id)) return { _: "messageEmpty", id };
            return {
              _: "message",
              id,
              out: true,
              peerId: channel
                ? { _: "peerChannel", channelId: channel.channelId }
                : fakePeer(toInputPeerFromPeerId(chatId as number, null)),
              date: FAKE_MESSAGE_DATE,
              message: "A made-up message.",
              media:
                id === FAKE_FILE_MESSAGE
                  ? {
                      _: "messageMediaDocument",
                      document: { _: "document", mimeType: "text/plain", attributes: [] },
                    }
                  : undefined,
            };
          }),
          chats: [],
          users: [],
        };
      }
      if (request._ === "messages.deleteMessages" || request._ === "channels.deleteMessages") {
        const ids = (request.id ?? []) as number[];
        console.error(
          `${FAKE_CLIENT_CALL} ${JSON.stringify({ method: request._, id: ids, revoke: request.revoke })}`,
        );
        if (ids.includes(FAKE_UNDELETABLE_MESSAGE)) {
          throw tl.RpcError.fromTl({
            _: "rpc_error",
            errorCode: 403,
            errorMessage: "MESSAGE_DELETE_FORBIDDEN",
          });
        }
        const removed = ids.filter((id) => id !== FAKE_GONE_MESSAGE && id !== FAKE_KEPT_MESSAGE);
        for (const id of removed) deleted.add(id);
        return {
          _: "messages.affectedMessages",
          pts: 1,
          ptsCount: removed.length,
        };
      }
      if (request._ === "messages.editMessage") {
        console.error(
          `${FAKE_CLIENT_CALL} ${JSON.stringify({ method: request._, id: request.id, message: request.message, rich: request.richMessage?._ })}`,
        );
        if (request.id === FAKE_FOREIGN_MESSAGE) {
          throw tl.RpcError.fromTl({
            _: "rpc_error",
            errorCode: 403,
            errorMessage: "MESSAGE_AUTHOR_REQUIRED",
          });
        }
        const channel = request.peer?._ === "inputPeerChannel";
        return {
          _: "updates",
          updates: [
            {
              _: channel ? "updateEditChannelMessage" : "updateEditMessage",
              message: {
                _: "message",
                id: request.id,
                out: true,
                peerId: fakePeer(request.peer),
                fromId: { _: "peerUser", userId: FAKE_SELF_ID },
                date: FAKE_MESSAGE_DATE,
                editDate: FAKE_EDIT_DATE,
                message: request.message ?? "",
                richMessage: request.richMessage
                  ? richMessage([
                      paragraph(request.richMessage.markdown ?? request.richMessage.html ?? ""),
                    ])
                  : undefined,
              },
              pts: 1,
              ptsCount: 1,
            },
          ],
          users: [],
          chats: [],
          date: FAKE_EDIT_DATE,
          seq: 0,
        };
      }
      if (request._ === "messages.forwardMessages") {
        const forward = request as FakeForwardRequest;
        const randomIds = new Set(forward.randomId.map(String)).size;
        console.error(
          `${FAKE_CLIENT_CALL} ${JSON.stringify({ method: request._, id: forward.id, randomIds })}`,
        );
        const refuse = (errorCode: number, errorMessage: string) =>
          tl.RpcError.fromTl({ _: "rpc_error", errorCode, errorMessage });
        if (forward.fromPeer.channelId === FAKE_PROTECTED_CHANNEL) {
          throw refuse(406, "CHAT_FORWARDS_RESTRICTED");
        }
        if (forward.id.some((id) => id > FAKE_TOP_MESSAGE)) {
          throw refuse(400, "MESSAGE_ID_INVALID");
        }
        return fakeForward(forward);
      }
      if (request._ === "messages.updatePinnedMessage") {
        const pin = request as FakePinRequest & { _: string };
        console.error(
          `${FAKE_CLIENT_CALL} ${JSON.stringify({ method: pin._, id: pin.id, silent: pin.silent, unpin: pin.unpin })}`,
        );
        if (pin.id === FAKE_UNPINNABLE_MESSAGE) {
          throw tl.RpcError.fromTl({
            _: "rpc_error",
            errorCode: 400,
            errorMessage: "CHAT_ADMIN_REQUIRED",
          });
        }
        return fakePinResponse(pin);
      }
      if (request._ === "messages.readHistory" || request._ === "channels.readHistory") {
        console.error(
          `${FAKE_CLIENT_CALL} ${JSON.stringify({ method: request._, maxId: request.maxId })}`,
        );
        readMaxId = request.maxId ?? 0;
        return request._ === "channels.readHistory"
          ? true
          : { _: "messages.affectedMessages", pts: 1, ptsCount: 1 };
      }
      if (request._ === "messages.getPeerDialogs") {
        const boundary = readMaxId || FAKE_TOP_MESSAGE;
        return {
          _: "messages.peerDialogs",
          dialogs: [
            {
              _: "dialog",
              peer: { _: "peerUser", userId: 1 },
              topMessage: FAKE_TOP_MESSAGE,
              readInboxMaxId: boundary,
              unreadCount: FAKE_TOP_MESSAGE - boundary,
            },
          ],
          messages: [],
          chats: [],
          users: [],
        };
      }
      if (request._ === FAKE_FLOOD_METHOD) {
        throw tl.RpcError.fromTl({
          _: "rpc_error",
          errorCode: 420,
          errorMessage: `FLOOD_WAIT_${FAKE_FLOOD_SECONDS}`,
        });
      }
      const internal = FAKE_INTERNAL_ERRORS[request._];
      if (internal) {
        throw tl.RpcError.fromTl({
          _: "rpc_error",
          errorCode: internal[0],
          errorMessage: internal[1],
        });
      }
      if (request._ === "messages.sendMessage") {
        throw tl.RpcError.fromTl({
          _: "rpc_error",
          errorCode: 400,
          errorMessage: "PEER_ID_INVALID",
        });
      }
      throw Object.assign(new Error("METHOD_INVALID"), { code: 400 });
    },
    async destroy() {
      await Bun.sleep(20);
      console.error(FAKE_CLIENT_DESTROYED);
    },
  };

  mock.module("../services/telegram", () => ({
    ...telegram,
    getClientForAccount: () => client,
  }));

  await import("../index");
}
