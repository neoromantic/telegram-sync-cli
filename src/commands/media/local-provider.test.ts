import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  defaultModelPath,
  installSuggestion,
  openLocalProvider,
  parseOpenAiWhisperJson,
  parseWhisperCppJson,
} from "./local-provider";

const MODEL = "/cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin";

const WHISPER_CPP_OUTPUT = {
  systeminfo: "WHISPER : COREML = 0 | MTL : EMBED_LIBRARY = 1 | ",
  model: { type: "large", multilingual: true, vocab: 51866, mels: 128 },
  params: {
    model: "/models/ggml-large-v3-turbo-q5_0.bin",
    language: "auto",
    translate: false,
  },
  result: { language: "ru" },
  transcription: [
    {
      timestamps: { from: "00:00:00,000", to: "00:00:03,680" },
      offsets: { from: 0, to: 3680 },
      text: " Я уже вышел из дома, буду у метро минут через десять.",
    },
  ],
};

const MLX_WHISPER_OUTPUT = {
  text: " Я уже вышел из дома, буду у метро минут через 10.",
  segments: [
    {
      id: 0,
      seek: 0,
      start: 0.0,
      end: 3.5,
      text: " Я уже вышел из дома, буду у метро минут через 10.",
      tokens: [50365, 4857, 50540],
      temperature: 0,
      avg_logprob: -0.14581296179029676,
      compression_ratio: 1.0632911392405062,
      no_speech_prob: 5.983544822812936e-12,
    },
  ],
  language: "ru",
};

describe("parseWhisperCppJson", () => {
  it("joins the segments and reads the detected language", () => {
    expect(parseWhisperCppJson(WHISPER_CPP_OUTPUT)).toEqual({
      text: "Я уже вышел из дома, буду у метро минут через десять.",
      language: "ru",
    });
    expect(
      parseWhisperCppJson({
        transcription: [{ text: " One." }, { text: " Two." }],
      }),
    ).toEqual({ text: "One. Two.", language: null });
  });

  it("rejects output without a transcription array", () => {
    expect(() => parseWhisperCppJson({ transcription: [{ text: "part" }, {}] })).toThrow(
      "each segment",
    );
    expect(() => parseWhisperCppJson(MLX_WHISPER_OUTPUT)).toThrow("transcription array");
  });
});

describe("parseOpenAiWhisperJson", () => {
  it("reads text and language", () => {
    expect(parseOpenAiWhisperJson(MLX_WHISPER_OUTPUT)).toEqual({
      text: "Я уже вышел из дома, буду у метро минут через 10.",
      language: "ru",
    });
  });

  it("rejects output without a text string", () => {
    expect(() => parseOpenAiWhisperJson(WHISPER_CPP_OUTPUT)).toThrow("text string");
  });
});

describe("openLocalProvider", () => {
  const on =
    (...found: string[]) =>
    (name: string) =>
      found.includes(name) ? `/bin/${name}` : null;

  function open(config: object, which: (name: string) => string | null) {
    const setup = openLocalProvider(config, MODEL, which);
    return setup.ready
      ? { declaration: setup.provider.declaration, ffmpeg: setup.ffmpeg }
      : { problem: setup.problem };
  }

  it("takes the first program on PATH, with its default model, and declares it local and free", () => {
    expect(open({}, on("whisper", "mlx_whisper", "ffmpeg"))).toEqual({
      declaration: {
        id: "local",
        engine: "mlx_whisper",
        model: "mlx-community/whisper-large-v3-turbo",
        sendsTo: null,
        cost: "free",
        input: { kind: "audio", formats: ["wav16k"] },
        batchSize: 1,
        concurrency: 1,
        maxDurationSeconds: null,
      },
      ffmpeg: "/bin/ffmpeg",
    });
    expect(open({ model: "small" }, on("whisper", "ffmpeg"))).toMatchObject({
      declaration: {
        engine: "whisper",
        model: "small",
        batchSize: Number.POSITIVE_INFINITY,
      },
    });
  });

  it("reports what is missing", () => {
    expect(open({}, on("whisper"))).toMatchObject({
      problem: {
        code: "TRANSCRIBER_NOT_FOUND",
        message: "No ffmpeg found on PATH",
        details: {
          searched: ["whisper-cli", "mlx_whisper", "whisper-ctranslate2", "whisper"],
          runnerPath: "/bin/whisper",
          ffmpeg: null,
        },
      },
    });
    expect(open({ command: "my-whisper" }, on("whisper", "ffmpeg"))).toMatchObject({
      problem: { details: { searched: ["my-whisper"], runnerPath: null } },
    });
  });

  it("runs whisper.cpp only with a model file that exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-transcriber-test-"));
    try {
      const model = join(dir, "ggml-example.bin");
      const which = on("whisper-cli", "ffmpeg");
      expect(open({}, which)).toMatchObject({
        problem: {
          code: "TRANSCRIBER_NOT_FOUND",
          message: "whisper.cpp needs a model file: transcribe.local.model is not set",
        },
      });
      expect(open({ model }, which)).toMatchObject({
        problem: {
          message: expect.stringContaining("not found or not readable"),
        },
      });
      writeFileSync(model, "x");
      expect(open({ model }, which)).toMatchObject({
        declaration: { engine: "whisper-cli", model: "ggml-example.bin" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("installSuggestion", () => {
  const both = { runner: true, ffmpeg: true };

  it("quotes a model path with a space", () => {
    expect(installSuggestion(both, defaultModelPath("/my cache"), "linux", "x64")).toContain(
      "-o '/my cache/whisper-cli/ggml-large-v3-turbo-q5_0.bin'",
    );
  });
});
