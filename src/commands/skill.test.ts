import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let skillModule: typeof import("./skill");
let dataDir: string;

const originalEnv = {
  apiId: process.env.TELEGRAM_API_ID,
  apiHash: process.env.TELEGRAM_API_HASH,
  dataDir: process.env.TELEGRAM_SYNC_CLI_DATA_DIR,
};

beforeAll(async () => {
  dataDir = join(
    tmpdir(),
    `telegram-sync-cli-skill-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  process.env.TELEGRAM_SYNC_CLI_DATA_DIR = dataDir;
  process.env.TELEGRAM_API_ID = "12345";
  process.env.TELEGRAM_API_HASH = "test-hash";

  mkdirSync(dataDir, { recursive: true });

  skillModule = await import("./skill");
});

afterAll(() => {
  if (originalEnv.apiId === undefined) {
    delete process.env.TELEGRAM_API_ID;
  } else {
    process.env.TELEGRAM_API_ID = originalEnv.apiId;
  }

  if (originalEnv.apiHash === undefined) {
    delete process.env.TELEGRAM_API_HASH;
  } else {
    process.env.TELEGRAM_API_HASH = originalEnv.apiHash;
  }

  if (originalEnv.dataDir === undefined) {
    delete process.env.TELEGRAM_SYNC_CLI_DATA_DIR;
  } else {
    process.env.TELEGRAM_SYNC_CLI_DATA_DIR = originalEnv.dataDir;
  }

  rmSync(dataDir, { recursive: true, force: true });
});

describe("Skill Command Helpers", () => {
  it("reports missing environment variables", async () => {
    const prevApiId = process.env.TELEGRAM_API_ID;
    const prevApiHash = process.env.TELEGRAM_API_HASH;

    try {
      delete process.env.TELEGRAM_API_ID;
      delete process.env.TELEGRAM_API_HASH;

      const result = await skillModule.validateSkillEnvironment();

      expect(result.env.telegram_api_id.valid).toBe(false);
      expect(result.env.telegram_api_hash.valid).toBe(false);
      expect(result.issues).toContain("TELEGRAM_API_ID is missing or invalid");
      expect(result.issues).toContain("TELEGRAM_API_HASH is missing or invalid");
    } finally {
      if (prevApiId === undefined) {
        delete process.env.TELEGRAM_API_ID;
      } else {
        process.env.TELEGRAM_API_ID = prevApiId;
      }

      if (prevApiHash === undefined) {
        delete process.env.TELEGRAM_API_HASH;
      } else {
        process.env.TELEGRAM_API_HASH = prevApiHash;
      }
    }
  });

  it("never writes through a link at a staging path in the skill directory", async () => {
    const dir = join(dataDir, "skills-planted");
    const skillDir = join(dir, "telegram-sync-cli");
    const outside = join(dataDir, "outside.txt");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(outside, "outside\n");
    symlinkSync(outside, join(skillDir, `.SKILL.md.${process.pid}.tmp`));

    try {
      await skillModule.installSkill(dir);

      expect(readFileSync(outside, "utf8")).toBe("outside\n");
      const path = join(skillDir, "SKILL.md");
      expect(lstatSync(path).isFile()).toBe(true);
      expect(readFileSync(path, "utf8")).toBe(skillModule.SKILL_MARKDOWN);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { force: true });
    }
  });
});

describe("tryStat", () => {
  it("returns exists: false without error for ENOENT", async () => {
    const nonExistentPath = join(dataDir, "does-not-exist-abc123");

    const result = await skillModule.tryStat(nonExistentPath);

    expect(result.exists).toBe(false);
    const notExistsResult = result as { exists: false; error?: string };
    expect(notExistsResult.error).toBeUndefined();
  });
});
