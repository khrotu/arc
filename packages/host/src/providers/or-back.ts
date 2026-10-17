import { fetchCatalog, lastCatalogFetchError, type CatalogOptions } from "./catalog-cache.js";
export interface OrBackEntry {
  id?: string;
  canonical_slug?: string;
  name?: string;
  context_length?: number;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string; input_cache_write?: string };
  top_provider?: { context_length?: number; max_completion_tokens?: number };
  supported_parameters?: string[];
  reasoning?: unknown;
  benchmarks?: { artificial_analysis?: Record<string, number | null> };
}
export const OR_BACK_URL = "https://openrouter.ai/api/v1/models";
export const OR_BACK_DECISIONS_URL = "https://openrouter.ai/api/v1/models?output_modalities=decisions";
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
export interface OrBackOptions {
  proxyUrl?: string;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  ttlMs?: number;
  force?: boolean;
}
export function lastOrBackFetchError(): string | undefined {
  return lastCatalogFetchError("or-back") ?? lastCatalogFetchError("or-back-decisions");
}
function optsFor(opts: OrBackOptions): CatalogOptions {
  return { proxyUrl: opts.proxyUrl, fetchImpl: opts.fetchImpl, cachePath: opts.cachePath, ttlMs: opts.ttlMs, force: opts.force };
}
export function parseOrBack(json: unknown): OrBackEntry[] {
  const data = (json as { data?: unknown } | undefined)?.data;
  const arr = Array.isArray(data) ? data : Array.isArray(json) ? (json as unknown[]) : [];
  return arr.filter((x): x is OrBackEntry => !!x && typeof x === "object" && !Array.isArray(x));
}
export async function getOrBackEntries(opts: OrBackOptions = {}): Promise<OrBackEntry[] | undefined> {
  return fetchCatalog(optsFor(opts), { url: OR_BACK_URL, fileName: "or-back.json", label: "or-back", timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES }, parseOrBack);
}
export async function getOrBackDecisions(opts: OrBackOptions = {}): Promise<OrBackEntry[] | undefined> {
  return fetchCatalog(optsFor(opts), { url: OR_BACK_DECISIONS_URL, fileName: "or-back-decisions.json", label: "or-back-decisions", timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES }, parseOrBack);
}