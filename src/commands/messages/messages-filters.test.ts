import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ArgsDef } from "citty";

import { parseTypeArg } from "./filters";

const DEFS = {
  query: { type: "string" },
  type: { type: "string" },
} satisfies ArgsDef;

let errorSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  errorSpy = spyOn(console, "error");
});

afterEach(() => {
  errorSpy.mockRestore();
});

function codeOf(run: () => unknown) {
  try {
    run();
  } catch (err) {
    return (err as { code?: string }).code;
  }
  throw new Error("expected a failure");
}

describe("parseTypeArg", () => {
  it("reads --type=voice given as the value of --query as the query", () => {
    expect(parseTypeArg(["--query", "--type=voice", "--type", "round"], DEFS)).toEqual(["round"]);
  });

  it.each([""])("rejects %p", (value) => {
    expect(codeOf(() => parseTypeArg(["--type", value], DEFS))).toBe("INVALID_ARGS");
  });
});
