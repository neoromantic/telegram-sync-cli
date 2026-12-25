import { describe, expect, it } from "bun:test";

import { lightStem } from "./word-stems";

function stems(words: string) {
  return [...new Set(words.split(" ").map(lightStem))];
}

describe("lightStem", () => {
  it("reads ё as е", () => {
    expect(stems("ещё еще")).toEqual(["еще"]);
    expect(stems("ёлка елка ёлкой")).toEqual(["елк"]);
  });

  it("strips only the plural s of an English word", () => {
    expect(stems("meeting meetings")).toEqual(["meeting"]);
    expect(stems("city cities")).toEqual(["city"]);
    expect(lightStem("bus")).toBe("bus");
    expect(lightStem("class")).toBe("class");
    expect(lightStem("goes")).toBe("goes");
    expect(lightStem("is")).toBe("is");
  });

  it("leaves a word with a digit as it is", () => {
    for (const word of ["2ms", "квартир1ами"]) {
      expect(lightStem(word)).toBe(word);
    }
  });
});
