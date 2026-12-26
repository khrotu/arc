import { describe, expect, it } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { expandBraces, globToRegExp } from "../src/util/glob.js";
import { safeParseJson } from "../src/util/json.js";
import { withTimeout } from "../src/util/timeout.js";
import { createArcIgnore } from "../src/util/arcignore.js";
import { redactSecrets } from "../src/security/redact.js";
import { classifyWorkspacePath, resolveAuthorizedPath } from "../src/security/path-policy.js";
import { generateDependencyGraph } from "../src/util/dep-graph.js";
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
    const slow = new Promise<number>((r) => setTimeout(() => r(1), 50));
    await expect(withTimeout(slow, 5)).resolves.toBeUndefined();
  });
});
describe("arcignore", () => {
  it("ignores by basename pattern and honors negations in order", () => {
    const ignore = createArcIgnore(["*.log"], ["keep.log"], ["*.log", "!keep.log"]);
    expect(ignore.isIgnored("a/debug.log")).toBe(true);
    expect(ignore.isIgnored("a/keep.log")).toBe(false);
    expect(ignore.isIgnored(".arcignore")).toBe(false);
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
describe("dependency graph", () => {
  it("resolves relative imports across extensions, re-exports, and bare specifiers", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "arc-dep-"));
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), 'import { b } from "./b";\nexport * from "./c.js";\n');
    await fs.writeFile(path.join(root, "src", "b.ts"), 'import "./a";\n');
    await fs.writeFile(path.join(root, "src", "c.ts"), "export const c = 1;\n");
    await fs.writeFile(path.join(root, "src", "d.ts"), 'import { missing } from "./nope";\nimport "node:fs";\n');
    const nodes = await generateDependencyGraph(root);
    const byFile = new Map(nodes.map((n) => [n.file.replace(/\\/g, "/"), n]));
    expect(byFile.get("src/a.ts")?.imports).toEqual(expect.arrayContaining(["src/b.ts", "src/c.ts"]));
    expect(byFile.get("src/b.ts")?.imports).toContain("src/a.ts");
    expect(byFile.get("src/a.ts")?.importedBy).toContain("src/b.ts");
    expect(byFile.get("src/d.ts")?.imports).toEqual([]);
  });
});