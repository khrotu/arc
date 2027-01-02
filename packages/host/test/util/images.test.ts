import { describe, it, expect, vi } from "vitest";
import { describeAndDrop, parseImageDataUrl, stripImageDataUrl } from "../../src/util/images";
describe("image data URLs", () => {
  it("parses image data URLs and strips whitespace from base64", () => {
    expect(parseImageDataUrl("data:image/png;base64,AA BB\nCC")).toEqual({ mime: "image/png", base64: "AABBCC" });
    expect(parseImageDataUrl("https://example.com/a.png")).toBeUndefined();
    expect(parseImageDataUrl("data:text/plain;base64,QQ==")).toBeUndefined();
    expect(stripImageDataUrl("data:image/jpeg;base64,QQ==")).toBe("QQ==");
    expect(stripImageDataUrl("https://example.com/a.png")).toBe("https://example.com/a.png");
  });
  it("uses the describer result when available and falls back on failure or empty output", async () => {
    const url = "data:image/png;base64,AAAA";
    await expect(describeAndDrop(url, async () => "a cat", "image")).resolves.toEqual({ description: "a cat", keepDataUrl: false });
    await expect(describeAndDrop(url, async () => "", "image")).resolves.toEqual({ description: "image", keepDataUrl: true, dataUrl: url });
    const failing = vi.fn(async () => { throw new Error("vision down"); });
    await expect(describeAndDrop(url, failing, "image")).resolves.toEqual({ description: "image", keepDataUrl: true, dataUrl: url });
    await expect(describeAndDrop(url, undefined, "image")).resolves.toEqual({ description: "image", keepDataUrl: true, dataUrl: url });
  });
});