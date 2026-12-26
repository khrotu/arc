import { describe, it, expect } from "vitest";
import { estimateTokens, fastJsonLength, clearEstimateTokensCache, renderForSummary } from "../src/compaction/compaction";
import { sanitizeToolChains, clearSanitizeCache } from "../src/providers/transport";
import type { ChatMessage } from "../src/protocol/protocol";
const m = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 0, ...extra,
});
function randomJson(depth: number): unknown {
  const r = Math.random();
  if (depth <= 0 || r < 0.3) {
    const kinds = ["str\nwith\tescapes\"\\", 42, -3.5, true, false, null, "plain", "café ☃ \u0000\u001f", "lone\ud800surrogate", ""];
    return kinds[Math.floor(Math.random() * kinds.length)];
  }
  if (r < 0.55) {
    return Array.from({ length: Math.floor(Math.random() * 5) }, () => randomJson(depth - 1));
  }
  const o: Record<string, unknown> = {};
  const n = Math.floor(Math.random() * 5);
  for (let i = 0; i < n; i++) o[`k${i} "q" \\`] = randomJson(depth - 1);
  o.nested = { a: [1, undefined, () => {}, Symbol("s") as unknown], b: undefined };
  if (Math.random() < 0.2) o.fn = (() => {}) as unknown;
  if (Math.random() < 0.1) (o as Record<string, unknown>).big = 10n as unknown;
  return o;
}
describe("fastJsonLength parity", () => {
  it("matches JSON.stringify length on random structures", () => {
    for (let i = 0; i < 500; i++) {
      const v = randomJson(3);
      let expected: number | undefined;
      try {
        const s = JSON.stringify(v);
        expected = s === undefined ? undefined : s.length;
      } catch {
        expected = undefined;
      }
      const fast = fastJsonLength(v);
      if (expected === undefined) {
        expect(fast).toBeUndefined();
      } else {
        expect(fast).toBe(expected);
      }
    }
  });
  it("handles dates, empties, and sparse arrays", () => {
    const cases: unknown[] = [
      { d: new Date("2020-01-01T00:00:00.000Z") },
      {},
      [],
      { a: undefined },
      [undefined, null, 1],
      "héllo",
      -0,
      1e21,
    ];
    for (const v of cases) {
      expect(fastJsonLength(v)).toBe(JSON.stringify(v)!.length);
    }
  });
});
describe("estimateTokens memo", () => {
  it("returns identical values on repeated calls and after clear", () => {
    clearEstimateTokensCache();
    const msgs = [
      m("1", "user", "hello world"),
      m("2", "assistant", "ok", { toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts", nested: { x: [1, 2, 3] } } }] }),
      m("3", "tool", "content here", { toolCallId: "c1" }),
    ];
    const tools = [{ description: "read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } }];
    const a = estimateTokens(msgs, tools);
    const b = estimateTokens(msgs, tools);
    expect(b).toBe(a);
    clearEstimateTokensCache();
    expect(estimateTokens(msgs, tools)).toBe(a);
  });
  it("is pure: same inputs always give the same output", () => {
    clearEstimateTokensCache();
    const msgs = [m("1", "system", "sys"), m("2", "user", "hi")];
    const first = estimateTokens(msgs);
    for (let i = 0; i < 5; i++) expect(estimateTokens(msgs)).toBe(first);
  });
  it("detects in-place content growth via id+len key", () => {
    clearEstimateTokensCache();
    const msgs = [m("1", "user", "short")];
    const before = estimateTokens(msgs);
    msgs[0] = { ...msgs[0], content: "short but now much longer content here" };
    expect(estimateTokens(msgs)).toBeGreaterThan(before);
  });
});
describe("sanitizeToolChains memo", () => {
  it("returns equal results and refreshes on growth", () => {
    clearSanitizeCache();
    const msgs: ChatMessage[] = [
      m("a", "assistant", "", { toolCalls: [{ id: "t1", name: "file.read", args: {} }] }),
      m("r", "tool", "out", { toolCallId: "t1" }),
    ];
    const once = sanitizeToolChains(msgs);
    const twice = sanitizeToolChains(msgs);
    expect(twice).toEqual(once);
    expect(twice).not.toBe(once);
    msgs.push(m("u", "user", "more"));
    const grown = sanitizeToolChains(msgs);
    expect(grown).toHaveLength(once.length + 1);
  });
});
describe("renderForSummary bound", () => {
  it("never exceeds 120KB", () => {
    const msgs = Array.from({ length: 500 }, (_, i) => m(String(i), "assistant", "x".repeat(2000)));
    const out = renderForSummary(msgs);
    expect(out.length).toBeLessThanOrEqual(120_000);
  });
});