import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setRuntimePrefs } from "../src/runtime-prefs";
import { resolveOpencodeOrgId, clearOpencodeOrgCache } from "../src/providers/opencode-org";
const ON = { backendDebugOverride: true, backendDebugAgreedAt: "2026-01-01T00:00:00.000Z" };
function stubFetch(payload: unknown, status = 200) {
  let calls = 0;
  const fn = (async (_url: string, _init?: unknown) => {
    calls++;
    return { ok: status === 200, status, json: async () => payload };
  }) as unknown as typeof fetch;
  return { fn, calls: () => calls };
}
const CONFIG = {
  providers: {
    opencode: { headers: { "x-opencode-org-id": "wrk_opencode1" } },
    "opencode-go": { headers: { "x-opencode-org-id": "wrk_go1" } },
  },
};
describe("resolveOpencodeOrgId", () => {
  beforeEach(() => {
    setRuntimePrefs(ON);
    clearOpencodeOrgCache();
  });
  afterEach(() => {
    vi.useRealTimers();
    setRuntimePrefs({});
    clearOpencodeOrgCache();
  });
  it("returns the kind-matching org id from console config", async () => {
    const { fn } = stubFetch(CONFIG);
    await expect(resolveOpencodeOrgId("opencode", "key-1", fn)).resolves.toBe("wrk_opencode1");
    await expect(resolveOpencodeOrgId("opencode-go", "key-2", fn)).resolves.toBe("wrk_go1");
  });
  it("falls back to the other entry when the matching one is missing", async () => {
    const { fn } = stubFetch({ providers: { opencode: { headers: { "x-opencode-org-id": "wrk_only" } } } });
    await expect(resolveOpencodeOrgId("opencode-go", "key-3", fn)).resolves.toBe("wrk_only");
  });
  it("caches per key and skips refetch within TTL", async () => {
    const stub = stubFetch(CONFIG);
    await resolveOpencodeOrgId("opencode", "key-4", stub.fn);
    await resolveOpencodeOrgId("opencode", "key-4", stub.fn);
    expect(stub.calls()).toBe(1);
  });
  it("works without the debug override and returns undefined without key or matching endpoint", async () => {
    const { fn } = stubFetch(CONFIG);
    setRuntimePrefs({});
    await expect(resolveOpencodeOrgId("opencode", "key-5", fn)).resolves.toBe("wrk_opencode1");
    setRuntimePrefs(ON);
    await expect(resolveOpencodeOrgId("opencode", undefined, fn)).resolves.toBeUndefined();
    await expect(resolveOpencodeOrgId("openai", "key-5", fn)).resolves.toBeUndefined();
  });
  it("returns undefined when config is missing, malformed, or fetch fails", async () => {
    const { fn } = stubFetch({ providers: {} });
    await expect(resolveOpencodeOrgId("opencode", "key-6", fn)).resolves.toBeUndefined();
    const { fn: arrays } = stubFetch({ providers: [] });
    await expect(resolveOpencodeOrgId("opencode", "key-6b", arrays)).resolves.toBeUndefined();
    const failing = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    await expect(resolveOpencodeOrgId("opencode", "key-7", failing)).resolves.toBeUndefined();
  });
  it("cancels non-OK response bodies", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelled = true; },
    });
    const fetchFn = (async () => new Response(body, { status: 500 })) as unknown as typeof fetch;
    await expect(resolveOpencodeOrgId("opencode", "key-cancel", fetchFn)).resolves.toBeUndefined();
    expect(cancelled).toBe(true);
  });
  it("retries a negative lookup after the negative TTL expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const stub = stubFetch({ providers: {} });
    await expect(resolveOpencodeOrgId("opencode", "key-neg", stub.fn)).resolves.toBeUndefined();
    await expect(resolveOpencodeOrgId("opencode", "key-neg", stub.fn)).resolves.toBeUndefined();
    expect(stub.calls()).toBe(1);
    vi.setSystemTime(1_000 + 5 * 60 * 1000 + 1);
    await resolveOpencodeOrgId("opencode", "key-neg", stub.fn);
    expect(stub.calls()).toBe(2);
  });
  it("does not collide cache entries for keys sharing length, prefix, and suffix", async () => {
    const keyA = "gho_alpha_same_end1234";
    const keyB = "gho_bravo_same_end1234";
    expect(keyA.length).toBe(keyB.length);
    expect(keyA.slice(0, 4)).toBe(keyB.slice(0, 4));
    expect(keyA.slice(-4)).toBe(keyB.slice(-4));
    const authorizations: string[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>).authorization ?? "");
      authorizations.push(auth);
      const org = auth === `Bearer ${keyA}` ? "wrk_a" : auth === `Bearer ${keyB}` ? "wrk_b" : "wrk_other";
      return {
        ok: true,
        status: 200,
        json: async () => ({ providers: { opencode: { headers: { "x-opencode-org-id": org } } } }),
      };
    }) as unknown as typeof fetch;
    await expect(resolveOpencodeOrgId("opencode", keyA, fetchFn)).resolves.toBe("wrk_a");
    await expect(resolveOpencodeOrgId("opencode", keyB, fetchFn)).resolves.toBe("wrk_b");
    expect(authorizations).toEqual([`Bearer ${keyA}`, `Bearer ${keyB}`]);
    await expect(resolveOpencodeOrgId("opencode", keyA, fetchFn)).resolves.toBe("wrk_a");
    await expect(resolveOpencodeOrgId("opencode", keyB, fetchFn)).resolves.toBe("wrk_b");
    expect(authorizations).toHaveLength(2);
  });
});