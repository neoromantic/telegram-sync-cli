import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { grantAgentReports } from "./feedback";

function terminal(answer: string) {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  input.end(answer);
  return { input, output };
}

describe("tg feedback agent on", () => {
  it("allows agents' own reports only when the person types yes, not on another answer or none", async () => {
    expect((await grantAgentReports(terminal("sure\n"))).agentReports).toBe("drafts only");
    expect((await grantAgentReports(terminal(""))).agentReports).toBe("drafts only");

    const allowed = await grantAgentReports(terminal("yes\n"));
    expect(allowed.agentReports).toBe("allowed");
    const file = JSON.parse(
      readFileSync(join(process.env.TELEGRAM_SYNC_CLI_DATA_DIR ?? "", "feedback.json"), "utf8"),
    );
    expect(file.agentReports).toBe(true);
  });
});
