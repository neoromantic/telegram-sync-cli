import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_CREDENTIALS, runCli, runShellCommand } from "./cli.test-utils";

interface Received {
  key: string | null;
  body: Record<string, unknown>;
}

const EXPORT_GAP =
  "Wanted one week of messages from a chat. Found no date filter in the help, so I exported everything and filtered locally. It worked, but slowly.";

describe("tg feedback", () => {
  let server: ReturnType<typeof Bun.serve>;
  let received: Received[];
  let stored: Map<string, string>;
  let answer: Response | null;
  let dataDir: string;
  let env: Record<string, string>;

  const serve = () =>
    Bun.serve({
      port: 0,
      async fetch(request) {
        const key = request.headers.get("idempotency-key");
        received.push({ key, body: (await request.json()) as Record<string, unknown> });
        if (answer) return answer;
        const id = stored.get(key ?? "") ?? `fb_${stored.size + 1}`;
        stored.set(key ?? "", id);
        return Response.json({ id }, { status: 201 });
      },
    });

  beforeAll(() => {
    server = serve();
  });

  afterAll(() => server.stop(true));

  beforeEach(() => {
    received = [];
    stored = new Map();
    answer = null;
    dataDir = mkdtempSync(join(tmpdir(), "tg-e2e-feedback-"));
    env = {
      TELEGRAM_SYNC_CLI_DATA_DIR: dataDir,
      TELEGRAM_SYNC_CLI_FEEDBACK_URL: `http://127.0.0.1:${server.port}/api/feedback`,
    };
  });

  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const tg = (args: string[]) =>
    runCli(["feedback", ...args], { env: { ...env, ...NO_CREDENTIALS } });
  const failure = (stderr: string) =>
    (JSON.parse(stderr) as { error: { code: string; details: Record<string, unknown> } }).error;

  it("sends a person's report once per key, with only the fields they gave", async () => {
    const sent = await tg(["send", EXPORT_GAP, "--category", "friction"]);
    expect(sent.exitCode).toBe(0);
    const data = (sent.json as { data: { id: string; key: string; accepted: boolean } }).data;
    expect(data).toMatchObject({ accepted: true, id: "fb_1", source: "human" });
    expect(received).toHaveLength(1);
    expect(received[0]?.key).toBe(data.key);
    expect(Object.keys(received[0]?.body ?? {}).sort()).toEqual([
      "category",
      "message",
      "product",
      "source",
      "version",
    ]);
    expect(received[0]?.body).toMatchObject({
      product: "telegram-sync-cli",
      message: EXPORT_GAP,
      source: "human",
      category: "friction",
    });

    const retried = await tg(["send", EXPORT_GAP, "--category", "friction", "--key", data.key]);
    expect((retried.json as { data: { id: string } }).data.id).toBe("fb_1");
    expect(received.map((r) => r.key)).toEqual([data.key, data.key]);
    expect(stored.size).toBe(1);

    await tg(["send", "Thanks, the cache made this fast.", "--contact", "reader@example.com"]);
    expect(received[2]?.body).toMatchObject({ contact: "reader@example.com" });
    expect(received[2]?.body.category).toBeUndefined();
  });

  it("tells an unconfirmed delivery and a refusal from an accepted one", async () => {
    answer = new Response("busy", { status: 503 });
    const busy = await tg(["send", "A synthetic report, isn't it?", "--category", "bug"]);
    expect(busy.exitCode).toBe(4);
    const busyError = failure(busy.stderr);
    const key = received[0]?.key ?? null;
    expect(busyError).toMatchObject({ code: "NETWORK_ERROR", retryable: true });
    expect(busyError.details).toMatchObject({
      delivered: null,
      key,
      retry: `tg feedback send 'A synthetic report, isn'\\''t it?' --category bug --key ${key}`,
    });

    answer = null;
    const retried = await runShellCommand(String(busyError.details.retry), {
      env: { ...env, ...NO_CREDENTIALS },
    });
    expect((retried.json as { data: { id: string } }).data.id).toBe("fb_1");
    expect(received.map((r) => r.key)).toEqual([key, key]);
    expect(received[1]?.body).toEqual(received[0]?.body ?? {});

    answer = Response.json({ ok: true });
    const noReceipt = await tg(["send", "A synthetic report."]);
    expect(noReceipt.exitCode).toBe(4);
    expect(failure(noReceipt.stderr).details.delivered).toBeNull();

    server.stop(true);
    const unreachable = await tg(["send", "A synthetic report."]);
    expect(unreachable.exitCode).toBe(4);
    expect(failure(unreachable.stderr).details.delivered).toBeNull();
    server = serve();
    env.TELEGRAM_SYNC_CLI_FEEDBACK_URL = `http://127.0.0.1:${server.port}/api/feedback`;

    answer = Response.json({ error: "message too long" }, { status: 422 });
    const rejected = await tg(["send", "A synthetic report."]);
    expect(rejected.exitCode).toBe(1);
    expect(failure(rejected.stderr)).toMatchObject({
      code: "FEEDBACK_REJECTED",
      retryable: false,
      details: { delivered: false, status: 422 },
    });
  });

  it("sends an agent's own report only while the user allows it, and a draft otherwise", async () => {
    const status = await tg(["agent", "status"]);
    expect((status.json as { data: { agentReports: string } }).data.agentReports).toBe(
      "drafts only",
    );

    const refused = await tg(["send", EXPORT_GAP, "--agent", "--category", "feature"]);
    expect(refused.exitCode).toBe(1);
    expect(failure(refused.stderr)).toMatchObject({
      code: "FEEDBACK_NOT_ALLOWED",
      details: { delivered: false, draft: { message: EXPORT_GAP, category: "feature" } },
    });

    const grant = await tg(["agent", "on"]);
    expect(grant.exitCode).toBe(3);
    expect(received).toHaveLength(0);

    writeFileSync(join(dataDir, "feedback.json"), '{"agentReports":true}\n');
    const allowed = await tg(["send", EXPORT_GAP, "--agent", "--category", "feature"]);
    expect(allowed.exitCode).toBe(0);
    expect(received[0]?.body.source).toBe("agent");

    for (const extra of [
      ["--contact", "reader@example.com"],
      ["--category", "frustration"],
    ]) {
      expect((await tg(["send", "A synthetic report.", "--agent", ...extra])).exitCode).toBe(3);
    }

    expect((await tg(["send", "x".repeat(4001)])).exitCode).toBe(3);
    expect((await tg(["agent", "off"])).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(dataDir, "feedback.json"), "utf8"))).toEqual({
      agentReports: false,
    });
    expect((await tg(["send", EXPORT_GAP, "--agent"])).exitCode).toBe(1);
    expect(received).toHaveLength(1);
  });
});
