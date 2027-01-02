import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getOrBackEntries, parseOrBack, type OrBackEntry } from "../src/providers/or-back";
import { clearCatalogCache } from "../src/providers/catalog-cache";
function resp(entries: unknown[], status = 200): Response {
  return new Response(JSON.stringify({ data: entries }), { status });
}
const entry = (id: string): OrBackEntry => ({ id, name: `X: ${id}` });
let dir = "";
beforeEach(async () => {
  clearCatalogCache();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "or-back-force-"));
});
afterEach(async () => {
  clearCatalogCache();
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});
describe("getOrBackEntries force reload", () => {
  it("serves fresh disk cache without network, but force bypasses TTL and refetches", async () => {
    const cachePath = path.join(dir, "or-back.json");
    const fetchCalls: string[] = [];
    const fetchImpl = (async () => {
      fetchCalls.push("hit");
      return resp([entry("old/model")]);
    }) as typeof fetch;
    const first = await getOrBackEntries({ cachePath, ttlMs: 60_000, fetchImpl });
    expect(first?.map((e) => e.id)).toEqual(["old/model"]);
    expect(fetchCalls.length).toBe(1);
    const second = await getOrBackEntries({ cachePath, ttlMs: 60_000, fetchImpl });
    expect(second?.map((e) => e.id)).toEqual(["old/model"]);
    expect(fetchCalls.length).toBe(1);
    let failing = false;
    const switching = (async () => {
      if (failing) throw new Error("offline");
      return resp([entry("old/model"), entry("new/model")]);
    }) as typeof fetch;
    const reloaded = await getOrBackEntries({ cachePath, ttlMs: 60_000, fetchImpl: switching, force: true });
    expect(reloaded?.map((e) => e.id)).toEqual(["old/model", "new/model"]);
    failing = true;
    const staleFallback = await getOrBackEntries({ cachePath, ttlMs: 60_000, fetchImpl: switching, force: true });
    expect(staleFallback?.map((e) => e.id)).toEqual(["old/model", "new/model"]);
  });
  it("accepts data arrays or bare arrays and filters non-object rows", () => {
    expect(parseOrBack({ data: [{ id: "a" }, null, "x", []] })).toEqual([{ id: "a" }]);
    expect(parseOrBack([{ id: "b" }])).toEqual([{ id: "b" }]);
    expect(parseOrBack({ data: "nope" })).toEqual([]);
    expect(parseOrBack(undefined)).toEqual([]);
  });
});