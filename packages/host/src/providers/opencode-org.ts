import { createHash } from "node:crypto";
import type { ProviderKind } from "../protocol/protocol.js";
import { OPENCODE_UA } from "./attribution.js";
const CONSOLE_CONFIG_URL = "https://opencode.ai/console/api/v2/config";
const POSITIVE_TTL_MS = 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
type CacheEntry = { at: number; orgId: string | undefined };
const cache = new Map<string, CacheEntry>();
function cacheKey(kind: ProviderKind, apiKey: string): string {
  const digest = createHash("sha256").update(apiKey).digest("hex");
  return `${kind}:${digest}`;
}
function extractOrgId(payload: unknown, kind: ProviderKind): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
  const providers = (payload as { providers?: unknown }).providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return;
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
  return;
}
export async function resolveOpencodeOrgId(
  kind: ProviderKind,
  apiKey: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<string | undefined> {
  if (!apiKey) return;
  if (kind !== "opencode" && kind !== "opencode-go") return;
  const key = cacheKey(kind, apiKey);
  const hit = cache.get(key);
  if (hit) {
    const ttl = hit.orgId === undefined ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS;
    if (Date.now() - hit.at < ttl) return hit.orgId;
  }
  let orgId: string | undefined;
  try {
    const res = await fetchFn(CONSOLE_CONFIG_URL, {
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}`, "user-agent": OPENCODE_UA },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      const payload: unknown = await res.json().catch(() => undefined);
      orgId = extractOrgId(payload, kind);
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch { }
  cache.set(key, { at: Date.now(), orgId });
  if (cache.size > 50) {
    const next = cache.keys().next();
    if (!next.done) cache.delete(next.value);
  }
  return orgId;
}
export function clearOpencodeOrgCache(): void {
  cache.clear();
}