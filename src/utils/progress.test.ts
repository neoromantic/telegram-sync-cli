import { afterEach, describe, expect, it } from "bun:test";

import { setOutputFormat } from "./output";
import { createProgress } from "./progress";

function stream(isTTY: boolean) {
  return { isTTY, write: () => true };
}

afterEach(() => {
  setOutputFormat("json");
});

describe("createProgress", () => {
  it("is undefined off a TTY and in quiet mode", () => {
    expect(createProgress("a.bin", stream(false))).toBeUndefined();
    setOutputFormat("quiet");
    expect(createProgress("a.bin", stream(true))).toBeUndefined();
  });
});
