import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  parseOpenRouterCatalogue,
  matchModelInfo,
  matchModelInfoAsync,
  groupProviderModels,
  stripVariantCandidates,
  formatFallbackName,
  aliasKeyForSlug,
  listProviderModelSlugs,
  listOpenAICompatibleModels,
  clearProviderSlugCache,
  getModelCatalogue,
  clearModelCatalogueCache,
  type OpenRouterModelInfo,
} from "../src/providers/model-catalog";
import { clearCopilotTokenCache } from "../src/providers/github-copilot";
const orBackMock = vi.hoisted(() => ({
  impl: async (_opts?: { force?: boolean }): Promise<unknown[] | undefined> => undefined,
}));
vi.mock("../src/providers/or-back", () => ({
  getOrBackEntries: (opts?: { force?: boolean }) => orBackMock.impl(opts),
}));
async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}
afterEach(() => {
  vi.unstubAllGlobals();
  clearModelCatalogueCache();
  clearProviderSlugCache();
  clearCopilotTokenCache();
  orBackMock.impl = async () => undefined;
});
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
  it("records canonical aliases and thinking flags, ignores invalid prices, and skips malformed rows", () => {
    const map = parseOpenRouterCatalogue({
      data: [
        { id: "vendor/model-a", canonical_slug: "vendor/canonical-a", name: "Vendor: Model A", reasoning: {}, pricing: { prompt: "-1", completion: "abc" } },
        null,
        { id: "", name: "No id" },
        { id: "vendor/model-b", name: "", pricing: { prompt: "0.000001" } },
      ],
    });
    expect([...map.keys()]).toEqual(["vendor/model-a", "vendor/canonical-a", "vendor/model-b"]);
    expect(map.get("vendor/model-a")?.thinking).toBe(true);
    expect(map.get("vendor/model-a")?.priceInPer1m).toBeUndefined();
    expect(map.get("vendor/canonical-a")?.displayName).toBe("Model A");
    expect(map.get("vendor/model-b")?.displayName).toBeUndefined();
    expect(map.get("vendor/model-b")?.priceInPer1m).toBeCloseTo(1);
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
  it("formats known acronyms, version pairs, and size suffixes", () => {
    expect(formatFallbackName("z-ai/glm-4.6")).toBe("GLM 4.6");
    expect(formatFallbackName("openai/gpt-4")).toBe("GPT 4");
    expect(formatFallbackName("meta-llama/llama-3.1-8b")).toBe("Llama 3.1 8B");
  });
  it("async matcher agrees with the sync matcher across exact, segment, case, and variant ids", async () => {
    const map = catalogueFrom([
      { id: "openai/gpt-4o", name: "OpenAI: GPT-4o" },
      { id: "anthropic/claude-sonnet-4", name: "Anthropic: Claude Sonnet 4" },
      { id: "google/gemini-2.5-pro", name: "Google: Gemini 2.5 Pro" },
      { id: "openai/gpt-4o-mini", name: "OpenAI: GPT-4o mini" },
      { id: "x-ai/grok-3", name: "xAI: Grok 3" },
    ]);
    const ids = [
      "openai/gpt-4o", "gpt-4o-mini", "claude-sonnet-4", "GEMINI-2.5-pro", "grok-3",
      "no-such-model-zzz", "openai/gpt-4o-instruct", "anthropic/claude-sonnet-4:thinking",
    ];
    for (const id of ids) {
      const sync = matchModelInfo(map, id)?.displayName;
      const async = (await matchModelInfoAsync(map, id))?.displayName;
      expect(async).toBe(sync);
    }
    expect(matchModelInfo(map, "OpenAI/GPT-4O")?.displayName).toBe("GPT-4o");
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
  it("separates cached slug lists by API key", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(modelsResponse(["m"])));
    vi.stubGlobal("fetch", fetchMock);
    const base = { providerId: "p-key", kind: "openai-compatible", baseUrl: "https://models.example.com/v1" };
    await listProviderModelSlugs({ ...base, apiKey: "key-a" });
    await listProviderModelSlugs({ ...base, apiKey: "key-b" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("does not let a stale slug-list fetch overwrite a forced refresh", async () => {
    const gates: Array<(r: Response) => void> = [];
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(() => {
      calls++;
      return new Promise<Response>((resolve) => { gates.push(resolve); });
    }));
    const response = (ids: string[]) =>
      new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200, headers: { "content-type": "application/json" } });
    const source = { providerId: `slug-race-${Date.now()}`, kind: "openai-compatible", baseUrl: "https://models.example.test/v1", apiKey: "k" };
    const first = listProviderModelSlugs(source);
    const second = listProviderModelSlugs(source, undefined, { force: true });
    await waitFor(() => gates.length >= 2);
    expect(calls).toBe(2);
    gates[1](response(["new"]));
    expect(await second).toEqual(["new"]);
    gates[0](response(["old"]));
    expect(await first).toEqual(["old"]);
    expect(await listProviderModelSlugs(source)).toEqual(["new"]);
    expect(calls).toBe(2);
  });
});
describe("getModelCatalogue refresh", () => {
  const entry = (id: string, name: string, context_length: number) => ({ id, name, context_length });
  it("guards cached data against stale in-flight normal and forced refreshes", async () => {
    const calls: string[] = [];
    let resolveFirst: ((v: unknown[] | undefined) => void) | undefined;
    let resolveSecond: ((v: unknown[] | undefined) => void) | undefined;
    orBackMock.impl = (opts) => {
      calls.push(opts?.force ? "force" : "normal");
      if (calls.length === 1) return new Promise((r) => { resolveFirst = r; });
      if (calls.length === 2) return new Promise((r) => { resolveSecond = r; });
      return Promise.resolve(undefined);
    };
    clearModelCatalogueCache();
    const first = getModelCatalogue();
    const second = getModelCatalogue({ force: true });
    expect(calls).toEqual(["normal", "force"]);
    resolveFirst?.(undefined);
    expect(await first).toBeUndefined();
    const third = getModelCatalogue();
    resolveSecond?.([entry("new-vendor/new-model", "New", 2048)]);
    expect((await second)?.has("new-vendor/new-model")).toBe(true);
    expect((await third)?.has("new-vendor/new-model")).toBe(true);
    expect(calls).toEqual(["normal", "force"]);
    clearModelCatalogueCache();
    calls.length = 0;
    resolveFirst = undefined;
    resolveSecond = undefined;
    const older = getModelCatalogue();
    const forced = getModelCatalogue({ force: true });
    expect(calls).toEqual(["normal", "force"]);
    resolveSecond?.([entry("v2/fresh-model", "Fresh", 4096)]);
    expect((await forced)?.has("v2/fresh-model")).toBe(true);
    resolveFirst?.([entry("v1/stale-model", "Stale", 1024)]);
    expect((await older)?.has("v1/stale-model")).toBe(true);
    const cached = await getModelCatalogue();
    expect(cached?.has("v2/fresh-model")).toBe(true);
    expect(cached?.has("v1/stale-model")).toBe(false);
    expect(calls).toEqual(["normal", "force"]);
  });
});
describe("listOpenAICompatibleModels provider dialects", () => {
  it("uses Anthropic headers and endpoint for anthropic providers", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string | URL | RequestInfo, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "claude-x" }] }), { status: 200 }));
    }));
    const slugs = await listOpenAICompatibleModels("https://api.anthropic.com", "anthropic", "ant-key");
    expect(slugs).toEqual(["claude-x"]);
    expect(requests[0].url).toBe("https://api.anthropic.com/v1/models");
    const headers = requests[0].init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("ant-key");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers.authorization).toBeUndefined();
  });
  it("lists Ollama models from /api/tags without authorization", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string | URL | RequestInfo, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return Promise.resolve(new Response(JSON.stringify({ models: [{ name: "llama3:latest" }] }), { status: 200 }));
    }));
    const slugs = await listOpenAICompatibleModels("http://127.0.0.1:11434", "ollama", "ignored-key");
    expect(slugs).toEqual(["llama3:latest"]);
    expect(requests[0].url).toBe("http://127.0.0.1:11434/api/tags");
    expect((requests[0].init?.headers as Record<string, string>).authorization).toBeUndefined();
  });
  it("exchanges a GitHub token before listing Copilot models", async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string | URL | RequestInfo, init?: RequestInit) => {
      const target = String(url);
      requests.push({ url: target, init });
      if (target.includes("copilot_internal")) {
        return Promise.resolve(new Response(JSON.stringify({ token: "copilot-bearer-1", expires_at: 9999999999 }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "copilot-model" }] }), { status: 200 }));
    }));
    const slugs = await listOpenAICompatibleModels("https://api.githubcopilot.com", "github-copilot", "gho_testtoken123");
    expect(slugs).toEqual(["copilot-model"]);
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toContain("copilot_internal/v2/token");
    expect(requests[1].url).toBe("https://api.githubcopilot.com/models");
    expect((requests[1].init?.headers as Record<string, string>).authorization).toBe("Bearer copilot-bearer-1");
  });
});