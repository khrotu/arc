import * as fs from "node:fs";
import * as path from "node:path";
import { getArcDir } from "../arc-dir.js";
import { makeProxyDispatcher } from "../util/proxy.js";
import { readBodyLimited, safeFetch } from "../security/network.js";
import { hostWarn } from "../log/logger.js";
export interface CatalogSource {
  url: string;
  fileName: string;
  label: string;
  timeoutMs: number;
  maxBytes: number;
}
export interface CatalogOptions {
  proxyUrl?: string;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  ttlMs?: number;
  force?: boolean;
}
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const caches = new Map<string, { at: number; entries: unknown[] }>();
const inflight = new Map<string, Promise<unknown[] | undefined>>();
const lastErrors = new Map<string, string>();
export function lastCatalogFetchError(label: string): string | undefined {
  return lastErrors.get(label);
}
export async function fetchCatalog<T>(opts: CatalogOptions, source: CatalogSource, parse: (json: unknown) => T[]): Promise<T[] | undefined> {
  const cachePath = opts.cachePath ?? path.join(getArcDir(), source.fileName);
  const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
  if (!opts.force) {
    const hit = caches.get(cachePath);
    if (hit && Date.now() - hit.at < ttl) return hit.entries as T[];
  }
  const existing = inflight.get(cachePath);
  if (existing && !opts.force) return (await existing) as T[] | undefined;
  let taskRef: Promise<unknown[] | undefined> | undefined;
  const task = (async (): Promise<unknown[] | undefined> => {
    let fallback: unknown[] | undefined = caches.get(cachePath)?.entries;
    try {
      const parsed = JSON.parse(await fs.promises.readFile(cachePath, "utf8")) as { fetched?: unknown; data?: unknown };
      const fetched = typeof parsed.fetched === "number" ? parsed.fetched : undefined;
      const entries = Array.isArray(parsed.data) ? (parsed.data as unknown[]) : undefined;
      if (fetched && entries?.length) {
        fallback = entries;
        caches.set(cachePath, { at: fetched, entries });
        if (!opts.force && Date.now() - fetched < ttl) return entries as T[];
      }
    } catch { }
    try {
      const init: RequestInit = { headers: { accept: "application/json" }, signal: AbortSignal.timeout(source.timeoutMs) };
      if (opts.proxyUrl) (init as Record<string, unknown>).dispatcher = makeProxyDispatcher(opts.proxyUrl);
      const res = opts.fetchImpl
        ? await opts.fetchImpl(source.url, init)
        : await safeFetch(source.url, init);
      if (!res.ok) throw new Error(`${source.label} download failed (${res.status})`);
      const entries = parse(JSON.parse(await readBodyLimited(res, source.maxBytes)));
      if (!entries.length) throw new Error(`empty ${source.label} payload`);
      lastErrors.delete(source.label);
      caches.set(cachePath, { at: Date.now(), entries });
      try {
        await fs.promises.mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(cachePath, JSON.stringify({ fetched: Date.now(), data: entries }), { encoding: "utf-8", mode: 0o600 });
      } catch { }
      return entries;
    } catch (e) {
      lastErrors.set(source.label, (e as Error)?.message ?? String(e));
      if (opts.force) hostWarn(`[arc] ${source.label} reload failed, serving cached data from ${cachePath}: ${lastErrors.get(source.label)}`);
      return fallback as T[] | undefined;
    } finally {
      if (inflight.get(cachePath) === taskRef) inflight.delete(cachePath);
    }
  })();
  taskRef = task;
  inflight.set(cachePath, task);
  return task as Promise<T[] | undefined>;
}