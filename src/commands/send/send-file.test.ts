import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelegramClient, tl } from "@mtcute/bun";
import type { uploadFile } from "@mtcute/bun/methods.js";

import {
  chooseSendKind,
  fileMimeType,
  parseHtmlCaption,
  PHOTO_MAX_BYTES,
  sendFile,
  sentAttachment,
} from "./send-file";
import { extractAttachment } from "../../utils/attachment";
import { toLong } from "../../utils/long";
import { MEDIA_FLOOD_SLEEP_MS } from "../../utils/telegram-transfer";
import { pdfDocumentMessage, videoMessage } from "../../test/media-messages.test-utils";
import { fakeBytes, photoMessage } from "../../test/photo-message.test-utils";
import { fakeMp4 } from "../../test/video-file.test-utils";

const SELF_ID = 5_550_001;
const SELF = { _: "peerUser" as const, userId: SELF_ID };
const DATE = 1_760_000_000;

type UploadParams = Parameters<typeof uploadFile>[1];

interface UploadCall {
  params: UploadParams;
  bytes: Uint8Array;
}

function fakeUpload() {
  const calls: UploadCall[] = [];
  const upload = (async (client: TelegramClient, params: UploadParams) => {
    const stream = params.file as ReadableStream<Uint8Array>;
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    calls.push({ params, bytes });
    await client.call(
      {
        _: "upload.saveFilePart",
        fileId: toLong(77),
        filePart: 0,
        bytes,
      },
      { floodSleepThreshold: Number.POSITIVE_INFINITY },
    );
    params.progressCallback?.(bytes.length, bytes.length);
    return {
      inputFile: {
        _: "inputFile",
        id: toLong(77),
        parts: 1,
        name: params.fileName ?? "unnamed",
        md5Checksum: "",
      },
      size: bytes.length,
      mime: params.fileMime ?? "application/octet-stream",
    };
  }) as unknown as typeof uploadFile;
  return { upload, calls };
}

function sentUpdates(made: { id: number }) {
  const message = made as unknown as tl.RawMessage;
  const result: tl.TypeUpdates = {
    _: "updates",
    updates: [
      { _: "updateMessageID", id: message.id, randomId: toLong(1) },
      { _: "updateNewMessage", message, pts: 1, ptsCount: 1 },
    ],
    users: [],
    chats: [],
    date: DATE,
    seq: 0,
  };
  return result;
}

function fakeClient(response: tl.TypeUpdates) {
  const events: string[] = [];
  const call = mock(async (request: { _: string }, _options?: unknown) => {
    events.push(request._);
    return request._ === "messages.sendMedia" ? response : true;
  });
  const prepare = mock(async () => {
    events.push("prepare");
  });
  return {
    client: { call, prepare } as unknown as TelegramClient,
    call,
    events,
  };
}

function sendMediaRequest(call: ReturnType<typeof fakeClient>["call"]) {
  const request = call.mock.calls
    .map(([request]) => request)
    .find((request) => request._ === "messages.sendMedia");
  expect(request).toBeDefined();
  return request as tl.messages.RawSendMediaRequest;
}

describe("chooseSendKind", () => {
  it("sends JPEG, PNG and WebP images up to 10 MB as photos", () => {
    expect(chooseSendKind("image/jpeg", 1_000, false)).toBe("photo");
    expect(chooseSendKind("image/png", PHOTO_MAX_BYTES, false)).toBe("photo");
    expect(chooseSendKind("image/webp", 50_000, false)).toBe("photo");
  });

  it("sends everything else as a document", () => {
    expect(chooseSendKind("image/gif", 1_000, false)).toBe("document");
    expect(chooseSendKind("image/png", 11 * 1024 * 1024, false)).toBe("document");
    expect(chooseSendKind("application/pdf", 1_000, false)).toBe("document");
    expect(chooseSendKind("video/mp4", 1_000, false)).toBe("document");
  });

  it("sends an image as a document when asked", () => {
    expect(chooseSendKind("image/jpeg", 1_000, true)).toBe("document");
  });
});

describe("fileMimeType", () => {
  it("reads the type from the extension, without parameters", () => {
    expect(fileMimeType("holiday.JPG")).toBe("image/jpeg");
    expect(fileMimeType("notes.txt")).toBe("text/plain");
    expect(fileMimeType("report.pdf")).toBe("application/pdf");
  });

  it("falls back to application/octet-stream", () => {
    expect(fileMimeType("README")).toBe("application/octet-stream");
    expect(fileMimeType("data.unknownext")).toBe("application/octet-stream");
  });
});

describe("sendFile", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tg-send-file-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function place(name: string, content: number | Uint8Array) {
    const dir = join(root, "nested", "dir");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, name);
    writeFileSync(path, typeof content === "number" ? fakeBytes(content, 5) : content);
    return path;
  }

  it("uploads a PNG as a photo after prepare, through the transfer client, with caption, silent and reply", async () => {
    const path = place("lake.png", 2_000);
    const response = sentUpdates(photoMessage(SELF, 42));
    const { client, call, events } = fakeClient(response);
    const { upload, calls } = fakeUpload();
    const progress = mock((_sent: number, _total: number) => {});

    const sent = await sendFile(
      client,
      {
        peer: { _: "inputPeerSelf" },
        path,
        caption: "The example lake",
        silent: true,
        replyTo: 7,
        forceDocument: false,
        progress,
      },
      { upload },
    );

    expect(sent).toMatchObject({
      result: response,
      kind: "photo",
      fileName: "lake.png",
      mimeType: "image/png",
      size: 2_000,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.bytes).toEqual(fakeBytes(2_000, 5));
    expect(calls[0]?.params).toMatchObject({
      fileName: "lake.png",
      fileSize: 2_000,
      fileMime: "image/png",
    });
    expect(progress).toHaveBeenCalledWith(2_000, 2_000);
    expect(events).toEqual(["prepare", "upload.saveFilePart", "messages.sendMedia"]);
    const part = call.mock.calls.find(([request]) => request._ === "upload.saveFilePart");
    expect(part?.[1]).toEqual({ floodSleepThreshold: MEDIA_FLOOD_SLEEP_MS });

    const request = sendMediaRequest(call);
    expect(request).toMatchObject({
      peer: { _: "inputPeerSelf" },
      message: "The example lake",
      silent: true,
      replyTo: { _: "inputReplyToMessage", replyToMsgId: 7 },
      media: {
        _: "inputMediaUploadedPhoto",
        file: { _: "inputFile", name: "lake.png" },
      },
    });
    expect(request.randomId).toBeDefined();
  });

  it("sends a PDF as a document named by its base name", async () => {
    const path = place("example-report.pdf", 1_500);
    const { client, call } = fakeClient(sentUpdates(pdfDocumentMessage(SELF, 43)));
    const { upload } = fakeUpload();

    const sent = await sendFile(
      client,
      {
        peer: { _: "inputPeerSelf" },
        path,
        caption: "",
        silent: false,
        forceDocument: false,
      },
      { upload },
    );

    expect(sent.kind).toBe("document");
    const request = sendMediaRequest(call);
    expect(request.replyTo).toBeUndefined();
    expect(request.entities).toBeUndefined();
    expect(request.media).toEqual({
      _: "inputMediaUploadedDocument",
      file: {
        _: "inputFile",
        id: toLong(77),
        parts: 1,
        name: "example-report.pdf",
        md5Checksum: "",
      },
      mimeType: "application/pdf",
      attributes: [{ _: "documentAttributeFilename", fileName: "example-report.pdf" }],
      forceFile: true,
    });
  });

  it("sends a caption written in HTML as plain text with its formatting", async () => {
    const caption = await parseHtmlCaption(
      '<b>Launch</b> day\n\nRead <a href="https://example.com/post">the post</a> &amp; reply',
    );
    expect(caption).toEqual({
      text: "Launch day\n\nRead the post & reply",
      entities: [
        { _: "messageEntityBold", offset: 0, length: 6 },
        { _: "messageEntityTextUrl", offset: 17, length: 8, url: "https://example.com/post" },
      ],
    });
    const { client, call } = fakeClient(sentUpdates(pdfDocumentMessage(SELF, 46)));
    const { upload } = fakeUpload();

    await sendFile(
      client,
      {
        peer: { _: "inputPeerSelf" },
        path: place("example-report.pdf", 1_500),
        caption: caption!.text,
        entities: caption!.entities,
        silent: false,
        forceDocument: false,
      },
      { upload },
    );

    expect(sendMediaRequest(call)).toMatchObject({
      message: caption!.text,
      entities: caption!.entities,
    });
  });

  const wholeCaptions: [string, string, string, tl.TypeMessageEntity[]][] = [
    ["an ampersand", "AT&T", "AT&T", []],
    ["a final entity", "Q3 &amp; Q4 &lt;3", "Q3 & Q4 <3", []],
    ["indents and outer line breaks", "\na\n  b\n  c\n", "\na\n  b\n  c\n", []],
    [
      "a tag left open",
      "🚀 <b>open",
      "🚀 open",
      [{ _: "messageEntityBold", offset: 3, length: 4 }],
    ],
    ["an empty tag", "a<b></b>", "a", []],
    ["a tag Telegram has no formatting for", "<h1>Q3</h1> up", "Q3 up", []],
  ];
  it.each(wholeCaptions)(
    "keeps all the text of an HTML caption with %s",
    async (_, source, text, entities) => {
      expect(await parseHtmlCaption(source)).toEqual({ text, entities });
    },
  );

  it.each(["a <b", '<a href="https://example.com>post</a>', "a <!-- b", "a</emoji> b"])(
    "refuses the cut off HTML caption %s",
    async (source) => {
      expect(await parseHtmlCaption(source)).toBeNull();
    },
  );

  async function sendVideoFile(bytes: Uint8Array, forceDocument: boolean, name = "launch.mp4") {
    const { client, call } = fakeClient(sentUpdates(videoMessage(SELF, 44)));
    const { upload } = fakeUpload();
    const sent = await sendFile(
      client,
      {
        peer: { _: "inputPeerSelf" },
        path: place(name, bytes),
        caption: "",
        silent: false,
        forceDocument,
      },
      { upload },
    );
    return { kind: sent.kind, media: sendMediaRequest(call).media };
  }

  const launch = fakeMp4({ duration: 13.1, width: 1920, height: 1080 });
  const launchAsFile = {
    _: "inputMediaUploadedDocument",
    mimeType: "video/mp4",
    attributes: [{ _: "documentAttributeFilename", fileName: "launch.mp4" }],
    forceFile: true,
  };

  it("sends an MP4 as a video with its duration and frame size", async () => {
    const { kind, media } = await sendVideoFile(launch, false);

    expect(kind).toBe("video");
    expect(media).toMatchObject({
      _: "inputMediaUploadedDocument",
      mimeType: "video/mp4",
      attributes: [
        {
          _: "documentAttributeVideo",
          duration: 13.1,
          w: 1920,
          h: 1080,
          supportsStreaming: true,
        },
        { _: "documentAttributeFilename", fileName: "launch.mp4" },
      ],
      forceFile: false,
      nosoundVideo: true,
    });
  });

  it("sends a video as a document when asked", async () => {
    const { kind, media } = await sendVideoFile(launch, true);

    expect(kind).toBe("document");
    expect(media).toMatchObject(launchAsFile);
  });

  it("sends a video file whose track it cannot read as a document", async () => {
    const { kind, media } = await sendVideoFile(fakeBytes(900, 3), false);

    expect(kind).toBe("document");
    expect(media).toMatchObject(launchAsFile);
  });

  it("sends a video that is neither MP4 nor MOV as a document", async () => {
    const { kind, media } = await sendVideoFile(launch, false, "launch.3gp");

    expect(kind).toBe("document");
    expect(media).toMatchObject({ mimeType: "video/3gpp", forceFile: true });
  });
});

describe("sentAttachment", () => {
  it("reads the file of the sent message from updates", () => {
    const message = pdfDocumentMessage(SELF, 43);
    expect(sentAttachment(sentUpdates(message))).toEqual(extractAttachment(message));
    expect(sentAttachment(sentUpdates(message))).toMatchObject({
      kind: "document",
      fileName: "example-report.pdf",
    });
  });

  it("reads the media of updateShortSentMessage", () => {
    const { media } = photoMessage(SELF, 45);
    const attachment = sentAttachment({
      _: "updateShortSentMessage",
      out: true,
      id: 45,
      pts: 1,
      ptsCount: 1,
      date: DATE,
      media,
    });
    expect(attachment).toMatchObject({ kind: "photo", mimeType: "image/jpeg" });
  });

  it("is null without a message that has a file", () => {
    expect(
      sentAttachment({
        _: "updates",
        updates: [{ _: "updateMessageID", id: 1, randomId: toLong(1) }],
        users: [],
        chats: [],
        date: DATE,
        seq: 0,
      }),
    ).toBeNull();
    expect(sentAttachment({ _: "updatesTooLong" })).toBeNull();
  });
});
