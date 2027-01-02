import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("react", () => ({ useEffect: vi.fn(), useRef: vi.fn(), useState: vi.fn() }));
type Handler = (ev: { data: unknown }) => void;
let emitMessage: (data: unknown) => void = () => {};
function installWindow() {
  const handlers: Handler[] = [];
  const win: Record<string, unknown> = {
    addEventListener: vi.fn((type: string, handler: Handler) => {
      if (type === "message") handlers.push(handler);
    }),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("window", win);
  emitMessage = (data: unknown) => {
    for (const handler of handlers) handler({ data });
  };
  return { win };
}
function makeApi(initialState: unknown = { existing: 1 }) {
  const posted: unknown[] = [];
  const api = {
    postMessage: vi.fn((message: unknown) => {
      posted.push(message);
    }),
    getState: vi.fn(() => initialState),
    setState: vi.fn(),
  };
  return { api, posted };
}
async function loadRpc(api: unknown) {
  vi.resetModules();
  if (api === undefined) vi.stubGlobal("acquireVsCodeApi", undefined);
  else vi.stubGlobal("acquireVsCodeApi", () => api);
  return await import("../src/rpc.ts");
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("rpc client", () => {
  it("posts messages and binds all attach action globals", async () => {
    const { win } = installWindow();
    const { api, posted } = makeApi();
    const { createClient } = await loadRpc(api);
    const client = createClient();
    client.send({ type: "ready" });
    expect(posted).toEqual([{ type: "ready" }]);
    expect(win.addEventListener).toHaveBeenCalledWith("message", expect.any(Function));
    const actions: [string, string][] = [
      ["__ARC_ATTACH", "ui/attachSelection"],
      ["__ARC_ATTACH_FILE", "ui/attachFile"],
      ["__ARC_ATTACH_PROBLEMS", "ui/attachProblems"],
      ["__ARC_ATTACH_ALL_PROBLEMS", "ui/attachAllProblems"],
      ["__ARC_ATTACH_FILE_PROBLEMS", "ui/attachFileProblems"],
      ["__ARC_ATTACH_CURRENT_FILE", "ui/attachCurrentFile"],
      ["__ARC_ATTACH_GIT_DIFF", "ui/attachGitDiff"],
      ["__ARC_ATTACH_GIT_STAGED", "ui/attachGitStaged"],
      ["__ARC_ATTACH_CHANGED_FILES", "ui/attachChangedFiles"],
      ["__ARC_ATTACH_PR", "ui/attachPullRequest"],
    ];
    for (const [slot, type] of actions) {
      const fn = win[slot] as () => void;
      expect(typeof fn, slot).toBe("function");
      fn();
      expect(posted.at(-1)).toEqual({ type });
    }
    expect(posted).toHaveLength(actions.length + 1);
  });
  it("dispatches messages to on and filtered onType listeners and unsubscribes", async () => {
    installWindow();
    const { api } = makeApi();
    const { createClient } = await loadRpc(api);
    const client = createClient();
    const all = vi.fn();
    const stop = vi.fn();
    const both = vi.fn();
    const offAll = client.on(all);
    const offStop = client.onType("chat/stop", stop);
    const offBoth = client.onType(["chat/stop", "chat/continue"], both);
    emitMessage({ type: "chat/send", text: "x" });
    emitMessage({ type: "chat/stop" });
    emitMessage({ type: "chat/continue" });
    expect(all).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(both).toHaveBeenCalledTimes(2);
    offAll();
    offStop();
    offBoth();
    emitMessage({ type: "chat/stop" });
    expect(all).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(both).toHaveBeenCalledTimes(2);
  });
  it("ignores malformed window messages", async () => {
    installWindow();
    const { api } = makeApi();
    const { createClient } = await loadRpc(api);
    const client = createClient();
    const listener = vi.fn();
    client.on(listener);
    emitMessage(null);
    emitMessage("text");
    emitMessage({ type: 42 });
    emitMessage({});
    expect(listener).not.toHaveBeenCalled();
    emitMessage({ type: "ready" });
    expect(listener).toHaveBeenCalledTimes(1);
  });
  it("resolves request() from matching config/get replies without notifying general listeners", async () => {
    installWindow();
    const { api, posted } = makeApi();
    const { createClient } = await loadRpc(api);
    const client = createClient();
    const listener = vi.fn();
    client.on(listener);
    const pending = client.request<string>("arc.proxy.url");
    expect(posted).toEqual([{ type: "config/get", key: "arc.proxy.url", id: expect.any(String) }]);
    const id = (posted[0] as { id: string }).id;
    emitMessage({ type: "config/get", value: "https://proxy", inReplyTo: id });
    await expect(pending).resolves.toBe("https://proxy");
    expect(listener).not.toHaveBeenCalled();
    emitMessage({ type: "config/get", value: "unmatched", inReplyTo: "other-id" });
    expect(listener).toHaveBeenCalledWith({ type: "config/get", value: "unmatched", inReplyTo: "other-id" });
  });
  it("times out pending requests after 10s and lets late replies fall through", async () => {
    vi.useFakeTimers();
    installWindow();
    const { api, posted } = makeApi();
    const { createClient } = await loadRpc(api);
    const client = createClient();
    const listener = vi.fn();
    client.on(listener);
    const pending = client.request<number>("arc.reasoning.effort");
    const id = (posted[0] as { id: string }).id;
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toBeUndefined();
    emitMessage({ type: "config/get", value: 42, inReplyTo: id });
    expect(listener).toHaveBeenCalledTimes(1);
  });
  it("reads, merges, and safely ignores view state errors", async () => {
    installWindow();
    const first = makeApi({ existing: 1 });
    const firstClient = (await loadRpc(first.api)).createClient();
    expect(firstClient.getViewState()).toEqual({ existing: 1 });
    firstClient.setViewState({ added: true });
    expect(first.api.setState).toHaveBeenCalledWith({ existing: 1, added: true });
    const second = makeApi("not-an-object");
    const secondClient = (await loadRpc(second.api)).createClient();
    expect(secondClient.getViewState()).toEqual({});
    second.api.getState.mockImplementation(() => {
      throw new Error("state unavailable");
    });
    second.api.setState.mockImplementation(() => {
      throw new Error("state write failed");
    });
    expect(secondClient.getViewState()).toEqual({});
    expect(() => secondClient.setViewState({ x: 1 })).not.toThrow();
    expect(second.api.setState).toHaveBeenCalledWith({ x: 1 });
  });
  it("degrades gracefully when acquireVsCodeApi is unavailable", async () => {
    const { win } = installWindow();
    const { createClient } = await loadRpc(undefined);
    const client = createClient();
    expect(() => client.send({ type: "ready" })).not.toThrow();
    expect(client.getViewState()).toEqual({});
    expect(() => client.setViewState({ a: 1 })).not.toThrow();
    await expect(client.request("arc.proxy.url")).resolves.toBeUndefined();
    expect(typeof win.__ARC_ATTACH).toBe("function");
    expect(() => (win.__ARC_ATTACH as () => void)()).not.toThrow();
  });
});
describe("useConfig coercers", () => {
  it("coerces enums, booleans, numbers, and strings with fallbacks", async () => {
    const { asBoolean, asBooleanDefaultTrue, asEnum, asNumber, asString } = await import("../src/hooks/useConfig.ts");
    const mode = asEnum(["auto", "manual"] as const, "auto");
    expect(mode("manual")).toBe("manual");
    expect(mode("other")).toBe("auto");
    expect(mode(1)).toBe("auto");
    expect(asBoolean(true)).toBe(true);
    expect(asBoolean(false)).toBe(false);
    expect(asBoolean("true")).toBe(false);
    expect(asBooleanDefaultTrue(undefined)).toBe(true);
    expect(asBooleanDefaultTrue(false)).toBe(false);
    expect(asNumber(5)(3)).toBe(3);
    expect(asNumber(5)("3")).toBe(5);
    expect(asString("fallback")("ok")).toBe("ok");
    expect(asString("fallback")(1)).toBe("fallback");
    expect(asString()(null)).toBe("");
  });
});