import { basename } from "node:path";
import type { TelegramClient, tl } from "@mtcute/bun";
import type { uploadFile } from "@mtcute/bun/methods.js";

import { type AttachmentInfo, extractAttachment } from "../../utils/attachment";
import { toLong } from "../../utils/long";
import { transferClient } from "../../utils/telegram-transfer";
import { readVideoMetadata } from "../../utils/video-metadata";

export type SendFileKind = "photo" | "video" | "document";

const PHOTO_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime"]);
/** Telegram's limit for a photo: a bigger image is sent as a document */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** A photo for a JPEG, PNG or WebP image up to 10 MB, otherwise a document */
export function chooseSendKind(mime: string, size: number, forceDocument: boolean) {
  return !forceDocument && PHOTO_MIME_TYPES.has(mime) && size <= PHOTO_MAX_BYTES
    ? "photo"
    : "document";
}

/** MIME type from the file's extension, without parameters such as `;charset=utf-8` */
export function fileMimeType(path: string) {
  const type = Bun.file(path).type.split(";")[0]?.trim();
  return type || "application/octet-stream";
}

/**
 * The plain text of a caption written in HTML, and its formatting; `null` when a tag, a quote
 * or a comment is cut off. `thtml` neither finishes its input nor keeps indents, so a caption
 * goes in one wrapping tag: closing it closes the tags left open, and its line break keeps the
 * indents. A wrapper that doesn't cover the whole text means the markup swallowed its end.
 */
export async function parseHtmlCaption(source: string) {
  const { thtml } = await import("@mtcute/bun");
  const { text, entities = [] } = thtml(`<emoji id="0">${source}</emoji\n>`);
  const wrapper = entities.pop();
  const whole =
    wrapper?._ === "messageEntityCustomEmoji" &&
    wrapper.documentId.isZero() &&
    wrapper.length === text.length;
  return whole ? { text, entities: entities.filter((entity) => entity.length > 0) } : null;
}

export interface SendFileRequest {
  peer: tl.TypeInputPeer;
  /** A readable regular file */
  path: string;
  caption: string;
  /** Formatting of the caption, with offsets into it */
  entities?: tl.TypeMessageEntity[];
  silent: boolean;
  replyTo?: number;
  forceDocument: boolean;
  progress?: (sent: number, total: number) => void;
}

export interface SentFile {
  result: tl.TypeUpdates;
  kind: SendFileKind;
  /** The name Telegram shows: the file's base name, never its directory */
  fileName: string;
  mimeType: string;
  size: number;
}

export interface SendFileDeps {
  /** Tests inject a fake upload */
  upload?: typeof uploadFile;
}

/**
 * Upload the file and send it. The free `uploadFile` gets the transfer
 * facade of our client, so every upload.saveFilePart goes through the
 * rate-limit wrapper like other calls.
 */
export async function sendFile(
  client: TelegramClient,
  request: SendFileRequest,
  deps: SendFileDeps = {},
) {
  const file = Bun.file(request.path);
  const fileName = basename(request.path);
  const size = file.size;
  const mimeType = fileMimeType(request.path);
  const video =
    !request.forceDocument && VIDEO_MIME_TYPES.has(mimeType)
      ? await readVideoMetadata(request.path)
      : null;
  const kind: SendFileKind = video
    ? "video"
    : chooseSendKind(mimeType, size, request.forceDocument);

  const upload = deps.upload ?? (await import("@mtcute/bun/methods.js")).uploadFile;
  await client.prepare();
  const uploaded = await upload(transferClient(client), {
    file: file.stream(),
    fileName,
    fileSize: size,
    fileMime: mimeType,
    progressCallback: request.progress,
  });

  const named: tl.TypeDocumentAttribute = { _: "documentAttributeFilename", fileName };
  const media: tl.TypeInputMedia =
    kind === "photo"
      ? { _: "inputMediaUploadedPhoto", file: uploaded.inputFile }
      : {
          _: "inputMediaUploadedDocument",
          file: uploaded.inputFile,
          mimeType: uploaded.mime,
          attributes: video
            ? [
                {
                  _: "documentAttributeVideo",
                  duration: video.duration,
                  w: video.width,
                  h: video.height,
                  supportsStreaming: video.streamable,
                },
                named,
              ]
            : [named],
          forceFile: !video,
          nosoundVideo: video ? true : undefined,
        };

  const sendRequest: tl.messages.RawSendMediaRequest = {
    _: "messages.sendMedia",
    peer: request.peer,
    media,
    message: request.caption,
    randomId: toLong(BigInt(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER))),
    silent: request.silent,
  };
  if (request.entities?.length) sendRequest.entities = request.entities;
  if (request.replyTo) {
    sendRequest.replyTo = {
      _: "inputReplyToMessage",
      replyToMsgId: request.replyTo,
    };
  }

  const result = await client.call(sendRequest);
  const value: SentFile = { result, kind, fileName, mimeType: uploaded.mime, size };
  return value;
}

/** The file of the message a messages.sendMedia response carries */
export function sentAttachment(result: tl.TypeUpdates) {
  if (result._ === "updateShortSentMessage") return extractAttachment(result);
  if (!("updates" in result)) {
    const value: AttachmentInfo | null = null;
    return value;
  }
  for (const update of result.updates) {
    if (update._ === "updateNewMessage" || update._ === "updateNewChannelMessage") {
      const attachment = extractAttachment(update.message);
      if (attachment) {
        const value: AttachmentInfo | null = attachment;
        return value;
      }
    }
  }
  const value: AttachmentInfo | null = null;
  return value;
}
