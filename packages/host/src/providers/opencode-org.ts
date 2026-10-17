import { debugOverrideActive } from "../runtime-prefs.js";
import type { ProviderKind } from "../protocol/protocol.js";
const CONSOLE_CONFIG_URL = "https://opencode.ai/console/api/v2/config";
const POSITIVE_TTL_MS = 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
type CacheEntry = { at: number; orgId: string | undefined };
const cache = new Map<string, CacheEntry>();
function cacheKey(kind: ProviderKind, apiKey: string): string {
  return `${kind}:${apiKey.length}:${apiKey.slice(0, 4)}${apiKey.slice(-4)}`;
}
function extractOrgId(payload: unknown, kind: ProviderKind): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const providers = (payload as { providers?: unknown }).providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return undefined;
  const rec = providers as Record<string, unknown>;
  const order = kind === "opencode-go" ? ["opencode-go", "opencode"] : ["opencode", "opencode-go"];
  for (const name of order) {
    const entry = rec[name];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const headers = (entry as { headers?: unknown }).headers;
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) continue;
    const orgId = (headers as Record<string, unknown>)["x-opencode-org-id"];
    if (typeof orgId === "string" && orgId.length > 0) return orgId;
  }
  return undefined;
}
export async function resolveOpencodeOrgId(
  kind: ProviderKind,
  apiKey: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<string | undefined> {
  if (!debugOverrideActive()) return undefined;
  if (!apiKey) return undefined;
  if (kind !== "opencode" && kind !== "opencode-go") return undefined;
  const key = cacheKey(kind, apiKey);
  const hit = cache.get(key);
  if (hit) {
    const ttl = hit.orgId === undefined ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS;
    if (Date.now() - hit.at < ttl) return hit.orgId;
  }
  let orgId: string | undefined;
  try {
    const res = await fetchFn(CONSOLE_CONFIG_URL, {
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      const payload: unknown = await res.json().catch(() => undefined);
      orgId = extractOrgId(payload, kind);
    }
  } catch { }
  cache.set(key, { at: Date.now(), orgId });
  if (cache.size > 50) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return orgId;
}
export function clearOpencodeOrgCache(): void {
  cache.clear();
}