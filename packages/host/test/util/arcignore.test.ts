import { describe, it, expect } from "vitest";
import { createArcIgnore, parseArcIgnore } from "../../src/util/arcignore";
describe("arcignore", () => {
  it("ignores by basename pattern and honors negations in order", () => {
    const ignore = createArcIgnore(["*.log"], ["keep.log"], ["*.log", "!keep.log"]);
    expect(ignore.isIgnored("a/debug.log")).toBe(true);
    expect(ignore.isIgnored("a/keep.log")).toBe(false);
    expect(ignore.isIgnored(".arcignore")).toBe(false);
  });
  it("matches directory patterns against nested file paths", () => {
    const ignore = createArcIgnore(["dist/", "build/"], []);
    expect(ignore.isIgnored("dist/a.js")).toBe(true);
    expect(ignore.isIgnored("dist/sub/b.js")).toBe(true);
    expect(ignore.isIgnored("src/dist/a.js")).toBe(false);
    expect(ignore.isIgnored("build/out.txt")).toBe(true);
    expect(ignore.isIgnored("src/a.js")).toBe(false);
  });
  it("parses comments, blank lines, root slashes, and ordered raw rules", () => {
    expect(parseArcIgnore("# c\n\n/logs/\n!logs/keep.txt\n")).toEqual({
      patterns: ["logs/"],
      negations: ["logs/keep.txt"],
    });
    const ignore = createArcIgnore(["*.tmp"], ["keep.tmp"], ["*.tmp", "!keep.tmp", "keep.tmp"]);
    expect(ignore.isIgnored("dir/keep.tmp")).toBe(true);
  });
});