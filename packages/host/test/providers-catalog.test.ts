import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import { PROVIDERS, getProviderSpec, parseProvidersJson, loadProviders, PROVIDERS_VERSION } from "../src/providers/catalog";
describe("providers catalog", () => {
  it("starts empty until the catalogue is loaded", () => {
    expect(PROVIDERS).toEqual([]);
    expect(getProviderSpec("openai")).toBeUndefined();
  });
  it("parses object and pipe-string shapes, sorts, and dedupes", () => {
    const list = parseProvidersJson({
      v: PROVIDERS_VERSION,
      providers: [
        { kind: "zzz", label: "Z", tags: [] },
        "aaa|Aaa|api.aaa.com/v1|",
        { kind: "aaa", label: "Dupe", tags: [] },
        { kind: "", label: "Missing kind", tags: [] },
        { kind: "mmm", label: "M", defaultBaseUrl: "https://api.mmm.ai/v1", tags: ["router"] },
      ],
    });
    expect(list.map((p) => p.kind)).toEqual(["aaa", "mmm", "zzz"]);
    expect(list[0].defaultBaseUrl).toBe("https://api.aaa.com/v1");
    expect(list[1].tags).toEqual(["router"]);
  });
  it("loads the full catalogue from disk cache without network", async () => {
    const fs = await import("node:fs");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "arc-prov-"));
    const cachePath = path.join(dir, "providers.json");
    const providers = [
      { kind: "openai", label: "OpenAI", defaultBaseUrl: "https://api.openai.com/v1", tags: ["krill-lm"] },
      { kind: "zzz-test", label: "Zzz", tags: [] },
    ];
    await fs.promises.writeFile(cachePath, JSON.stringify({ fetched: Date.now(), v: PROVIDERS_VERSION, providers }), "utf-8");
    const fetchImpl = (async () => { throw new Error("no network"); }) as typeof fetch;
    const list = await loadProviders({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(list.map((p) => p.kind)).toEqual(["openai", "zzz-test"]);
    expect(getProviderSpec("zzz-test" as never)?.label).toBe("Zzz");
  });
  it("fetches on cache miss and falls back when offline with no cache", async () => {
    const fs = await import("node:fs");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "arc-prov-"));
    const cachePath = path.join(dir, "providers.json");
    const fetchImpl = (async () => new Response(JSON.stringify({ v: PROVIDERS_VERSION, providers: [{ kind: "net-test", label: "Net", tags: [] }] }), { status: 200 })) as typeof fetch;
    const list = await loadProviders({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(list.map((p) => p.kind)).toEqual(["net-test"]);
    const raw = JSON.parse(await fs.promises.readFile(cachePath, "utf8")) as { fetched?: unknown; v?: unknown };
    expect(raw.v).toBe(PROVIDERS_VERSION);
    expect(typeof raw.fetched).toBe("number");
    const offline = await loadProviders({ fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch, cachePath: path.join(dir, "missing.json"), ttlMs: 60_000 });
    expect(offline.length).toBeGreaterThanOrEqual(1);
  });
});