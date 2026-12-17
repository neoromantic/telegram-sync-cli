import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { grantAgentReports } from "./feedback";

function terminal(answer: string) {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  input.end(`${answer}\n`);
  return { input, output };
}

describe("tg feedback agent on", () => {
  it("allows agents' own reports only when the person types yes", async () => {
    expect((await grantAgentReports(terminal("sure"))).agentReports).toBe("drafts only");

    const allowed = await grantAgentReports(terminal("yes"));
    expect(allowed.agentReports).toBe("allowed");
    const file = JSON.parse(
      readFileSync(join(process.env.TELEGRAM_SYNC_CLI_DATA_DIR ?? "", "feedback.json"), "utf8"),
    );
    expect(file.agentReports).toBe(true);
  });
});
