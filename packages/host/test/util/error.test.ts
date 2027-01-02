import { describe, it, expect } from "vitest";
import { errMsg, settled } from "../../src/util/error";
describe("error helpers", () => {
  it("formats errors, strings, objects, and circular values", () => {
    expect(errMsg(undefined)).toBe("");
    expect(errMsg(null)).toBe("");
    expect(errMsg(new Error("bad"))).toBe("bad");
    expect(errMsg(new Error(""))).toBe("Error");
    expect(errMsg("plain")).toBe("plain");
    expect(errMsg({ code: 42 })).toBe('{"code":42}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(errMsg(cyclic)).toBe("[object Object]");
  });
  it("settles fulfilled, rejected, and undefined promises", async () => {
    await expect(settled(Promise.resolve(1))).resolves.toBeUndefined();
    await expect(settled(Promise.reject(new Error("x")))).resolves.toBeUndefined();
    await expect(settled(undefined)).resolves.toBeUndefined();
  });
});