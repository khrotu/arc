import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PROVIDERS, getProviderSpec, parseProvidersJson, loadProviders, PROVIDERS_VERSION } from "../src/providers/catalog";
import { fetchCatalog, clearCatalogCache, lastCatalogFetchError } from "../src/providers/catalog-cache";
const dirs: string[] = [];
async function tmpDir(prefix = "arc-prov-"): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}
afterEach(async () => {
  clearCatalogCache();
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});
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
    const dir = await tmpDir();
    const cachePath = path.join(dir, "providers.json");
    const providers = [
      { kind: "openai", label: "OpenAI", defaultBaseUrl: "https://api.openai.com/v1", tags: ["krill-lm"] },
      { kind: "zzz-test", label: "Zzz", tags: [] },
    ];
    await fs.writeFile(cachePath, JSON.stringify({ fetched: Date.now(), v: PROVIDERS_VERSION, providers }), "utf-8");
    const fetchImpl = (async () => { throw new Error("no network"); }) as typeof fetch;
    const list = await loadProviders({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(list.map((p) => p.kind)).toEqual(["openai", "zzz-test"]);
    expect(getProviderSpec("zzz-test" as never)?.label).toBe("Zzz");
  });
  it("fetches on cache miss and returns the active catalogue when offline", async () => {
    const dir = await tmpDir();
    const cachePath = path.join(dir, "providers.json");
    const fetchImpl = (async () => new Response(JSON.stringify({ v: PROVIDERS_VERSION, providers: [{ kind: "net-test", label: "Net", tags: [] }] }), { status: 200 })) as typeof fetch;
    const list = await loadProviders({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(list.map((p) => p.kind)).toEqual(["net-test"]);
    const raw = JSON.parse(await fs.readFile(cachePath, "utf8")) as { fetched?: unknown; v?: unknown };
    expect(raw.v).toBe(PROVIDERS_VERSION);
    expect(typeof raw.fetched).toBe("number");
    const offline = await loadProviders({
      fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch,
      cachePath: path.join(dir, "missing.json"),
      ttlMs: 60_000,
    });
    expect(offline.map((p) => p.kind)).toEqual(["net-test"]);
    expect(getProviderSpec("net-test" as never)?.label).toBe("Net");
  });
});
describe("catalog cache", () => {
  it("cancels non-OK response bodies and records the fetch error", async () => {
    const dir = await tmpDir();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelled = true; },
    });
    const fetchImpl = (async () => new Response(body, { status: 500 })) as unknown as typeof fetch;
    const list = await fetchCatalog(
      { fetchImpl, cachePath: path.join(dir, "c.json"), force: true },
      { url: "https://example.test/c.json", fileName: "c.json", label: "cat-cancel", timeoutMs: 1000, maxBytes: 1024 },
      () => [{ ok: true }],
    );
    expect(list).toBeUndefined();
    expect(cancelled).toBe(true);
    expect(lastCatalogFetchError("cat-cancel")).toMatch(/500/);
  });
  it("ignores stale disk versions, fetches the new version, and clears prior errors on success", async () => {
    const dir = await tmpDir();
    const cachePath = path.join(dir, "versioned.json");
    const fetchedAt = Date.now();
    await fs.writeFile(cachePath, JSON.stringify({ fetched: fetchedAt, v: 1, data: ["v1"] }), "utf-8");
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ v: 2 }), { status: 200 });
    }) as unknown as typeof fetch;
    const source = {
      url: "https://example.test/versioned.json", fileName: "versioned.json", label: "cat-version",
      timeoutMs: 1000, maxBytes: 1024, version: 2,
    };
    const list = await fetchCatalog({ fetchImpl, cachePath, ttlMs: 60_000 }, source, (json) => {
      const v = (json as { v?: unknown }).v;
      return [typeof v === "number" ? `v${v}` : "missing"];
    });
    expect(list).toEqual(["v2"]);
    expect(calls).toBe(1);
    const disk = JSON.parse(await fs.readFile(cachePath, "utf8")) as { v?: unknown; data?: unknown };
    expect(disk.v).toBe(2);
    expect(disk.data).toEqual(["v2"]);
    expect(lastCatalogFetchError("cat-version")).toBeUndefined();
  });
  it("rejects a network payload with the wrong version and reports the error", async () => {
    const dir = await tmpDir();
    const cachePath = path.join(dir, "mismatch.json");
    const fetchImpl = (async () => new Response(JSON.stringify({ v: 1 }), { status: 200 })) as unknown as typeof fetch;
    const source = {
      url: "https://example.test/mismatch.json", fileName: "mismatch.json", label: "cat-mismatch",
      timeoutMs: 1000, maxBytes: 1024, version: 2,
    };
    const list = await fetchCatalog({ fetchImpl, cachePath }, source, () => ["ok"]);
    expect(list).toBeUndefined();
    expect(lastCatalogFetchError("cat-mismatch")).toMatch(/version mismatch/);
  });
  it("recovers from corrupt disk json by fetching from the network", async () => {
    const dir = await tmpDir();
    const cachePath = path.join(dir, "corrupt.json");
    await fs.writeFile(cachePath, "{not json", "utf-8");
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ v: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const source = {
      url: "https://example.test/corrupt.json", fileName: "corrupt.json", label: "cat-corrupt",
      timeoutMs: 1000, maxBytes: 1024,
    };
    const list = await fetchCatalog({ fetchImpl, cachePath }, source, () => ["recovered"]);
    expect(list).toEqual(["recovered"]);
    expect(calls).toBe(1);
  });
  it("does not let a stale forced fetch overwrite newer cached results", async () => {
    const dir = await tmpDir("arc-cat-race-");
    const gates: Array<(r: Response) => void> = [];
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Promise<Response>((resolve) => { gates.push(resolve); });
    }) as unknown as typeof fetch;
    const cachePath = path.join(dir, "race.json");
    const source = {
      url: "https://example.test/race.json", fileName: "race.json", label: "race-cat",
      timeoutMs: 1000, maxBytes: 1024,
    };
    const parse = (json: unknown) => [(json as { x: string }).x];
    const first = fetchCatalog({ fetchImpl, cachePath }, source, parse);
    await waitFor(() => gates.length >= 1);
    const second = fetchCatalog({ fetchImpl, cachePath, force: true }, source, parse);
    await waitFor(() => gates.length >= 2);
    expect(calls).toBe(2);
    gates[1](new Response(JSON.stringify({ x: "new" }), { status: 200 }));
    expect(await second).toEqual(["new"]);
    gates[0](new Response(JSON.stringify({ x: "old" }), { status: 200 }));
    expect(await first).toEqual(["old"]);
    const third = await fetchCatalog({ fetchImpl, cachePath }, source, parse);
    expect(third).toEqual(["new"]);
    expect(calls).toBe(2);
  });
});