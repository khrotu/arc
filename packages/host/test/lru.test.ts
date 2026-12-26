import { describe, it, expect, vi } from "vitest";
import { LruCache } from "../src/util/lru";
describe("LruCache", () => {
  it("evicts least-recently-used entries past max", () => {
    const c = new LruCache<string, number>({ max: 3 });
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    expect(c.get("a")).toBe(1);
    c.set("d", 4);
    expect(c.has("b")).toBe(false);
    expect(c.get("a")).toBe(1);
    expect(c.get("c")).toBe(3);
    expect(c.get("d")).toBe(4);
  });
  it("refreshes recency on get", () => {
    const c = new LruCache<string, number>({ max: 2 });
    c.set("a", 1);
    c.set("b", 2);
    c.get("a");
    c.set("c", 3);
    expect(c.has("a")).toBe(true);
    expect(c.has("b")).toBe(false);
  });
  it("expires entries after ttlMs", () => {
    vi.useFakeTimers();
    try {
      const c = new LruCache<string, number>({ max: 10, ttlMs: 1000 });
      c.set("a", 1);
      expect(c.get("a")).toBe(1);
      vi.advanceTimersByTime(1001);
      expect(c.get("a")).toBeUndefined();
      expect(c.has("a")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it("enforces a byte budget with a size function", () => {
    const c = new LruCache<string, string>({ max: 100, maxBytes: 10 }, (v) => v.length);
    c.set("a", "12345");
    c.set("b", "12345");
    expect(c.bytesUsed).toBe(10);
    c.set("c", "12345");
    expect(c.bytesUsed).toBeLessThanOrEqual(10);
    expect(c.has("a")).toBe(false);
    expect(c.get("c")).toBe("12345");
  });
  it("purgeExpired drops only stale entries", () => {
    vi.useFakeTimers();
    try {
      const c = new LruCache<string, number>({ max: 10, ttlMs: 100 });
      c.set("a", 1);
      c.set("b", 2);
      vi.advanceTimersByTime(101);
      c.set("c", 3);
      expect(c.purgeExpired()).toBe(2);
      expect(c.get("c")).toBe(3);
      expect(c.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("overwrites keep a single slot and clear resets bytes", () => {
    const c = new LruCache<string, string>({ max: 10, maxBytes: 100 }, (v) => v.length);
    c.set("a", "hello");
    c.set("a", "hi");
    expect(c.size).toBe(1);
    expect(c.bytesUsed).toBe(2);
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytesUsed).toBe(0);
  });
});