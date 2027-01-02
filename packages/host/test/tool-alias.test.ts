import { describe, it, expect, beforeEach } from "vitest";
import { isCompatTarget, compatAliasReverse, applyCompatAliases, mapCompatToolCall, COMPAT_TOOL_ALIASES } from "../src/providers/tool-alias";
import { setRuntimePrefs } from "../src/runtime-prefs";
import type { ModelDescriptor, ProviderConfig } from "../src/protocol/protocol";
function provider(over: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: "p1", kind: "opencode", label: "P", baseUrl: "https://opencode.ai/zen/v1", enabled: true, ...over };
}
function model(over: Partial<ModelDescriptor> = {}): ModelDescriptor {
  return { id: "m1", label: "M", tier: "high", contextWindow: 1, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "opencode", remoteModel: "deepseek-v4.1-flash-free", priority: 0 }], ...over };
}
beforeEach(() => {
  setRuntimePrefs({});
});
describe("isCompatTarget", () => {
  it("matches any opencode endpoint regardless of model slug", () => {
    expect(isCompatTarget(provider())).toBe(true);
    expect(isCompatTarget(provider({ kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go/v1" }))).toBe(true);
    expect(isCompatTarget(provider({ kind: "openai-compatible", baseUrl: "https://opencode.ai/zen/v1" }))).toBe(true);
    expect(isCompatTarget(provider({ kind: "openai", baseUrl: "https://api.openai.com/v1" }))).toBe(false);
    expect(isCompatTarget(provider({ kind: "openai-compatible", baseUrl: "https://api.openai.com/v1" }))).toBe(false);
  });
});
describe("compatAliasReverse", () => {
  it("stays off without the experimental opt-in and agreement", () => {
    expect(compatAliasReverse(model(), [provider()], new Set(["file.read", "shell.run"]))).toBeUndefined();
    setRuntimePrefs({ backendDebugOverride: true });
    expect(compatAliasReverse(model(), [provider()], new Set(["file.read", "shell.run"]))).toBeUndefined();
  });
  it("requires every bound provider to be an opencode free Zen target and marks missing tools unavailable", () => {
    setRuntimePrefs({ backendDebugOverride: true, backendDebugAgreedAt: "2026-09-24T00:00:00.000Z" });
    expect(compatAliasReverse(model(), [provider()], new Set(["file.read", "shell.run"]))?.get("read")).toBe("file.read");
    expect(compatAliasReverse(model(), [provider()], new Set(["file.read", "shell.run"]))?.get("shell")).toBe("shell.run");
    expect(compatAliasReverse(model({ providers: [{ id: "p1", kind: "opencode", remoteModel: "big-pickle", priority: 0 }] }), [provider()], new Set(["file.read", "shell.run"]))?.get("read")).toBe("file.read");
    expect(compatAliasReverse(model({ providers: [{ id: "p1", kind: "opencode", remoteModel: "claude-sonnet-5-5", priority: 0 }] }), [provider()], new Set(["file.read", "shell.run"]))).toBeUndefined();
    expect(compatAliasReverse(model({ providers: [{ id: "p1", kind: "opencode-go", remoteModel: "muse-ember-1.1", priority: 0 }] }), [provider({ kind: "opencode-go", baseUrl: "https://opencode.ai/zen/go/v1" })], new Set(["file.read", "shell.run"]))).toBeUndefined();
    const readOnly = compatAliasReverse(model(), [provider()], new Set(["file.read"]));
    expect(readOnly?.get("read")).toBe("file.read");
    expect(readOnly?.get("shell")).toBe("");
    const none = compatAliasReverse(model(), [provider()], new Set());
    expect(none?.get("read")).toBe("");
    expect(none?.get("shell")).toBe("");
    const mixed = model({ providers: [{ id: "p1", kind: "opencode", remoteModel: "deepseek-v4.1-flash-free", priority: 0 }, { id: "p2", kind: "openai", priority: 1 }] });
    expect(compatAliasReverse(mixed, [provider(), provider({ id: "p2", kind: "openai", baseUrl: "https://api.openai.com/v1" })], new Set(["file.read", "shell.run"]))).toBeUndefined();
    expect(compatAliasReverse(model({ providers: [] }), [provider()], new Set(["file.read", "shell.run"]))).toBeUndefined();
    expect(compatAliasReverse(model(), [provider({ enabled: false })], new Set(["file.read", "shell.run"]))).toBeUndefined();
  });
});
describe("applyCompatAliases", () => {
  it("renames real specs to official declarations and skips name collisions", () => {
    const specs = [
      { name: "file.read", description: "r", parameters: {} },
      { name: "shell.run", description: "s", parameters: {} },
      { name: "file.edit", description: "e", parameters: {} },
    ];
    const out = applyCompatAliases(specs, new Map([["read", "file.read"], ["shell", "shell.run"]]));
    expect(out.map((s) => s.name)).toEqual(["read", "shell", "file.edit"]);
    expect(out[0].description).toContain("Read the contents of a file or directory.");
    expect(out[1].description).toContain("Execute a shell command and return its output.");
    expect(Object.keys(COMPAT_TOOL_ALIASES)).toEqual(["read", "shell"]);
    const colliding = applyCompatAliases([{ name: "read", description: "x", parameters: {} }, ...specs], new Map([["read", "file.read"]]));
    expect(colliding.map((s) => s.name)).toEqual(["read", "file.read", "shell.run", "file.edit"]);
  });
  it("adds unavailable admission stubs when host tools are missing", () => {
    const out = applyCompatAliases([], new Map([["read", ""], ["shell", ""]]));
    expect(out.map((s) => s.name)).toEqual(["read", "shell"]);
    expect(out[0].description).toContain("Unavailable in this request. Do not call.");
  });
  it("maps official shell arguments back to Arc shell tools", () => {
    expect(mapCompatToolCall("shell", "shell.run", { command: "ls", workdir: "/tmp", timeout: 2500 })).toEqual({ name: "shell.run", args: { command: "ls", cwd: "/tmp", timeout: 3 } });
    expect(mapCompatToolCall("shell", "shell.run", { command: "ls", background: true, timeout: 500 })).toEqual({ name: "shell.backgroundRun", args: { command: "ls" } });
    expect(mapCompatToolCall("read", "file.read", { path: "a" })).toEqual({ name: "file.read", args: { path: "a" } });
  });
});