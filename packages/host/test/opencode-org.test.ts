import { describe, it, expect, beforeEach } from "vitest";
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
  it("returns undefined without override, key, or matching endpoint", async () => {
    const { fn } = stubFetch(CONFIG);
    setRuntimePrefs({});
    await expect(resolveOpencodeOrgId("opencode", "key-5", fn)).resolves.toBeUndefined();
    setRuntimePrefs(ON);
    await expect(resolveOpencodeOrgId("opencode", undefined, fn)).resolves.toBeUndefined();
    await expect(resolveOpencodeOrgId("openai", "key-5", fn)).resolves.toBeUndefined();
    expect(fn).toBeDefined();
  });
  it("returns undefined when config is missing or fetch fails", async () => {
    const { fn } = stubFetch({ providers: {} });
    await expect(resolveOpencodeOrgId("opencode", "key-6", fn)).resolves.toBeUndefined();
    const failing = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    await expect(resolveOpencodeOrgId("opencode", "key-7", failing)).resolves.toBeUndefined();
  });
});