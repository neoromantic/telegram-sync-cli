import { accessSync, constants, statSync } from "node:fs";
import { basename } from "node:path";
import type { tl } from "@mtcute/bun";
import { type ArgsDef, defineCommand } from "citty";

import { accountsDb } from "../db";
import { createChatsCache } from "../db/chats-cache";
import { createUsersCache } from "../db/users-cache";
import { getClientForAccount } from "../services/telegram";
import { ErrorCodes } from "../types";
import { openAccountCache } from "../utils/account-cache";
import { ACCOUNT_SELECTOR_DESCRIPTION } from "../utils/account-selector";
import { flagValues } from "../utils/args";
import { toLong } from "../utils/long";
import { error, success, verbose } from "../utils/output";
import { createProgress } from "../utils/progress";
import {
  reportConfigOrRateLimitError,
  wrapClientCallWithRateLimits,
} from "../utils/telegram-rate-limits";
import { checkedChat } from "./access";
import { AmbiguousPeerError, createDmLookup, resolvePeer } from "./send/peer-resolver";
import { parseHtmlCaption, sendFile, sentAttachment } from "./send/send-file";
import { cacheSentMessage, resolveSelfId } from "./send/sent-message-cache";

function extractMessageInfo(result: tl.TypeUpdates) {
  if (result._ === "updateShortSentMessage") {
    return { messageId: result.id, timestamp: result.date };
  }

  if (!("updates" in result) || !result.updates) {
    return { messageId: null, timestamp: null };
  }

  for (const update of result.updates) {
    if (update._ === "updateMessageID") {
      return {
        messageId: update.id ?? null,
        timestamp: null,
      };
    }
    if (update._ === "updateNewMessage" || update._ === "updateNewChannelMessage") {
      const message = update.message;
      if (message && (message._ === "message" || message._ === "messageService")) {
        return {
          messageId: message.id,
          timestamp: message.date,
        };
      }
    }
  }

  return { messageId: null, timestamp: null };
}

const richErrorHints: Record<string, string> = {
  RICH_MESSAGE_UNSUPPORTED:
    "Rich sending is unavailable for this account or chat. Omit the formatting flag to send plain text.",
  RICH_MESSAGE_EMPTY: "Add visible content to the rich message.",
  RICH_MESSAGE_TEXT_TOO_LONG: "Shorten the rich message text to 32768 characters or fewer.",
  RICH_MESSAGE_BLOCKS_TOO_MANY: "Use at most 500 blocks.",
  RICH_MESSAGE_MEDIA_TOO_MANY: "Use at most 50 media attachments.",
  RICH_MESSAGE_TABLE_COLS_TOO_MANY: "Use at most 20 table columns.",
};

async function handleSendError(recipient: string, err: unknown, rich: boolean) {
  const mtcute = await import("@mtcute/bun");
  if (rich && mtcute.tl.RpcError.is(err) && err.text.startsWith("RICH_MESSAGE_")) {
    error(
      ErrorCodes.TELEGRAM_ERROR,
      err.message,
      { telegramError: err.text },
      richErrorHints[err.text],
    );
  }
  const message = err instanceof Error ? err.message : "Unknown error";

  if (message.includes("PEER_ID_INVALID")) {
    error(
      ErrorCodes.TELEGRAM_ERROR,
      `Invalid recipient: ${recipient}. Make sure the user/chat exists and you have access to it.`,
      undefined,
      /^\d+$/.test(recipient.trim())
        ? "Send to the user's @username or +phone once: tg caches the user, and its ID works after that"
        : undefined,
    );
  }
  if (message.includes("USER_IS_BOT")) {
    error(ErrorCodes.TELEGRAM_ERROR, "Cannot send messages to bots this way.");
  }
  if (message.includes("CHAT_WRITE_FORBIDDEN")) {
    error(ErrorCodes.TELEGRAM_ERROR, "You do not have permission to send messages in this chat.");
  }

  error(ErrorCodes.TELEGRAM_ERROR, `Failed to send message: ${message}`);
}

type RichFormat = "markdown" | "html";

function richMessage(text: string, format: RichFormat) {
  const result: tl.TypeInputRichMessage =
    format === "markdown"
      ? { _: "inputRichMessageMarkdown", markdown: text }
      : { _: "inputRichMessageHTML", html: text };
  return result;
}

function sendMessageRequest(
  peer: tl.TypeInputPeer,
  text: string,
  silent: boolean,
  replyTo: number | undefined,
  format: RichFormat | null,
) {
  const request: tl.messages.RawSendMessageRequest = {
    _: "messages.sendMessage",
    peer,
    message: format ? "" : text,
    randomId: toLong(BigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER))),
    noWebpage: false,
    silent,
  };

  if (format) request.richMessage = richMessage(text, format);

  if (replyTo) {
    request.replyTo = {
      _: "inputReplyToMessage",
      replyToMsgId: replyTo,
    };
  }
  return request;
}

type SendContent =
  | { file: null; text: string; format: RichFormat | null }
  | { file: string; caption: string; format: "html" | null; forceDocument: boolean };

async function formattedCaption(source: string) {
  const caption = await parseHtmlCaption(source);
  if (!caption) {
    error(
      ErrorCodes.INVALID_ARGS,
      "The caption's HTML is cut off: finish every tag, quote and comment, and write < as &lt;",
    );
  }
  if (caption.entities.some((entity) => entity._ === "messageEntityMentionName")) {
    error(
      ErrorCodes.INVALID_ARGS,
      "A caption can't mention a user by ID: link https://t.me/<username> instead",
    );
  }
  return caption;
}

function checkSendableFile(path: string) {
  let size: number;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error("not a regular file");
    accessSync(path, constants.R_OK);
    size = stats.size;
  } catch {
    error(ErrorCodes.INVALID_ARGS, `Not a readable file: ${path}`, {
      file: path,
    });
  }
  if (size === 0) {
    error(ErrorCodes.INVALID_ARGS, `File is empty: ${path}`, { file: path });
  }
}

function readSendContent(
  args: {
    message?: string;
    file?: string;
    caption?: string;
    "force-document"?: boolean;
    markdown?: boolean;
    html?: boolean;
  },
  rawArgs: string[],
) {
  if (args.markdown && args.html) {
    error(ErrorCodes.INVALID_ARGS, "Use --markdown or --html, not both");
  }
  const format = args.markdown ? "markdown" : args.html ? "html" : null;

  const files = flagValues(rawArgs, "file", sendArgs);
  if (files.length > 1) {
    error(ErrorCodes.INVALID_ARGS, "Send one file per message: albums aren't supported yet", {
      files,
    });
  }

  const file = args.file;
  if (file === undefined) {
    if (args.message === undefined) {
      error(ErrorCodes.INVALID_ARGS, "Pass --message <text> or --file <path>");
    }
    if (args.caption !== undefined) {
      error(ErrorCodes.INVALID_ARGS, "--caption needs --file");
    }
    if (args["force-document"]) {
      error(ErrorCodes.INVALID_ARGS, "--force-document needs --file");
    }
    if (args.message.trim() === "") {
      error(ErrorCodes.INVALID_ARGS, "Message text cannot be empty");
    }
    const result: SendContent = { file: null, text: args.message, format };
    return result;
  }

  if (format === "markdown") {
    error(ErrorCodes.INVALID_ARGS, "--markdown formats --message: format a caption with --html");
  }
  if (format && args.caption === undefined) {
    error(ErrorCodes.INVALID_ARGS, "--html with --file formats --caption");
  }

  if (args.message !== undefined) {
    error(ErrorCodes.INVALID_ARGS, "Use --caption for the text sent with --file");
  }
  checkSendableFile(file);
  const result: SendContent = {
    file,
    caption: args.caption ?? "",
    format,
    forceDocument: args["force-document"] ?? false,
  };
  return result;
}

const sendArgs = {
  to: {
    type: "string",
    description:
      "Recipient: @username, user or chat ID (as tg chats list or tg messages search print it), phone number (+…), or me (Saved Messages)",
    required: true,
  },
  message: {
    type: "string",
    alias: "m",
    description: "Message text (or use --file)",
  },
  file: {
    type: "string",
    description:
      "Send this file: a photo for JPEG/PNG/WebP images up to 10 MB, a video for MP4/MOV, otherwise a document. One per message",
  },
  caption: {
    type: "string",
    description: "Text sent with --file; --html formats it (bold, italic, links, code)",
  },
  "force-document": {
    type: "boolean",
    default: false,
    description: "Send an image or a video as a file (document), not as a photo or a video",
  },
  markdown: {
    type: "boolean",
    default: false,
    description:
      "Send --message as a rich message written in Markdown: headings, tables, lists, quotes, code, formulas",
  },
  html: {
    type: "boolean",
    default: false,
    description: "Send --message as a rich message written in HTML, or format --caption",
  },
  account: {
    type: "string",
    description: ACCOUNT_SELECTOR_DESCRIPTION,
  },
  silent: {
    type: "boolean",
    description: "Send without notification sound",
    default: false,
  },
  "reply-to": {
    type: "string",
    description: "Message ID to reply to",
  },
} satisfies ArgsDef;

/**
 * Send message command
 */
export const sendCommand = defineCommand({
  meta: {
    name: "send",
    description: "Send a message or a file to a user, group, or channel",
  },
  args: sendArgs,
  setup(ctx) {
    if (ctx.args.markdown || ctx.args.html) {
      ctx.data = readSendContent(ctx.args, ctx.rawArgs);
    }
  },
  async run({ args, rawArgs, data }) {
    const recipient = args.to;
    const silent = args.silent;
    const replyTo = args["reply-to"] ? Number.parseInt(args["reply-to"], 10) : undefined;

    const content: SendContent = data ?? readSendContent(args, rawArgs ?? []);
    const caption =
      content.file !== null && content.format ? await formattedCaption(content.caption) : null;

    const { account, db: cacheDb } = openAccountCache(args.account);
    const accountId = account.id;

    try {
      const usersCache = createUsersCache(cacheDb);
      const chatsCache = createChatsCache(cacheDb);

      const client = wrapClientCallWithRateLimits(await getClientForAccount(accountId), {
        context: "cli:send",
        accountId,
      });

      verbose(`Resolving recipient: ${recipient}`);
      const { inputPeer, name } =
        checkedChat(args, "to") ??
        (await resolvePeer(client, recipient, usersCache, chatsCache, createDmLookup(cacheDb), {
          freshUsername: true,
        }));

      const text = content.file === null ? content.text : (caption?.text ?? content.caption);
      let result: tl.TypeUpdates;
      let fileOutput = {};
      if (content.file === null) {
        verbose(`Sending message to ${name}...`);
        result = await client.call(
          sendMessageRequest(inputPeer, content.text, silent, replyTo, content.format),
        );
      } else {
        const fileName = basename(content.file);
        verbose(`Sending ${fileName} to ${name}...`);
        const sent = await sendFile(client, {
          peer: inputPeer,
          path: content.file,
          caption: text,
          entities: caption?.entities,
          silent,
          replyTo,
          forceDocument: content.forceDocument,
          progress: createProgress(fileName),
        });
        result = sent.result;
        fileOutput = {
          file: {
            name: sent.fileName,
            mimeType: sent.mimeType,
            size: sent.size,
            sentAs: sent.kind,
          },
          attachment: sentAttachment(result),
        };
      }
      const { messageId, timestamp } = extractMessageInfo(result);

      await cacheSentMessage(
        {
          cacheDb,
          getSelfId: () => resolveSelfId(client, accountId, accountsDb),
        },
        result,
        { peer: inputPeer, text, replyTo },
      );

      success({
        sent: true,
        to: {
          identifier: recipient,
          name,
        },
        messageId,
        timestamp: timestamp ? timestamp * 1000 : Date.now(),
        replyTo: replyTo ?? null,
        silent,
        format: content.format,
        ...fileOutput,
      });
    } catch (err) {
      if (err instanceof AmbiguousPeerError) {
        error(ErrorCodes.INVALID_ARGS, err.message, {
          to: err.identifier,
          candidates: err.candidates,
        });
      }
      reportConfigOrRateLimitError(err);
      await handleSendError(recipient, err, content.file === null && content.format !== null);
    }
  },
});
