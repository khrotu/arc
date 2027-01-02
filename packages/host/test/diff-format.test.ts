import { describe, it, expect } from "vitest";
import { parseDiff, applyDiff } from "../src/edit/diff-format";
describe("parseDiff", () => {
  it("parses a single SEARCH/REPLACE block", () => {
    const diff = `file.py
<<<<<<< SEARCH
def calculate_total(price, tax):
    return price + tax
=======
def calculate_total(price, tax, discount=0):
    return (price - discount) + tax
>>>>>>> REPLACE`;
    const r = parseDiff(diff);
    expect(r.ok).toBe(true);
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0].file).toBe("file.py");
    expect(r.blocks[0].search).toBe("def calculate_total(price, tax):\n    return price + tax");
    expect(r.blocks[0].replace).toBe("def calculate_total(price, tax, discount=0):\n    return (price - discount) + tax");
  });
  it("parses multiple blocks", () => {
    const diff = `a.ts
<<<<<<< SEARCH
foo
=======
bar
>>>>>>> REPLACE
b.ts
<<<<<<< SEARCH
baz
=======
qux
>>>>>>> REPLACE`;
    const r = parseDiff(diff);
    expect(r.ok).toBe(true);
    expect(r.blocks).toHaveLength(2);
    expect(r.blocks[0].file).toBe("a.ts");
    expect(r.blocks[1].file).toBe("b.ts");
  });
  it("ignores markdown fences when present", () => {
    const diff = "```diff\nfile.py\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n```";
    const r = parseDiff(diff);
    expect(r.ok).toBe(true);
    expect(r.blocks[0].file).toBe("file.py");
    expect(r.blocks[0].replace).toBe("b");
  });
  it("rejects missing SEARCH header", () => {
    const diff = `file.py\nfoo\n=======\nbar\n>>>>>>> REPLACE`;
    const r = parseDiff(diff);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/SEARCH/);
  });
  it("rejects malformed headers and unclosed blocks", () => {
    const markerAsFile = `<<<<<<< SEARCH\nfoo\n=======\nbar\n>>>>>>> REPLACE`;
    expect(parseDiff(markerAsFile).errors[0]).toMatch(/expected filename header/);
    const missingOpen = `file.py\nfoo\n=======\nbar\n>>>>>>> REPLACE`;
    expect(parseDiff(missingOpen).ok).toBe(false);
    const unclosedSearch = `file.py\n<<<<<<< SEARCH\nfoo\n=======\nbar`;
    expect(parseDiff(unclosedSearch).errors[0]).toMatch(/Unexpected EOF inside REPLACE/);
    const noDivider = `file.py\n<<<<<<< SEARCH\nfoo`;
    expect(parseDiff(noDivider).errors[0]).toMatch(/Unexpected EOF inside SEARCH/);
  });
  it("enforces input size, line, and block caps", () => {
    expect(parseDiff("x".repeat(4 * 1024 * 1024 + 1)).errors[0]).toMatch(/4 MiB/);
    expect(parseDiff("\n".repeat(100_001)).errors[0]).toMatch(/100,000 lines/);
    const block = "f.txt\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n";
    expect(parseDiff(block.repeat(501)).errors[0]).toMatch(/500 blocks/);
    expect(parseDiff(block.repeat(500)).ok).toBe(true);
  });
});
describe("applyDiff", () => {
  it("applies the parsed diff to a file map", () => {
    const files: Record<string, string> = {
      "file.py": "def calculate_total(price, tax):\n    return price + tax\n",
    };
    const diff = `file.py
<<<<<<< SEARCH
def calculate_total(price, tax):
    return price + tax
=======
def calculate_total(price, tax, discount=0):
    return (price - discount) + tax
>>>>>>> REPLACE`;
    const r = applyDiff({ files, diff });
    expect(r.ok).toBe(true);
    expect(r.results[0].ok).toBe(true);
    expect(r.files["file.py"]).toContain("discount=0");
    expect(r.files["file.py"]).toContain("(price - discount) + tax");
  });
  it("creates a new file when the file did not exist", () => {
    const files: Record<string, string> = {};
    const diff = `new.ts
<<<<<<< SEARCH

=======
export const x = 1;
>>>>>>> REPLACE`;
    const r = applyDiff({ files, diff });
    expect(r.ok).toBe(true);
    expect(r.files["new.ts"]).toContain("export const x = 1;");
  });
  it("reports an error for non-matching search text", () => {
    const files: Record<string, string> = { "x.ts": "hello\n" };
    const diff = `x.ts
<<<<<<< SEARCH
not present
=======
anything
>>>>>>> REPLACE`;
    const r = applyDiff({ files, diff });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/not found|search text not found/);
  });
  it("applies multiple blocks to the same file sequentially", () => {
    const files: Record<string, string> = { "a.ts": "one\ntwo\nthree\n" };
    const diff = `a.ts
<<<<<<< SEARCH
one
=======
ONE
>>>>>>> REPLACE
a.ts
<<<<<<< SEARCH
three
=======
THREE
>>>>>>> REPLACE`;
    const r = applyDiff({ files, diff });
    expect(r.ok).toBe(true);
    expect(r.results).toHaveLength(2);
    expect(r.files["a.ts"]).toBe("ONE\ntwo\nTHREE\n");
  });
  it("handles __proto__ as a diff filename without throwing", () => {
    const diff = "__proto__\n<<<<<<< SEARCH\n=======\nnew\n>>>>>>> REPLACE\n";
    const r = applyDiff({ files: {}, diff });
    expect(r.ok).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(r.files, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(r.files, "__proto__")?.value).toBe("new");
  });
});