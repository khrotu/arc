import { setOpencodeVer } from "./attribution.js";
import { fetchCatalog } from "./catalog-cache.js";
export const VERSIONS_URL = "https://api.github.com/repos/anomalyco/opencode/releases/latest";
export const VERSIONS_FILE = "versions.json";
const VERSIONS_TTL_MS = 24 * 60 * 60 * 1000;
const VERSIONS_TIMEOUT_MS = 20_000;
const VERSIONS_MAX_BYTES = 64 * 1024;
export interface VersionsOptions {
  proxyUrl?: string;
  fetchImpl?: typeof fetch;
  cachePath?: string;
  ttlMs?: number;
}
export function parseOpencodeVer(json: unknown): string | undefined {
  const rec = (json ?? {}) as { tag_name?: unknown; name?: unknown };
  const raw = typeof rec.tag_name === "string" ? rec.tag_name : typeof rec.name === "string" ? rec.name : undefined;
  if (!raw) return;
  const ver = raw.trim().replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(ver)) return;
  return ver;
}
export async function refreshOpencodeVer(opts: VersionsOptions = {}): Promise<string | undefined> {
  const list = await fetchCatalog(
    opts,
    { url: VERSIONS_URL, fileName: VERSIONS_FILE, label: "versions", timeoutMs: VERSIONS_TIMEOUT_MS, maxBytes: VERSIONS_MAX_BYTES, ttlMs: VERSIONS_TTL_MS },
    (json) => {
      const ver = parseOpencodeVer(json);
      return ver ? [ver] : [];
    },
  );
  const ver = list?.[0];
  if (ver) setOpencodeVer(ver);
  return ver;
}