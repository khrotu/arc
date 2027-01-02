import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ModelRegistry } from "../src/routing/registry";
import { pickProvider, pickModel, modelPricing, routeWithFailover, routeStream, recordFailure, recordSuccess, resetFailures, resetAffinity, StallError, withProviderOverrides, estimateCost } from "../src/routing/router";
import { perf } from "../src/routing/performance";
import { nextModelForHandoff, subagentTierFor, type HandoffRecord } from "../src/routing/handoff";
import { AsyncEventQueue } from "../src/util/stream";
import type { ModelDescriptor, ProviderConfig } from "../src/protocol/protocol";
import type { StreamEvent, StreamHandle } from "../src/providers/transport";
function makeModel(overrides: Partial<ModelDescriptor> = {}): ModelDescriptor {
  return {
    id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0,
    providers: [
      { id: "p1", kind: "openai-compatible", priority: 0 },
      { id: "p2", kind: "openai-compatible", priority: 1 },
      { id: "p3", kind: "openai-compatible", priority: 2 },
    ],
    ...overrides,
  };
}
function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: "p1", kind: "openai-compatible", label: "p1", enabled: true, ...overrides };
}
function makeStream(events: StreamEvent[]): StreamHandle {
  const q = new AsyncEventQueue<StreamEvent>();
  void (async () => {
    for (const ev of events) { q.push(ev); await new Promise((r) => setTimeout(r, 1)); }
    q.close();
  })();
  return { events: q, abort: () => q.close() };
}
beforeEach(() => { perf.resetAll(); resetAffinity(); });
afterEach(() => { vi.restoreAllMocks(); });
describe("ModelRegistry", () => {
  it("returns current model and falls back to a tier default", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel({ id: "a", tier: "medium" })], providers: [makeProvider()] });
    expect(r.getCurrent()?.id).toBe("a");
    r.load({
      models: [makeModel({ id: "a", tier: "medium" }), makeModel({ id: "b", tier: "high" })],
      providers: [makeProvider()],
    });
    expect(r.getCurrent()?.id).toBe("b");
  });
  it("normalizes legacy tier names and selects models by tier and price caps", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        makeModel({ id: "legacy", tier: "heavy" as unknown as ModelDescriptor["tier"] }),
        makeModel({ id: "pricey", tier: "high", costPer1mIn: 5, costPer1mOut: 20, providers: [{ id: "p1", kind: "openai-compatible", priority: 0 }] }),
        makeModel({ id: "cheap", tier: "high", costPer1mIn: 1, costPer1mOut: 3, providers: [{ id: "p1", kind: "openai-compatible", priority: 0 }] }),
        makeModel({ id: "override", tier: "high", costPer1mIn: 9, costPer1mOut: 30, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, costPer1mIn: 0.2, costPer1mOut: 8 }] }),
      ],
      providers: [makeProvider({ id: "p1" })],
    });
    expect(r.get("legacy")?.tier).toBe("max");
    expect(modelPricing(r, r.get("override")!)).toEqual({ input: 0.2, output: 8 });
    expect(pickModel(r, { tier: "high", maxCostPer1mIn: 1, maxCostPer1mOut: 4 })?.id).toBe("cheap");
    expect(pickModel(r, { tier: "high", maxCostPer1mIn: 0.3, maxCostPer1mOut: 10 })?.id).toBe("override");
    expect(pickModel(r, { tier: "high", maxCostPer1mIn: 0.1 })).toBeUndefined();
  });
  it("removes provider refs from models when provider is removed", () => {
    const r = new ModelRegistry();
    const refs = [{ id: "p1", kind: "openai-compatible" as const, priority: 0 }, { id: "p2", kind: "openai-compatible" as const, priority: 1 }];
    r.load({ models: [makeModel({ providers: refs })], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    r.removeProvider("p1");
    expect(r.get("m1")!.providers).toHaveLength(1);
  });
  it("normalizes and copies models on upsert", () => {
    const r = new ModelRegistry();
    const m = makeModel({ id: "um", label: "U", tier: "heavy" as unknown as ModelDescriptor["tier"] });
    r.upsertModel(m);
    m.label = "mutated";
    expect(r.get("um")?.tier).toBe("max");
    expect(r.get("um")?.label).toBe("U");
  });
  it("validates setCurrent, clears current on removal, and resets performance on provider upsert", () => {
    const r = new ModelRegistry();
    r.load({
      models: [makeModel({ id: "a", tier: "high" }), makeModel({ id: "b", tier: "medium" })],
      providers: [makeProvider({ id: "p1" })],
      currentModelId: "b",
    });
    expect(r.getCurrent()?.id).toBe("b");
    expect(() => r.setCurrent("missing")).toThrow(/Unknown model/);
    r.setCurrent("a");
    expect(r.getCurrent()?.id).toBe("a");
    r.removeModel("a");
    expect(r.get("a")).toBeUndefined();
    expect(r.getCurrent()?.id).toBe("b");
    perf.recordFailure("p1", "b");
    expect(perf.score("p1", "b")).toBeLessThan(90);
    r.upsertProvider(makeProvider({ id: "p1" }));
    expect(perf.score("p1", "b")).toBe(90);
  });
  it("pickModel prefers a valid preferred model only when it fits tier and price", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        makeModel({ id: "pricy-first", tier: "high", costPer1mIn: 10, costPer1mOut: 10 }),
        makeModel({ id: "pref", tier: "high", costPer1mIn: 5, costPer1mOut: 10 }),
        makeModel({ id: "cheap", tier: "high", costPer1mIn: 1, costPer1mOut: 2 }),
        makeModel({ id: "other", tier: "low" }),
      ],
      providers: [makeProvider({ id: "p1" })],
    });
    expect(pickModel(r, { tier: "high", preferModelId: "pref" })?.id).toBe("pref");
    expect(pickModel(r, { tier: "high", preferModelId: "other" })?.id).toBe("pricy-first");
    expect(pickModel(r, { tier: "high", preferModelId: "pref", maxCostPer1mIn: 3 })?.id).toBe("cheap");
  });
});
describe("pickProvider", () => {
  it("returns highest-priority enabled provider", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
  });
  it("skips disabled providers", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1", enabled: false }), makeProvider({ id: "p2" })] });
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p2");
  });
  it("reranks by performance when option set", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" }), makeProvider({ id: "p3" })] });
    perf.recordFailure("p1", "m1"); perf.recordFailure("p1", "m1"); perf.recordFailure("p1", "m1"); perf.recordStall("p1", "m1");
    perf.recordSuccess("p2", "m1", 100); perf.recordSuccess("p2", "m1", 120);
    expect(pickProvider(r, r.get("m1")!, { rerank: true })?.provider.id).toBe("p2");
  });
  it("fast-paths single provider", () => {
    const r = new ModelRegistry();
    const refs = [{ id: "p1", kind: "openai-compatible" as const, priority: 0 }];
    r.load({ models: [makeModel({ providers: refs })], providers: [makeProvider({ id: "p1" })] });
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
  });
  it("selects weighted providers using the random threshold", () => {
    const r = new ModelRegistry();
    const refs = [
      { id: "p1", kind: "openai-compatible" as const, priority: 0, weight: 1 },
      { id: "p2", kind: "openai-compatible" as const, priority: 1, weight: 99 },
    ];
    r.load({ models: [makeModel({ providers: refs })], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    const random = vi.spyOn(Math, "random");
    random.mockReturnValue(0.001);
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
    random.mockReturnValue(0.5);
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p2");
  });
});
describe("routeWithFailover", () => {
  it("fails over to next provider on error", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    let n = 0;
    expect(await routeWithFailover(r, r.get("m1")!, async (d) => { n++; if (d.provider.id === "p1") throw new Error("nope"); return "ok"; })).toBe("ok");
    expect(n).toBe(2);
  });
  it("throws if all fail", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    await expect(routeWithFailover(r, r.get("m1")!, async () => { throw new Error("always"); })).rejects.toThrow(/All providers/);
  });
  it("tracks stalls in performance", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    try { await routeWithFailover(r, r.get("m1")!, async () => { throw new StallError("stalled", "p1", 5000); }); } catch { }
    expect(perf.score("p1", "m1")).toBeLessThan(90);
  });
});
describe("routeStream", () => {
  it("returns stream on success", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" })] });
    const h = await routeStream(r, r.get("m1")!, async () => makeStream([{ type: "text", delta: "hello" }, { type: "done" }]));
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    expect(evs.some((e) => e.type === "text")).toBe(true);
  });
  it("fails over on createStream error", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    let n = 0;
    const h = await routeStream(r, r.get("m1")!, async (d) => { n++; if (d.provider.id === "p1") throw new Error("nope"); return makeStream([{ type: "text", delta: "ok" }, { type: "done" }]); });
    expect(n).toBe(2);
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    expect(evs.some((e) => e.type === "text")).toBe(true);
  });
  it("throws if all providers fail", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    await expect(routeStream(r, r.get("m1")!, async () => { throw new Error("always"); })).rejects.toThrow(/All providers/);
  });
  it("abort propagates to underlying stream", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" })] });
    let aborted = false;
    const h = await routeStream(r, r.get("m1")!, async () => ({
      events: (async function* () { yield { type: "text", delta: "x" }; await new Promise(() => {}); })(),
      abort: () => { aborted = true; },
    }));
    h.abort();
    expect(aborted).toBe(true);
  });
  it("reranks on option", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    perf.recordFailure("p1", "m1"); perf.recordFailure("p1", "m1"); perf.recordFailure("p1", "m1");
    perf.recordSuccess("p2", "m1", 50);
    let used = "";
    await routeStream(r, r.get("m1")!, async (d) => { used = d.provider.id; return makeStream([{ type: "text", delta: "ok" }, { type: "done" }]); }, { rerank: true });
    expect(used).toBe("p2");
  });
  it("ping events keep a slow tool-call stream alive past the stall window", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" })] });
    const q = new AsyncEventQueue<StreamEvent>();
    void (async () => {
      q.push({ type: "text", delta: "start" });
      for (let i = 0; i < 30; i++) {
        await new Promise((res) => setTimeout(res, 30));
        q.push({ type: "ping" });
      }
      q.push({ type: "tool_call", id: "c1", name: "file.write", args: { path: "a" } });
      q.push({ type: "done" });
      q.close();
    })();
    const h = await routeStream(r, r.get("m1")!, async () => ({ events: q, abort: () => q.close() }), { stallMs: 100, firstByteMs: 1000 });
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    expect(evs.some((e) => e.type === "error")).toBe(false);
    expect(evs.some((e) => e.type === "tool_call")).toBe(true);
    expect(evs.some((e) => e.type === "ping")).toBe(false);
  });
  it("fails over and aborts the raw stream when the first event is an error", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    let aborted = false;
    const h = await routeStream(r, r.get("m1")!, async (d) => {
      if (d.provider.id === "p1") {
        return {
          events: (async function* () { yield { type: "error", message: "boom" } as StreamEvent; })(),
          abort: () => { aborted = true; },
        };
      }
      return makeStream([{ type: "text", delta: "ok" }, { type: "done" }]);
    });
    expect(aborted).toBe(true);
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    expect(evs.some((e) => e.type === "text" && (e as { delta: string }).delta === "ok")).toBe(true);
    expect(perf.score("p1", "m1")).toBeLessThan(90);
  });
  it("emits an error and aborts when a stream stalls after its first event", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" })] });
    let aborted = false;
    const h = await routeStream(r, r.get("m1")!, async () => {
      const q = new AsyncEventQueue<StreamEvent>();
      setTimeout(() => q.push({ type: "text", delta: "start" }), 0);
      return { events: q, abort: () => { aborted = true; q.close(); } };
    }, { stallMs: 40, firstByteMs: 1000 });
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    const err = evs.find((e) => e.type === "error") as { message: string } | undefined;
    expect(err?.message).toContain("Provider p1 stalled (40ms)");
    expect(aborted).toBe(true);
    expect(evs.at(-1)?.type).toBe("error");
  });
});
describe("provider affinity", () => {
  it("prefers the explicit provider over priority order", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" }), makeProvider({ id: "p3" })] });
    expect(pickProvider(r, r.get("m1")!, { preferProviderId: "p2" })?.provider.id).toBe("p2");
  });
  it("ignores unknown preferred providers", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    expect(pickProvider(r, r.get("m1")!, { preferProviderId: "nope" })?.provider.id).toBe("p1");
  });
  it("falls back when the preferred provider circuit is open", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    recordFailure("m1", "p2");
    expect(pickProvider(r, r.get("m1")!, { preferProviderId: "p2", promptTokens: 100_000 })?.provider.id).toBe("p1");
  });
  it("sticks at long context despite worse performance", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    perf.recordSuccess("p1", "m1", 50); perf.recordSuccess("p1", "m1", 50); perf.recordSuccess("p1", "m1", 50);
    for (let i = 0; i < 5; i++) perf.recordStall("p2", "m1");
    expect(perf.score("p2", "m1")).toBeLessThan(perf.score("p1", "m1") - 25);
    expect(pickProvider(r, r.get("m1")!, { rerank: true, preferProviderId: "p2", promptTokens: 50_000 })?.provider.id).toBe("p2");
  });
  it("yields to a much better provider at short context", () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    perf.recordSuccess("p1", "m1", 50); perf.recordSuccess("p1", "m1", 50); perf.recordSuccess("p1", "m1", 50);
    for (let i = 0; i < 5; i++) perf.recordStall("p2", "m1");
    expect(pickProvider(r, r.get("m1")!, { rerank: true, preferProviderId: "p2", promptTokens: 100 })?.provider.id).toBe("p1");
  });
  it("routeStream tries the preferred provider first and records affinity", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    const order: string[] = [];
    const h = await routeStream(r, r.get("m1")!, async (d) => {
      order.push(d.provider.id);
      if (d.provider.id !== "p2") throw new Error("skip");
      return makeStream([{ type: "text", delta: "ok" }, { type: "done" }]);
    }, { preferProviderId: "p2" });
    for await (const e of h.events) { if (e.type === "done") break; }
    expect(order).toEqual(["p2"]);
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p2");
  });
  it("routeStream fails over past a failing preferred provider", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    const order: string[] = [];
    const h = await routeStream(r, r.get("m1")!, async (d) => {
      order.push(d.provider.id);
      if (d.provider.id === "p2") throw new Error("p2 down");
      return makeStream([{ type: "text", delta: "ok" }, { type: "done" }]);
    }, { preferProviderId: "p2" });
    const evs: StreamEvent[] = [];
    for await (const e of h.events) evs.push(e);
    expect(order).toEqual(["p2", "p1"]);
    expect(evs.some((e) => e.type === "text")).toBe(true);
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
  });
  it("routeWithFailover honors the preferred provider", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    const used = await routeWithFailover(r, r.get("m1")!, async (d) => d.provider.id, { preferProviderId: "p2" });
    expect(used).toBe("p2");
  });
  it("routeWithFailover falls back past a failing preferred provider", async () => {
    const r = new ModelRegistry();
    r.load({ models: [makeModel()], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    const order: string[] = [];
    const out = await routeWithFailover(r, r.get("m1")!, async (d) => {
      order.push(d.provider.id);
      if (d.provider.id === "p2") throw new Error("p2 down");
      return "recovered";
    }, { preferProviderId: "p2" });
    expect(out).toBe("recovered");
    expect(order).toEqual(["p2", "p1"]);
  });
});
describe("routing key handling", () => {
  it("uses a single apiKeys entry when apiKey is unset", async () => {
    const r = new ModelRegistry();
    const model = makeModel({
      id: "m-key",
      providers: [{ id: "pk", kind: "openai-compatible", priority: 0 }],
    });
    const provider = makeProvider({ id: "pk", apiKeys: ["only-key"] });
    r.load({ models: [model], providers: [provider] });
    let seen: string | undefined;
    const out = await routeWithFailover(r, r.get("m-key")!, async (d) => {
      seen = d.provider.apiKey;
      return "ok";
    });
    expect(out).toBe("ok");
    expect(seen).toBe("only-key");
  });
  it("rotates through apiKeys on auth failures", async () => {
    const r = new ModelRegistry();
    const model = makeModel({
      id: "m-rot",
      providers: [{ id: "pr", kind: "openai-compatible", priority: 0 }],
    });
    const provider = makeProvider({ id: "pr", apiKeys: ["k1", "k2"] });
    r.load({ models: [model], providers: [provider] });
    const seen: (string | undefined)[] = [];
    const out = await routeWithFailover(r, r.get("m-rot")!, async (d) => {
      seen.push(d.provider.apiKey);
      if (d.provider.apiKey === "k1") throw new Error("401 unauthorized");
      return "ok";
    });
    expect(out).toBe("ok");
    expect(seen).toEqual(["k1", "k2"]);
  });
});
describe("routing stall accounting", () => {
  it("records a first-byte timeout stall only once", async () => {
    const r = new ModelRegistry();
    const pid = `p-stall-${Date.now()}`;
    const mid = "m-stall";
    const model = makeModel({ id: mid, providers: [{ id: pid, kind: "openai-compatible", priority: 0 }] });
    r.load({ models: [model], providers: [makeProvider({ id: pid })] });
    perf.resetAll();
    let closed = false;
    const pending = new Promise<IteratorResult<StreamEvent>>(() => {});
    const handle = {
      events: { [Symbol.asyncIterator]: () => ({ next: () => pending, return: async () => ({ value: undefined, done: true }) }) },
      abort: () => { closed = true; },
    };
    await expect(routeStream(r, r.get(mid)!, async () => handle, { firstByteMs: 30, stallMs: 1000 })).rejects.toThrow();
    expect(closed).toBe(true);
    expect(perf.score(pid, mid)).toBe(70);
  });
});
describe("handoff policy", () => {
  function handoffRegistry(): ModelRegistry {
    const r = new ModelRegistry();
    r.load({
      models: [
        makeModel({ id: "low", tier: "low" }),
        makeModel({ id: "medium", tier: "medium" }),
        makeModel({ id: "high", tier: "high" }),
        makeModel({ id: "max", tier: "max" }),
      ],
      providers: [],
    });
    return r;
  }
  const record = (direction: HandoffRecord["direction"], from: string, to: string, cost: number, ts = Date.now()): HandoffRecord => ({
    turnId: "t1", direction, fromModelId: from, toModelId: to, reason: "test", ts, costIncurred: cost,
  });
  it("enforces maxEscalations and the cost ceiling", () => {
    const r = handoffRegistry();
    const medium = r.get("medium")!;
    const policy = { maxEscalations: 1, costCeiling: 5, confidenceThreshold: 0.4 };
    expect(nextModelForHandoff(r, medium, "escalate", policy, [], {})?.id).toBe("high");
    expect(nextModelForHandoff(r, medium, "escalate", policy, [record("escalate", "low", "medium", 0.5)], {})).toBeUndefined();
    expect(nextModelForHandoff(r, medium, "escalate", { ...policy, maxEscalations: 3 }, [record("escalate", "low", "medium", 5)], {})).toBeUndefined();
    expect(nextModelForHandoff(r, medium, "de-escalate", { ...policy, maxEscalations: 0 }, [], {})?.id).toBe("low");
  });
  it("ignores non-finite costs and blocks rapid bounce-back", () => {
    const r = handoffRegistry();
    const max = r.get("max")!;
    const policy = { maxEscalations: 3, costCeiling: 5, confidenceThreshold: 0.4 };
    const nanCost = { ...record("escalate", "medium", "max", 0), costIncurred: Number.NaN };
    const tight = { ...policy, costCeiling: 3 };
    expect(nextModelForHandoff(r, max, "de-escalate", tight, [nanCost, record("escalate", "medium", "max", 4)], {})).toBeUndefined();
    expect(nextModelForHandoff(r, max, "de-escalate", tight, [nanCost], {})?.id).toBe("high");
    const bounce = record("escalate", "high", "max", 0);
    expect(nextModelForHandoff(r, max, "de-escalate", policy, [bounce], {})).toBeUndefined();
    const oldBounce = { ...bounce, ts: Date.now() - 61_000 };
    expect(nextModelForHandoff(r, max, "de-escalate", policy, [oldBounce], {})?.id).toBe("high");
  });
  it("derives subagent tiers from hints or the next tier down", () => {
    const r = handoffRegistry();
    expect(subagentTierFor(r.get("high")!, "low")).toBe("low");
    expect(subagentTierFor(r.get("high")!, "nonsense" as never)).toBe("medium");
    expect(subagentTierFor(r.get("high")!)).toBe("medium");
    expect(subagentTierFor(r.get("low")!)).toBe("low");
  });
});
describe("recordFailure / recordSuccess", () => {
  it("recordFailure opens circuit breaker", () => {
    const r = new ModelRegistry();
    const refs = [{ id: "p1", kind: "openai-compatible" as const, priority: 0 }, { id: "p2", kind: "openai-compatible" as const, priority: 1 }];
    r.load({ models: [makeModel({ providers: refs })], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
    recordFailure("m1", "p1");
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p2");
  });
  it("recordSuccess closes circuit breaker", () => {
    const r = new ModelRegistry();
    const refs = [{ id: "p1", kind: "openai-compatible" as const, priority: 0 }, { id: "p2", kind: "openai-compatible" as const, priority: 1 }];
    r.load({ models: [makeModel({ providers: refs })], providers: [makeProvider({ id: "p1" }), makeProvider({ id: "p2" })] });
    recordFailure("m1", "p1");
    recordSuccess("m1", "p1");
    expect(pickProvider(r, r.get("m1")!)?.provider.id).toBe("p1");
  });
});
describe("PerformanceTracker", () => {
  it("default score for unknown", () => { expect(perf.score("x", "y")).toBe(90); });
  it("latency starts at 0 for unknown", () => { expect(perf.latency("x", "y")).toBe(0); });
  it("failure lowers score", () => {
    perf.recordFailure("p1", "m1");
    const afterOne = perf.score("p1", "m1");
    expect(afterOne).toBeLessThan(90);
    perf.recordFailure("p1", "m1");
    expect(perf.score("p1", "m1")).toBeLessThan(afterOne);
  });
  it("stall lowers score", () => {
    perf.recordStall("p1", "m1"); perf.recordStall("p1", "m1");
    expect(perf.score("p1", "m1")).toBeLessThan(80);
  });
  it("success decays failure rate and improves score", () => {
    perf.recordFailure("p1", "m1"); perf.recordFailure("p1", "m1");
    const afterFail = perf.score("p1", "m1");
    perf.recordSuccess("p1", "m1", 100);
    perf.recordSuccess("p1", "m1", 100);
    perf.recordSuccess("p1", "m1", 100);
    expect(perf.score("p1", "m1")).toBeGreaterThan(afterFail);
  });
  it("consecutive failure ttl grows, resets on success", () => {
    expect(perf.ttl("p1", "m1")).toBe(0);
    perf.recordFailure("p1", "m1");
    expect(perf.ttl("p1", "m1")).toBe(15_000);
    perf.recordFailure("p1", "m1");
    expect(perf.ttl("p1", "m1")).toBe(30_000);
    perf.recordSuccess("p1", "m1");
    expect(perf.ttl("p1", "m1")).toBe(0);
  });
  it("circuit breaker closes immediately on success", () => {
    perf.recordFailure("p1", "m1");
    expect(perf.isOpen("p1", "m1")).toBe(true);
    perf.recordSuccess("p1", "m1");
    expect(perf.isOpen("p1", "m1")).toBe(false);
  });
  it("latency EMA is tracked", () => {
    expect(perf.latency("p1", "m1")).toBe(0);
    perf.recordSuccess("p1", "m1", 200);
    const lat = perf.latency("p1", "m1");
    expect(lat).toBeGreaterThan(0);
    expect(lat).toBeLessThan(300);
  });
  it("scores recover after consecutive successes", () => {
    for (let i = 0; i < 5; i++) perf.recordFailure("p1", "m1");
    const badScore = perf.score("p1", "m1");
    for (let i = 0; i < 10; i++) perf.recordSuccess("p1", "m1", 100);
    expect(perf.score("p1", "m1")).toBeGreaterThan(badScore + 30);
  });
  it("reset clears", () => { perf.recordFailure("p1", "m1"); perf.resetAll(); expect(perf.score("p1", "m1")).toBe(90); });
});describe("withProviderOverrides / estimateCost", () => {
  it("applies per-provider overrides on top of the model", () => {
    const model = makeModel({ contextWindow: 8000, maxOutputTokens: 1000, costPer1mIn: 1, costPer1mOut: 2 });
    const ref = model.providers[0];
    expect(withProviderOverrides(model, undefined)).toBe(model);
    const overridden = withProviderOverrides(model, { ...ref, contextWindow: 200000, maxOutputTokens: 8192, costPer1mIn: 3, costPer1mOut: 15 });
    expect(overridden.contextWindow).toBe(200000);
    expect(overridden.maxOutputTokens).toBe(8192);
    expect(overridden.costPer1mIn).toBe(3);
    expect(overridden.costPer1mOut).toBe(15);
    const partial = withProviderOverrides(model, { ...ref, costPer1mIn: 5 });
    expect(partial.costPer1mIn).toBe(5);
    expect(partial.costPer1mOut).toBe(2);
    expect(partial.contextWindow).toBe(8000);
  });
  it("estimateCost prefers provider overrides", () => {
    const model = makeModel({ costPer1mIn: 1, costPer1mOut: 2 });
    expect(estimateCost(model, { prompt: 1_000_000, completion: 1_000_000 })).toBeCloseTo(3);
    expect(estimateCost(model, { prompt: 1_000_000, completion: 1_000_000 }, { costPer1mIn: 10, costPer1mOut: 0 })).toBeCloseTo(10);
    expect(estimateCost(model, { prompt: 1_000_000, completion: 1_000_000, thinking: 500_000 }, { costPer1mIn: 0, costPer1mOut: 4 })).toBeCloseTo(6);
  });
});