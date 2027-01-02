import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { applyEdit } from "../src/edit/apply";
import { FileEditor } from "../src/edit/editor";
import { tools } from "../src/agent/tools";
import type { ToolContext } from "../src/agent/tools";
describe("applyEdit", () => {
  it("applies an exact match", () => {
    const r = applyEdit({ before: "hello world", search: "world", replace: "there" });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("hello there");
    expect(r.strategy).toBe("exact");
  });
  it("refuses loose matches that span most of the file", () => {
    const filler = Array.from({ length: 500 }, (_, i) => `padding line ${i}`).join("\n");
    const before = `alpha marker\n${filler}\nomega marker`;
    const r = applyEdit({ before, search: "alpha marker\nomega marker", replace: "X" });
    expect(r.ok).toBe(false);
  });
  it("tolerates trailing-whitespace drift", () => {
    const r = applyEdit({ before: "a\n  b   \nc", search: "a\n  b\nc", replace: "a\nb\nc" });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("trim");
  });
  it("tolerates blank-line collapse", () => {
    const r = applyEdit({ before: "a\n\n\n\nb", search: "a\n\nb", replace: "a\nb" });
    expect(r.ok).toBe(true);
  });
  it("rejects ambiguous match without replaceAll", () => {
    const r = applyEdit({ before: "x\nfoo\ny\nfoo\nz", search: "foo", replace: "bar" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/multiple locations/);
  });
  it("replaces all with replaceAll", () => {
    const r = applyEdit({ before: "x\nfoo\ny\nfoo\nz", search: "foo", replace: "bar", replaceAll: true });
    expect(r.ok).toBe(true);
    expect(r.matches).toBe(2);
    expect(r.after).toBe("x\nbar\ny\nbar\nz");
  });
  it("uses windowed fuzzy match when whitespace differs", () => {
    const r = applyEdit({
      before: "function f() {\n    return 1;\n}",
      search: "function f() {\n  return 1;\n}",
      replace: "function f() {\n  return 2;\n}",
    });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("fuzzy");
  });
  it("fuzzy match on CRLF files replaces at correct offsets", () => {
    const r = applyEdit({ before: "bb\r\ncc\r\n", search: "  bb\n  cc", replace: "XX" });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("fuzzy");
    expect(r.after).toBe("XX\r\n");
  });
  it("fuzzy match on mixed line endings keeps the trailing line", () => {
    const r = applyEdit({
      before: "aa\r\nbb\r\ncc",
      search: "  bb\n  cc",
      replace: "YY",
    });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("fuzzy");
    expect(r.after).toBe("aa\r\nYY");
  });
  it("returns ok=false with a clear error when no match", () => {
    const r = applyEdit({ before: "hello", search: "missing", replace: "x" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
  });
  it("writes (replaces) when search is empty", () => {
    const r = applyEdit({ before: "abc", search: "", replace: "def" });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("def");
    expect(r.strategy).toBe("write");
  });
  it("applies plain multiline replacement", () => {
    const before = "function add(a, b) {\n  return a + b\n}\n";
    const r = applyEdit({ before, search: "function add(a, b) {\n  return a + b\n}", replace: "function add(a, b) {\n  return a + b + 0\n}" });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("function add(a, b) {\n  return a + b + 0\n}\n");
    expect(r.strategy).toBe("exact");
  });
  it("edits content containing diff-like marker lines literally", () => {
    const before = "Title\n=======\nBody\n";
    const r = applyEdit({ before, search: "Title\n=======\nBody", replace: "Title\nNew Body" });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("exact");
    expect(r.after).toBe("Title\nNew Body\n");
  });
  it("treats SEARCH/REPLACE syntax as literal text, not a diff block", () => {
    const literal = "<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE";
    const before = `docs:\n${literal}\n`;
    const r = applyEdit({ before, search: literal, replace: "fixed" });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("docs:\nfixed\n");
    const absent = applyEdit({ before: "const x = 1\n", search: "<<<<<<< SEARCH\nconst x = 1\n=======\nconst x = 2\n>>>>>>> REPLACE", replace: "" });
    expect(absent.ok).toBe(false);
    expect(absent.error).toMatch(/not found/);
  });
  it("falls back to fuzzy match for plain text when whitespace drifts", () => {
    const r = applyEdit({
      before: "function f() {\n    return 1;\n}\n",
      search: "function f() {\n  return 1;\n}",
      replace: "function f() {\n  return 2;\n}",
    });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("fuzzy");
    expect(r.after).toBe("function f() {\n  return 2;\n}\n");
  });
  it("trims trailing whitespace while preserving CRLF endings", () => {
    const r = applyEdit({ before: "aa\r\nbb  \r\ncc\r\n", search: "aa\nbb\ncc", replace: "ZZ" });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("trim");
    expect(r.after).toBe("ZZ\r\n");
  });
  it("rejects oversized needles without scanning", () => {
    const big = Array.from({ length: 3000 }, (_, i) => `line ${i} body text here`).join("\n");
    const needle = Array.from({ length: 2000 }, (_, i) => `nope ${i}`).join("\n");
    const r = applyEdit({ before: big, search: needle, replace: "X" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
    const hit = applyEdit({ before: `${big}\nneedle-marker\n`, search: "needle-marker", replace: "FOUND" });
    expect(hit.ok).toBe(true);
    expect(hit.strategy).toBe("exact");
    expect(hit.after).toContain("FOUND");
  });
  it("does not corrupt files when trimmed line matches overlap under replaceAll", () => {
    const r = applyEdit({ before: "a  \na  \na  \n", search: "a\na", replace: "X", replaceAll: true });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("trim");
    expect(r.after).toBe("X\na  \n");
  });
  it("rejects ambiguous whitespace-normalized and fuzzy matches unless replaceAll is set", () => {
    const before = "foo()  \nbar()\nx\nfoo()  \nbar()\n";
    const amb = applyEdit({ before, search: "foo()\nbar()", replace: "baz()" });
    expect(amb.ok).toBe(false);
    expect(amb.error).toMatch(/multiple locations/);
    const all = applyEdit({ before, search: "foo()\nbar()", replace: "baz()", replaceAll: true });
    expect(all.ok).toBe(true);
    expect(all.matches).toBe(2);
    expect(all.after).toBe("baz()\nx\nbaz()\n");
    const fuzzyBefore = "  foo()\n    bar()\nmiddle\n  foo()\n    bar()\n";
    const fuzzyAmb = applyEdit({ before: fuzzyBefore, search: "foo()\nbar()", replace: "baz()" });
    expect(fuzzyAmb.ok).toBe(false);
    expect(fuzzyAmb.error).toMatch(/multiple locations/);
  });
});
describe("file.edit replace validation and deletion", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  });
  async function setup(content: string): Promise<{ tmp: string; ctx: ToolContext }> {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-edit-guard-"));
    dirs.push(tmp);
    await fs.writeFile(path.join(tmp, "a.txt"), content, "utf-8");
    return { tmp, ctx: { root: tmp, workspacePath: tmp } as unknown as ToolContext };
  }
  it("requires an explicit string replace and a non-empty search", async () => {
    const { ctx } = await setup("function getVersion() {\n  return 1;\n}\n");
    const missing = await tools["file.edit"].fn({ path: "a.txt", search: "function getVersion() {\n  return 1;\n}" }, ctx);
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/requires a string `replace`/);
    const emptySearch = await tools["file.edit"].fn({ path: "a.txt", search: "", replace: "x" }, ctx);
    expect(emptySearch.ok).toBe(false);
    expect(emptySearch.output).toMatch(/non-empty string `search`/);
  });
  it("deletes a matched block with an explicit empty replace", async () => {
    const { tmp, ctx } = await setup("function getVersion() {\n  return 1;\n}\n");
    const r = await tools["file.edit"].fn({ path: "a.txt", search: "  return 1;\n", replace: "" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("Edited a.txt");
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("function getVersion() {\n}\n");
  });
});
describe("file.edit batch mode", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  });
  async function setupBatch(): Promise<{ tmp: string; ctx: ToolContext }> {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-edit-batch-"));
    dirs.push(tmp);
    await fs.writeFile(path.join(tmp, "a.txt"), "hello world\nfoo bar\n", "utf-8");
    await fs.writeFile(path.join(tmp, "b.txt"), "alpha\nbeta\n", "utf-8");
    return { tmp, ctx: { root: tmp, workspacePath: tmp } as unknown as ToolContext };
  }
  it("applies multi-file multi-site edits atomically", async () => {
    const { tmp, ctx } = await setupBatch();
    const r = await tools["file.edit"].fn(
      {
        edits: [
          { file: "a.txt", search: "hello world", replace: "hi world" },
          { file: "a.txt", search: "foo bar", replace: "baz qux" },
          { file: "b.txt", search: "alpha", replace: "ALPHA" },
        ],
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(r.touchedFiles).toEqual(["a.txt", "b.txt"]);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("hi world\nbaz qux\n");
    expect(await fs.readFile(path.join(tmp, "b.txt"), "utf-8")).toBe("ALPHA\nbeta\n");
  });
  it("rolls back all files when one edit fails", async () => {
    const { tmp, ctx } = await setupBatch();
    const r = await tools["file.edit"].fn(
      {
        edits: [
          { file: "a.txt", search: "hello world", replace: "hi world" },
          { file: "b.txt", search: "MISSING", replace: "X" },
        ],
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/edits\[1\]/);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("hello world\nfoo bar\n");
    expect(await fs.readFile(path.join(tmp, "b.txt"), "utf-8")).toBe("alpha\nbeta\n");
  });
  it("rejects mixing single and batch modes", async () => {
    const { ctx } = await setupBatch();
    const r = await tools["file.edit"].fn({ path: "a.txt", edits: [{ file: "a.txt", search: "hello", replace: "hi" }] }, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/either `edits`.*or/i);
  });
  it("allows per-edit deletion with an empty replace", async () => {
    const { tmp, ctx } = await setupBatch();
    const r = await tools["file.edit"].fn({ edits: [{ file: "a.txt", search: "hello ", replace: "" }] }, ctx);
    expect(r.ok).toBe(true);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("world\nfoo bar\n");
  });
  it("rejects ambiguous match without replaceAll", async () => {
    const { tmp, ctx } = await setupBatch();
    await fs.writeFile(path.join(tmp, "c.txt"), "x\nfoo\ny\nfoo\nz", "utf-8");
    const r = await tools["file.edit"].fn({ edits: [{ file: "c.txt", search: "foo", replace: "bar" }] }, ctx);
    expect(r.ok).toBe(false);
    expect(await fs.readFile(path.join(tmp, "c.txt"), "utf-8")).toBe("x\nfoo\ny\nfoo\nz");
  });
  it("supports replaceAll and empty-replace deletion in batch", async () => {
    const { tmp, ctx } = await setupBatch();
    await fs.writeFile(path.join(tmp, "c.txt"), "x\nfoo\ny\nfoo\nz", "utf-8");
    await fs.writeFile(path.join(tmp, "d.txt"), "keep\nremove me\nkeep\n", "utf-8");
    const r = await tools["file.edit"].fn(
      {
        edits: [
          { file: "c.txt", search: "foo", replace: "bar", replaceAll: true },
          { file: "d.txt", search: "remove me\n", replace: "" },
        ],
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(await fs.readFile(path.join(tmp, "c.txt"), "utf-8")).toBe("x\nbar\ny\nbar\nz");
    expect(await fs.readFile(path.join(tmp, "d.txt"), "utf-8")).toBe("keep\nkeep\n");
  });
  it("enforces max edits/files limits", async () => {
    const { ctx } = await setupBatch();
    const many = Array.from({ length: 21 }, () => ({ file: "a.txt", search: "hello", replace: "hi" }));
    const r = await tools["file.edit"].fn({ edits: many }, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/at most 20/);
  });
  it("fails cleanly for missing files without writing others", async () => {
    const { tmp, ctx } = await setupBatch();
    const r = await tools["file.edit"].fn({ edits: [{ file: "a.txt", search: "hello", replace: "hi" }, { file: "nope.txt", search: "x", replace: "y" }] }, ctx);
    expect(r.ok).toBe(false);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("hello world\nfoo bar\n");
  });
  it("applies batch edits through aliased paths to the same file sequentially", async () => {
    const { tmp } = await setupBatch();
    const editor = new FileEditor(tmp);
    const r = await editor.applyBatch([
      { file: "./a.txt", search: "hello", replace: "hi" },
      { file: "a.txt", search: "world", replace: "there" },
    ]);
    expect(r.ok).toBe(true);
    expect(r.perFile).toHaveLength(1);
    expect(r.perFile[0].matches).toBe(2);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("hi there\nfoo bar\n");
  });
});
describe("file.edit compact diff output", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  });
  async function setupDir(): Promise<string> {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-edit-diff-"));
    dirs.push(tmp);
    return tmp;
  }
  it("returns changed lines with line numbers to the model", async () => {
    const tmp = await setupDir();
    await fs.writeFile(path.join(tmp, "a.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\n", "utf-8");
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const r = await tools["file.edit"].fn({ path: "a.ts", search: "const e = 5;", replace: "const e = 6;" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("Edited a.ts");
    expect(r.output).toContain("-5 const e = 5;");
    expect(r.output).toContain("+5 const e = 6;");
  });
  it("caps long diffs", async () => {
    const tmp = await setupDir();
    await fs.writeFile(path.join(tmp, "big.txt"), Array.from({ length: 400 }, (_, i) => `old line ${i}`).join("\n") + "\n", "utf-8");
    const big = Array.from({ length: 400 }, (_, i) => `new line ${i} with more text`).join("\n");
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const r = await tools["file.edit"].fn({ path: "big.txt", search: "old line 0", replace: big }, ctx);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("diff cut at 3000 chars");
    expect(r.output.length).toBeLessThan(3600);
  });
  it("write reports size without echoing content", async () => {
    const tmp = await setupDir();
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const r = await tools["file.write"].fn({ path: "new.txt", content: "a\nb\n" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("Wrote new.txt (2 lines, 4 bytes)");
    expect(r.output).not.toContain("Changed lines");
  });
});
describe("FileEditor limits, validation, and atomicity", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  });
  async function setup(files: Record<string, string> = {}): Promise<{ tmp: string; ed: FileEditor }> {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-editor-"));
    dirs.push(tmp);
    for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(tmp, name), content, "utf-8");
    return { tmp, ed: new FileEditor(tmp) };
  }
  it("validates read offsets and limits and enforces the 4 MiB read/edit cap", async () => {
    const { tmp, ed } = await setup({ "a.txt": "line1\nline2\nline3\n" });
    expect(await ed.read("a.txt", { offset: 2, limit: 1 })).toBe("line2");
    await expect(ed.read("a.txt", { offset: 0 })).rejects.toThrow(/Invalid read offset/);
    await expect(ed.read("a.txt", { limit: 0 })).rejects.toThrow(/Invalid read limit/);
    expect(await ed.exists("a.txt")).toBe(true);
    expect(await ed.exists("missing.txt")).toBe(false);
    await fs.writeFile(path.join(tmp, "big.txt"), Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
    await expect(ed.read("big.txt")).rejects.toThrow(/4 MiB/);
    const edit = await ed.apply("big.txt", "a", "b");
    expect(edit.ok).toBe(false);
    expect(edit.error).toMatch(/too large to edit/);
  });
  it("does not write when validation rejects and releases the file lock", async () => {
    const { tmp, ed } = await setup({ "a.txt": "hello\n" });
    await expect(ed.apply("a.txt", "hello", "secret", {
      validate: async () => { throw new Error("secret scan blocked"); },
    })).rejects.toThrow("secret scan blocked");
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("hello\n");
    const retry = await ed.apply("a.txt", "hello", "world");
    expect(retry.ok).toBe(true);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("world\n");
  });
  it("creates new files on empty search and reports missing files on non-empty search", async () => {
    const { tmp, ed } = await setup();
    const missing = await ed.apply("nope.txt", "x", "y");
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/File does not exist/);
    const created = await ed.apply("nested/new.txt", "", "hi\n");
    expect(created.ok).toBe(true);
    expect(created.strategy).toBe("write");
    expect(await fs.readFile(path.join(tmp, "nested", "new.txt"), "utf-8")).toBe("hi\n");
  });
  it("rejects batch size, file-count, and per-edit limits before writing", async () => {
    const { tmp, ed } = await setup({ "a.txt": "a" });
    const tooManyFiles = Array.from({ length: 11 }, (_, i) => ({ file: `f${i}.txt`, search: "a", replace: "b" }));
    expect((await ed.applyBatch(tooManyFiles)).error).toMatch(/Too many files/);
    const huge = await ed.applyBatch([{ file: "a.txt", search: "x".repeat(100_001), replace: "" }]);
    expect(huge.ok).toBe(false);
    expect(huge.error).toMatch(/100KB/);
    expect((await ed.applyBatch([])).error).toMatch(/non-empty array/);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("a");
  });
  it("rolls back batch validation failures without writing any file", async () => {
    const { tmp, ed } = await setup({ "a.txt": "a", "b.txt": "b" });
    const r = await ed.applyBatch(
      [
        { file: "a.txt", search: "a", replace: "A" },
        { file: "b.txt", search: "b", replace: "B" },
      ],
      { validate: async (file) => { if (file === "b.txt") throw new Error("rejected b"); } },
    );
    expect(r.ok).toBe(false);
    expect(r.failedFile).toBe("b.txt");
    expect(r.error).toContain("rejected b");
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("a");
    expect(await fs.readFile(path.join(tmp, "b.txt"), "utf-8")).toBe("b");
  });
  it.skipIf(process.platform === "win32")("preserves file mode across atomic writes", async () => {
    const { tmp, ed } = await setup({ "a.txt": "old\n" });
    await fs.chmod(path.join(tmp, "a.txt"), 0o600);
    const r = await ed.apply("a.txt", "old", "new");
    expect(r.ok).toBe(true);
    expect((await fs.stat(path.join(tmp, "a.txt"))).mode & 0o777).toBe(0o600);
  });
});