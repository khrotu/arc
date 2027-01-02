import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { findArcRepoRoot } from "./extension-host.mjs";

export const PROFILE_ENV = "ARC_HARNESS_PROFILE";

export function resolveProfileDir(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env[PROFILE_ENV]) return path.resolve(process.env[PROFILE_ENV]);
  return path.join(os.homedir(), ".arc", "harness");
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.rmSync(tmp, { force: true });
  }
}

export function profilePaths(profileDir) {
  const dir = path.resolve(profileDir);
  const globalStorage = path.join(dir, "globalStorage");
  return {
    dir,
    globalStorage,
    registry: path.join(globalStorage, "arc.registry.json"),
    secrets: path.join(globalStorage, "secrets.json"),
    settings: path.join(dir, "settings.json"),
    globalState: path.join(globalStorage, "globalState.json"),
    storageDir: path.join(dir, "workspaceStorage"),
    logs: path.join(dir, "logs"),
  };
}

export function readRegistry(profileDir) {
  const p = profilePaths(profileDir);
  const snap = readJson(p.registry, { models: [], providers: [], currentModelId: undefined, prefs: {} });
  if (!Array.isArray(snap.models)) snap.models = [];
  if (!Array.isArray(snap.providers)) snap.providers = [];
  if (!snap.prefs || typeof snap.prefs !== "object") snap.prefs = {};
  return snap;
}

export function writeRegistry(profileDir, snapshot) {
  const p = profilePaths(profileDir);
  writeJson(p.registry, snapshot);
}

export function readSecrets(profileDir) {
  const p = profilePaths(profileDir);
  const secrets = readJson(p.secrets, {});
  return secrets && typeof secrets === "object" && !Array.isArray(secrets) ? secrets : {};
}

export function writeSecrets(profileDir, secrets) {
  const p = profilePaths(profileDir);
  writeJson(p.secrets, secrets);
}

export function readSettingsFile(profileDir) {
  const p = profilePaths(profileDir);
  const settings = readJson(p.settings, {});
  return settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
}

export function writeSettingsFile(profileDir, settings) {
  const p = profilePaths(profileDir);
  writeJson(p.settings, settings);
}

export function providerCatalog(repoRoot) {
  const roots = [repoRoot, process.cwd()].filter(Boolean);
  for (const root of roots) {
    const file = path.join(root, "packages", "arc", "resources", "providers", "providers.json");
    if (!fs.existsSync(file)) continue;
    const raw = readJson(file, null);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.providers) ? raw.providers : [];
    const map = new Map();
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const kind = item.kind ?? item.k;
      if (typeof kind !== "string" || !kind) continue;
      map.set(kind, {
        kind,
        label: String(item.label ?? kind),
        defaultBaseUrl: typeof item.defaultBaseUrl === "string" ? item.defaultBaseUrl : undefined,
        tags: Array.isArray(item.tags) ? item.tags : [],
      });
    }
    if (map.size) return map;
  }
  const fallback = [
    ["opencode-go", "OpenCode Go", "https://opencode.ai/inference/go/openai/v1"],
    ["opencode", "OpenCode Zen", "https://opencode.ai/inference/openai/v1"],
  ];
  return new Map(fallback.map(([kind, label, defaultBaseUrl]) => [kind, { kind, label, defaultBaseUrl, tags: [] }]));
}

export function envNameForProvider(kind, suffix = "API_KEY") {
  return `${String(kind).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase()}_${suffix}`;
}

export function resolveProviderKind(catalog, arg, existingProviders = []) {
  if (!arg) return undefined;
  const existing = existingProviders.find((p) => p.id === arg);
  if (existing) return existing.kind;
  if (catalog.has(arg)) return arg;
  const byKind = existingProviders.find((p) => p.kind === arg);
  if (byKind) return byKind.kind;
  return arg;
}

export function resolveApiKeys(providerId, kind, explicitKeys, env = process.env, existingSecrets = {}) {
  const keys = [];
  for (const key of explicitKeys ?? []) {
    if (typeof key === "string" && key.length > 0) keys.push(key);
  }
  if (!keys.length) {
    const candidates = [
      env.ARC_API_KEY,
      env[envNameForProvider(kind, "API_KEY")],
      env[envNameForProvider(providerId, "API_KEY")],
      env[`ARC_PROVIDER_${envNameForProvider(kind, "API_KEY")}`],
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.length > 0) {
        keys.push(candidate);
        break;
      }
    }
  }
  if (!keys.length) {
    const stored = [];
    for (let i = 0; i < 64; i++) {
      const value = existingSecrets[`arc.apiKey.${providerId}.${i}`];
      if (!value) break;
      stored.push(value);
    }
    if (!stored.length && existingSecrets[`arc.apiKey.${providerId}`]) {
      stored.push(existingSecrets[`arc.apiKey.${providerId}`]);
    }
    if (stored.length) keys.push(...stored);
  }
  return keys;
}

export function bootstrapProviderModel(profileDir, repoRoot, options = {}) {
  const catalog = providerCatalog(repoRoot);
  const snapshot = readRegistry(profileDir);
  const secrets = readSecrets(profileDir);
  let providerId = options.provider;
  if (!providerId && options.model) {
    const existingModel = snapshot.models.find((m) => m.id === options.model);
    if (existingModel?.providers?.length) providerId = existingModel.providers[0].id;
    else providerId = snapshot.currentModelId
      ? snapshot.models.find((m) => m.id === snapshot.currentModelId)?.providers?.[0]?.id
      : snapshot.providers[0]?.id;
  }
  if (!providerId) return { snapshot, provider: undefined, model: undefined };

  const existingProvider = snapshot.providers.find((p) => p.id === providerId)
    ?? snapshot.providers.find((p) => p.kind === providerId);
  const kind = resolveProviderKind(catalog, options.providerKind ?? options.provider ?? existingProvider?.kind, snapshot.providers);
  const spec = kind ? catalog.get(kind) : undefined;
  const resolvedProviderId = existingProvider?.id ?? providerId;
  const baseUrl = options.baseUrl
    ?? (existingProvider?.id === resolvedProviderId ? existingProvider.baseUrl : undefined)
    ?? spec?.defaultBaseUrl
    ?? "";
  if (!spec && !options.providerKind && !options.baseUrl && !existingProvider) {
    throw new Error(`Unknown provider kind "${kind}". Pass --base-url or use a provider listed by Arc.`);
  }
  const providerSecrets = resolveApiKeys(resolvedProviderId, kind, options.apiKeys, options.env ?? process.env, secrets);
  if (options.apiKeys?.length || providerSecrets.length) {
    for (let i = 0; i < providerSecrets.length; i++) secrets[`arc.apiKey.${resolvedProviderId}.${i}`] = providerSecrets[i];
    secrets[`arc.apiKey.${resolvedProviderId}`] = providerSecrets[0];
    writeSecrets(profileDir, secrets);
  }
  const provider = {
    id: resolvedProviderId,
    kind,
    label: options.providerLabel ?? existingProvider?.label ?? spec?.label ?? kind,
    ...(baseUrl ? { baseUrl } : {}),
    enabled: true,
  };
  const providerIndex = snapshot.providers.findIndex((p) => p.id === resolvedProviderId);
  if (providerIndex >= 0) snapshot.providers[providerIndex] = { ...snapshot.providers[providerIndex], ...provider };
  else snapshot.providers.push(provider);

  const modelId = options.model ?? snapshot.currentModelId;
  let model;
  if (modelId) {
    const existingModel = snapshot.models.find((m) => m.id === modelId);
    const explicitPrice = options.inputPrice !== undefined || options.outputPrice !== undefined || options.cacheReadPrice !== undefined || options.cacheWritePrice !== undefined;
    const inputPrice = options.inputPrice ?? (existingModel && !explicitPrice ? existingModel.costPer1mIn : 0);
    const outputPrice = options.outputPrice ?? (existingModel && !explicitPrice ? existingModel.costPer1mOut : 0);
    const cacheReadPrice = options.cacheReadPrice ?? (existingModel && !explicitPrice ? existingModel.costPer1mCacheRead : inputPrice);
    const cacheWritePrice = options.cacheWritePrice ?? (existingModel && !explicitPrice ? existingModel.costPer1mCacheWrite : inputPrice);
    const remoteModel = options.remoteModel ?? existingModel?.providers?.find((r) => r.id === resolvedProviderId)?.remoteModel ?? modelId;
    const ref = {
      id: resolvedProviderId,
      kind,
      remoteModel,
      priority: 1,
      ...(options.imageInput !== undefined ? { imageInput: !!options.imageInput } : {}),
    };
    if (existingModel) {
      const refs = existingModel.providers.filter((r) => r.id !== resolvedProviderId);
      refs.push(ref);
      model = {
        ...existingModel,
        ...(options.modelLabel ? { label: options.modelLabel } : {}),
        ...(options.tier ? { tier: options.tier } : {}),
        ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
        ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
        ...(explicitPrice ? { costPer1mIn: inputPrice, costPer1mOut: outputPrice, costPer1mCacheRead: cacheReadPrice, costPer1mCacheWrite: cacheWritePrice } : {}),
        providers: refs,
      };
    } else {
      model = {
        id: modelId,
        label: options.modelLabel ?? modelId,
        tier: options.tier ?? "high",
        contextWindow: options.contextWindow ?? 128000,
        maxOutputTokens: options.maxOutputTokens ?? 8192,
        costPer1mIn: inputPrice,
        costPer1mOut: outputPrice,
        costPer1mCacheRead: cacheReadPrice,
        costPer1mCacheWrite: cacheWritePrice,
        providers: [ref],
      };
    }
    const mi = snapshot.models.findIndex((m) => m.id === modelId);
    if (mi >= 0) snapshot.models[mi] = model;
    else snapshot.models.push(model);
    snapshot.currentModelId = modelId;
  }
  const persistProvider = (p) => {
    const { apiKey, apiKeys, ...rest } = p;
    return { ...rest, apiKeyCount: apiKeys?.length ?? (apiKey ? 1 : 0) };
  };
  snapshot.providers = snapshot.providers.map(persistProvider);
  writeRegistry(profileDir, snapshot);
  return { snapshot, provider, model: model ?? snapshot.models.find((m) => m.id === snapshot.currentModelId) };
}

export function extensionRootFor(repoRoot) {
  return path.join(repoRoot, "packages", "arc");
}

export function defaultDisabledTools(repoRoot) {
  const pkg = readJson(path.join(extensionRootFor(repoRoot), "package.json"), null);
  const value = pkg?.contributes?.configuration?.properties?.["arc.tools.disabled"]?.default;
  return Array.isArray(value) ? [...value] : [];
}

export function loadProfileInfo(profileDir) {
  const snapshot = readRegistry(profileDir);
  return {
    profileDir,
    models: snapshot.models ?? [],
    providers: snapshot.providers ?? [],
    currentModelId: snapshot.currentModelId ?? null,
  };
}

export { findArcRepoRoot };
