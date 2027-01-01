import { ConfigError, loadAccessSettings } from "../config";
import { ErrorCodes } from "../types";
import { openAccountCache } from "../utils/account-cache";
import { positionalChat, undeclaredArg } from "../utils/args";
import { error } from "../utils/output";
import { openHistory, reportHistoryError } from "./messages/helpers";
import { resolveCachedChat, resolveHistoryChat } from "./messages/history";

type Args = Record<string, unknown>;

export interface CommandAccess {
  /** Changes something on Telegram's side: refused in read-only mode */
  write?: boolean | ((args: Args) => boolean);
  /** The args that name a chat: a chat outside allowedChats is refused */
  chatArgs?: string[];
  /** Reads across chats: the command itself lists only allowed chats (allowedChatIds) */
  crossChat?: boolean;
  /** Reads any chat and can't be limited to some: refused while allowedChats is set */
  unscopable?: boolean;
  /**
   * Reads only the cache: its chat args and allowedChats resolve from the
   * cache alone, without a Telegram connection
   */
  cacheOnly?: boolean | ((args: Args) => boolean);
}

/** `tg api` methods named get…, search…, resolve… or check… after the namespace */
export function isReadMethod(method: string) {
  const dot = method.indexOf(".");
  return dot > 0 && /^(get|search|resolve|check)/.test(method.slice(dot + 1));
}

const LOCAL: CommandAccess = {};
const CHAT: CommandAccess = { chatArgs: ["chat"] };

/**
 * Every command of the tree (src/cli.ts), by its path. A command that is
 * missing here fails at start (guardCommands) and in access.test.ts.
 * Contacts, `tg user` and `tg me` read people, not chats, so allowedChats
 * doesn't limit them; `tg status` shows counts and chat IDs, no titles or
 * messages. `tg api` checks the chats of its request itself, once they are
 * resolved.
 */
export const COMMAND_ACCESS: Record<string, CommandAccess> = {
  "auth login": { write: true },
  "auth login-qr": { write: true },
  "auth logout": { write: true },
  "auth status": LOCAL,
  "accounts list": LOCAL,
  "accounts switch": LOCAL,
  "accounts remove": LOCAL,
  "accounts info": LOCAL,
  "contacts list": LOCAL,
  "contacts search": LOCAL,
  "contacts get": LOCAL,
  "config get": LOCAL,
  "config set": LOCAL,
  "config path": LOCAL,
  "chats list": { crossChat: true },
  "chats search": { crossChat: true },
  "chats get": { chatArgs: ["id"] },
  "chats sync": CHAT,
  send: { write: true, chatArgs: ["to"] },
  "daemon start": LOCAL,
  "daemon stop": LOCAL,
  "daemon status": LOCAL,
  "db vacuum": LOCAL,
  "db migrate": LOCAL,
  "messages list": {
    chatArgs: ["chat"],
    cacheOnly: (args) => [args.type, args.since, args.until].some((value) => value !== undefined),
  },
  "messages get": CHAT,
  "messages search": { chatArgs: ["chat"], crossChat: true, cacheOnly: true },
  "messages wait": { chatArgs: ["chat"], crossChat: true },
  "messages watch": { chatArgs: ["chat"], crossChat: true },
  "messages unread": { chatArgs: ["chat"], crossChat: true },
  "messages read": { write: true, chatArgs: ["chat"] },
  "messages edit": { write: true, chatArgs: ["chat"] },
  "messages delete": { write: true, chatArgs: ["chat"] },
  "messages forward": { write: true, chatArgs: ["from", "to"] },
  "messages pin": { write: true, chatArgs: ["chat"] },
  "messages unpin": { write: true, chatArgs: ["chat"] },
  "media download": CHAT,
  "media clean": LOCAL,
  "media transcribe": CHAT,
  api: {
    write: (args) => !isReadMethod(String(args.method ?? "")),
  },
  me: LOCAL,
  user: LOCAL,
  status: LOCAL,
  "skill validate": LOCAL,
  "skill install": LOCAL,
  sql: { unscopable: true },
  "telemetry status": LOCAL,
  "telemetry on": LOCAL,
  "telemetry off": LOCAL,
  "feedback send": LOCAL,
  "feedback agent status": LOCAL,
  "feedback agent on": LOCAL,
  "feedback agent off": LOCAL,
};

/** The parts of a citty command that the walk reads */
interface CommandNode {
  args?: unknown;
  subCommands?: unknown;
  run?: unknown;
}

/** What citty passes a command's run */
export interface RunContext {
  args: Args;
  rawArgs?: string[];
}

type Run = (context: RunContext) => unknown;

/** Every command of the tree that runs, with its path (`chats list`) */
export function runnableCommands(cmd: CommandNode, prefix: string[] = []) {
  const subs = (cmd.subCommands ?? {}) as Record<string, CommandNode>;
  return Object.entries(subs).flatMap(([name, sub]) => {
    const path = [...prefix, name];
    const own = typeof sub.run === "function" ? [{ path: path.join(" "), node: sub }] : [];
    const below: Array<{ path: string; node: CommandNode }> = runnableCommands(sub, path);
    return [...own, ...below];
  });
}

const OWN_ARGS = new Set(["api", "sql"]);

/** Wrap every command's run so the args check and its COMMAND_ACCESS checks come first */
export function guardCommands(cmd: CommandNode) {
  for (const { path, node } of runnableCommands(cmd)) {
    const access = COMMAND_ACCESS[path];
    if (!access) {
      throw new Error(`tg ${path} has no entry in COMMAND_ACCESS`);
    }
    const run = node.run as Run;
    const defs = (node.args ?? {}) as Record<string, { type?: string }>;
    const positional = Object.keys(defs).filter((name) => defs[name]?.type === "positional");
    const known = { ...(cmd.args as object), ...defs };
    node.run = async (context: RunContext) => {
      const problem = OWN_ARGS.has(path) ? null : undeclaredArg(context.rawArgs ?? [], known);
      if (problem) {
        error(ErrorCodes.INVALID_ARGS, problem, undefined, `tg ${path} --help lists its options`);
      }
      await checkAccess(path, access, context, positional);
      return run(context);
    };
  }
}

async function readAccessSettings() {
  try {
    return await loadAccessSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      error(ErrorCodes.INVALID_ARGS, err.message, { issues: err.issues });
    }
    throw err;
  }
}

const READ_ONLY_SUGGESTION =
  "Read-only mode allows only reads. readOnly in config.json or TELEGRAM_SYNC_CLI_READ_ONLY turns it on; tg status shows it";

/**
 * Refuse the command before it runs: READ_ONLY for a write in read-only
 * mode, CHAT_NOT_ALLOWED for a chat outside allowedChats or for a command
 * that can't be limited to chats while the list is set
 */
export async function checkAccess(
  path: string,
  access: CommandAccess,
  { args, rawArgs = [] }: RunContext,
  positional: string[] = [],
) {
  if (!access.write && !access.chatArgs && !access.unscopable) return;
  const settings = await readAccessSettings();

  const write = typeof access.write === "function" ? access.write(args) : access.write;
  if (write && settings.readOnly) {
    const method = path === "api" ? String(args.method ?? "") : null;
    error(
      ErrorCodes.READ_ONLY,
      method === null
        ? `Read-only mode is on, and tg ${path} changes Telegram`
        : `Read-only mode is on, and ${method} is not a read method (get…, search…, resolve…, check…)`,
      { command: path, ...(method !== null && { method }) },
      READ_ONLY_SUGGESTION,
    );
  }

  const allowed = settings.allowedChats;
  if (allowed === null) return;
  if (access.unscopable) {
    error(
      ErrorCodes.CHAT_NOT_ALLOWED,
      `tg ${path} can't be limited to the chats in allowedChats, so it is off while allowedChats is set`,
      { command: path },
      "Use tg chats, tg messages and tg media, which keep to allowedChats",
    );
  }
  const cacheOnly =
    typeof access.cacheOnly === "function" ? access.cacheOnly(args) : access.cacheOnly === true;
  const chats = new Map<string, CheckedChat>();
  for (const name of access.chatArgs ?? []) {
    const input = positional.includes(name) ? positionalChat(args[name], rawArgs) : args[name];
    if (typeof input === "string" && input.trim() !== "") {
      const { account } = openAccountCache(args.account as string | undefined);
      args.account = String(account.id);
      const deps = openHistory(account.id, "cli:allowed-chats");
      const resolve = chatResolver(deps, { write: write === true, cacheOnly });
      chats.set(name, await checkChatAllowed(input, allowed, resolve));
    }
  }
  checkedChats.set(args, chats);
}

type CheckedChat = Awaited<ReturnType<typeof resolveHistoryChat>>;

const checkedChats = new WeakMap<Args, Map<string, CheckedChat>>();

/**
 * The chat that checkAccess resolved and let through for the arg, or
 * undefined when it checked none (allowedChats is not set). A command acts
 * on this chat, not on its own second resolution, which could land on
 * another chat; checkAccess also pins `args.account` to the account it
 * checked, so a switch of the active account in between changes nothing.
 */
export function checkedChat(args: Args, name: string) {
  return checkedChats.get(args)?.get(name);
}

type Resolve = (identifier: string) => Promise<CheckedChat>;

function chatResolver(
  deps: ReturnType<typeof openHistory>,
  { write, cacheOnly }: { write: boolean; cacheOnly: boolean },
) {
  const resolve: Resolve = cacheOnly
    ? (identifier) => resolveCachedChat(identifier, deps)
    : (identifier) => resolveHistoryChat(deps.client, identifier, deps, { freshUsername: write });
  return resolve;
}

async function resolveAllowed(entries: string[], resolve: Resolve) {
  const ids = new Set<number>();
  for (const entry of entries) {
    ids.add(/^-?\d+$/.test(entry) ? Number(entry) : (await resolve(entry)).chatId);
  }
  return ids;
}

export const ALLOWED_SUGGESTION =
  "Only the chats in allowedChats (config.json or TELEGRAM_SYNC_CLI_ALLOWED_CHATS) can be used; tg status lists them";

async function checkChatAllowed(input: string, allowed: string[], resolve: Resolve) {
  let chat: CheckedChat;
  let ids: Set<number>;
  try {
    chat = await resolve(input);
    ids = await resolveAllowed(allowed, resolve);
  } catch (err) {
    reportHistoryError(err, `check ${input} against allowedChats`);
  }
  if (!ids.has(chat.chatId)) {
    error(
      ErrorCodes.CHAT_NOT_ALLOWED,
      `Chat ${input} is not in allowedChats`,
      { chat: input, id: chat.chatId },
      ALLOWED_SUGGESTION,
    );
  }
  return chat;
}

/**
 * For a command that reads across chats, and for `tg api`: the marked IDs of
 * allowedChats, or null when every chat is allowed. `cacheOnly` resolves them
 * from the cache alone, without a Telegram connection; `write` resolves every
 * @name through Telegram.
 */
export async function allowedChatIds(accountId: number, { cacheOnly = false, write = false } = {}) {
  const { allowedChats } = await readAccessSettings();
  if (allowedChats === null) return null;
  const deps = openHistory(accountId, "cli:allowed-chats");
  try {
    return await resolveAllowed(allowedChats, chatResolver(deps, { write, cacheOnly }));
  } catch (err) {
    reportHistoryError(err, "resolve allowedChats");
  }
}
