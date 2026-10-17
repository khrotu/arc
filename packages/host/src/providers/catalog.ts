import * as fs from "node:fs";
import * as path from "node:path";
import type { ProviderKind } from "../protocol/protocol.js";
import { getArcDir } from "../arc-dir.js";
import { makeProxyDispatcher } from "../util/proxy.js";
import { readBodyLimited, safeFetch } from "../security/network.js";
export interface ProviderSpec {
  kind: ProviderKind;
  label: string;
  tags: string[];
  defaultBaseUrl?: string;
}
export const PROVIDERS_URL = "https://raw.githubusercontent.com/KHROTU/arc/main/packages/arc/resources/providers/providers.json";
export const PROVIDERS_VERSION = 1;
const PROVIDERS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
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
  if (i1 === -1 || i2 === -1 || i3 === -1) return undefined;
  const kind = row.slice(0, i1), label = row.slice(i1 + 1, i2);
  const u = row.slice(i2 + 1, i3), tagStr = row.slice(i3 + 1);
  if (!kind || !label) return undefined;
  const baseUrl = u ? (u.includes("://") || u.startsWith("$") ? u : `https://${u}`) : "";
  return { tags: tagStr ? tagStr.split(",") : [], kind: kind as ProviderKind, label, ...(baseUrl ? { defaultBaseUrl: baseUrl } : {}) };
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function specFromJson(v: unknown): ProviderSpec | undefined {
  if (!isRecord(v)) return undefined;
  const kind = v.kind, label = v.label;
  if (typeof kind !== "string" || !kind || typeof label !== "string" || !label) return undefined;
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
export function getProviderSpec(kind: ProviderKind): ProviderSpec | undefined {
  if (!providerMap) {
    providerMap = new Map();
    for (const p of PROVIDERS) providerMap.set(p.kind, p);
  }
  return providerMap.get(kind);
}
export function defaultProvidersCachePath(): string {
  return path.join(getArcDir(), "providers.json");
}
const caches = new Map<string, { at: number; providers: ProviderSpec[] }>();
const inflight = new Map<string, Promise<ProviderSpec[]>>();
function applyProviders(list: ProviderSpec[]): void {
  PROVIDERS.splice(0, PROVIDERS.length, ...list);
  providerMap = new Map();
  for (const p of PROVIDERS) providerMap.set(p.kind, p);
}
async function readCache(cachePath: string): Promise<{ at: number; providers: ProviderSpec[] } | undefined> {
  try {
    const parsed = JSON.parse(await fs.promises.readFile(cachePath, "utf8")) as { fetched?: unknown; v?: unknown; data?: unknown; providers?: unknown };
    const fetched = typeof parsed.fetched === "number" ? parsed.fetched : undefined;
    if (fetched === undefined) return undefined;
    if (parsed.v !== undefined && parsed.v !== PROVIDERS_VERSION) return undefined;
    const list = parseProvidersJson(
      Array.isArray(parsed.data) ? parsed.data : parsed.providers !== undefined ? { v: parsed.v, providers: parsed.providers } : parsed,
    );
    if (!list.length) return undefined;
    return { at: fetched, providers: list };
  } catch {
    return undefined;
  }
}
export async function loadProviders(opts: ProvidersOptions = {}): Promise<ProviderSpec[]> {
  const cachePath = opts.cachePath ?? defaultProvidersCachePath();
  const ttl = opts.ttlMs ?? PROVIDERS_TTL_MS;
  const force = opts.force === true;
  if (!force) {
    const hit = caches.get(cachePath);
    if (hit && Date.now() - hit.at < ttl) return hit.providers;
  }
  const existing = inflight.get(cachePath);
  if (existing && !force) return existing;
  let taskRef: Promise<ProviderSpec[]> | undefined;
  const task = (async () => {
    let fallback: ProviderSpec[] | undefined = caches.get(cachePath)?.providers;
    try {
      const cached = await readCache(cachePath);
      if (cached) {
        fallback = cached.providers;
        caches.set(cachePath, { at: cached.at, providers: cached.providers });
        applyProviders(cached.providers);
        if (!force && Date.now() - cached.at < ttl) return cached.providers;
      }
    } catch { }
    try {
      const init: RequestInit = { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) };
      if (opts.proxyUrl) (init as Record<string, unknown>).dispatcher = makeProxyDispatcher(opts.proxyUrl);
      const res = opts.fetchImpl
        ? await opts.fetchImpl(PROVIDERS_URL, init)
        : await safeFetch(PROVIDERS_URL, init);
      if (!res.ok) throw new Error(`providers download failed (${res.status})`);
      const json = JSON.parse(await readBodyLimited(res, PROVIDERS_MAX_BYTES)) as { v?: unknown };
      if ((json as { v?: unknown }).v !== PROVIDERS_VERSION) throw new Error(`unexpected providers version ${String((json as { v?: unknown }).v)}`);
      const list = parseProvidersJson(json);
      if (!list.length) throw new Error("empty providers payload");
      caches.set(cachePath, { at: Date.now(), providers: list });
      applyProviders(list);
      try {
        await fs.promises.mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(cachePath, JSON.stringify({ fetched: Date.now(), v: PROVIDERS_VERSION, providers: list }), { encoding: "utf-8", mode: 0o600 });
      } catch { }
      return list;
    } catch {
      if (fallback?.length) {
        applyProviders(fallback);
        return fallback;
      }
      return PROVIDERS;
    } finally {
      if (inflight.get(cachePath) === taskRef) inflight.delete(cachePath);
    }
  })();
  taskRef = task;
  inflight.set(cachePath, task);
  return task;
}