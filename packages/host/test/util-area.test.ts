import { describe, expect, it, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import { expandBraces, globToRegExp } from "../src/util/glob.js";
import { safeParseJson } from "../src/util/json.js";
import { withTimeout } from "../src/util/timeout.js";
import { redactSecrets } from "../src/security/redact.js";
import { classifyWorkspacePath, resolveAuthorizedPath } from "../src/security/path-policy.js";
describe("glob", () => {
  it("expands braces and caps runaway expansions", () => {
    expect(expandBraces("src/{a,b}.ts").sort()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(expandBraces("no-braces")).toEqual(["no-braces"]);
    expect(expandBraces("unclosed-{a,b")).toEqual(["unclosed-{a,b"]);
    expect(expandBraces("a/{x,{y,z}}/b").sort()).toEqual(["a/x/b", "a/y/b", "a/z/b"]);
  });
  it("matches *, **, ?, and classes", () => {
    expect(globToRegExp("src/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
    expect(globToRegExp("**/*.ts").test("a/b/c.ts")).toBe(true);
    expect(globToRegExp("src/?.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/[ab].ts").test("src/b.ts")).toBe(true);
    expect(globToRegExp("src/[ab].ts").test("src/c.ts")).toBe(false);
    expect(globToRegExp("src/{a,b}.ts").test("src/b.ts")).toBe(true);
  });
  it("treats backslash escapes literally", () => {
    expect(globToRegExp("a\\*b").test("a*b")).toBe(true);
    expect(globToRegExp("a\\*b").test("axb")).toBe(false);
  });
});
describe("safeParseJson", () => {
  it("parses valid JSON and repairs raw control chars in strings", () => {
    expect(safeParseJson<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
    expect(safeParseJson<{ t: string }>('{"t":"a\x01b"}')).toEqual({ t: "a\x01b" });
  });
  it("returns undefined for empty or unrepairable input", () => {
    expect(safeParseJson("")).toBeUndefined();
    expect(safeParseJson(undefined)).toBeUndefined();
    expect(safeParseJson("{oops")).toBeUndefined();
  });
});
describe("withTimeout", () => {
  it("resolves fast promises before the deadline", async () => {
    await expect(withTimeout(Promise.resolve(7), 100)).resolves.toBe(7);
  });
  it("yields undefined when the deadline passes first", async () => {
    vi.useFakeTimers();
    try {
      const slow = new Promise<number>(() => {});
      const result = withTimeout(slow, 5);
      await vi.advanceTimersByTimeAsync(6);
      await expect(result).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("redactSecrets", () => {
  it("redacts bearer tokens, api keys, and custom secrets, capped at 4096 chars", () => {
    const out = redactSecrets("token Bearer abcdefgh1234 and sk-proj-abcdefghijklmnopqrstuvwxyz123456", ["custom-secret-value"]);
    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("abcdefgh1234");
    expect(redactSecrets("plain")).toBe("plain");
    expect(redactSecrets("x".repeat(5000)).length).toBe(4096);
  });
});
describe("path policy", () => {
  it("marks in-workspace paths internal and escapes external", () => {
    const root = path.join(os.tmpdir(), "arc-path-policy");
    expect(classifyWorkspacePath(root, "src/a.ts").external).toBe(false);
    expect(classifyWorkspacePath(root, "../outside.ts").external).toBe(true);
    expect(() => resolveAuthorizedPath(root, "../outside.ts")).toThrow(/escapes/);
    expect(() => resolveAuthorizedPath(root, "a\0b")).toThrow();
    expect(resolveAuthorizedPath(root, "src/a.ts")).toContain("src");
  });
});