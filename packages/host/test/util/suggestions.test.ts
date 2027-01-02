import { describe, it, expect, vi, afterEach } from "vitest";
import {
  estimateTokensForText,
  idleMsFor,
  markUsed,
  mcpTokens,
  sessionAgeMs,
} from "../../src/util/suggestions";
afterEach(() => {
  vi.useRealTimers();
});
describe("suggestions usage tracking", () => {
  it("estimates text and MCP token costs", () => {
    expect(estimateTokensForText("")).toBe(1);
    expect(estimateTokensForText("abcd")).toBe(1);
    expect(estimateTokensForText("abcde")).toBe(2);
    expect(mcpTokens(0)).toBe(150);
    expect(mcpTokens(4)).toBe(2150);
    expect(sessionAgeMs()).toBeGreaterThanOrEqual(0);
  });
  it("tracks last-used times per kind/id with fake time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    markUsed("tool", "read");
    expect(idleMsFor("tool", "read")).toBe(0);
    vi.setSystemTime(10_250);
    expect(idleMsFor("tool", "read")).toBe(250);
    expect(idleMsFor("tool", "other")).toBeUndefined();
    markUsed("tool", "read");
    expect(idleMsFor("tool", "read")).toBe(0);
  });
  it("evicts the oldest tracked key after 5000 entries", () => {
    markUsed("evict", "first");
    for (let i = 1; i <= 5000; i++) markUsed("evict", `k${i}`);
    expect(idleMsFor("evict", "first")).toBeUndefined();
    expect(idleMsFor("evict", "k1")).toBeDefined();
    expect(idleMsFor("evict", "k5000")).toBeDefined();
  });
});