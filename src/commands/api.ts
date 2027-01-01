import type { TelegramClient, tl } from "@mtcute/bun";
import { defineCommand } from "citty";

import { ALLOWED_SUGGESTION, allowedChatIds, isReadMethod } from "./access";
import { accountsDb } from "../db";
import { createChatsCache } from "../db/chats-cache";
import { createUsersCache } from "../db/users-cache";
import { getClientForAccount } from "../services/telegram";
import { ErrorCodes } from "../types";
import { openAccountCache } from "../utils/account-cache";
import { ACCOUNT_SELECTOR_DESCRIPTION } from "../utils/account-selector";
import { mergeArgs, spacedFlagValues } from "../utils/args";
import { toLong } from "../utils/long";
import { error, raw, success } from "../utils/output";
import { toMarkedPeerId } from "../utils/telegram-peer-ids";
import {
  reportConfigOrRateLimitError,
  wrapClientCallWithRateLimits,
} from "../utils/telegram-rate-limits";
import {
  AmbiguousPeerError,
  createDmLookup,
  InvalidPeerError,
  resolvePeer,
} from "./send/peer-resolver";
import { resolveSelfId } from "./send/sent-message-cache";

const TRANSIENT_TELEGRAM_CODES: ReadonlySet<unknown> = new Set([500, -503]);

/**
 * Generic API command
 *
 * Usage:
 *   tg api account.checkUsername --username myuser
 *   tg api messages.getHistory --peer @username --limit 10
 *   tg api users.getFullUser --id me
 *   tg api contacts.getContacts
 *   tg api messages.sendMessage --json '{"peer": "@user", "message": "Hello"}'
 */
export const apiCommand = defineCommand({
  meta: {
    name: "api",
    description:
      "Call any Telegram API method directly. Pass its arguments after the method as --name value or --name=value",
  },
  args: {
    method: {
      type: "positional",
      description: "Telegram API method name (e.g., account.checkUsername)",
      required: true,
    },
    json: {
      type: "string",
      alias: "j",
      description:
        "JSON string with method arguments: bytes as base64, integers above 2^53 as strings",
    },
    account: {
      type: "string",
      alias: "a",
      description: ACCOUNT_SELECTOR_DESCRIPTION,
    },
    raw: {
      type: "boolean",
      alias: "r",
      description: "Output raw response without wrapping",
      default: false,
    },
  },
  async run({ args, rawArgs }) {
    const method = args.method as string;

    if (!method.includes(".")) {
      error(
        ErrorCodes.INVALID_ARGS,
        `Invalid method name: "${method}". Expected format: namespace.methodName (e.g., account.checkUsername)`,
      );
    }

    const { account, db } = openAccountCache(args.account);
    let client: TelegramClient | undefined;

    try {
      const apiClient = wrapClientCallWithRateLimits(await getClientForAccount(account.id), {
        context: "cli:api",
        accountId: account.id,
      });
      client = apiClient;

      const cliOnlyArgs = [
        "method",
        "json",
        "j",
        "account",
        "a",
        "raw",
        "r",
        "format",
        "f",
        "verbose",
        "v",
        "quiet",
        "q",
        "_",
        "--",
      ];
      const apiArgs: Record<string, unknown> = {};
      const spaced = spacedFlagValues(rawArgs, method, args as Record<string, unknown>);

      for (const [key, value] of Object.entries(args)) {
        if (cliOnlyArgs.includes(key) || /^[\d.]/.test(key)) continue;
        apiArgs[key] = spaced.get(key) ?? value;
      }

      const params = mergeArgs(apiArgs, args.json as string | undefined);

      const usersCache = createUsersCache(db);
      const chatsCache = createChatsCache(db);
      const dms = createDmLookup(db);
      const request = await buildApiRequest(method, params, async (id) => {
        const peer = await resolvePeer(apiClient, id, usersCache, chatsCache, dms, {
          freshUsername: !isReadMethod(method),
        });
        return peer.inputPeer;
      });
      await checkRequestChats(apiClient, account.id, request);
      const result = await client.call(request);
      await closeClient(client);

      if (args.raw) {
        raw(JSON.stringify(result, replacer, 2));
      } else {
        success({
          method,
          result,
        });
      }
    } catch (err) {
      await closeClient(client);
      reportConfigOrRateLimitError(err);
      if (
        err instanceof InvalidPeerError ||
        err instanceof AmbiguousPeerError ||
        err instanceof InvalidApiArgError ||
        err instanceof (await import("@mtcute/bun")).MtInvalidPeerTypeError
      ) {
        error(ErrorCodes.INVALID_ARGS, err.message, { method });
      }
      const message = err instanceof Error ? err.message : "Unknown error";

      const code = ErrorCodes.TELEGRAM_ERROR;
      const details: Record<string, unknown> = { method };

      if (err && typeof err === "object" && "code" in err) {
        const codeValue = (err as { code?: unknown }).code;
        if (typeof codeValue === "string" || typeof codeValue === "number") {
          details.telegramErrorCode = codeValue;
        }
      }

      error(
        code,
        `API call failed: ${message}`,
        details,
        undefined,
        TRANSIENT_TELEGRAM_CODES.has(details.telegramErrorCode),
      );
    }
  },
});

interface TlArgument {
  name: string;
  type: string;
  typeModifiers?: { predicate?: string; isVector?: boolean };
}

interface TlEntry {
  kind: "class" | "method";
  name: string;
  type: string;
  arguments: TlArgument[];
}

type ResolveInputPeer = (identifier: string) => Promise<tl.TypeInputPeer>;

type MtcuteUtils = typeof import("@mtcute/bun/utils.js");

const PEER_INPUTS: Record<
  string,
  (utils: MtcuteUtils, peer: tl.TypeInputPeer, identifier: string) => unknown
> = {
  InputPeer: (_utils, peer) => peer,
  InputUser: (utils, peer, identifier) => utils.toInputUser(peer, identifier),
  InputChannel: (utils, peer, identifier) => utils.toInputChannel(peer, identifier),
};

const TL_SCALARS: Record<string, { expected: string; parse: (value: unknown) => unknown }> = {
  int: {
    expected: "int: a 32-bit integer",
    parse: (value) => toNumber(value, isInt32),
  },
  int53: {
    expected: "int53: an integer up to 2^53",
    parse: (value) => toNumber(value, Number.isSafeInteger),
  },
  long: {
    expected: 'long: a 64-bit integer, as a string above 2^53, or {"low", "high"}',
    parse: toTlLong,
  },
  double: {
    expected: "double: a number",
    parse: (value) => toNumber(value, Number.isFinite),
  },
  string: {
    expected: "string: in --json, put it in quotes",
    parse: (value) => (typeof value === "string" ? value : undefined),
  },
  bytes: {
    expected: 'bytes: a base64 string or the {"0": 1, "1": 2} object tg api prints',
    parse: toBytes,
  },
  int256: {
    expected: "int256: 32 bytes as a base64 string",
    parse: (value) => {
      const bytes = toBytes(value);
      return bytes?.length === 32 ? bytes : undefined;
    },
  },
  Bool: { expected: "Bool: true or false", parse: toBoolean },
  true: { expected: "Bool: true or false", parse: toBoolean },
};

class InvalidApiArgError extends Error {
  constructor(path: string, expected: string) {
    super(`Invalid argument ${path}: expected ${expected}`);
  }
}

/**
 * The request for `method`, typed by mtcute's TL schema at any depth. A chat
 * given as a string or number where the schema takes an InputPeer, InputUser
 * or InputChannel resolves the way `tg send --to` does; a long becomes a Long
 * and bytes a Uint8Array, also from the form `tg api` prints them in. A value
 * of another type throws InvalidApiArgError with its path. A required int or
 * long of the method left out is 0, a required randomId a random Long and a
 * required offsetPeer inputPeerEmpty. Every argument of a method the schema
 * doesn't know goes as given.
 */
export async function buildApiRequest(
  method: string,
  params: Record<string, unknown>,
  resolve: ResolveInputPeer,
) {
  const { default: schema } = await import("@mtcute/core/tl/api-schema.json");
  const utils = await import("@mtcute/bun/utils.js");
  const entries = schema.e as TlEntry[];

  async function toTlFields(entry: TlEntry, fields: Record<string, unknown>, prefix: string) {
    const typed = { ...fields };
    for (const arg of entry.arguments) {
      const key = fieldName(arg);
      const value = fields[key];
      if (arg.type === "#" || value === undefined) continue;
      const path = prefix + key;
      if (!arg.typeModifiers?.isVector) {
        typed[key] = await toTlValue(arg.type, value, path);
      } else if (Array.isArray(value)) {
        typed[key] = await Promise.all(
          value.map((item, i) => toTlValue(arg.type, item, `${path}[${i}]`)),
        );
      } else {
        throw new InvalidApiArgError(path, `an array of ${arg.type}`);
      }
    }
    return typed;
  }

  async function toTlValue(type: string, value: unknown, path: string) {
    const scalar = TL_SCALARS[type];
    if (scalar) {
      const parsed = scalar.parse(value);
      if (parsed === undefined) throw new InvalidApiArgError(path, scalar.expected);
      return parsed;
    }
    const toInput = PEER_INPUTS[type];
    if (toInput && (typeof value === "string" || typeof value === "number")) {
      const text = String(value);
      return toInput(utils, await resolve(text), text);
    }
    const entry =
      isObject(value) &&
      entries.find((e) => e.kind === "class" && e.type === type && e.name === value._);
    if (!entry) {
      const chat = toInput ? "a chat or " : "";
      throw new InvalidApiArgError(path, `${type}: ${chat}an object with "_" of that type`);
    }
    return toTlFields(entry, value, `${path}.`);
  }

  const entry = entries.find((e) => e.kind === "method" && e.name === method);
  const request: Record<string, unknown> = {
    ...(entry ? await toTlFields(entry, params, "") : params),
    _: method,
  };
  for (const arg of entry?.arguments ?? []) {
    const { predicate, isVector } = arg.typeModifiers ?? {};
    if (request[fieldName(arg)] !== undefined || predicate || isVector) continue;
    const zero = zeroValue(utils, arg);
    if (zero !== undefined) request[fieldName(arg)] = zero;
  }
  return request as unknown as tl.RpcMethod;
}

const ID_FIELDS: Record<string, Parameters<typeof toMarkedPeerId>[1]> = {
  user_id: "private",
  chat_id: "group",
  chats: "group",
  channel_id: "channel",
};

const SELF_INPUTS = new Set(["inputPeerSelf", "inputUserSelf"]);

const OPEN_INPUTS = new Set([
  "inputPeerEmpty",
  "inputUserEmpty",
  "inputChannelEmpty",
  "inputDialogPeerFolder",
]);

/**
 * The marked IDs of the chats and people a typed request names, at any depth
 * of the TL schema, or null when nothing limits it to them: it names none, or
 * has an empty peer (every chat in messages.search) or a folder. An offset
 * peer or user is a place in a list, not a chat the request is about, and a
 * field the schema doesn't know never reaches Telegram, so neither counts.
 */
export async function requestChats(request: tl.RpcMethod, selfId: number) {
  const { default: schema } = await import("@mtcute/core/tl/api-schema.json");
  const entries = schema.e as TlEntry[];
  const chats = new Set<number>();
  let open = false;

  function collect(kind: TlEntry["kind"], fields: Record<string, unknown>) {
    const name = String(fields._);
    if (SELF_INPUTS.has(name)) chats.add(selfId);
    if (OPEN_INPUTS.has(name)) open = true;
    const entry = entries.find((e) => e.kind === kind && e.name === name);
    for (const arg of entry?.arguments ?? []) {
      if (arg.name.startsWith("offset_")) continue;
      const idType = arg.type === "int53" ? ID_FIELDS[arg.name] : undefined;
      for (const value of [fields[fieldName(arg)]].flat()) {
        if (idType && typeof value === "number") chats.add(toMarkedPeerId(value, idType));
        if (isObject(value)) collect("class", value);
      }
    }
  }

  collect("method", { ...request });
  return open || chats.size === 0 ? null : chats;
}

async function checkRequestChats(client: TelegramClient, accountId: number, request: tl.RpcMethod) {
  const method = request._;
  const allowed = await allowedChatIds(accountId, { write: !isReadMethod(method) });
  if (allowed === null) return;
  const chats = await requestChats(request, await resolveSelfId(client, accountId, accountsDb));
  if (chats === null) {
    error(
      ErrorCodes.CHAT_NOT_ALLOWED,
      `This ${method} request isn't limited to chats it names, so it is refused while allowedChats is set`,
      { command: "api", method },
      "Name a chat from allowedChats in the request, or use tg chats, tg messages and tg media, which keep to allowedChats",
    );
  }
  const outside = [...chats].find((id) => !allowed.has(id));
  if (outside !== undefined) {
    error(
      ErrorCodes.CHAT_NOT_ALLOWED,
      `${method} names ${outside}, which is not in allowedChats`,
      { command: "api", method, id: outside },
      ALLOWED_SUGGESTION,
    );
  }
}

function fieldName({ name }: TlArgument) {
  return name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt32(value: unknown) {
  return Number.isInteger(value) && Number(value) === (Number(value) | 0);
}

function toNumber(value: unknown, fits: (value: unknown) => boolean) {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return fits(number) ? number : undefined;
}

function toTlLong(value: unknown) {
  if (isObject(value)) {
    return isInt32(value.low) && isInt32(value.high)
      ? toLong(value as unknown as tl.Long)
      : undefined;
  }
  const isInteger = typeof value === "string" ? /^-?\d+$/.test(value) : Number.isSafeInteger(value);
  if (!isInteger) return undefined;
  const integer = BigInt(value as string | number);
  return BigInt.asIntN(64, integer) === integer ? toLong(integer) : undefined;
}

function toBytes(value: unknown) {
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "base64");
    return bytes.toString("base64") === value ? new Uint8Array(bytes) : undefined;
  }
  if (!isObject(value)) return undefined;
  const isPrintedBytes = Object.entries(value).every(
    ([key, byte], i) =>
      key === String(i) && Number.isInteger(byte) && byte === (Number(byte) & 255),
  );
  return isPrintedBytes ? Uint8Array.from(Object.values(value) as number[]) : undefined;
}

function toBoolean(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function zeroValue(utils: MtcuteUtils, { name, type }: TlArgument) {
  if (type === "int") return 0;
  if (type === "long") return name === "random_id" ? utils.randomLong() : toLong(0);
  if (type === "InputPeer" && name === "offset_peer") {
    return { _: "inputPeerEmpty" };
  }
  return undefined;
}

async function closeClient(client: TelegramClient | undefined) {
  await client?.destroy().catch(() => {});
}

function replacer(_key: string, value: unknown) {
  if (typeof value === "bigint") {
    return value.toString();
  }
  return value;
}
