import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { NO_CREDENTIALS, runCli } from "./cli.test-utils";
import { createTestEnvironment, type TestEnvironment } from "./e2e-setup.test-utils";

describe("E2E: send --file arguments", () => {
  let env: TestEnvironment;
  let filesDir: string;

  beforeEach(() => {
    env = createTestEnvironment("send-file");
    env.initDatabase();
    env.seedAccounts([{ phone: "+15550000000", user_id: 5_550_001, is_active: true }]);
    filesDir = join(env.dataDir, "files");
    mkdirSync(filesDir, { recursive: true });
    writeFileSync(join(filesDir, "report.pdf"), "made-up report");
    writeFileSync(join(filesDir, "lake.jpg"), "made-up photo");
  });

  afterEach(() => {
    env.cleanup();
  });

  async function send(args: string[]) {
    return runCli(["send", "--to", "me", ...args], {
      env: { ...env.getCliOptions().env, ...NO_CREDENTIALS },
    });
  }

  async function expectInvalid(args: string[], message: string, details?: Record<string, unknown>) {
    const result = await send(args);
    expect(result.exitCode).toBe(3);
    expect(result.json).toMatchObject({
      success: false,
      error: {
        code: "INVALID_ARGS",
        message: expect.stringContaining(message),
        ...(details ? { details } : {}),
      },
    });
  }

  it("refuses --message with --file", async () => {
    await expectInvalid(
      ["--message", "hi", "--file", join(filesDir, "report.pdf")],
      "Use --caption for the text sent with --file",
    );
  });

  it("rejects --markdown with --html before resolving an allowed chat", async () => {
    await Bun.write(join(env.dataDir, "config.json"), JSON.stringify({ allowedChats: ["55"] }));
    await expectInvalid(["-m", "hi", "--markdown", "--html"], "Use --markdown or --html");
  });

  it("refuses a caption that mentions a user by ID before connecting", async () => {
    await expectInvalid(
      [
        "--html",
        "--file",
        join(filesDir, "report.pdf"),
        "--caption",
        '<a href="tg://user?id=5550002">Ann</a>',
      ],
      "can't mention a user by ID",
    );
  });

  it("refuses a caption with cut off HTML before connecting", async () => {
    await expectInvalid(
      ["--html", "--file", join(filesDir, "report.pdf"), "--caption", "Q3 <b"],
      "HTML is cut off",
    );
  });

  it("refuses --caption without --file", async () => {
    await expectInvalid(["--message", "hi", "--caption", "Q3"], "--caption needs --file");
  });

  it("refuses two files: albums are not supported yet", async () => {
    const pdf = join(filesDir, "report.pdf");
    const jpg = join(filesDir, "lake.jpg");
    await expectInvalid(["--file", pdf, `--file=${jpg}`], "albums aren't supported yet", {
      files: [pdf, jpg],
    });
  });

  it("accepts a readable file, with a plain or an HTML caption, and only then needs credentials", async () => {
    for (const caption of [
      ["--caption", "Q3"],
      ["--html", "--caption", '<a href="https://example.com/q3">Q3</a>'],
    ]) {
      const result = await send(["--file", join(filesDir, "report.pdf"), ...caption]);
      expect(result.exitCode).toBe(3);
      expect(result.json).toMatchObject({
        success: false,
        error: { code: "INVALID_ARGS", details: { issues: expect.any(Array) } },
      });
    }
  });
});
