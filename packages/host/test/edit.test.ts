import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { applyEdit } from "../src/edit/apply";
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
  it("applies a SEARCH/REPLACE block passed as the search argument", () => {
    const block = `src/foo.ts
<<<<<<< SEARCH
function add(a, b) {
  return a + b
}
=======
function add(a, b) {
  return a + b + 0
}
>>>>>>> REPLACE`;
    const r = applyEdit({
      before: "function add(a, b) {\n  return a + b\n}\n",
      search: block,
      replace: "",
    });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("function add(a, b) {\n  return a + b + 0\n}\n");
    expect(r.strategy).toBe("exact");
  });
  it("applies a SEARCH/REPLACE block without a filename header", () => {
    const block = `<<<<<<< SEARCH
const x = 1
=======
const x = 2
>>>>>>> REPLACE`;
    const r = applyEdit({
      before: "const x = 1\n",
      search: block,
      replace: "",
    });
    expect(r.ok).toBe(true);
    expect(r.after).toBe("const x = 2\n");
  });
  it("extracts diff block content and falls back to fuzzy match when whitespace drifts", () => {
    const block = `<<<<<<< SEARCH
function f() {
  return 1;
}
=======
function f() {
  return 2;
}
>>>>>>> REPLACE`;
    const r = applyEdit({
      before: "function f() {\n    return 1;\n}\n",
      search: block,
      replace: "",
    });
    expect(r.ok).toBe(true);
    expect(r.strategy).toBe("fuzzy");
    expect(r.after).toBe("function f() {\n  return 2;\n}\n");
  });
  it("returns a clear error when a diff block is missing the divider", () => {
    const r = applyEdit({
      before: "hello world",
      search: "<<<<<<< SEARCH\nworld\n>>>>>>> REPLACE",
      replace: "ignored",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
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
});
describe("file.edit empty-replace guard", () => {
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
  it("rejects a missing or empty plain-text replace instead of blanking the match", async () => {
    const { ctx } = await setup("function getVersion() {\n  return 1;\n}\n");
    const missing = await tools["file.edit"].fn({ path: "a.txt", search: "function getVersion() {\n  return 1;\n}" }, ctx);
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/non-empty `replace`/);
    const empty = await tools["file.edit"].fn({ path: "a.txt", search: "return 1;", replace: "" }, ctx);
    expect(empty.ok).toBe(false);
    expect(empty.output).toMatch(/non-empty `replace`/);
  });
  it("still allows explicit deletion via an empty SEARCH/REPLACE block", async () => {
    const { tmp, ctx } = await setup("keep\nremove me\nkeep\n");
    const block = "x\n<<<<<<< SEARCH\nremove me\n=======\n\n>>>>>>> REPLACE";
    const r = await tools["file.edit"].fn({ path: "a.txt", search: block, replace: "" }, ctx);
    expect(r.ok).toBe(true);
    expect(await fs.readFile(path.join(tmp, "a.txt"), "utf-8")).toBe("keep\n\nkeep\n");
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
  it("enforces per-edit empty-replace guard with index", async () => {
    const { ctx } = await setupBatch();
    const r = await tools["file.edit"].fn({ edits: [{ file: "a.txt", search: "hello", replace: "" }] }, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/non-empty/);
  });
  it("rejects ambiguous match without replaceAll", async () => {
    const { tmp, ctx } = await setupBatch();
    await fs.writeFile(path.join(tmp, "c.txt"), "x\nfoo\ny\nfoo\nz", "utf-8");
    const r = await tools["file.edit"].fn({ edits: [{ file: "c.txt", search: "foo", replace: "bar" }] }, ctx);
    expect(r.ok).toBe(false);
    expect(await fs.readFile(path.join(tmp, "c.txt"), "utf-8")).toBe("x\nfoo\ny\nfoo\nz");
  });
  it("supports SEARCH/REPLACE blocks and replaceAll in batch", async () => {
    const { tmp, ctx } = await setupBatch();
    await fs.writeFile(path.join(tmp, "c.txt"), "x\nfoo\ny\nfoo\nz", "utf-8");
    const block = "<<<<<<< SEARCH\nremove me\n=======\n\n>>>>>>> REPLACE";
    await fs.writeFile(path.join(tmp, "d.txt"), "keep\nremove me\nkeep\n", "utf-8");
    const r = await tools["file.edit"].fn(
      {
        edits: [
          { file: "c.txt", search: "foo", replace: "bar", replaceAll: true },
          { file: "d.txt", search: block, replace: "" },
        ],
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(await fs.readFile(path.join(tmp, "c.txt"), "utf-8")).toBe("x\nbar\ny\nbar\nz");
    expect(await fs.readFile(path.join(tmp, "d.txt"), "utf-8")).toBe("keep\n\nkeep\n");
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
});