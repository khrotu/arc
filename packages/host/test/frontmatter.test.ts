import { describe, expect, it } from "vitest";
import { parseFlatFrontmatter, splitFrontmatter } from "../src/util/frontmatter.js";
describe("splitFrontmatter", () => {
  it("splits front and body on the closing fence", () => {
    const r = splitFrontmatter("---\nname: foo\ndesc: bar\n---\nbody here\n");
    expect(r).toEqual({ found: true, front: ["name: foo", "desc: bar"], body: "body here" });
  });
  it("accepts alternate terminators", () => {
    const r = splitFrontmatter("---\nname: foo\n...\nbody", ["---", "..."]);
    expect(r.found).toBe(true);
    expect(r.body).toBe("body");
  });
  it("passes through text without frontmatter", () => {
    expect(splitFrontmatter("just prose")).toEqual({ found: false, front: [], body: "just prose" });
    expect(splitFrontmatter("---\nunclosed: x\nbody")).toEqual({ found: false, front: [], body: "---\nunclosed: x\nbody" });
  });
  it("handles CRLF", () => {
    expect(splitFrontmatter("---\r\na: b\r\n---\r\nbody").body).toBe("body");
  });
});
describe("parseFlatFrontmatter", () => {
  it("parses key value pairs and skips colonless lines", () => {
    expect(parseFlatFrontmatter(["name: foo", "no colon here", "a: b:c"])).toEqual({ name: "foo", a: "b:c" });
  });
  it("strips matching quotes when asked", () => {
    expect(parseFlatFrontmatter(['d: "quoted"', "s: 'single'"], true)).toEqual({ d: "quoted", s: "single" });
    expect(parseFlatFrontmatter(['d: "spaced" '], true)).toEqual({ d: "spaced" });
  });
  it("keeps quotes by default", () => {
    expect(parseFlatFrontmatter(['d: "quoted"'])).toEqual({ d: '"quoted"' });
  });
});