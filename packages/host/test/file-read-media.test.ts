import { describe, it, expect, afterEach } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { tools } from "../src/agent/tools.js";
import { createTempDirs } from "./util/helpers";
const temp = createTempDirs();
afterEach(async () => {
  await temp.cleanup();
});
function ctx(root: string) {
  return {
    root,
    workspacePath: root,
    approvalsConfig: {},
    sessionApprovals: {},
  } as Parameters<(typeof tools)["file.read"]["fn"]>[1];
}
describe("file.read media OOM guards (sst/opencode#42263)", () => {
  it("reads PDFs as truncated text, never base64/images", async () => {
    const tmp = await temp.dir("arc-pdf-");
    const content = `BT /F1 12 Tf 72 712 Td (Hello PDF World) Tj ET`;
    const pdf = `%PDF-1.4\n4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF`;
    await fs.writeFile(path.join(tmp, "doc.pdf"), pdf, "latin1");
    const res = await tools["file.read"].fn({ path: "doc.pdf" }, ctx(tmp));
    expect(res.ok).toBe(true);
    expect(res.output).toContain("Hello PDF World");
    expect(res.output).toContain("Read PDF");
    expect(res.images).toBeUndefined();
    expect(res.output).not.toContain("base64");
  });
  it("refuses oversized PDFs instead of base64-encoding them", async () => {
    const tmp = await temp.dir("arc-pdf-big-");
    const big = Buffer.alloc(8 * 1024 * 1024 + 1024, 0);
    big.write("%PDF-1.4\n", 0);
    await fs.writeFile(path.join(tmp, "big.pdf"), big);
    const res = await tools["file.read"].fn({ path: "big.pdf" }, ctx(tmp));
    expect(res.ok).toBe(false);
    expect(res.output).toMatch(/Refused.*>8MB/);
    expect(res.images).toBeUndefined();
  });
  it("refuses oversized images (stat + buffer double-check)", async () => {
    const tmp = await temp.dir("arc-img-big-");
    const big = Buffer.alloc(8 * 1024 * 1024 + 16, 0x89);
    await fs.writeFile(path.join(tmp, "big.png"), big);
    const res = await tools["file.read"].fn({ path: "big.png" }, ctx(tmp));
    expect(res.ok).toBe(false);
    expect(res.output).toMatch(/Refused.*>8MB/);
    expect(res.images).toBeUndefined();
  });
  it("reads small images as a single bounded data URL", async () => {
    const tmp = await temp.dir("arc-img-");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    await fs.writeFile(path.join(tmp, "tiny.png"), png);
    const res = await tools["file.read"].fn({ path: "tiny.png" }, ctx(tmp));
    expect(res.ok).toBe(true);
    expect(res.images).toHaveLength(1);
    expect(res.images![0].image_url.url.startsWith("data:image/png;base64,")).toBe(true);
  });
});