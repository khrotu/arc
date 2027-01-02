import { describe, it, expect } from "vitest";
import { clipHeadTail, collapseCarriageReturns, normalizeTerminalOutput, stripAnsi } from "../../src/util/terminal-text";
describe("terminal text shaping", () => {
  it("collapses carriage-return progress bars and strips ANSI", () => {
    expect(collapseCarriageReturns("10%\r20%\r100%\ndone\r\nnext")).toBe("100%\ndone\nnext");
    expect(normalizeTerminalOutput("\u001b[31merr\u001b[0m \u001b]0;title\u0007ok")).toBe("err ok");
    expect(stripAnsi("plain")).toBe("plain");
  });
  it("keeps the head and tail around the clip marker", () => {
    const out = clipHeadTail("abcdefghij", 6);
    expect(out).toContain("ab");
    expect(out).toContain("ghij");
    expect(out).toContain("omitted");
    expect(clipHeadTail("short", 20)).toBe("short");
  });
});