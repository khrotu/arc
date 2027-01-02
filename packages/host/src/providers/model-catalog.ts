import { getProviderSpec } from "./catalog.js";
import { createHash } from "node:crypto";
import type { ProviderKind } from "../protocol/protocol.js";
import { attributionHeaders } from "./attribution.js";
import { getCopilotBearerToken } from "./github-copilot.js";
import { makeProxyDispatcher } from "../util/proxy.js";
import { getOrBackEntries, type OrBackEntry } from "./or-back.js";
import { readBodyLimited, normalizeProviderBaseUrl } from "../security/network.js";
import { LruCache } from "../util/lru.js";
import { settled } from "../util/error.js";
import { yieldToEventLoop } from "../util/sched.js";
import { anthropicModelsUrl, isAnthropicStyleUrl } from "./api-style.js";
export interface ProviderModelEntry {
  slug: string;
  providerId: string;
}
export interface GroupedModel {
  key: string;
  label: string;
  info: OpenRouterModelInfo | undefined;
  providers: ProviderModelEntry[];
}
export interface OpenRouterModelInfo {
  displayName?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  priceInPer1m?: number;
  priceOutPer1m?: number;
  priceCacheReadPer1m?: number;
  priceCacheWritePer1m?: number;
  imageInput?: boolean;
  thinking?: boolean;
}
function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
function normHyphens(id: string): string {
  return id.replace(/(\d)-(?=\d)/g, "$1.");
}
function normKey(id: string): string {
  return normHyphens(id.toLowerCase());
}
function extractDisplayName(rawName: unknown): string | undefined {
  if (typeof rawName !== "string" || !rawName.trim()) return;
  const trimmed = rawName.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx >= 0) {
    const after = trimmed.slice(colonIdx + 1).trim();
    if (after) return after;
  }
  return trimmed;
}
interface KeyIndexEntry {
  value: OpenRouterModelInfo;
  order: number;
}
interface ModelKeyIndex {
  size: number;
  exact: Map<string, KeyIndexEntry>;
  suffix: Map<string, KeyIndexEntry>;
}
const keyIndexes = new WeakMap<Map<string, OpenRouterModelInfo>, ModelKeyIndex>();
function getKeyIndex(map: Map<string, OpenRouterModelInfo>): ModelKeyIndex {
  const cached = keyIndexes.get(map);
  if (cached && cached.size === map.size) return cached;
  const index: ModelKeyIndex = { size: map.size, exact: new Map(), suffix: new Map() };
  let order = 0;
  for (const [key, value] of map) {
    const lk = normKey(key);
    const entry: KeyIndexEntry = { value, order };
    if (!index.exact.has(lk)) index.exact.set(lk, entry);
    let pos = lk.indexOf("/");
    while (pos >= 0) {
      const suffix = lk.slice(pos + 1);
      if (!index.suffix.has(suffix)) index.suffix.set(suffix, entry);
      pos = lk.indexOf("/", pos + 1);
    }
    order++;
  }
  keyIndexes.set(map, index);
  return index;
}
function scanModelKeys(map: Map<string, OpenRouterModelInfo>, exacts: string[], suffixes: string[]): OpenRouterModelInfo | undefined {
  const index = getKeyIndex(map);
  let best: KeyIndexEntry | undefined;
  for (const e of exacts) {
    const hit = index.exact.get(e);
    if (hit && (!best || hit.order < best.order)) best = hit;
  }
  for (const s of suffixes) {
    const hit = index.suffix.get(s);
    if (hit && (!best || hit.order < best.order)) best = hit;
  }
  return best?.value;
}
async function scanModelKeysAsync(map: Map<string, OpenRouterModelInfo>, exacts: string[], suffixes: string[]): Promise<OpenRouterModelInfo | undefined> {
  return scanModelKeys(map, exacts, suffixes);
}
function lookupVariant(map: Map<string, OpenRouterModelInfo>, cand: string): OpenRouterModelInfo | undefined {
  const hit = map.get(cand);
  if (hit) return hit;
  const normCand = normHyphens(cand);
  if (normCand !== cand) {
    const normHit = map.get(normCand);
    if (normHit) return normHit;
  }
  const lc = normKey(cand);
  return scanModelKeys(map, [lc], [lc]);
}
async function lookupVariantAsync(map: Map<string, OpenRouterModelInfo>, cand: string): Promise<OpenRouterModelInfo | undefined> {
  const hit = map.get(cand);
  if (hit) return hit;
  const normCand = normHyphens(cand);
  if (normCand !== cand) {
    const normHit = map.get(normCand);
    if (normHit) return normHit;
  }
  const lc = normKey(cand);
  return scanModelKeysAsync(map, [lc], [lc]);
}
export function stripVariantCandidates(id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (v: string) => {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  };
  const pushBoth = (v: string) => {
    push(v);
    const n = normHyphens(v);
    if (n !== v) push(n);
  };
  pushBoth(id);
  const seg = id.split("/").pop() ?? id;
  if (seg !== id) pushBoth(seg);
  let current = id;
  while (true) {
    const curSeg = current.split("/").pop() ?? current;
    let cut = -1;
    for (const sep of ["-", ":", ".", "_"]) {
      const idx = curSeg.lastIndexOf(sep);
      if (idx > cut) cut = idx;
    }
    let next: string | undefined;
    if (cut > 0) {
      const base = curSeg.slice(0, cut);
      const prefix = current.includes("/") ? current.slice(0, current.lastIndexOf("/") + 1) : "";
      const candidate = prefix + base;
      if (candidate !== current) next = candidate;
    }
    if (!next || next === current) break;
    pushBoth(next);
    const bare = next.split("/").pop() ?? next;
    if (bare !== next) pushBoth(bare);
    current = next;
    if (out.length > 20) break;
  }
  return out;
}
export function matchModelInfo(map: Map<string, OpenRouterModelInfo>, modelId: string): OpenRouterModelInfo | undefined {
  const direct = map.get(modelId) ?? map.get(normHyphens(modelId));
  if (direct) return direct;
  let seg = modelId.split("/").pop() ?? modelId;
  const underscoreIdx = seg.indexOf("_");
  if (underscoreIdx > 0) {
    const hfVendor = seg.slice(0, underscoreIdx);
    const hfRest = seg.slice(underscoreIdx + 1);
    const hfCandidate = `${hfVendor}/${hfRest}`;
    const hfHit = map.get(hfCandidate) ?? map.get(normHyphens(hfCandidate));
    if (hfHit) return hfHit;
    seg = hfRest;
  }
  if (seg !== modelId) {
    const bySegment = map.get(seg) ?? map.get(normHyphens(seg));
    if (bySegment) return bySegment;
  }
  const lowerId = normKey(modelId);
  const lowerSegment = normKey(seg);
  const ciHit = scanModelKeys(map, [lowerId, lowerSegment], [lowerSegment]);
  if (ciHit) return ciHit;
  const suffixHit = scanModelKeys(map, [], [lowerId]);
  if (suffixHit) return suffixHit;
  for (const cand of stripVariantCandidates(modelId)) {
    if (cand === modelId) continue;
    const hit = lookupVariant(map, cand);
    if (hit) return hit;
    const candSeg = cand.split("/").pop() ?? cand;
    if (candSeg !== cand) {
      const segHit = lookupVariant(map, candSeg);
      if (segHit) return segHit;
    }
  }
  return;
}
export async function matchModelInfoAsync(map: Map<string, OpenRouterModelInfo>, modelId: string): Promise<OpenRouterModelInfo | undefined> {
  const direct = map.get(modelId) ?? map.get(normHyphens(modelId));
  if (direct) return direct;
  let seg = modelId.split("/").pop() ?? modelId;
  const underscoreIdx = seg.indexOf("_");
  if (underscoreIdx > 0) {
    const hfVendor = seg.slice(0, underscoreIdx);
    const hfRest = seg.slice(underscoreIdx + 1);
    const hfCandidate = `${hfVendor}/${hfRest}`;
    const hfHit = map.get(hfCandidate) ?? map.get(normHyphens(hfCandidate));
    if (hfHit) return hfHit;
    seg = hfRest;
  }
  if (seg !== modelId) {
    const bySegment = map.get(seg) ?? map.get(normHyphens(seg));
    if (bySegment) return bySegment;
  }
  const lowerId = normKey(modelId);
  const lowerSegment = normKey(seg);
  const ciHit = await scanModelKeysAsync(map, [lowerId, lowerSegment], [lowerSegment]);
  if (ciHit) return ciHit;
  const suffixHit = await scanModelKeysAsync(map, [], [lowerId]);
  if (suffixHit) return suffixHit;
  let n = 0;
  for (const cand of stripVariantCandidates(modelId)) {
    if (cand === modelId) continue;
    const hit = await lookupVariantAsync(map, cand);
    if (hit) return hit;
    const candSeg = cand.split("/").pop() ?? cand;
    if (candSeg !== cand) {
      const segHit = await lookupVariantAsync(map, candSeg);
      if (segHit) return segHit;
    }
    if (++n % 8 === 0) await yieldToEventLoop();
  }
  return;
}
function infoFromRaw(entry: OrBackEntry): OpenRouterModelInfo | undefined {
  const id = typeof entry.id === "string" ? entry.id : undefined;
  if (!id) return;
  const contextLength =
    positiveNumber(entry.context_length) ?? positiveNumber(entry.top_provider?.context_length);
  const maxCompletionTokens = positiveNumber(entry.top_provider?.max_completion_tokens);
  const priceIn = typeof entry.pricing?.prompt === "string" ? Number(entry.pricing.prompt) : undefined;
  const priceOut = typeof entry.pricing?.completion === "string" ? Number(entry.pricing.completion) : undefined;
  const priceCacheRead = typeof entry.pricing?.input_cache_read === "string" ? Number(entry.pricing.input_cache_read) : undefined;
  const priceCacheWrite = typeof entry.pricing?.input_cache_write === "string" ? Number(entry.pricing.input_cache_write) : undefined;
  const info: OpenRouterModelInfo = {};
  const displayName = extractDisplayName(entry.name);
  if (displayName) info.displayName = displayName;
  if (contextLength) info.contextLength = contextLength;
  if (maxCompletionTokens) info.maxOutputTokens = maxCompletionTokens;
  if (priceIn !== undefined && Number.isFinite(priceIn) && priceIn >= 0) info.priceInPer1m = toPer1m(priceIn);
  if (priceOut !== undefined && Number.isFinite(priceOut) && priceOut >= 0) info.priceOutPer1m = toPer1m(priceOut);
  if (priceCacheRead !== undefined && Number.isFinite(priceCacheRead) && priceCacheRead >= 0) info.priceCacheReadPer1m = toPer1m(priceCacheRead);
  if (priceCacheWrite !== undefined && Number.isFinite(priceCacheWrite) && priceCacheWrite >= 0) info.priceCacheWritePer1m = toPer1m(priceCacheWrite);
  const mods = entry.architecture?.input_modalities;
  if (Array.isArray(mods) && mods.some((v) => typeof v === "string" && v.toLowerCase() === "image")) info.imageInput = true;
  if (entry.reasoning && typeof entry.reasoning === "object") info.thinking = true;
  return Object.keys(info).length > 0 ? info : undefined;
}
function toPer1m(perToken: number): number {
  return Number((perToken * 1_000_000).toPrecision(12));
}
export function parseOpenRouterCatalogue(json: unknown): Map<string, OpenRouterModelInfo> {
  const maybeData = (json as Record<string, unknown> | undefined)?.["data"];
  const data: unknown[] = Array.isArray(maybeData) ? maybeData : Array.isArray(json) ? (json as unknown[]) : [];
  const map = new Map<string, OpenRouterModelInfo>();
  for (const raw of data) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as OrBackEntry;
    const id = typeof entry.id === "string" ? entry.id : undefined;
    if (!id) continue;
    const info = infoFromRaw(entry);
    if (!info) continue;
    map.set(id, info);
    const slug = typeof entry.canonical_slug === "string" ? entry.canonical_slug : undefined;
    if (slug && slug !== id && !map.has(slug)) map.set(slug, info);
  }
  return map;
}
let infoIndex: Map<string, OpenRouterModelInfo> | undefined;
let infoIndexPromise: Promise<Map<string, OpenRouterModelInfo> | undefined> | undefined;
export function clearModelCatalogueCache(): void {
  infoIndex = undefined;
  infoIndexPromise = undefined;
}
function indexFromEntries(entries: OrBackEntry[]): Map<string, OpenRouterModelInfo> {
  return parseOpenRouterCatalogue({ data: entries });
}
export async function getModelCatalogue(opts: { force?: boolean; proxyUrl?: string } = {}): Promise<Map<string, OpenRouterModelInfo> | undefined> {
  const force = !!opts.force;
  if (force) {
    infoIndex = undefined;
    infoIndexPromise = undefined;
  }
  if (infoIndex) return infoIndex;
  if (!infoIndexPromise) {
    let taskRef: Promise<Map<string, OpenRouterModelInfo> | undefined> | undefined;
    const task = (async () => {
      try {
        const entries = await getOrBackEntries({ force, proxyUrl: opts.proxyUrl });
        if (entries?.length) {
          const next = indexFromEntries(entries);
          if (infoIndexPromise === taskRef) infoIndex = next;
          return next;
        }
        return infoIndex;
      } finally {
        if (infoIndexPromise === taskRef) infoIndexPromise = undefined;
      }
    })();
    taskRef = task;
    infoIndexPromise = task;
  }
  return infoIndexPromise;
}
const NAME_ACRONYMS = new Set(["glm", "gpt", "llm", "sft", "dpo", "tts", "idf"]);
export function formatFallbackName(id: string): string {
  const last = id.split("/").pop() ?? id;
  let spaced = last.replace(/[-_]+/g, " ").trim();
  spaced = spaced.replace(/(\d)\s+(\d)(?=\s|$)/g, (m, a: string, b: string) => (b.length === 1 ? `${a}.${b}` : m));
  const words = spaced.split(/\s+/);
  const out = words.map((word) => {
    if (/^[A-Z]{2,}$/.test(word)) return word;
    if (NAME_ACRONYMS.has(word.toLowerCase())) return word.toUpperCase();
    if (/^\d+(\.\d+)?[a-z]$/i.test(word) && /b$/i.test(word)) return word.toUpperCase();
    if (word === word.toLowerCase()) return word.charAt(0).toUpperCase() + word.slice(1);
    return word;
  });
  if (out.length >= 2) {
    const first = out[0].toLowerCase();
    const second = out[1].toLowerCase();
    if (/^[a-z0-9.]+$/.test(first) && second.startsWith(first) && second.length > first.length) {
      out.shift();
    }
  }
  return out.join(" ");
}
const ALIAS_SUFFIXES = ["instruct", "thinking", "reasoning", "free", "online", "search", "experimental", "preview", "latest", "exacto", "it", "chat", "fast"];
const ALIAS_SEPS = ["-", "_", ":", "."];
export function aliasKeyForSlug(slug: string): string {
  const base = normKey(slug).split("/").pop() ?? slug;
  let out = base;
  let changed = true;
  while (changed) {
    changed = false;
    for (const field of ALIAS_SUFFIXES) {
      for (const sep of ALIAS_SEPS) {
        if (out.length > field.length + 1 && out.endsWith(sep + field)) {
          out = out.slice(0, -field.length - 1);
          changed = true;
          break;
        }
      }
    }
  }
  return out.replace(/[-_]+$/, "");
}
const SLUG_LIST_MAX_BYTES = 12 * 1024 * 1024;
export async function listOpenAICompatibleModels(baseUrl: string | undefined, kind: string, apiKey?: string, proxyUrl?: string): Promise<string[] | undefined> {
  const spec = getProviderSpec(kind as never);
  let base: string;
  try {
    base = normalizeProviderBaseUrl(baseUrl || spec?.defaultBaseUrl || "");
  } catch {
    return;
  }
  const isAnthropic = kind === "anthropic" || kind.includes("anthropic") || isAnthropicStyleUrl(base);
  const isOllama = kind === "ollama";
  const isCopilot = kind === "github-copilot";
  const headers: Record<string, string> = { accept: "application/json", ...attributionHeaders(kind as ProviderKind) };
  if (isAnthropic) {
    headers["x-api-key"] = apiKey ?? "";
    headers["anthropic-version"] = "2023-06-01";
  } else if (!isOllama && apiKey) {
    if (isCopilot) {
      const bearer = await getCopilotBearerToken(apiKey, { proxyUrl }).catch(() => undefined);
      if (!bearer) return;
      headers.authorization = `Bearer ${bearer}`;
    } else {
      headers.authorization = `Bearer ${apiKey}`;
    }
  }
  const endpoint = isAnthropic ? anthropicModelsUrl(base) : isOllama ? `${base}/api/tags` : `${base}/models`;
  const init: RequestInit = { method: "GET", headers, signal: AbortSignal.timeout(8_000) };
  if (proxyUrl) {
    try {
      (init as Record<string, unknown>).dispatcher = makeProxyDispatcher(proxyUrl);
    } catch { }
  }
  try {
    const res = await fetch(endpoint, init);
    if (!res.ok) {
      await settled(res.body?.cancel());
      return;
    }
    const text = await readBodyLimited(res, SLUG_LIST_MAX_BYTES);
    const body = JSON.parse(text) as { data?: unknown; models?: unknown } | unknown[];
    const rawList = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : isOllama && Array.isArray(body.models) ? body.models : [];
    const slugs: string[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      const slug = (typeof m.id === "string" && m.id) || (typeof m.name === "string" && m.name) || "";
      if (slug) slugs.push(slug);
    }
    return slugs.length ? slugs : undefined;
  } catch {
    return;
  }
}
export interface SlugSource {
  providerId: string;
  kind: string;
  baseUrl?: string;
  apiKey?: string;
}
const slugCache = new LruCache<string, { at: number; slugs: string[] }>({ max: 100 });
const slugInflight = new Map<string, Promise<string[]>>();
export const SLUG_CACHE_TTL_MS = 5 * 60 * 1000;
function slugCacheKey(source: SlugSource): string {
  const keyFp = source.apiKey ? `|k:${fingerprintKey(source.apiKey)}` : "";
  return `${source.providerId}|${source.kind}|${source.baseUrl ?? ""}${keyFp}`;
}
function fingerprintKey(apiKey: string): string {
  try {
    return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
  } catch {
    return `len${apiKey.length}`;
  }
}
function cacheSlugs(key: string, slugs: string[]): void {
  slugCache.set(key, { at: Date.now(), slugs: [...slugs] });
}
export function clearProviderSlugCache(): void {
  slugCache.clear();
  slugInflight.clear();
}
export async function listProviderModelSlugs(source: SlugSource, proxyUrl?: string, opts: { force?: boolean } = {}): Promise<string[]> {
  const force = !!opts.force;
  const key = slugCacheKey(source);
  if (!force) {
    const hit = slugCache.get(key);
    if (hit && Date.now() - hit.at < SLUG_CACHE_TTL_MS) return hit.slugs.slice();
  }
  const pending = slugInflight.get(key);
  if (pending && !force) return pending.then((slugs) => slugs.slice());
  let taskRef: Promise<string[]> | undefined;
  const task = (async () => {
    try {
      const fetched = await listOpenAICompatibleModels(source.baseUrl, source.kind, source.apiKey, proxyUrl);
      if (fetched === undefined) return [];
      if (slugInflight.get(key) === taskRef) cacheSlugs(key, fetched);
      return fetched;
    } finally {
      if (slugInflight.get(key) === taskRef) slugInflight.delete(key);
    }
  })();
  taskRef = task;
  slugInflight.set(key, task);
  return task;
}
export async function groupProviderModels(entries: ProviderModelEntry[], info?: Map<string, OpenRouterModelInfo>, opts?: { force?: boolean; proxyUrl?: string }): Promise<GroupedModel[]> {
  const catalogue = info ?? (await getModelCatalogue(opts));
  const groups = new Map<string, GroupedModel>();
  let n = 0;
  for (const entry of entries) {
    const key = aliasKeyForSlug(entry.slug);
    let group = groups.get(key);
    if (!group) {
      const resolved = catalogue ? await matchModelInfoAsync(catalogue, entry.slug) : undefined;
      group = {
        key,
        label: resolved?.displayName ?? formatFallbackName(entry.slug),
        info: resolved,
        providers: [],
      };
      groups.set(key, group);
    }
    if (!group.providers.some((p) => p.providerId === entry.providerId && p.slug === entry.slug)) {
      group.providers.push(entry);
    }
    if (++n % 64 === 0) await yieldToEventLoop();
  }
  const claimedLabels = new Set<string>();
  for (const group of groups.values()) {
    if (!claimedLabels.has(group.label)) {
      claimedLabels.add(group.label);
      continue;
    }
    const firstSlug = group.providers[0]?.slug ?? group.key;
    let alt = formatFallbackName(firstSlug);
    if (claimedLabels.has(alt)) alt = `${group.label} (${firstSlug})`;
    group.label = alt;
    claimedLabels.add(alt);
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}