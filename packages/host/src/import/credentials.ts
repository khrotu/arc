import * as path from "node:path";
import type { CredentialPlan, ImportAgentSummary, ImportCredential, ImportProviderRef } from "./types.js";
import { pickStr, rootIsObj, slug, tryParse } from "./common.js";
import { catalogKind, labelFor } from "./tool-map.js";
import { readJson } from "./paths.js";
export function pushCredential(out: ImportCredential[], agent: string, rec: { provider: string; id?: string; baseUrl?: string; apiKey: unknown }) {
  const key = typeof rec.apiKey === "string" ? rec.apiKey : "";
  if (!key) return;
  const provider = rec.provider.trim();
  if (!provider) return;
  const mapped = catalogKind(provider);
  out.push({
    key: `${agent}|${slug(provider)}|${key.slice(-8)}`,
    agent,
    provider,
    label: labelFor(provider, mapped.kind),
    kind: mapped.kind,
    baseUrl: rec.baseUrl ?? mapped.baseUrl,
    apiKey: key,
  });
}
export function dedupeCredentials(creds: ImportCredential[]): ImportCredential[] {
  const seen = new Set<string>();
  return creds.filter((c) => {
    const fingerprint = `${c.provider}|${c.apiKey}`;
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
}
function collectProviderMap(out: ImportCredential[], agent: string, providers: Record<string, unknown>) {
  for (const [pid, pv] of Object.entries(providers)) {
    if (!rootIsObj(pv)) continue;
    const access = rootIsObj(pv.access) ? pv.access : undefined;
    const api = rootIsObj(pv.api) ? pv.api : undefined;
    const options = rootIsObj(pv.options) ? pv.options : undefined;
    const apiKey = pickStr(access ?? {}, "apiKey") ?? pickStr(options ?? {}, "apiKey") ?? pickStr(pv, "apiKey", "key");
    if (!apiKey) continue;
    const provider = pid || pickStr(pv, "name") || "";
    const baseUrl = pickStr(api ?? {}, "baseUrl", "baseURL") ?? pickStr(options ?? {}, "baseURL", "baseUrl", "base_url") ?? pickStr(pv, "baseURL", "baseUrl", "base_url");
    pushCredential(out, agent, { provider, baseUrl, apiKey });
  }
}
function collectZcodeProviderConfig(out: ImportCredential[], agent: string, root: Record<string, unknown>) {
  const config = rootIsObj(root.config) ? root.config : root;
  const rules = rootIsObj(config.providerConfigRules) ? config.providerConfigRules : undefined;
  const list = Array.isArray(rules?.providerRules) ? rules!.providerRules as unknown[] : [];
  for (const item of list) {
    if (!rootIsObj(item)) continue;
    const cfg = rootIsObj(item.config) ? item.config : undefined;
    const access = cfg && rootIsObj(cfg.access) ? cfg.access : undefined;
    const api = cfg && rootIsObj(cfg.api) ? cfg.api : undefined;
    const access2 = rootIsObj(item.access) ? item.access : undefined;
    const apiKey = pickStr(access ?? {}, "apiKey") ?? pickStr(access2 ?? {}, "apiKey");
    if (!apiKey) continue;
    const provider = String(item.providerId ?? item.providerName ?? item.templateId ?? "");
    if (!provider) continue;
    const baseUrl = pickStr(api ?? {}, "baseUrl", "baseURL");
    pushCredential(out, agent, { provider, baseUrl, apiKey });
  }
  if (rootIsObj(root.providers)) collectProviderMap(out, agent, root.providers);
}
function collectClineProviders(out: ImportCredential[], agent: string, root: Record<string, unknown>) {
  if (!rootIsObj(root.providers)) return;
  for (const [pid, pv] of Object.entries(root.providers)) {
    if (!rootIsObj(pv)) continue;
    const settings = rootIsObj(pv.settings) ? pv.settings : pv;
    const key = pickStr(settings, "apiKey");
    if (!key) continue;
    pushCredential(out, agent, { provider: pid, baseUrl: pickStr(settings, "baseUrl", "baseURL"), apiKey: key });
  }
}
export function collectJsonCredentials(out: ImportCredential[], agent: string, filePath: string) {
  const base = path.basename(filePath);
  const root = readJson(filePath);
  if (!rootIsObj(root)) return;
  if (base === "provider_config.json") { collectZcodeProviderConfig(out, agent, root); return; }
  if (base === "providers.json") { collectClineProviders(out, agent, root); return; }
  if (base === "secrets.json" || base === "auth.json") {
    for (const [k, v] of Object.entries(root)) {
      if (/(oauth|nonce|secrets|credentials|accountid|sessiontoken|refreshtoken|accesstoken)$/i.test(k) || /^(cline|api)$/i.test(k.replace(/(ApiKey|Token)$/i, ""))) continue;
      if (typeof v === "string") pushCredential(out, agent, { provider: rooSecretProvider(k) ?? k.replace(/(ApiKey|Token)$/i, ""), apiKey: v });
      else if (rootIsObj(v)) {
        if (v.type === "oauth" || typeof v.refresh === "string") continue;
        pushCredential(out, agent, { provider: k, apiKey: pickStr(v, "key", "apiKey", "token"), baseUrl: pickStr(v, "baseUrl", "baseURL") });
      }
    }
    return;
  }
  if (rootIsObj(root.provider)) collectProviderMap(out, agent, root.provider);
  if (rootIsObj(root.providers)) collectProviderMap(out, agent, root.providers);
}
const ROO_KEY_PROVIDERS: Record<string, string> = {
  apiKey: "anthropic",
  openRouterApiKey: "openrouter",
  openRouterImageApiKey: "openrouter",
  openAiApiKey: "openai",
  openAiNativeApiKey: "openai-native",
  ollamaApiKey: "ollama",
  geminiApiKey: "gemini",
  deepSeekApiKey: "deepseek",
  moonshotApiKey: "moonshot",
  kimiCodeApiKey: "kimi",
  mistralApiKey: "mistral",
  minimaxApiKey: "minimax",
  requestyApiKey: "requesty",
  unboundApiKey: "unbound",
  xaiApiKey: "xai",
  litellmApiKey: "litellm",
  sambaNovaApiKey: "sambanova",
  zaiApiKey: "z-ai",
  fireworksApiKey: "fireworks",
  friendliApiKey: "friendli",
  vercelAiGatewayApiKey: "vercel-ai-gateway",
  opencodeGoApiKey: "opencode-go",
  kenariApiKey: "kenari",
  nanoGptApiKey: "nanogpt",
  basetenApiKey: "baseten",
  mimoApiKey: "mimo",
  zooGatewayApiKey: "zoo-gateway",
  zooPassApiKey: "zoo-pass",
  awsApiKey: "amazon-bedrock",
};
function rooSecretProvider(key: string): string | undefined {
  if (!/apikey$/i.test(key) && !/^token$/i.test(key)) return undefined;
  if (/(nonce|accountid|sessiontoken|refreshtoken|accesstoken|oauth|secrets|credentials|code.?index|codebaseindex)/i.test(key)) return undefined;
  if (ROO_KEY_PROVIDERS[key]) return ROO_KEY_PROVIDERS[key];
  const stripped = key.replace(/(ApiKey|Token)$/i, "");
  return stripped || undefined;
}
function collectRooProfileObject(out: ImportCredential[], agent: string, obj: Record<string, unknown>, fallbackProvider?: string, depth = 0): void {
  if (depth > 4) return;
  const configs = rootIsObj(obj.apiConfigs) ? obj.apiConfigs : rootIsObj(obj.providerProfiles) && rootIsObj((obj.providerProfiles as Record<string, unknown>).apiConfigs) ? (obj.providerProfiles as Record<string, unknown>).apiConfigs as Record<string, unknown> : undefined;
  if (configs) {
    for (const profile of Object.values(configs)) {
      if (!rootIsObj(profile)) continue;
      const provider = typeof profile.apiProvider === "string" && profile.apiProvider ? profile.apiProvider : fallbackProvider;
      const directKey = typeof profile.apiKey === "string" && profile.apiKey ? profile.apiKey : undefined;
      if (directKey) {
        const providerId = provider ?? "anthropic";
        pushCredential(out, agent, { provider: providerId, baseUrl: pickStr(profile, "openAiBaseUrl", "anthropicBaseUrl", "ollamaBaseUrl", "lmStudioBaseUrl"), apiKey: directKey });
      }
      for (const [k, v] of Object.entries(profile)) {
        if (k === "apiKey" || typeof v !== "string" || !v) continue;
        const pid = rooSecretProvider(k);
        if (pid) pushCredential(out, agent, { provider: pid, apiKey: v });
      }
    }
  }
  const localProvider = typeof obj.apiProvider === "string" && obj.apiProvider ? obj.apiProvider : typeof obj.provider === "string" && obj.provider ? obj.provider : fallbackProvider;
  for (const [k, v] of Object.entries(obj)) {
    if (k === "apiConfigs" || k === "providerProfiles") continue;
    if (rootIsObj(v)) { collectRooProfileObject(out, agent, v, fallbackProvider, depth + 1); continue; }
    if (typeof v !== "string" || !v) continue;
    if (/api.?config/i.test(k) || (v.trim().startsWith("{") && /(apiConfigs|apiProvider|roo_cline_config)/.test(v))) {
      const parsed = tryParse(v);
      if (parsed) collectRooProfileObject(out, agent, parsed, fallbackProvider, depth + 1);
      continue;
    }
    const pid = rooSecretProvider(k);
    if (pid) pushCredential(out, agent, { provider: k === "apiKey" && localProvider ? localProvider : pid, apiKey: v });
  }
}
export function collectRooCredentials(out: ImportCredential[], agent: string, files: string[]) {
  for (const f of files) {
    const root = readJson(f);
    if (!rootIsObj(root)) continue;
    collectRooProfileObject(out, agent, root);
  }
}
export async function importAgentCredentials(summaries: ImportAgentSummary[], agent: string, keys: string[]): Promise<ImportCredential[]> {
  const summary = summaries.find((s) => s.agent === agent);
  if (!summary) return [];
  const wanted = new Set(keys);
  return summary.credentials.filter((c) => wanted.has(c.key));
}
export function credentialTarget(providers: ImportProviderRef[], cred: ImportCredential): CredentialPlan {
  const existing = providers.find((p) => {
    if (p.kind !== cred.kind) return false;
    if (p.baseUrl && cred.baseUrl) return p.baseUrl === cred.baseUrl;
    return cred.kind !== "openai-compatible";
  });
  if (!existing) return { action: "create" };
  const cur = existing.apiKeys?.length ? existing.apiKeys : existing.apiKey ? [existing.apiKey] : [];
  if (cur.includes(cred.apiKey)) return { action: "skip", id: existing.id };
  return { action: "append", id: existing.id, index: cur.length };
}