import { describe, expect, it } from "bun:test";
import { PassThrough } from "node:stream";

import { prompt, promptPassword } from "./auth";

function streams() {
  const input = new PassThrough();
  const output = new PassThrough();
  const written = () => output.read()?.toString() ?? "";
  return { input, output, written };
}

function terminalStreams() {
  const io = streams();
  const rawMode: boolean[] = [];
  const input = Object.assign(io.input, {
    isTTY: true,
    setRawMode: (mode: boolean) => {
      rawMode.push(mode);
      return input;
    },
  });
  let written = "";
  io.output.on("data", (chunk: Buffer) => (written += chunk.toString()));
  return { input, output: io.output, written: () => written, rawMode };
}

describe("promptPassword", () => {
  it("in a terminal reads Cyrillic and Backspace, writes only the question and restores the terminal", async () => {
    const io = terminalStreams();

    const answer = promptPassword("\nPassword: ", io);
    io.input.write("\x7fпар\x7f\x7f\x7f\x7fxy\x7fz\r");

    expect(await answer).toBe("xz");
    expect(io.written()).toBe("\nPassword: \n");
    expect(io.rawMode.at(-1)).toBe(false);
  });

  it("in a terminal rejects on Ctrl+C and restores the terminal", async () => {
    const io = terminalStreams();

    const answer = promptPassword("Password: ", io);
    io.input.write("ab\x03");

    await expect(answer).rejects.toThrow("Aborted with Ctrl+C");
    expect(io.rawMode.at(-1)).toBe(false);
  });

  it("falls back to prompt when stdin is not a TTY", async () => {
    const io = streams();

    const answer = promptPassword("Password: ", io);
    io.input.write("  secret  \n");

    expect(await answer).toBe("secret");
    expect(io.written()).toBe("Password: ");
    expect(io.input.listenerCount("data")).toBe(0);
  });
});

describe("prompt", () => {
  it("asks on the output and reads one trimmed line", async () => {
    const io = streams();

    const answer = prompt("Code: ", io);
    io.input.write(" 12345 \nleft unread\n");

    expect(await answer).toBe("12345");
    expect(io.written()).toBe("Code: ");
    expect(io.input.listenerCount("data")).toBe(0);
  });
});
