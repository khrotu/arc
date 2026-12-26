import { describe, it, expect } from "vitest";
import {
  crushLines, crushSearch, crushSearchAsync, crushJsonArray, crushJsonArrayAsync, detectKind,
} from "../src/compress/compress";
import { planKeep, planKeepAsync, buildRelevanceQuery } from "../src/compress/bm25";
function naiveCrushLines(text: string, keepHead: number, keepTail: number): string | undefined {
  const lines = text.split(/\r?\n/);
  if (lines.length <= keepHead + keepTail) return;
  if (keepTail <= 0) return;
  const head = lines.slice(0, keepHead);
  const tail = lines.slice(-keepTail);
  const omitted = lines.length - head.length - tail.length;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const collapsed = [...head, `... (${omitted} lines omitted)`, ...tail].join(eol);
  if (collapsed.length >= text.length) return;
  return collapsed;
}
function naiveDetectKind(text: string): string {
  const t = text.trimStart();
  if (t.startsWith("[") || t.startsWith("{")) {
    if (text.length < 256 * 1024) {
      try {
        const v = JSON.parse(text);
        if (Array.isArray(v)) return "json-array";
        if (v !== null && typeof v === "object") return "json-object";
      } catch {  }
    }
  }
  const lines = text.split(/\r?\n/);
  if (text.includes("diff --git") || /^@@ /m.test(text) || (/^--- /m.test(text) && /^\+\+\+ /m.test(text))) return "diff";
  return lines.length >= 40 ? "log" : "text";
}
describe("windowed crush parity", () => {
  const texts = [
    Array.from({ length: 100 }, (_, i) => `line ${i} with some content ${i * 7}`).join("\n"),
    Array.from({ length: 100 }, (_, i) => `row ${i}\r`).join("\r\n"),
    `short\ntext`,
    Array.from({ length: 10 }, (_, i) => `l${i}`).join("\n"),
    `${"x".repeat(9000)}\n${Array.from({ length: 50 }, (_, i) => `tail ${i}`).join("\n")}`,
    Array.from({ length: 60 }, (_, i) => `head ${i}`).join("\n") + `\n${"y".repeat(9000)}`,
  ];
  it("crushLines matches the naive split implementation", () => {
    for (const text of texts) {
      for (const [h, t] of [[25, 15], [40, 20], [3, 2], [0, 5]] as const) {
        expect(crushLines(text, h, t)).toBe(naiveCrushLines(text, h, t));
      }
    }
  });
  it("detectKind agrees with the full-split reference on small texts", () => {
    const small = [
      "hello world",
      JSON.stringify([1, 2, 3]),
      JSON.stringify({ a: 1 }),
      Array.from({ length: 50 }, (_, i) => `log line ${i}`).join("\n"),
      "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b",
      "[1, 2, 3]",
    ];
    for (const text of small) {
      expect(detectKind(text)).toBe(naiveDetectKind(text));
    }
  });
  it("crushSearchAsync matches crushSearch", async () => {
    const text = Array.from({ length: 200 }, (_, i) => `src/file${i % 7}.ts:${i}: found match number ${i} with error token`).join("\n");
    expect(await crushSearchAsync(text, "file.grep", "front")).toBe(crushSearch(text, "file.grep", "front"));
    expect(await crushSearchAsync(text, "file.grep", "back")).toBe(crushSearch(text, "file.grep", "back"));
    expect(await crushSearchAsync("tiny", "x")).toBe(crushSearch("tiny", "x"));
  });
  it("crushJsonArrayAsync matches crushJsonArray", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ id: i, msg: `row ${i} ${i % 5 === 0 ? "error failure" : "ok"}` }));
    const text = JSON.stringify(rows, null, 1);
    expect(await crushJsonArrayAsync(text, "tool")).toBe(crushJsonArray(text, "tool"));
    expect(await crushJsonArrayAsync("[1,2]", "tool")).toBe(crushJsonArray("[1,2]", "tool"));
  });
  it("planKeepAsync matches planKeep", async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `row ${i} token alpha beta gamma ${i % 11 === 0 ? "error exception" : "normal"}`);
    const query = buildRelevanceQuery("find the error rows", "file.grep", "");
    for (const bias of ["front", "back", "none"] as const) {
      const sync = planKeep(rows, query, 40, bias);
      const asyncP = await planKeepAsync(rows, query, 40, bias);
      expect(asyncP).toEqual(sync);
    }
  });
});