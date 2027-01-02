import { describe, it, expect } from "vitest";
import {
  clampKeepTail,
  clearEstimateTokensCache,
  COMPACTION_SUMMARY_HEADER,
  decideCompaction,
  estimateTokens,
  fastJsonLength,
  renderForSummary,
  splitPreserved,
  summarizeInProcess,
} from "../src/compaction/compaction";
import { CHARS_PER_TOKEN, FACTOR, IMAGE_TOKEN_OVERHEAD } from "../src/compaction/pure";
import type { ChatMessage, ModelDescriptor } from "../src/protocol/protocol";
const m = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 0, ...extra,
});
const model: ModelDescriptor = {
  id: "m1", label: "Test", tier: "high", contextWindow: 100_000,
  costPer1mIn: 0, costPer1mOut: 0, providers: [],
};
describe("compaction fixed strategy and keepTail", () => {
  it("uses fixedAtPct as a percentage or fraction and caps it at the usable limit", () => {
    const cfg = { safetyMargin: 0, enforce: true, keepTail: 6, strategy: "fixed" as const, fixedAtPct: 75 };
    const hit = decideCompaction([], model, undefined, cfg, 76_000);
    expect(hit.shouldCompact).toBe(true);
    expect(hit.usable).toBe(75_000);
    expect(hit.reason).toContain("fixed: estimated 76000 >= 75% of window (75000)");
    const miss = decideCompaction([], model, undefined, cfg, 74_000);
    expect(miss.shouldCompact).toBe(false);
    expect(miss.reason).toContain("fixed: below 75% of window");
    const fraction = decideCompaction([], model, undefined, { ...cfg, fixedAtPct: 0.5 }, 50_000);
    expect(fraction.shouldCompact).toBe(true);
    expect(fraction.reason).toContain("50% of window (50000)");
  });
  it("clamps keepTail to 1..50 and defaults invalid values to 5", () => {
    expect(clampKeepTail(undefined)).toBe(5);
    expect(clampKeepTail("bad")).toBe(5);
    expect(clampKeepTail(Number.NaN)).toBe(5);
    expect(clampKeepTail(0)).toBe(1);
    expect(clampKeepTail(-10)).toBe(1);
    expect(clampKeepTail(6.9)).toBe(6);
    expect(clampKeepTail(100)).toBe(50);
  });
  it("protects an assistant noCompact message together with its tool results", () => {
    const chain = m("chain", "assistant", "", {
      noCompact: true,
      toolCalls: [{ id: "c1", name: "shell.run", args: {} }, { id: "c2", name: "file.write", args: {} }],
    });
    const msgs: ChatMessage[] = [
      m("sys", "system", "base"),
      m("u0", "user", "u0"),
      chain,
      m("t1", "tool", "out1", { toolCallId: "c1" }),
      m("t2", "tool", "out2", { toolCallId: "c2" }),
      m("u1", "user", "u1"),
      m("a1", "assistant", "tail assistant"),
      m("u2", "user", "tail user"),
    ];
    const split = splitPreserved(msgs, 2);
    expect(split.preserved.map((x) => x.id)).toEqual(["chain", "t1", "t2"]);
    expect(split.compactable.map((x) => x.id)).toEqual(["u0", "u1"]);
  });
});
describe("summarizeInProcess", () => {
  it("summarizes prior summaries, tools, assistants with tool names, and truncates long text", () => {
    const msgs: ChatMessage[] = [
      m("s", "system", `${COMPACTION_SUMMARY_HEADER} 2 earlier\n\nold decisions`),
      m("u", "user", "u".repeat(200)),
      m("a", "assistant", "a".repeat(200), { toolCalls: [{ id: "c1", name: "file.read", args: {} }] }),
      m("t", "tool", "t".repeat(200), { toolCallId: "c1" }),
      m("d", "developer", "dev note"),
    ];
    const out = summarizeInProcess(msgs);
    expect(out).toContain("- [prior summary]:");
    expect(out).toContain("old decisions");
    expect(out).toContain(`- [user]: ${"u".repeat(120)}`);
    expect(out).not.toContain("u".repeat(121));
    expect(out).toContain("(file.read)");
    expect(out).toContain(`- [tool c1]: ${"t".repeat(80)}`);
    expect(out).toContain("- [developer]: dev note");
  });
});
describe("renderForSummary details", () => {
  it("renders all roles, images, thinking, tool-call args, and content parts", () => {
    const longArgs = m("a2", "assistant", "", {
      toolCalls: [{ id: "c2", name: "file.write", args: { content: "z".repeat(300) } }],
    });
    const msgs: ChatMessage[] = [
      m("u", "user", "look", { images: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }, { type: "image_url", image_url: { url: "data:image/png;base64,BB" } }] }),
      m("a", "assistant", "answer", { thinking: "deep thought", toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts" } }] }),
      m("t", "tool", "result", { toolCallId: "c1" }),
      m("d", "developer", "dev note"),
      longArgs,
    ];
    const out = renderForSummary(msgs);
    expect(out).toContain("[user] look [2 images]");
    expect(out).toContain("[assistant] answer tools=file.read({\"path\":\"a.ts\"})");
    expect(out).toContain("[thinking] deep thought");
    expect(out).toContain("[tool:c1] result");
    expect(out).toContain("[developer] dev note");
    expect(out).toContain("...");
    const parts = { ...m("p", "user", ""), content: ["part one", { text: "part two" }, { other: 1 }] as unknown as string };
    const partsOut = renderForSummary([parts]);
    expect(partsOut).toContain("part one");
    expect(partsOut).toContain("part two");
  });
  it("caps individual messages", () => {
    const out = renderForSummary([m("long", "user", "y".repeat(5000))]);
    expect(out.length).toBeLessThan(2500);
    expect(out).toContain(" ...");
  });
});
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}
function randomJson(depth: number, rnd: () => number): unknown {
  const r = rnd();
  if (depth <= 0 || r < 0.3) {
    const kinds: unknown[] = ["str\nwith\tescapes\"\\", 42, -3.5, true, false, null, "plain", "café ☃ \u0000\u001f", "lone\ud800surrogate", ""];
    return kinds[Math.floor(rnd() * kinds.length)];
  }
  if (r < 0.55) {
    return Array.from({ length: Math.floor(rnd() * 5) }, () => randomJson(depth - 1, rnd));
  }
  const o: Record<string, unknown> = {};
  const n = Math.floor(rnd() * 5);
  for (let i = 0; i < n; i++) o[`k${i} "q" \\`] = randomJson(depth - 1, rnd);
  o.nested = { a: [1, undefined, () => {}, Symbol("s") as unknown], b: undefined };
  if (rnd() < 0.2) o.fn = (() => {}) as unknown;
  if (rnd() < 0.1) (o as Record<string, unknown>).big = 10n as unknown;
  return o;
}
describe("fastJsonLength parity", () => {
  it("matches JSON.stringify on fixed and seeded structures", () => {
    const fixed: unknown[] = [
      { d: new Date("2020-01-01T00:00:00.000Z") },
      {},
      [],
      { a: undefined },
      [undefined, null, 1],
      "héllo",
      -0,
      1e21,
      "control\u0001\b\f\n\r\t\"\\",
    ];
    for (const v of fixed) expect(fastJsonLength(v)).toBe(JSON.stringify(v)!.length);
    const rnd = seeded(0x12345678);
    for (let i = 0; i < 150; i++) {
      const v = randomJson(3, rnd);
      let expected: number | undefined;
      try {
        const s = JSON.stringify(v);
        expected = s === undefined ? undefined : s.length;
      } catch {
        expected = undefined;
      }
      expect(fastJsonLength(v), `case ${i}`).toBe(expected);
    }
  });
  it("omits object properties whose toJSON returns undefined, matching JSON.stringify", () => {
    const omit = { toJSON: () => undefined };
    const cases: unknown[] = [
      { a: omit },
      { a: { b: omit, c: 1 } },
      { keep: [1, 2], drop: omit },
      [omit],
      [1, omit, 3],
      omit,
      { nested: { toJSON: () => undefined } },
    ];
    for (const v of cases) {
      const json = JSON.stringify(v);
      const expected = json === undefined ? undefined : json.length;
      expect(fastJsonLength(v), `case ${JSON.stringify(v)}`).toBe(expected);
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
    expect(estimateTokens(msgs, tools)).toBe(a);
    clearEstimateTokensCache();
    expect(estimateTokens(msgs, tools)).toBe(a);
  });
  it("reflects content growth and tool definition changes", () => {
    clearEstimateTokensCache();
    const msgs = [m("1", "user", "short")];
    const before = estimateTokens(msgs);
    const grown = [{ ...msgs[0], content: "short but now much longer content here" }];
    expect(estimateTokens(grown)).toBeGreaterThan(before);
    const withTools = estimateTokens(grown, [{ description: "d".repeat(800), inputSchema: { type: "object" } }]);
    expect(withTools).toBeGreaterThan(estimateTokens(grown));
  });
  it("distinguishes image payload sizes that share ids, text length, and image count", () => {
    clearEstimateTokensCache();
    const smallUrl = "data:image/png;base64," + "A".repeat(16);
    const bigUrl = "data:image/png;base64," + "A".repeat(500_000);
    const small = m("img", "user", "look", { images: [{ type: "image_url", image_url: { url: smallUrl } }] });
    const big = m("img", "user", "look", { images: [{ type: "image_url", image_url: { url: bigUrl } }] });
    const expected = (urlLength: number): number => {
      const chars = "look".length + 10 + urlLength;
      return Math.ceil((chars / CHARS_PER_TOKEN) * FACTOR) + IMAGE_TOKEN_OVERHEAD;
    };
    const smallEstimate = estimateTokens([small]);
    const bigEstimate = estimateTokens([big]);
    expect(smallEstimate).toBe(expected(smallUrl.length));
    expect(bigEstimate).toBe(expected(bigUrl.length));
    expect(bigEstimate - smallEstimate).toBeGreaterThan(100_000);
    expect(estimateTokens([small])).toBe(smallEstimate);
  });
  it("refreshes cached estimates when same-id payload lengths change across fields", () => {
    clearEstimateTokensCache();
    const base = m("same", "assistant", "ok", {
      thinking: "aaaa",
      toolCallId: "t000",
      toolCalls: [{ id: "c1", name: "x", args: { a: "1" } }],
    });
    const baseline = estimateTokens([base]);
    expect(estimateTokens([{ ...base, thinking: "a".repeat(400) }])).toBeGreaterThan(baseline);
    expect(estimateTokens([{ ...base, toolCallId: "t".repeat(400) }])).toBeGreaterThan(baseline);
    expect(estimateTokens([{ ...base, toolCalls: [{ id: "c1", name: "x".repeat(400), args: { a: "1" } }] }])).toBeGreaterThan(baseline);
    expect(estimateTokens([{ ...base, toolCalls: [{ id: "c1", name: "x", args: { a: "1", extra: "x".repeat(400) } }] }])).toBeGreaterThan(baseline);
  });
});