import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getArcDir } from "@arc/host/arc-dir";
import { makeProxyDispatcher } from "@arc/host/util/proxy";
import { readBodyLimited } from "@arc/host/security/network";
import { loadDifficultyModel, type DifficultyModel } from "@arc/host/model-router/tfidf";
import { loadCalibrationModel, loadCapabilityModel, type CalibrationModel, type CapabilityModel } from "@arc/host/model-router/calibration";
import { loadDomainModel, type DomainModel, type DomainModelJson } from "@arc/host/model-router/domain";
import { getOrBackDecisions, lastOrBackFetchError } from "@arc/host/providers/or-back";
import { secureSetting, resolveProxy } from "./ext-utils.js";
import { filterDecisionsModels, type DecisionsModelEntry } from "@arc/host/model-router/decisions";
import type { ModelRegistry } from "@arc/host/routing/registry";
import { perf } from "@arc/host/routing/performance";
import { getLogger, errText } from "@arc/host/log/logger";
const LOG = getLogger("arc.extension.router-assets");
let routerState: vscode.Memento;
export function initRouterAssets(deps: { log: vscode.OutputChannel; globalState: vscode.Memento }): void {
  void deps.log;
  routerState = deps.globalState;
}
export const ROUTER_ASSET_VERSION = 7;
export const ROUTER_ASSETS: Record<string, { file: string; url: string; version: number }> = {
  difficulty: {
    file: "difficulty.json",
    url: "https://raw.githubusercontent.com/khrotu/arc/main/packages/arc/resources/router/difficulty.json",
    version: 6,
  },
  calibration: {
    file: "calibration.json",
    url: "https://raw.githubusercontent.com/khrotu/arc/main/packages/arc/resources/router/calibration.json",
    version: ROUTER_ASSET_VERSION,
  },
  capability: {
    file: "capability.json",
    url: "https://raw.githubusercontent.com/khrotu/arc/main/packages/arc/resources/router/capability.json",
    version: ROUTER_ASSET_VERSION,
  },
  domain: {
    file: "domain.json",
    url: "https://raw.githubusercontent.com/khrotu/arc/main/packages/arc/resources/router/domain.json",
    version: 5,
  },
};
export interface RouterAssets {
  difficulty: DifficultyModel | null;
  calibration: CalibrationModel | null;
  capability: CapabilityModel | null;
  domain: DomainModel | null;
}
export const ROUTER_ASSET_NAMES = ["difficulty", "calibration", "capability", "domain"] as const;
export type RouterAssetName = (typeof ROUTER_ASSET_NAMES)[number];
export const ROUTER_SMALL_MAX_BYTES = 4 * 1024 * 1024;
export const ROUTER_DIFFICULTY_MAX_BYTES = 16 * 1024 * 1024;
export const ROUTER_SMALL_TIMEOUT_MS = 60_000;
export const ROUTER_DIFFICULTY_TIMEOUT_MS = 300_000;
export const ROUTER_ASSET_WAIT_MS = 2_000;
export let routerAssetsCache: RouterAssets | null = null;
export let routerWarm: Promise<void> | undefined;
export let routerCacheDir: string | undefined;
export const routerAssetResolvers = new Map<RouterAssetName, (ok: boolean) => void>();
export function routerCachePath(name: RouterAssetName): string {
  if (!routerCacheDir) routerCacheDir = path.join(getArcDir(), "router");
  return path.join(routerCacheDir, ROUTER_ASSETS[name].file);
}
export function settleRouterAsset(name: RouterAssetName, ok: boolean): void {
  const r = routerAssetResolvers.get(name);
  if (!r) return;
  routerAssetResolvers.delete(name);
  r(ok);
}
export function parseRouterAsset(name: RouterAssetName, raw: string): void {
  const parsed = JSON.parse(raw) as { v?: number };
  if (parsed.v !== ROUTER_ASSETS[name].version) throw new Error(`unexpected ${name} version ${String(parsed.v)}`);
  if (name === "difficulty") routerAssetsCache!.difficulty = loadDifficultyModel(parsed as unknown as DifficultyModel);
  else if (name === "calibration") routerAssetsCache!.calibration = loadCalibrationModel(parsed as unknown as CalibrationModel);
  else if (name === "capability") routerAssetsCache!.capability = loadCapabilityModel(parsed as unknown as CapabilityModel);
  else routerAssetsCache!.domain = loadDomainModel(parsed as unknown as DomainModelJson);
}
export function routerAssetInit(name: RouterAssetName): RequestInit {
  const init: RequestInit = {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(name === "difficulty" ? ROUTER_DIFFICULTY_TIMEOUT_MS : ROUTER_SMALL_TIMEOUT_MS),
  };
  const proxyUrl = resolveProxy("webUrl") ?? resolveProxy("url");
  if (proxyUrl) (init as Record<string, unknown>).dispatcher = makeProxyDispatcher(proxyUrl);
  return init;
}
export async function cachedRouterAsset(name: RouterAssetName): Promise<boolean> {
  let raw: string;
  try {
    raw = await fs.readFile(routerCachePath(name), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") LOG.debug("Router cache read failed for %s: %s", name, errText(e));
    return false;
  }
  try {
    if ((JSON.parse(raw) as { v?: number }).v !== ROUTER_ASSETS[name].version) return false;
    if (!routerAssetsCache) routerAssetsCache = { difficulty: null, calibration: null, capability: null, domain: null };
    parseRouterAsset(name, raw);
    return true;
  } catch (e) {
    LOG.warning("Router cache parse failed for %s: %s", name, errText(e));
    return false;
  }
}
export async function downloadRouterAsset(name: RouterAssetName): Promise<boolean> {
  const spec = ROUTER_ASSETS[name];
  const cachePath = routerCachePath(name);
  const url = name === "difficulty" ? secureSetting<string>("arc.router.modelUrl", spec.url) : spec.url;
  try {
    const res = await fetch(url, routerAssetInit(name));
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    const text = await readBodyLimited(res, name === "difficulty" ? ROUTER_DIFFICULTY_MAX_BYTES : ROUTER_SMALL_MAX_BYTES);
    const parsed = JSON.parse(text) as { v?: number };
    if (parsed.v !== spec.version) throw new Error(`unexpected ${name} version ${String(parsed.v)}`);
    await fs.mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    await fs.writeFile(cachePath, text, { mode: 0o600 });
    if (!routerAssetsCache) routerAssetsCache = { difficulty: null, calibration: null, capability: null, domain: null };
    parseRouterAsset(name, text);
    LOG.info("Router asset cached: %s", name);
    return true;
  } catch (e) {
    LOG.warning("Router download failed for %s: %s", name, errText(e));
    return false;
  }
}
export async function fetchRouterAsset(name: RouterAssetName): Promise<boolean> {
  if (await cachedRouterAsset(name)) return true;
  return downloadRouterAsset(name);
}
export function warmRouterAssets(): void {
  if (routerWarm) return;
  routerWarm = (async () => {
    await Promise.all(ROUTER_ASSET_NAMES.map(async (name) => {
      const ok = await fetchRouterAsset(name);
      settleRouterAsset(name, ok);
    }));
  })().catch((e) => {
    LOG.warning("Router warm failed: %s", errText(e));
  });
}
export function awaitRouterAsset(name: RouterAssetName, ms: number): Promise<boolean> {
  if (routerAssetsCache?.[name]) return Promise.resolve(true);
  if (ms <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      if (routerAssetResolvers.get(name) === done) routerAssetResolvers.delete(name);
      resolve(ok);
    };
    const timer = setTimeout(() => done(routerAssetsCache?.[name] != null), ms);
    routerAssetResolvers.set(name, done);
  });
}
export async function loadRouterAssets(): Promise<RouterAssets> {
  if (!routerAssetsCache) routerAssetsCache = { difficulty: null, calibration: null, capability: null, domain: null };
  await Promise.all(ROUTER_ASSET_NAMES.map(async (name) => {
    if (routerAssetsCache![name] || (await cachedRouterAsset(name))) return;
    if (routerWarm && name === "difficulty" && (await awaitRouterAsset(name, ROUTER_ASSET_WAIT_MS))) return;
  }));
  return routerAssetsCache;
}
export const ROUTER_TAU_KEY = "arc.router.tau";
export let routerTau = 0;
export const routerEmptyCount = new Map<string, number>();
export const routerTurnCount = new Map<string, number>();
export function persistRouterTau(): void {
  void routerState.update(ROUTER_TAU_KEY, routerTau);
}
export function loadRouterTau(): void {
  routerTau = routerState.get<number>(ROUTER_TAU_KEY, 0) ?? 0;
}
export function modelHealth(registry: ModelRegistry, modelId: string): number {
  const refs = registry.providersFor(modelId);
  if (!refs.length) return 100;
  let total = 0;
  let n = 0;
  let cbOpen = false;
  for (const r of refs) {
    if (perf.isOpen(r.id, modelId)) cbOpen = true;
    total += perf.score(r.id, modelId);
    n++;
  }
  let health = cbOpen ? 0 : (n ? total / n : 100);
  const turns = routerTurnCount.get(modelId) ?? 0;
  if (turns >= 3) {
    const emptyRate = (routerEmptyCount.get(modelId) ?? 0) / turns;
    health -= emptyRate * 40;
  }
  return Math.max(0, Math.min(100, Math.round(health)));
}
export function recordRoutedTurn(modelId: string, empty: boolean): void {
  routerTurnCount.set(modelId, (routerTurnCount.get(modelId) ?? 0) + 1);
  if (empty) routerEmptyCount.set(modelId, (routerEmptyCount.get(modelId) ?? 0) + 1);
}
export let decisionsModelsCache: DecisionsModelEntry[] | undefined;
export async function fetchDecisionsModels(): Promise<{ models: DecisionsModelEntry[]; error?: string }> {
  const entries = await getOrBackDecisions({ proxyUrl: resolveProxy("providerUrl") ?? resolveProxy("url") });
  if (!entries) {
    const err = lastOrBackFetchError() ?? "fetch failed";
    LOG.warning("Decisions models fetch failed: %s", err);
    return { models: decisionsModelsCache ?? [], error: err };
  }
  const models = filterDecisionsModels(entries);
  decisionsModelsCache = models;
  return { models };
}
export function getRouterTau(): number {
  return routerTau;
}
export function noteRoutedTurn(modelId: string, empty: boolean): void {
  recordRoutedTurn(modelId, empty);
  routerTau = empty ? Math.min(8, routerTau + 1.5) : Math.max(0, routerTau - 0.3);
  persistRouterTau();
}