import { describe, it, expect, vi, afterEach } from "vitest";
import {
  clampTimeout,
  createBudget,
  forEachBudgeted,
  jitterBackoff,
  sharedInterval,
  yieldEvery,
} from "../../src/util/sched";
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("sched", () => {
  it("counts budget items and runs async callbacks in order", async () => {
    const budget = createBudget();
    await yieldEvery(budget, 1000);
    expect(budget.n).toBe(1);
    const seen: number[] = [];
    await forEachBudgeted(["a", "b", "c"], 2, async (item, index) => {
      await Promise.resolve();
      seen.push(index);
      expect(item).toBe(["a", "b", "c"][index]);
    });
    expect(seen).toEqual([0, 1, 2]);
    const zeroBatch: number[] = [];
    await forEachBudgeted([1, 2], 0, (n) => { zeroBatch.push(n); });
    expect(zeroBatch).toEqual([1, 2]);
  });
  it("shares one interval per clamped period, isolates throws, and cleans up on unsubscribe", () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const unsubA = sharedInterval(50, () => { calls.push("a"); });
    const unsubThrow = sharedInterval(50, () => { calls.push("throw"); throw new Error("boom"); });
    const unsubB = sharedInterval(50, () => { calls.push("b"); });
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual(["a", "throw", "b"]);
    unsubA();
    unsubThrow();
    calls.length = 0;
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual(["b"]);
    unsubB();
    calls.length = 0;
    vi.advanceTimersByTime(2000);
    expect(calls).toEqual([]);
  });
  it("bounds jitterBackoff exponentially and caps it at maxMs", () => {
    const rnd = vi.spyOn(Math, "random");
    rnd.mockReturnValue(0.5);
    expect(jitterBackoff(0, 100, 1000)).toBe(100);
    expect(jitterBackoff(1, 100, 1000)).toBe(200);
    expect(jitterBackoff(3, 100, 1000)).toBe(800);
    expect(jitterBackoff(4, 100, 1000)).toBe(1000);
    expect(jitterBackoff(10, 100, 1000)).toBe(1000);
    rnd.mockReturnValue(0);
    expect(jitterBackoff(0, 100, 1000)).toBe(80);
    rnd.mockReturnValue(0.999999);
    expect(jitterBackoff(0, 100, 1000)).toBe(120);
  });
  it("clamps timeout values to the cap and falls back on invalid values", () => {
    expect(clampTimeout(undefined, 100, 80)).toBe(80);
    expect(clampTimeout(undefined, 50, 80)).toBe(50);
    expect(clampTimeout(Number.NaN, 100, 80)).toBe(80);
    expect(clampTimeout(0, 100, 80)).toBe(80);
    expect(clampTimeout(-5, 100, 80)).toBe(80);
    expect(clampTimeout(250, 100, 80)).toBe(100);
    expect(clampTimeout(12.9, 100, 80)).toBe(12);
  });
});