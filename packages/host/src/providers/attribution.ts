import type { ProviderKind } from "../protocol/protocol.js";
import { createHash, randomBytes } from "node:crypto";
import { debugOverrideActive } from "../runtime-prefs.js";
export interface AppIdentity {
  url: string;
  title: string;
  version: string;
  categories?: string[];
}
export const APP_VERSION: string = process.env.ARC_VERSION || "0.0.0-dev";
export const APP: AppIdentity = {
  url: "https://khrotu.org/arc/",
  title: "Arc",
  version: APP_VERSION,
  categories: ["ide-extension"],
};
const UA = (a: AppIdentity): Record<string, string> => ({
  "user-agent": `${a.title}/${a.version} (+${a.url})`,
});
const OR = (a: AppIdentity): Record<string, string> => ({
  "x-title": a.title,
});
const OR_DIALECT = new Set<ProviderKind>([
  "poe",
  "zenmux",
  "requesty",
  "orcarouter",
  "fastrouter",
  "anyapi",
  "unorouter",
]);
const OPENCODE_HOSTS = new Set(["opencode.ai"]);
export const OPENCODE_VER_DEFAULT = "2.6.7";
export let OPENCODE_VER = OPENCODE_VER_DEFAULT;
export let OPENCODE_UA = `opencode/latest/${OPENCODE_VER}/cli`;
export const OPENCODE_CLIENT = "cli";
export const OPENCODE_TLS_CIPHERS = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-ECDSA-AES256-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
].join(":");
export function setOpencodeVer(ver: string): void {
  if (!ver) return;
  OPENCODE_VER = ver;
  OPENCODE_UA = `opencode/latest/${ver}/cli`;
}
export function normalizeOpencodeInferenceBase(base: string): string {
  try {
    const url = new URL(base);
    const host = url.hostname.toLowerCase();
    if (!OPENCODE_HOSTS.has(host) && !host.endsWith(".opencode.ai")) return base;
    const path = url.pathname.replace(/\/+$/, "");
    const mapped =
      path === "/zen/v1" ? "/inference/openai/v1"
        : path === "/zen/go/v1" ? "/inference/go/openai/v1"
          : path === "/inference/v1" ? "/inference/openai/v1"
            : path === "/inference/go/v1" ? "/inference/go/openai/v1"
              : undefined;
    if (!mapped) return base;
    url.pathname = mapped;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return base;
  }
}
export function isOpencodeEndpoint(baseUrl: string | undefined, kind: ProviderKind): boolean {
  if (kind === "opencode" || kind === "opencode-go") return true;
  if (!baseUrl) return false;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return OPENCODE_HOSTS.has(host) || host.endsWith(".opencode.ai");
}
export function isOpencodeZenFreeModel(remoteModel: string | undefined, modelId?: string): boolean {
  const id = (remoteModel ?? modelId ?? "").trim().toLowerCase();
  return id === "big-pickle" || id.endsWith("-free");
}
const OPENCODE_ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
let opencodeIdCounter = 0;
let opencodeIdLastTs = 0;
function opencodeRandomSuffix(digest: Uint8Array, offset: number): string {
  let suffix = "";
  for (let i = offset; i < digest.length && suffix.length < 14; i++) {
    const v = digest[i];
    if (v < 248) suffix += OPENCODE_ID_CHARS[v % 62];
  }
  while (suffix.length < 14) {
    const v = randomBytes(1)[0];
    if (v < 248) suffix += OPENCODE_ID_CHARS[v % 62];
  }
  return suffix;
}
const opencodeSessionIds = new Map<string, string>();
function nextOpencodeCounter(now: number): number {
  if (now !== opencodeIdLastTs) {
    opencodeIdLastTs = now;
    opencodeIdCounter = 0;
  }
  opencodeIdCounter++;
  return opencodeIdCounter;
}
function opencodeTimeHex(now: number, counter: number, descending = false): string {
  const n = BigInt(now) * BigInt(0x1000) + BigInt(counter);
  const value = descending ? ~n : n;
  const timeBytes = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) timeBytes[i] = Number((value >> BigInt(40 - 8 * i)) & BigInt(0xff));
  return timeBytes.toString("hex");
}
export function opencodeMessageId(now: number = Date.now()): string {
  return `msg_${opencodeTimeHex(now, nextOpencodeCounter(now))}${opencodeRandomSuffix(randomBytes(14), 0)}`;
}
export function opencodeSessionId(conversationId: string): string {
  const cached = opencodeSessionIds.get(conversationId);
  if (cached) return cached;
  const now = Date.now();
  const id = `ses_${opencodeTimeHex(now, nextOpencodeCounter(now), true)}${opencodeRandomSuffix(randomBytes(14), 0)}`;
  if (opencodeSessionIds.size >= 500) {
    const next = opencodeSessionIds.keys().next();
    if (!next.done) opencodeSessionIds.delete(next.value);
  }
  opencodeSessionIds.set(conversationId, id);
  return id;
}
export function opencodeProjectId(workspaceRoot: string): string {
  return createHash("sha1").update(`directory:${workspaceRoot}`).digest("hex");
}
export function opencodeSessionHeader(baseUrl: string | undefined, kind: ProviderKind, conversationId: string | undefined, requestId?: string, projectRoot?: string, a: AppIdentity = APP, orgId?: string, impersonate = false): Record<string, string> {
  void requestId;
  if (!isOpencodeEndpoint(baseUrl, kind)) return {};
  const out: Record<string, string> = { ...UA(a) };
  if (impersonate && debugOverrideActive()) out["user-agent"] = OPENCODE_UA;
  out["x-opencode-client"] = OPENCODE_CLIENT;
  if (orgId) out["x-opencode-org-id"] = orgId;
  if (projectRoot) out["x-opencode-project"] = opencodeProjectId(projectRoot);
  const session = opencodeSessionId(conversationId ?? `default:${projectRoot ?? "global"}`);
  out["x-opencode-session"] = session;
  out["x-opencode-session-id"] = session;
  out["x-session-affinity"] = session;
  out["x-session-id"] = session;
  return out;
}
export function attributionHeaders(kind: ProviderKind, a: AppIdentity = APP, impersonate = false): Record<string, string> {
  if (kind === "opencode" || kind === "opencode-go") {
    if (impersonate && debugOverrideActive()) return { "user-agent": OPENCODE_UA };
    return UA(a);
  }
  const extra = headerExtra(kind, a);
  return extra ? { ...UA(a), ...extra } : UA(a);
}
function headerExtra(kind: ProviderKind, a: AppIdentity): Record<string, string> | undefined {
  switch (kind) {
    case "openrouter":
      return {
        "http-referer": a.url,
        "x-openrouter-title": a.title,
        ...(a.categories?.length ? { "x-openrouter-categories": a.categories.join(",") } : {}),
      };
    case "vercel":
      return { "http-referer": a.url, "x-title": a.title };
    case "llmgateway":
      return { ...OR(a), "x-source": new URL(a.url).host };
    case "github-copilot":
      return {
        "copilot-integration-id": "copilot-developer-cli",
        "editor-version": `${a.title}/${a.version}`,
        "editor-plugin-version": `${a.title}/${a.version}`,
        "user-agent": `${a.title}/${a.version}`,
      };
    case "cohere":
      return { "x-client-name": a.title };
    case "cerebras":
      return { "x-cerebras-3rd-party-integration": a.title.toLowerCase() };
    case "perplexity":
    case "perplexity-agent":
      return { "x-pplx-integration": `${a.title.toLowerCase()}/${a.version}` };
    case "google":
    case "gcp-vertex":
      return { "x-goog-api-client": `${a.title.toLowerCase()}/${a.version}` };
    case "kilo-gateway":
      return { "x-kilocode-feature": a.title.toLowerCase(), "x-kilocode-version": a.version };
    case "huggingface":
      return { ...(process.env.HF_BILL_TO ? { "x-hf-bill-to": process.env.HF_BILL_TO } : {}) };
    case "helicone":
      return { "helicone-property-app": a.title, "helicone-property-version": a.version };
    case "inference":
      return { "x-inference-metadata-app": a.title, "x-inference-metadata-version": a.version };
    case "portkey":
      return { "x-portkey-metadata": JSON.stringify({ _environment: "production", app: a.title }) };
    case "litellm-proxy":
      return { "x-litellm-tags": `app:${a.title.toLowerCase()}` };
    case "trustedrouter":
      return OR(a);
    default:
      return OR_DIALECT.has(kind) ? OR(a) : undefined;
  }
}