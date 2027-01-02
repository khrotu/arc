import { describe, it, expect } from "vitest";
import { extractFileSymbols, stableSymbolId, splitSearchTerms } from "../src/syms/extract";
import { rankSymbols, extractSymbolTokens } from "../src/syms/rank";
import { buildCodeContext, formatCodeContext, sanitizeQueryEcho } from "../src/syms/context";
import { gini, fileDepth, riskScore, findRedundantPairs, assertUniqueAnchor, countOccurrences } from "../src/syms/health";
const TS_SAMPLE = `export class AuthService {
  async login(user: string) {
    if (!user) throw new Error("no user");
    return validateToken(user);
  }
}
export function validateToken(t: string) {
  if (!t) throw new Error("bad token");
  return t.length > 3;
}
`;
describe("syms extract", () => {
  it("extracts classes and functions with stable ids", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const names = syms.map((s) => s.name);
    expect(names).toContain("AuthService");
    expect(names).toContain("login");
    expect(names).toContain("validateToken");
    const again = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    expect(again.map((s) => s.id)).toEqual(syms.map((s) => s.id));
    expect(stableSymbolId("a", "function", "f", 1)).toBe(stableSymbolId("a", "function", "f", 1));
  });
  it("splits camelCase search terms", () => {
    expect(splitSearchTerms("validateToken")).toContain("token");
    expect(splitSearchTerms("AuthService")).toContain("auth");
  });
  it("extracts typed and single-arg arrow consts", () => {
    const syms = extractFileSymbols("a.ts", "const f: (a: string) => number = (a) => 1;\nconst g = (x) => x;\n");
    expect(syms.map((s) => s.name)).toEqual(expect.arrayContaining(["f", "g"]));
  });
  it("does not record control keywords as functions", () => {
    const syms = extractFileSymbols("a.cs", "foreach (var x in y) {\n  using (var z = q) {\n  }\n}\n");
    expect(syms.map((s) => s.name)).not.toContain("foreach");
    expect(syms.map((s) => s.name)).not.toContain("using");
  });
  it("scores typed signatures without colon inflation", () => {
    const syms = extractFileSymbols("a.ts", "function f(a: string, b: number): boolean {\n  return true;\n}\n");
    expect(syms[0].complexity).toBeLessThan(6);
  });
  it("records call edges", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const login = syms.find((s) => s.name === "login")!;
    expect(login.calls.map((c) => c.name)).toContain("validateToken");
  });
  it("extracts python defs", () => {
    const syms = extractFileSymbols("app.py", "class Repo:\n    def save(self):\n        pass\n");
    expect(syms.map((s) => s.name)).toContain("save");
  });
  it("clamps ranges to the real end of file", () => {
    const text = "line1\nline2\nline3\nline4\n";
    const syms = extractFileSymbols("a.ts", `export function last() {\n${text}}`);
    const last = syms[syms.length - 1];
    expect(last.endLine).toBe(6);
    const one = extractFileSymbols("b.ts", "const status = compute();\nconst other = 1;\n");
    expect(one[0].endLine).toBe(1);
  });
  it("records calls on braceless declaration lines", () => {
    const syms = extractFileSymbols("a.ts", "const result = helper();\n");
    expect(syms[0].name).toBe("result");
    expect(syms[0].calls.map((c) => c.name)).toContain("helper");
  });
  it("models test-wrapper callbacks so nested calls resolve", () => {
    const syms = extractFileSymbols("t/example.test.ts", "import { it, expect } from 'vitest';\nimport { helper } from './u';\nit('works', () => {\n  expect(helper()).toBe(1);\n});\n");
    const itSym = syms.find((s) => s.name === "it")!;
    expect(itSym.kind).toBe("function");
    expect(itSym.calls.map((c) => c.name)).toContain("helper");
  });
});
describe("syms rank", () => {
  it("surfaces exact symbol matches first", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ranked = rankSymbols("validateToken", syms, 5);
    expect(ranked[0].symbol.name).toBe("validateToken");
  });
  it("extracts symbol tokens from prose", () => {
    expect(extractSymbolTokens("where is validateToken used?")).toContain("validatetoken");
  });
  it("matches stopword-only keyword queries", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ranked = rankSymbols("function", syms, 5);
    expect(ranked.some((r) => r.symbol.name === "validateToken")).toBe(true);
  });
});
describe("syms context", () => {
  it("builds one-call context with callers and code", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ctx = buildCodeContext("login authentication", syms, () => TS_SAMPLE, { maxNodes: 10 });
    expect(ctx.entryPoints.some((e) => e.qualified.includes("login"))).toBe(true);
    expect(ctx.blocks.length).toBeGreaterThan(0);
    expect(formatCodeContext(ctx)).toContain("AuthService");
  });
  it("reports ambiguous refs instead of guessing", () => {
    const a = extractFileSymbols("a.ts", "export function dup() { return 1; }\n");
    const b = extractFileSymbols("b.ts", "export function dup() { return 2; }\n Caller: dup();\n");
    const main = extractFileSymbols("main.ts", "import { dup } from './a';\nexport function run() {\n  dup();\n  dup();\n}\n");
    const ctx = buildCodeContext("run dup", [...a, ...b, ...main], (f) => (f === "main.ts" ? "x\ndup();\ndup();\n" : "x"), {
      maxNodes: 5,
    });
    expect(ctx.ambiguous).toContainEqual({ ref: "dup", candidates: ["dup", "dup"] });
  });
  it("merges overlapping blocks without negative gaps", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ctx = buildCodeContext("login", syms, () => TS_SAMPLE, { maxNodes: 10, maxCodeBlocks: 5 });
    const formatted = formatCodeContext(ctx);
    expect(ctx.blocks.length).toBeGreaterThan(0);
    expect(ctx.blocks.every((b) => b.startLine <= b.endLine)).toBe(true);
    expect(formatted).not.toMatch(/-\d+ lines/);
  });
  it("does not expand ambiguous refs into related", () => {
    const a = extractFileSymbols("a.ts", "export function dup() { return 1; }\n");
    const b = extractFileSymbols("b.ts", "export function dup() { return 2; }\n");
    const main = extractFileSymbols("main.ts", "export function run() {\n  dup();\n}\n");
    const ctx = buildCodeContext("run", [...a, ...b, ...main], () => "x", { maxNodes: 5 });
    expect(ctx.ambiguous.some((r) => r.ref === "dup")).toBe(true);
    expect(ctx.related.filter((r) => r.qualified === "dup")).toEqual([]);
  });
  it("reports omitted blocks instead of dropping them silently", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ctx = buildCodeContext("login validateToken AuthService", syms, () => TS_SAMPLE, { maxNodes: 10, maxCodeBlocks: 1 });
    expect(ctx.blocks.length).toBeLessThanOrEqual(1);
    expect(ctx.omittedBlocks.length).toBeGreaterThan(0);
    expect(formatCodeContext(ctx)).toContain("code omitted for");
  });
  it("annotates entries with matched terms", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ctx = buildCodeContext("validateToken", syms, () => TS_SAMPLE, { maxNodes: 5 });
    const top = ctx.entryPoints[0];
    expect(top.qualified).toBe("validateToken");
    expect(top.matched).toContain("validateToken");
  });
  it("sanitizes the echoed query", () => {
    expect(sanitizeQueryEcho("line1\nline2 ``` injected")).not.toContain("```");
    expect(sanitizeQueryEcho("<span>per")).toContain("&lt;");
    expect(sanitizeQueryEcho("  spaced\tout  ")).toBe("  spaced out  ");
  });
  it("hints at grep when nothing matches", () => {
    const syms = extractFileSymbols("src/auth.ts", TS_SAMPLE);
    const ctx = buildCodeContext("zzz_fake_function_xyz", syms, () => TS_SAMPLE, { maxNodes: 5 });
    expect(ctx.entryPoints.length).toBe(0);
    expect(formatCodeContext(ctx)).toContain("file.grep");
  });
});
describe("syms health", () => {
  it("gini is 0 for equal values, high for skewed", () => {
    expect(gini([5, 5, 5, 5])).toBeCloseTo(0, 5);
    expect(gini([1, 1, 1, 100])).toBeGreaterThan(0.5);
  });
  it("fileDepth finds the longest chain and is zero for an empty graph", () => {
    const edges = new Map([
      ["a", new Set(["b"])],
      ["b", new Set(["c"])],
      ["c", new Set<string>([])],
    ]);
    const { depth, chain } = fileDepth(edges);
    expect(depth).toBe(3);
    expect(chain).toEqual(["a", "b", "c"]);
    expect(fileDepth(new Map())).toEqual({ depth: 0, chain: [] });
  });
  it("risk penalizes untested complex hotspots", () => {
    const risky = riskScore({ complexity: 10, fanIn: 8, tested: false, churn90d: 30 });
    const safe = riskScore({ complexity: 10, fanIn: 8, tested: true, churn90d: 30 });
    expect(risky).toBeGreaterThan(safe * 5);
  });
  it("finds redundant blocks", () => {
    const code = "function f() { const x = 1; const y = 2; const z = 3; return x + y + z; }";
    const pairs = findRedundantPairs(
      [
        { id: "a", code },
        { id: "b", code },
      ],
      0.5,
    );
    expect(pairs.length).toBe(1);
  });
  it("atomic anchor guard refuses ambiguous matches", () => {
    expect(assertUniqueAnchor("aaa bbb aaa", "aaa").ok).toBe(false);
    expect(assertUniqueAnchor("aaa bbb ccc", "bbb").ok).toBe(true);
    expect(assertUniqueAnchor("aaa", "zzz").ok).toBe(false);
    expect(countOccurrences("a a a a a", "a")).toBe(5);
    expect(countOccurrences("aaa", "")).toBe(0);
  });
});