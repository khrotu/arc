import { describe, it, expect } from "vitest";
import { parseTomlSubset, parseFrontmatterData, assertShape, getConfig } from "../src/util/config";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
describe("TOML subset", () => {
  it("parses scalars, arrays, tables, and array-of-tables", () => {
    const doc = parseTomlSubset([
      "# comment",
      'slug = "code"',
      "count = 3",
      "ratio = 1.5",
      "flag = true",
      'allowedTools = ["file.read", "shell.run"] # trailing',
      "[table]",
      'key = "v"',
      "[[commands]]",
      'name = "build"',
      'command = "pnpm build # not a comment"',
      "[[commands]]",
      'name = "test"',
    ].join("\n"), { strings: "unescape" });
    expect(doc.slug).toBe("code");
    expect(doc.count).toBe(3);
    expect(doc.ratio).toBe(1.5);
    expect(doc.flag).toBe(true);
    expect(doc.allowedTools).toEqual(["file.read", "shell.run"]);
    expect((doc.table as Record<string, unknown>).key).toBe("v");
    const commands = doc.commands as Record<string, unknown>[];
    expect(commands).toHaveLength(2);
    expect(commands[0].command).toBe("pnpm build # not a comment");
  });
  it("keeps raw scalars in raw mode", () => {
    const doc = parseTomlSubset('path = C:\\tools\\bin # cppath\n', { strings: "raw" });
    expect(doc.path).toBe("C:\\tools\\bin");
  });
  it("round-trips quote stripping in arrays", () => {
    const doc = parseTomlSubset(`items = ["a", 'b', "c"]`);
    expect(doc.items).toEqual(["a", "b", "c"]);
  });
});
describe("parseFrontmatter", () => {
  it("splits frontmatter and body with quote stripping", () => {
    const raw = "---\nname: test-skill\ndescription: \"Does things\"\ncount: 3\n---\n# Body\nhello";
    const { data, body, found } = parseFrontmatterData(raw);
    expect(found).toBe(true);
    expect(data.name).toBe("test-skill");
    expect(data.description).toBe("Does things");
    expect(body).toBe("# Body\nhello");
  });
  it("returns the raw text when no frontmatter is present", () => {
    const { data, body, found } = parseFrontmatterData("just text");
    expect(found).toBe(false);
    expect(data).toEqual({});
    expect(body).toBe("just text");
  });
});
describe("assertShape", () => {
  it("validates shapes and reports errors", () => {
    expect(assertShape({ a: "x", n: 1 }, { a: "string", n: "number" }).ok).toBe(true);
    const bad = assertShape({ a: 1 }, { a: "string", n: "number" });
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(assertShape([1], { a: "string" }).ok).toBe(false);
    expect(assertShape({ a: "x", z: 1 }, { a: "string" }).ok).toBe(false);
    expect(assertShape({ a: "x", z: 1 }, { a: "string" }, { allowExtra: true }).ok).toBe(true);
    expect(assertShape({ tags: ["a"] }, { tags: "string[]" }).ok).toBe(true);
  });
});
describe("getConfig", () => {
  it("merges session-level arc.toml files", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-config-"));
    const ws = path.join(tmp, "ws");
    await fs.mkdir(path.join(ws, ".arc"), { recursive: true });
    await fs.writeFile(path.join(ws, ".arc", "arc.toml"), 'fromWorkspace = "yes"\n', "utf-8");
    const { data, files } = await getConfig("session", { workspaceRoot: ws });
    expect(data.fromWorkspace).toBe("yes");
    expect(files.some((f) => f.endsWith("arc.toml"))).toBe(true);
  });
});