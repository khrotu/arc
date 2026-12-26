import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { parseOpenRouterCatalogue, matchModelInfo, groupProviderModels, stripVariantCandidates, formatFallbackName, aliasKeyForSlug, listProviderModelSlugs, clearProviderSlugCache, type OpenRouterModelInfo } from "../src/providers/model-catalog";
function catalogueFrom(entries: { id: string; name?: string; context_length?: number; max_completion_tokens?: number; prompt?: string; completion?: string; input_modalities?: string[] }[]): Map<string, OpenRouterModelInfo> {
  return parseOpenRouterCatalogue({
    data: entries.map((e) => ({
      id: e.id,
      name: e.name,
      context_length: e.context_length,
      top_provider: { max_completion_tokens: e.max_completion_tokens },
      pricing: { prompt: e.prompt, completion: e.completion },
      architecture: { input_modalities: e.input_modalities },
    })),
  });
}
describe("parseOpenRouterCatalogue", () => {
  it("extracts display name, context, max output, pricing per 1M, and capabilities", () => {
    const map = parseOpenRouterCatalogue({
      data: [
        {
          id: "krill-lm/krill-code-1",
          canonical_slug: "krill-lm/krill-code-1",
          name: "Krill LM: Krill Code 1",
          context_length: 1048576,
          top_provider: { max_completion_tokens: 131072 },
          pricing: { prompt: "0.000002", completion: "0.000008" },
          architecture: { input_modalities: ["text", "image"] },
        },
      ],
    });
    const info = map.get("krill-lm/krill-code-1");
    expect(info).toBeDefined();
    expect(info?.displayName).toBe("Krill Code 1");
    expect(info?.contextLength).toBe(1048576);
    expect(info?.maxOutputTokens).toBe(131072);
    expect(info?.priceInPer1m).toBeCloseTo(2);
    expect(info?.priceOutPer1m).toBeCloseTo(8);
    expect(info?.imageInput).toBe(true);
  });
  it("converts per-token cache prices to per-1M without float artifacts (Krill Write 1)", () => {
    const map = parseOpenRouterCatalogue({
      data: [
        {
          id: "krill-lm/krill-write-1",
          name: "Krill LM: Krill Write 1",
          context_length: 1000000,
          top_provider: { max_completion_tokens: 128000 },
          pricing: {
            prompt: "0.000002",
            completion: "0.00001",
            input_cache_read: "0.0000002",
            input_cache_write: "0.0000025",
          },
        },
      ],
    });
    const info = map.get("krill-lm/krill-write-1");
    expect(info?.priceInPer1m).toBe(2);
    expect(info?.priceOutPer1m).toBe(10);
    expect(info?.priceCacheReadPer1m).toBe(0.2);
    expect(info?.priceCacheWritePer1m).toBe(2.5);
  });
});
describe("matchModelInfo", () => {
  const map = catalogueFrom([{ id: "krill-lm/krill-code-1", name: "Krill LM: Krill Code 1" }]);
  it("matches direct and normalized ids", () => {
    expect(matchModelInfo(map, "krill-lm/krill-code-1")?.displayName).toBe("Krill Code 1");
    expect(matchModelInfo(map, "KRILL-LM/KRILL-CODE-1")?.displayName).toBe("Krill Code 1");
    expect(matchModelInfo(map, "krill-code-1")).toBeDefined();
  });
  it("returns undefined for unrelated ids", () => {
    expect(matchModelInfo(map, "krill-lm/krill-decision-1")).toBeUndefined();
  });
  it("strips variants to reach the base slug", () => {
    const cands = stripVariantCandidates("krill-code-1:free");
    expect(cands).toContain("krill-code-1");
    expect(formatFallbackName("krill-code-1")).toBe("Krill Code 1");
  });
  it("matches HF-style underscore ids to their vendor/model pair", () => {
    const map = catalogueFrom([{ id: "krill-lm/krill-code-1", name: "Krill LM: Krill Code 1" }]);
    expect(matchModelInfo(map, "krill-lm_krill-code-1")?.displayName).toBe("Krill Code 1");
  });
  it("formats unknown slugs without mangling version hyphens or size suffixes", () => {
    expect(formatFallbackName("krill-code-1")).toBe("Krill Code 1");
    expect(formatFallbackName("krill-lm/krill-write-1")).toBe("Krill Write 1");
    expect(formatFallbackName("krill-lm/krill-decision-1")).toBe("Krill Decision 1");
  });
});
describe("aliasKeyForSlug", () => {
  it("strips vendor prefixes and serving-variant suffixes", () => {
    expect(aliasKeyForSlug("krill-lm/krill-code-1")).toBe("krill-code-1");
    expect(aliasKeyForSlug("krill-lm/krill-code-1:free")).toBe("krill-code-1");
    expect(aliasKeyForSlug("krill-write-1-thinking")).toBe("krill-write-1");
    expect(aliasKeyForSlug("krill-code-1.online")).toBe("krill-code-1");
  });
  it("keeps meaningful suffixes that are not variant tags", () => {
    expect(aliasKeyForSlug("copilot/krill-write-1-turbo")).toBe("krill-write-1-turbo");
    expect(aliasKeyForSlug("free")).toBe("free");
  });
  it("resolves variant slugs to the base model info", () => {
    const map = catalogueFrom([{ id: "krill-lm/krill-code-1", name: "Krill LM: Krill Code 1" }]);
    expect(matchModelInfo(map, "krill-lm/krill-code-1:free")?.displayName).toBe("Krill Code 1");
    expect(matchModelInfo(map, "krill-lm/krill-code-1-thinking")?.displayName).toBe("Krill Code 1");
  });
});
describe("groupProviderModels", () => {
  it("groups the same model across providers into one OpenRouter-labelled alias", async () => {
    const map = catalogueFrom([{ id: "krill-lm/krill-code-1", name: "Krill LM: Krill Code 1", context_length: 1048576, max_completion_tokens: 131072, prompt: "0.000002", completion: "0.000008", input_modalities: ["text"] }]);
    const grouped = await groupProviderModels([
      { slug: "krill-lm/krill-code-1", providerId: "a" },
      { slug: "krill-code-1", providerId: "b" },
    ], map);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].label).toBe("Krill Code 1");
    expect(grouped[0].providers).toEqual([
      { slug: "krill-lm/krill-code-1", providerId: "a" },
      { slug: "krill-code-1", providerId: "b" },
    ]);
    expect(grouped[0].info?.contextLength).toBe(1048576);
    expect(grouped[0].info?.priceInPer1m).toBeCloseTo(2);
  });
  it("falls back to the formatted slug when OpenRouter has no match", async () => {
    const grouped = await groupProviderModels([{ slug: "some-unknown-model-v2", providerId: "a" }], new Map());
    expect(grouped).toHaveLength(1);
    expect(grouped[0].label).toBe("Some Unknown Model V2");
    expect(grouped[0].info).toBeUndefined();
  });
  it("keeps free/thinking variants in the same alias", async () => {
    const grouped = await groupProviderModels([
      { slug: "krill-code-1", providerId: "a" },
      { slug: "krill-code-1:free", providerId: "a" },
    ], new Map());
    expect(grouped).toHaveLength(1);
  });
  it("groups fast serving-tier variants under the base model without duplicate labels", async () => {
    const map = catalogueFrom([{ id: "krill-lm/krill-code-1", name: "Krill LM: Krill Code 1" }]);
    const grouped = await groupProviderModels([
      { slug: "krill-lm/krill-code-1", providerId: "a" },
      { slug: "krill-lm/krill-code-1-fast", providerId: "a" },
    ], map);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].key).toBe("krill-code-1");
    expect(grouped[0].label).toBe("Krill Code 1");
    expect(grouped[0].providers).toEqual([
      { slug: "krill-lm/krill-code-1", providerId: "a" },
      { slug: "krill-lm/krill-code-1-fast", providerId: "a" },
    ]);
  });
  it("disambiguates unknown variant suffixes instead of duplicating labels", async () => {
    const map = catalogueFrom([{ id: "krill-lm/krill-write-1", name: "Krill LM: Krill Write 1" }]);
    const grouped = await groupProviderModels([
      { slug: "copilot/krill-write-1", providerId: "vscode-lm" },
      { slug: "copilot/krill-write-1-turbo", providerId: "vscode-lm" },
    ], map);
    expect(grouped).toHaveLength(2);
    const labels = grouped.map((g) => g.label);
    expect(new Set(labels).size).toBe(2);
    expect(labels).toContain("Krill Write 1");
  });
});
describe("listProviderModelSlugs caching", () => {
  const modelsResponse = (ids: string[]): Response =>
    new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200, headers: { "content-type": "application/json" } });
  beforeEach(() => {
    clearProviderSlugCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("caches /models responses within the TTL instead of refetching", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(modelsResponse(["m1", "m2"])));
    vi.stubGlobal("fetch", fetchMock);
    const source = { providerId: `p-cache-${Date.now()}`, kind: "openai-compatible", baseUrl: "https://models.example.com/v1", apiKey: "k" };
    expect(await listProviderModelSlugs(source)).toEqual(["m1", "m2"]);
    expect(await listProviderModelSlugs(source)).toEqual(["m1", "m2"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("force bypasses the cache and stores the fresh result", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(modelsResponse(["old"]))
      .mockResolvedValueOnce(modelsResponse(["new"]));
    vi.stubGlobal("fetch", fetchMock);
    const source = { providerId: `p-force-${Date.now()}`, kind: "openai-compatible", baseUrl: "https://models.example.com/v1", apiKey: "k" };
    expect(await listProviderModelSlugs(source)).toEqual(["old"]);
    expect(await listProviderModelSlugs(source, undefined, { force: true })).toEqual(["new"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await listProviderModelSlugs(source)).toEqual(["new"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("dedupes concurrent fetches for the same provider", async () => {
    let resolveFetch: ((r: Response) => void) | undefined;
    const gate = new Promise<Response>((resolve) => { resolveFetch = resolve; });
    const fetchMock = vi.fn(() => gate);
    vi.stubGlobal("fetch", fetchMock);
    const source = { providerId: `p-inflight-${Date.now()}`, kind: "openai-compatible", baseUrl: "https://models.example.com/v1", apiKey: "k" };
    const a = listProviderModelSlugs(source);
    const b = listProviderModelSlugs(source);
    resolveFetch!(modelsResponse(["m1"]));
    expect(await a).toEqual(["m1"]);
    expect(await b).toEqual(["m1"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});