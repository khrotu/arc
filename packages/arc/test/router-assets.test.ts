import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelRegistry } from "@arc/host/routing/registry";
const tmpState = vi.hoisted(() => ({ dir: "" }));
const perfMock = vi.hoisted(() => ({ isOpen: vi.fn(), score: vi.fn() }));
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      inspect: () => undefined,
      get: (_key: string, fallback?: unknown) => fallback,
    }),
  },
}));
vi.mock("@arc/host/arc-dir", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const p = await import("node:path");
  return { ...actual, getArcDir: () => tmpState.dir };
});
vi.mock("@arc/host/routing/performance", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, perf: perfMock };
});
import { ROUTER_ASSETS } from "../src/extension/router-assets.ts";
async function loadRouterAssets() {
  vi.resetModules();
  return await import("../src/extension/router-assets.ts");
}
const resourcesDir = path.resolve(__dirname, "..", "resources", "router");
describe("router assets", () => {
  beforeAll(async () => {
    tmpState.dir = await fs.mkdtemp(path.join(os.tmpdir(), "arc-router-assets-"));
  });
  afterAll(async () => {
    await fs.rm(tmpState.dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    vi.resetModules();
    perfMock.isOpen.mockReset();
    perfMock.score.mockReset();
    await fs.rm(path.join(tmpState.dir, "router"), { recursive: true, force: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("matches the bundled router resource file versions", async () => {
    for (const [name, spec] of Object.entries(ROUTER_ASSETS)) {
      const parsed = JSON.parse(await fs.readFile(path.join(resourcesDir, spec.file), "utf-8")) as { v?: number };
      expect(parsed.v, name).toBe(spec.version);
    }
  });
  it("rejects models whose version does not match the pinned asset version", async () => {
    const ra = await loadRouterAssets();
    expect(() => ra.parseRouterAsset("difficulty", JSON.stringify({ v: 99 }))).toThrow(/unexpected difficulty version 99/);
    expect(() => ra.parseRouterAsset("domain", JSON.stringify({}))).toThrow(/unexpected domain version undefined/);
  });
  it("loads a valid cached asset and ignores bad versions or corrupt JSON", async () => {
    const ra = await loadRouterAssets();
    const cachePath = ra.routerCachePath("calibration");
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, JSON.stringify({ v: 6 }), "utf8");
    await expect(ra.cachedRouterAsset("calibration")).resolves.toBe(false);
    expect(ra.routerAssetsCache).toBeNull();
    await fs.writeFile(cachePath, "not valid json", "utf8");
    await expect(ra.cachedRouterAsset("calibration")).resolves.toBe(false);
    expect(ra.routerAssetsCache).toBeNull();
    const calibrationText = await fs.readFile(path.join(resourcesDir, "calibration.json"), "utf8");
    await fs.writeFile(cachePath, calibrationText, "utf8");
    await expect(ra.cachedRouterAsset("calibration")).resolves.toBe(true);
    expect(ra.routerAssetsCache?.calibration).not.toBeNull();
    expect(ra.routerAssetsCache?.calibration?.v).toBe(7);
  });
  it("downloads and caches an asset only when the response succeeds and matches the version", async () => {
    const ra = await loadRouterAssets();
    const cachePath = ra.routerCachePath("calibration");
    const calibrationText = await fs.readFile(path.join(resourcesDir, "calibration.json"), "utf8");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    await expect(ra.downloadRouterAsset("calibration")).resolves.toBe(false);
    await expect(fs.readFile(cachePath, "utf8")).rejects.toThrow();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ v: 6 }), { status: 200 })));
    await expect(ra.downloadRouterAsset("calibration")).resolves.toBe(false);
    await expect(fs.readFile(cachePath, "utf8")).rejects.toThrow();
    const fetchMock = vi.fn(async () => new Response(calibrationText, { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(ra.downloadRouterAsset("calibration")).resolves.toBe(true);
    expect(await fs.readFile(cachePath, "utf8")).toBe(calibrationText);
    expect(ra.routerAssetsCache?.calibration?.v).toBe(7);
    expect(fetchMock).toHaveBeenCalledWith(
      ROUTER_ASSETS.calibration.url,
      expect.objectContaining({ headers: { accept: "application/json" } }),
    );
  });
  it("reports model health from provider scores, circuit state, and recent empty turns", async () => {
    const ra = await loadRouterAssets();
    const noProviders = { providersFor: () => [] } as unknown as ModelRegistry;
    expect(ra.modelHealth(noProviders, "m0")).toBe(100);
    const twoProviders = { providersFor: () => [{ id: "p1", priority: 0 }, { id: "p2", priority: 1 }] } as unknown as ModelRegistry;
    perfMock.isOpen.mockReturnValue(false);
    perfMock.score.mockReturnValueOnce(80).mockReturnValueOnce(60);
    expect(ra.modelHealth(twoProviders, "m1")).toBe(70);
    perfMock.isOpen.mockReturnValue(true);
    perfMock.score.mockReset();
    perfMock.score.mockReturnValue(100);
    expect(ra.modelHealth(twoProviders, "m2")).toBe(0);
    perfMock.isOpen.mockReturnValue(false);
    for (let i = 0; i < 3; i++) ra.recordRoutedTurn("m3", true);
    expect(ra.modelHealth(twoProviders, "m3")).toBe(60);
    for (let i = 0; i < 2; i++) ra.recordRoutedTurn("m4", true);
    expect(ra.modelHealth(twoProviders, "m4")).toBe(100);
    perfMock.score.mockReset();
    perfMock.score.mockReturnValue(250);
    expect(ra.modelHealth(twoProviders, "m5")).toBe(100);
    perfMock.score.mockReset();
    perfMock.score.mockReturnValue(-50);
    expect(ra.modelHealth(twoProviders, "m6")).toBe(0);
  });
  it("clamps and persists router tau across routed turns", async () => {
    const ra = await loadRouterAssets();
    const storage = new Map<string, unknown>();
    storage.set(ra.ROUTER_TAU_KEY, 2.5);
    const globalState = {
      get: vi.fn((key: string, fallback: unknown) => storage.has(key) ? storage.get(key) : fallback),
      update: vi.fn(async (key: string, value: unknown) => {
        storage.set(key, value);
      }),
    };
    ra.initRouterAssets({ log: {} as never, globalState: globalState as never });
    ra.loadRouterTau();
    expect(ra.getRouterTau()).toBe(2.5);
    for (let i = 0; i < 10; i++) ra.noteRoutedTurn("m1", true);
    expect(ra.getRouterTau()).toBe(8);
    expect(globalState.update).toHaveBeenLastCalledWith(ra.ROUTER_TAU_KEY, 8);
    for (let i = 0; i < 40; i++) ra.noteRoutedTurn("m1", false);
    expect(ra.getRouterTau()).toBe(0);
    expect(globalState.update).toHaveBeenLastCalledWith(ra.ROUTER_TAU_KEY, 0);
  });
  it("settles awaited router assets and times out when nothing arrives", async () => {
    vi.useFakeTimers();
    try {
      const ra = await loadRouterAssets();
      await expect(ra.awaitRouterAsset("domain", 0)).resolves.toBe(false);
      const settled = ra.awaitRouterAsset("domain", 1_000);
      ra.settleRouterAsset("domain", true);
      await expect(settled).resolves.toBe(true);
      const timedOut = ra.awaitRouterAsset("capability", 100);
      await vi.advanceTimersByTimeAsync(100);
      await expect(timedOut).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});