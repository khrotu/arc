import { describe, it, expect, vi, afterEach } from "vitest";
import {
  computeBackoffDelay,
  parseRetryAfterMs,
  isRetryableStatus,
  policyFor,
  withRetry,
  RetryBudget,
  DEFAULT_RETRY_POLICY,
  type RetryContext,
} from "../src/providers/retry";
function mockResponse(
  status: number,
  headers: Record<string, string> = {},
  body?: { cancel: () => Promise<void> },
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } as unknown as Headers,
    ...(body ? { body } : {}),
    text: async () => "",
  } as unknown as Response;
}
afterEach(() => {
  vi.restoreAllMocks();
});
describe("parseRetryAfterMs", () => {
  it("parses numeric seconds", () => {
    expect(parseRetryAfterMs("2")).toBe(2000);
    expect(parseRetryAfterMs(" 2 ")).toBe(2000);
  });
  it("parses HTTP-date", () => {
    const future = new Date(Date.now() + 5000).toUTCString();
    const ms = parseRetryAfterMs(future);
    expect(ms).toBeGreaterThan(3000);
    expect(ms).toBeLessThan(6000);
  });
  it("clamps negative and oversized values", () => {
    expect(parseRetryAfterMs("-5")).toBe(0);
    expect(parseRetryAfterMs("999")).toBe(300_000);
    const past = new Date(Date.now() - 5000).toUTCString();
    expect(parseRetryAfterMs(past)).toBe(0);
  });
  it("returns undefined for missing/invalid values", () => {
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    expect(parseRetryAfterMs("")).toBeUndefined();
    expect(parseRetryAfterMs("   ")).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
  });
});
describe("isRetryableStatus", () => {
  it("flags 429, 408, and 5xx as retryable", () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(408)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
  });
  it("does not flag 4xx (other than 429/408) or 2xx", () => {
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(401)).toBe(false);
    expect(isRetryableStatus(200)).toBe(false);
  });
});
describe("computeBackoffDelay", () => {
  it("grows exponentially per attempt and stays capped at maxDelayMs", () => {
    const policy = { maxRetries: 10, baseDelayMs: 100, maxDelayMs: 1000 };
    vi.spyOn(Math, "random").mockReturnValue(1);
    const delays = [0, 1, 2, 3, 4, 5, 10].map((attempt) => computeBackoffDelay(attempt, policy));
    expect(delays).toEqual([100, 200, 400, 800, 1000, 1000, 1000]);
  });
  it("returns a value between zero and the per-attempt cap", () => {
    const policy = { maxRetries: 3, baseDelayMs: 100, maxDelayMs: 1000 };
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(computeBackoffDelay(0, policy)).toBe(0);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(computeBackoffDelay(1, policy)).toBe(100);
  });
  it("honors and clamps retryAfterMs when provided", () => {
    const policy = { maxRetries: 3, baseDelayMs: 100, maxDelayMs: 1000 };
    expect(computeBackoffDelay(0, policy, 250)).toBe(250);
    expect(computeBackoffDelay(0, policy, 999_999)).toBe(300_000);
  });
});
describe("policyFor", () => {
  it("returns a provider-specific policy for known providers", () => {
    expect(policyFor("anthropic").maxRetries).toBe(4);
    expect(policyFor("ollama").maxRetries).toBe(1);
  });
  it("falls back to the default policy for unknown providers", () => {
    expect(policyFor("some-unknown-provider")).toEqual(DEFAULT_RETRY_POLICY);
  });
});
describe("RetryBudget", () => {
  it("limits the number of retries consumed", () => {
    const budget = new RetryBudget(2);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(false);
    expect(budget.remaining()).toBe(0);
  });
  it("resets consumed count", () => {
    const budget = new RetryBudget(1);
    budget.tryConsume();
    budget.reset();
    expect(budget.remaining()).toBe(1);
  });
});
describe("withRetry", () => {
  it("returns immediately on success", async () => {
    const attemptFn = vi.fn(async () => mockResponse(200));
    const res = await withRetry(attemptFn, DEFAULT_RETRY_POLICY, { sleep: async () => {} });
    expect(res.ok).toBe(true);
    expect(attemptFn).toHaveBeenCalledTimes(1);
  });
  it("retries on 429 and eventually succeeds", async () => {
    let calls = 0;
    const attemptFn = vi.fn(async () => {
      calls++;
      return calls < 3 ? mockResponse(429) : mockResponse(200);
    });
    const sleeps: number[] = [];
    const res = await withRetry(attemptFn, { maxRetries: 3, baseDelayMs: 10, maxDelayMs: 100 }, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(res.ok).toBe(true);
    expect(attemptFn).toHaveBeenCalledTimes(3);
    expect(sleeps.length).toBe(2);
  });
  it("gives up after maxRetries and returns the last failing response", async () => {
    const attemptFn = vi.fn(async () => mockResponse(500));
    const res = await withRetry(attemptFn, { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 20 }, { sleep: async () => {} });
    expect(res.ok).toBe(false);
    expect(attemptFn).toHaveBeenCalledTimes(3);
  });
  it("does not retry non-retryable statuses", async () => {
    const attemptFn = vi.fn(async () => mockResponse(401));
    const res = await withRetry(attemptFn, DEFAULT_RETRY_POLICY, { sleep: async () => {} });
    expect(res.status).toBe(401);
    expect(attemptFn).toHaveBeenCalledTimes(1);
  });
  it("honors Retry-After header for delay", async () => {
    let calls = 0;
    const attemptFn = vi.fn(async () => {
      calls++;
      return calls < 2 ? mockResponse(429, { "retry-after": "1" }) : mockResponse(200);
    });
    const sleeps: number[] = [];
    await withRetry(attemptFn, { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 }, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(sleeps[0]).toBe(1000);
  });
  it("stops retrying when the retry budget is exhausted", async () => {
    const attemptFn = vi.fn(async () => mockResponse(429));
    const budget = new RetryBudget(1);
    const res = await withRetry(attemptFn, { maxRetries: 5, baseDelayMs: 5, maxDelayMs: 20 }, { budget, sleep: async () => {} });
    expect(res.ok).toBe(false);
    expect(attemptFn).toHaveBeenCalledTimes(2);
  });
  it("cancels the failed response body before retrying", async () => {
    const cancel = vi.fn(async () => {});
    const attemptFn = vi.fn()
      .mockResolvedValueOnce(mockResponse(503, {}, { cancel }))
      .mockResolvedValueOnce(mockResponse(200));
    const res = await withRetry(attemptFn, { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 20 }, { sleep: async () => {} });
    expect(res.ok).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("retries thrown network errors and reports attempt context", async () => {
    let calls = 0;
    const attemptFn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new TypeError("fetch failed");
      return mockResponse(200);
    });
    const sleeps: number[] = [];
    const retries: RetryContext[] = [];
    const res = await withRetry(
      attemptFn,
      { maxRetries: 3, baseDelayMs: 10, maxDelayMs: 100 },
      { sleep: async (ms) => { sleeps.push(ms); }, onRetry: (ctx) => { retries.push(ctx); } },
    );
    expect(res.ok).toBe(true);
    expect(attemptFn).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
    expect(retries.map((r) => r.status)).toEqual([0, 0]);
  });
  it("retries thrown errors carrying a retryable cause code", async () => {
    const reset = Object.assign(new Error("socket reset"), { cause: { code: "ECONNRESET" } });
    const attemptFn = vi.fn()
      .mockRejectedValueOnce(reset)
      .mockResolvedValueOnce(mockResponse(200));
    const res = await withRetry(attemptFn, { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 20 }, { sleep: async () => {} });
    expect(res.ok).toBe(true);
    expect(attemptFn).toHaveBeenCalledTimes(2);
  });
  it("does not retry aborts or non-network errors", async () => {
    const abort = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(withRetry(abort, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 }, { sleep: async () => {} })).rejects.toThrow("aborted");
    expect(abort).toHaveBeenCalledTimes(1);
    const bad = vi.fn().mockRejectedValue(new Error("bad request"));
    await expect(withRetry(bad, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 }, { sleep: async () => {} })).rejects.toThrow("bad request");
    expect(bad).toHaveBeenCalledTimes(1);
  });
  it("stops retrying thrown errors when the retry budget is exhausted", async () => {
    const attemptFn = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const budget = new RetryBudget(1);
    await expect(
      withRetry(attemptFn, { maxRetries: 5, baseDelayMs: 5, maxDelayMs: 20 }, { budget, sleep: async () => {} }),
    ).rejects.toThrow("fetch failed");
    expect(attemptFn).toHaveBeenCalledTimes(2);
  });
});