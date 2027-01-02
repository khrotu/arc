import * as fs from "node:fs";
import * as path from "node:path";
import { getArcDir } from "../arc-dir.js";
import { makeProxyDispatcher } from "../util/proxy.js";
import { readBodyLimited, safeFetch } from "../security/network.js";
import { getLogger, errText } from "../log/logger.js";
import { LruCache } from "../util/lru.js";
import { settled } from "../util/error.js";
const LOG = getLogger("arc.host.provider.catalog");
export interface CatalogSource {
  url: string;
  fileName: string;
  label: string;
  timeoutMs: number;
  maxBytes: number;
  version?: number;
  ttlMs?: number;
}
export interface CatalogOptions {
  proxyUrl?: string;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  ttlMs?: number;
  force?: boolean;
}
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const caches = new LruCache<string, { at: number; entries: unknown[] }>({ max: 50 });
const inflight = new Map<string, Promise<unknown[] | undefined>>();
const lastErrors = new Map<string, string>();
export function clearCatalogCache(): void {
  caches.clear();
  lastErrors.clear();
}
export function lastCatalogFetchError(label: string): string | undefined {
  return lastErrors.get(label);
}
export async function fetchCatalog<T>(opts: CatalogOptions, source: CatalogSource, parse: (json: unknown) => T[]): Promise<T[] | undefined> {
  const cachePath = opts.cachePath ?? path.join(getArcDir(), source.fileName);
  const ttl = opts.ttlMs ?? source.ttlMs ?? DEFAULT_TTL_MS;
  if (!opts.force) {
    const hit = caches.get(cachePath);
    if (hit && Date.now() - hit.at < ttl) return hit.entries as T[];
  }
  const existing = inflight.get(cachePath);
  if (existing && !opts.force) return (await existing) as T[] | undefined;
  let taskRef: Promise<unknown[] | undefined> | undefined;
  const isCurrent = (): boolean => inflight.get(cachePath) === taskRef;
  const task = (async (): Promise<unknown[] | undefined> => {
    let fallback: unknown[] | undefined = caches.get(cachePath)?.entries;
    try {
      const parsed = JSON.parse(await fs.promises.readFile(cachePath, "utf8")) as { fetched?: unknown; data?: unknown; providers?: unknown; v?: unknown };
      const staleVersion = source.version !== undefined && parsed.v !== undefined && parsed.v !== source.version;
      const fetched = typeof parsed.fetched === "number" ? parsed.fetched : undefined;
      const rawEntries = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.providers) ? parsed.providers : undefined;
      if (!staleVersion && fetched && rawEntries?.length) {
        const entries = rawEntries as unknown[];
        fallback = entries;
        if (isCurrent()) caches.set(cachePath, { at: fetched, entries });
        if (!opts.force && Date.now() - fetched < ttl) return entries as T[];
      }
    } catch { }
    try {
      const init: RequestInit = { headers: { accept: "application/json" }, signal: AbortSignal.timeout(source.timeoutMs) };
      if (opts.proxyUrl) (init as Record<string, unknown>).dispatcher = makeProxyDispatcher(opts.proxyUrl);
      const res = opts.fetchImpl
        ? await opts.fetchImpl(source.url, init)
        : await safeFetch(source.url, init);
      if (!res.ok) {
        await settled(res.body?.cancel());
        throw new Error(`${source.label} download failed (${res.status})`);
      }
      const raw = JSON.parse(await readBodyLimited(res, source.maxBytes)) as { v?: unknown };
      if (source.version !== undefined && raw.v !== undefined && raw.v !== source.version) {
        throw new Error(`${source.label} version mismatch (${String(raw.v)})`);
      }
      const entries = parse(raw);
      if (!entries.length) throw new Error(`empty ${source.label} payload`);
      if (!isCurrent()) return entries;
      lastErrors.delete(source.label);
      caches.set(cachePath, { at: Date.now(), entries });
      try {
        const dir = path.dirname(cachePath);
        const tmp = `${cachePath}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
        const payload = { fetched: Date.now(), ...(source.version !== undefined ? { v: source.version } : {}), data: entries };
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        try {
          await fs.promises.writeFile(tmp, JSON.stringify(payload), { encoding: "utf-8", mode: 0o600 });
          if (isCurrent()) await fs.promises.rename(tmp, cachePath);
        } finally {
          await settled(fs.promises.unlink(tmp));
        }
      } catch (e) {
        LOG.debug("Catalog cache write failed for %s: %s", source.label, errText(e));
      }
      return entries;
    } catch (e) {
      if (isCurrent()) lastErrors.set(source.label, (e as Error)?.message ?? String(e));
      LOG.warning("Catalog reload failed for %s: %s", source.label, errText(e));
      return fallback as T[] | undefined;
    } finally {
      if (inflight.get(cachePath) === taskRef) inflight.delete(cachePath);
    }
  })();
  taskRef = task;
  inflight.set(cachePath, task);
  return task as Promise<T[] | undefined>;
}