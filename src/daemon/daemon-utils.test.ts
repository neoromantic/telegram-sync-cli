import { describe, expect, it } from "bun:test";
import { formatError } from "./daemon-utils";

class CircularRef {
  self: CircularRef;

  constructor() {
    this.self = this;
  }
}

describe("formatError", () => {
  it("formats a value JSON can't serialize without throwing", () => {
    expect(formatError(new CircularRef())).toBe("[object Object]");
  });
});
