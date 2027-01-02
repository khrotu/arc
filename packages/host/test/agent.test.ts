import { describe, it, expect, afterEach } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { nextModelForHandoff } from "../src/routing/handoff";
import { ModelRegistry } from "../src/routing/registry";
import { Agent, prettyToolTitle, type AgentEventSink, type AgentOptions } from "../src/agent/agent";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
import { getWorkspaceArcDir } from "../src/arc-dir";
import type { ChatMessage } from "../src/protocol/protocol";
const roots: string[] = [];
const originalFetch = globalThis.fetch;
async function makeTmp(prefix = "arc-agent-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  globalThis.fetch = originalFetch;
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true });
  }
});
function makeSink() {
  const messages: ChatMessage[] = [];
  const events: string[] = [];
  let turnEndError: string | undefined;
  const sink: AgentEventSink = {
    message: (m) => { messages.push(m); },
    steps: () => {},
    turnStart: () => { events.push("turnStart"); },
    turnEnd: (_id, ok, error) => { events.push(`turnEnd:${ok}`); turnEndError = error; },
    usage: () => {},
    handoff: () => { events.push("handoff"); },
    todo: () => {},
    clarification: () => { events.push("clarify"); },
    done: () => { events.push("done"); },
    error: (m) => { events.push(`error:${m}`); },
    compaction: () => {},
    guidance: () => {},
  };
  return { sink, messages, events, getTurnEndError: () => turnEndError };
}
function makeRegistry(): ModelRegistry {
  caps.markUnsupported("p1:krill-code-1", "responses");
  const registry = new ModelRegistry();
  registry.load({
    models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
    providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "http://localhost:1" }],
  });
  return registry;
}
function makeAgent(tmp: string, registry: ModelRegistry, sink: AgentEventSink, opts: Partial<AgentOptions> = {}): Agent {
  return new Agent(registry, new CheckpointStore({ dir: tmp }), sink, {
    isMain: true,
    systemPrompt: "test",
    enabledTools: new Set(),
    mode: "code",
    modeRegistry: new ModeRegistry(),
    workspaceRoot: tmp,
    toolContext: {},
    autoSessionNotes: false,
    ...opts,
  });
}
function sse(events: unknown[]): string {
  return [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]", ""].join("\n\n");
}
function textSse(text: string): string {
  return sse([
    { id: "x", choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);
}
function toolCallsSse(calls: { name: string; args: Record<string, unknown> }[]): string {
  const events: unknown[] = calls.map((c, i) => ({
    id: "x",
    choices: [{
      index: 0,
      delta: {
        ...(i === 0 ? { role: "assistant" } : {}),
        tool_calls: [{ index: i, id: `call_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }],
      },
    }],
  }));
  events.push({ id: "x", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  return sse(events);
}
describe("handoff policy", () => {
  it("default escalation walks max -> high -> medium -> low", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        { id: "low", label: "Low", tier: "low", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "medium", label: "Medium", tier: "medium", contextWindow: 16000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "high", label: "High", tier: "high", contextWindow: 128000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "max", label: "Max", tier: "max", contextWindow: 200000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
      ],
      providers: [],
    });
    const high = r.get("high")!;
    expect(nextModelForHandoff(r, high, "escalate")?.id).toBe("max");
    const max = r.get("max")!;
    expect(nextModelForHandoff(r, max, "escalate")).toBeUndefined();
    expect(nextModelForHandoff(r, max, "de-escalate")?.id).toBe("high");
    expect(nextModelForHandoff(r, high, "de-escalate")?.id).toBe("medium");
    expect(nextModelForHandoff(r, r.get("medium")!, "de-escalate")?.id).toBe("low");
  });
  it("selects by explicit tier and price caps, preferring the cheapest matching model", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        { id: "low", label: "Low", tier: "low", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "med-expensive", label: "Medium Expensive", tier: "medium", contextWindow: 16000, costPer1mIn: 2, costPer1mOut: 8, providers: [] },
        { id: "med-cheap", label: "Medium Cheap", tier: "medium", contextWindow: 16000, costPer1mIn: 0.1, costPer1mOut: 0.4, providers: [] },
        { id: "high", label: "High", tier: "high", contextWindow: 128000, costPer1mIn: 3, costPer1mOut: 15, providers: [] },
        { id: "max", label: "Max", tier: "max", contextWindow: 200000, costPer1mIn: 10, costPer1mOut: 50, providers: [] },
      ],
      providers: [],
    });
    const high = r.get("high")!;
    expect(nextModelForHandoff(r, high, "de-escalate", undefined, [], { maxCostPer1mIn: 0.5, maxCostPer1mOut: 1 })?.id).toBe("med-cheap");
    expect(nextModelForHandoff(r, r.get("low")!, "escalate", undefined, [], { tier: "max", maxCostPer1mOut: 20 })).toBeUndefined();
    expect(nextModelForHandoff(r, r.get("low")!, "escalate", undefined, [], { tier: "high", maxCostPer1mIn: 4, maxCostPer1mOut: 20 })?.id).toBe("high");
  });
});
describe("Agent turn control", () => {
  it("suppresses duplicate turnEnd/done events after stop", async () => {
    const tmp = await makeTmp("arc-agent-stop-");
    let turnEnds = 0;
    let dones = 0;
    let signalDelta!: () => void;
    const deltaSeen = new Promise<void>((resolve) => { signalDelta = resolve; });
    const sink: AgentEventSink = {
      message: () => {},
      steps: () => {},
      turnStart: () => {},
      turnEnd: () => { turnEnds++; },
      usage: () => {},
      handoff: () => {},
      todo: () => {},
      clarification: () => {},
      done: () => { dones++; },
      error: () => {},
      compaction: () => {},
      guidance: () => {},
      assistantDelta: () => { signalDelta(); },
    };
    let requests = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: { signal?: AbortSignal }) => {
      requests++;
      const enc = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"hel"}}]}\n\n'));
          const onAbort = () => {
            try { controller.error(new DOMException("Aborted", "AbortError")); } catch { }
          };
          if (init?.signal) {
            if (init.signal.aborted) onAbort();
            else init.signal.addEventListener("abort", onAbort, { once: true });
          }
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const agent = makeAgent(tmp, makeRegistry(), sink);
    const pending = agent.send("hi");
    await deltaSeen;
    await agent.stop();
    await pending;
    expect(requests).toBe(1);
    expect(turnEnds).toBe(1);
    expect(dones).toBe(0);
    expect(agent.isActive).toBe(false);
  });
  it("broadcasts interrupted tool steps on stop", async () => {
    const tmp = await makeTmp("arc-agent-stopsteps-");
    let lastSteps: { id: string; pending?: boolean; interrupted?: boolean }[] = [];
    const sink: AgentEventSink = {
      message: () => {},
      steps: (steps) => { lastSteps = steps as unknown as { id: string; pending?: boolean; interrupted?: boolean }[]; },
      turnStart: () => {},
      turnEnd: () => {},
      usage: () => {},
      handoff: () => {},
      todo: () => {},
      clarification: () => {},
      done: () => {},
      error: () => {},
      compaction: () => {},
      guidance: () => {},
    };
    const agent = makeAgent(tmp, new ModelRegistry(), sink);
    (agent as unknown as { steps: Record<string, unknown>[] }).steps.push({ id: "tool-1", type: "tool", title: "Running", pending: true });
    await agent.stop();
    expect(lastSteps).toHaveLength(1);
    expect(lastSteps[0].pending).toBe(false);
    expect(lastSteps[0].interrupted).toBe(true);
  });
  it("auto-continues after empty responses", async () => {
    const tmp = await makeTmp("arc-agent-empty-");
    const { sink, events } = makeSink();
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      const text = requests < 3 ? "" : "answer";
      return new Response(textSse(text), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const agent = makeAgent(tmp, makeRegistry(), sink);
    await agent.send("hi");
    expect(requests).toBe(3);
    expect(agent.getMessages().filter((m) => m.role === "user" && m.hidden)).toHaveLength(2);
    expect(agent.getMessages().filter((m) => m.role === "assistant").at(-1)?.content).toBe("answer");
    expect(events).toContain("turnEnd:true");
    expect(events).toContain("done");
  });
  it("stops when the model round limit is exceeded", async () => {
    const tmp = await makeTmp("arc-agent-rounds-");
    const { sink, events, getTurnEndError } = makeSink();
    const previous = process.env.ARC_MAX_MODEL_ROUNDS;
    process.env.ARC_MAX_MODEL_ROUNDS = "2";
    try {
      let requests = 0;
      globalThis.fetch = (async () => {
        requests++;
        return new Response(toolCallsSse([{ name: "todo.write", args: { items: [] } }]), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }) as unknown as typeof fetch;
      const agent = makeAgent(tmp, makeRegistry(), sink, { enabledTools: new Set(["todo.write"]) });
      await agent.send("loop");
      expect(requests).toBe(2);
      expect(getTurnEndError()).toContain("Stopped after 2 model calls");
      expect(events.some((e) => e.startsWith("error:Stopped after 2 model calls"))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ARC_MAX_MODEL_ROUNDS;
      else process.env.ARC_MAX_MODEL_ROUNDS = previous;
    }
  });
});
describe("Agent tool mistakes", () => {
  it("pauses with a clarification after three identical failing tool calls", async () => {
    const tmp = await makeTmp("arc-agent-mistake-");
    const { sink, events } = makeSink();
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      if (requests === 1) {
        return new Response(toolCallsSse([
          { name: "file.read", args: { path: "missing.txt" } },
          { name: "file.read", args: { path: "missing.txt" } },
          { name: "file.read", args: { path: "missing.txt" } },
        ]), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response(textSse("should not be called"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const agent = makeAgent(tmp, makeRegistry(), sink, { enabledTools: new Set(["file.read"]) });
    agent.setAutoApproveMode("all");
    await agent.send("read missing");
    expect(requests).toBe(1);
    expect(events.filter((e) => e === "clarify")).toHaveLength(1);
    expect(events.filter((e) => e === "turnEnd:false")).toHaveLength(1);
    expect(agent.getMessages().filter((m) => m.role === "tool")).toHaveLength(3);
    expect(agent.getMessages().some((m) => m.role === "system" && m.content.includes("You have made 3 consecutive failing or identical tool calls"))).toBe(true);
  });
  it("does not pause when failing tool arguments differ", async () => {
    const tmp = await makeTmp("arc-agent-mistake-control-");
    const { sink, events } = makeSink();
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      if (requests === 1) {
        return new Response(toolCallsSse([
          { name: "file.read", args: { path: "a.txt" } },
          { name: "file.read", args: { path: "b.txt" } },
          { name: "file.read", args: { path: "c.txt" } },
        ]), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response(textSse("recovered"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const agent = makeAgent(tmp, makeRegistry(), sink, { enabledTools: new Set(["file.read"]) });
    agent.setAutoApproveMode("all");
    await agent.send("read three missing files");
    expect(requests).toBe(2);
    expect(events.filter((e) => e === "clarify")).toHaveLength(0);
    expect(agent.getMessages().filter((m) => m.role === "assistant" && m.content === "recovered")).toHaveLength(1);
  });
});
describe("Agent mode model binding", () => {
  it("resets mode model binding when switching to a mode without a binding", async () => {
    const tmp = await makeTmp("arc-agent-mode-");
    const registry = new ModelRegistry();
    registry.load({
      models: [
        { id: "m1", label: "One", tier: "medium", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "m" }] },
        { id: "m2", label: "Two", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "m" }] },
      ],
      providers: [{ id: "p1", kind: "openai-compatible", label: "t", enabled: true, baseUrl: "http://localhost:1" }],
      currentModelId: "m1",
    });
    const modes = new ModeRegistry(tmp);
    await modes.save({ slug: "bound", roleDefinition: "x", allowedTools: ["file.read"], description: "", whenToUse: "", model: "m2" });
    const { sink } = makeSink();
    const agent = makeAgent(tmp, registry, sink, { modeRegistry: modes });
    expect(agent.getModel()?.id).toBe("m1");
    agent.switchMode("bound");
    expect(agent.getModel()?.id).toBe("m2");
    agent.switchMode("code");
    expect(agent.getModel()?.id).toBe("m1");
    agent.setModelOverride(registry.get("m2"));
    agent.switchMode("code");
    expect(agent.getModel()?.id).toBe("m2");
  });
});
describe("Agent tool titles", () => {
  it("uses past tense for completed browser.intercept titles", () => {
    expect(prettyToolTitle("browser.intercept", { pattern: "**/api/**" }, "done")).toBe("Intercepted **/api/**");
  });
});