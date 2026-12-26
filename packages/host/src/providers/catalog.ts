import * as path from "node:path";
import type { ProviderKind } from "../protocol/protocol.js";
import { getArcDir } from "../arc-dir.js";
import { fetchCatalog } from "./catalog-cache.js";
export interface ProviderSpec {
  kind: ProviderKind;
  label: string;
  tags: string[];
  defaultBaseUrl?: string;
}
export const PROVIDERS_URL = "https://raw.githubusercontent.com/khrotu/arc/main/packages/arc/resources/providers/providers.json";
export const PROVIDERS_VERSION = 1;
const PROVIDERS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PROVIDERS_TIMEOUT_MS = 30_000;
const PROVIDERS_MAX_BYTES = 256 * 1024;
export interface ProvidersOptions {
  proxyUrl?: string;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  ttlMs?: number;
  force?: boolean;
}
function specFromRow(row: string): ProviderSpec | undefined {
  const i1 = row.indexOf("|"), i2 = row.indexOf("|", i1 + 1), i3 = row.indexOf("|", i2 + 1);
  if (i1 === -1 || i2 === -1 || i3 === -1) return;
  const kind = row.slice(0, i1), label = row.slice(i1 + 1, i2);
  const u = row.slice(i2 + 1, i3), tagStr = row.slice(i3 + 1);
  if (!kind || !label) return;
  const baseUrl = u ? (u.includes("://") || u.startsWith("$") ? u : `https://${u}`) : "";
  return { tags: tagStr ? tagStr.split(",") : [], kind: kind as ProviderKind, label, ...(baseUrl ? { defaultBaseUrl: baseUrl } : {}) };
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function specFromJson(v: unknown): ProviderSpec | undefined {
  if (!isRecord(v)) return;
  const kind = v.kind, label = v.label;
  if (typeof kind !== "string" || !kind || typeof label !== "string" || !label) return;
  const tags = Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === "string") : [];
  const spec: ProviderSpec = { kind: kind as ProviderKind, label, tags };
  const base = (v as { defaultBaseUrl?: unknown }).defaultBaseUrl;
  if (typeof base === "string" && base) spec.defaultBaseUrl = base;
  return spec;
}
export function parseProvidersJson(json: unknown): ProviderSpec[] {
  const arr = Array.isArray(json)
    ? json
    : isRecord(json) && Array.isArray((json as { providers?: unknown }).providers)
      ? (json as { providers: unknown[] }).providers
      : [];
  const out: ProviderSpec[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const spec = typeof item === "string" ? specFromRow(item) : specFromJson(item);
    if (!spec || seen.has(spec.kind)) continue;
    seen.add(spec.kind);
    out.push(spec);
  }
  out.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return out;
}
export const PROVIDERS: ProviderSpec[] = [];
let providerMap: Map<string, ProviderSpec> | undefined;
function rebuildIndex(): void {
  providerMap = new Map();
  for (const p of PROVIDERS) providerMap.set(p.kind, p);
}
export function getProviderSpec(kind: ProviderKind): ProviderSpec | undefined {
  if (!providerMap) rebuildIndex();
  return providerMap?.get(kind);
}
export function defaultProvidersCachePath(): string {
  return path.join(getArcDir(), "providers.json");
}
function applyProviders(list: ProviderSpec[]): void {
  PROVIDERS.splice(0, PROVIDERS.length, ...list);
  rebuildIndex();
}
export async function loadProviders(opts: ProvidersOptions = {}): Promise<ProviderSpec[]> {
  const list = await fetchCatalog(
    opts,
    { url: PROVIDERS_URL, fileName: "providers.json", label: "providers", timeoutMs: PROVIDERS_TIMEOUT_MS, maxBytes: PROVIDERS_MAX_BYTES, version: PROVIDERS_VERSION, ttlMs: PROVIDERS_TTL_MS },
    (json) => {
      const v = (json as { v?: unknown }).v;
      if (v !== PROVIDERS_VERSION) throw new Error(`unexpected providers version ${String(v)}`);
      return parseProvidersJson(json);
    },
  );
  if (list?.length) {
    applyProviders(list);
    return list;
  }
  return PROVIDERS;
}