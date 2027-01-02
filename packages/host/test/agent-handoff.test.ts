import { describe, it, expect, afterEach } from "vitest";
import { Agent, type AgentEventSink } from "../src/agent/agent";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
import { getWorkspaceArcDir } from "../src/arc-dir";
import type { ChatMessage } from "../src/protocol/protocol";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
const roots: string[] = [];
async function makeTmp(prefix = "arc-handoff-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true });
  }
});
function makeSink() {
  const messages: ChatMessage[] = [];
  const events: string[] = [];
  const sink: AgentEventSink = {
    message: (m) => messages.push(m),
    steps: () => {},
    turnStart: () => events.push("turnStart"),
    turnEnd: () => events.push("turnEnd"),
    usage: () => {},
    handoff: () => events.push("handoff"),
    todo: () => {},
    clarification: () => {},
    done: () => events.push("done"),
    error: (m) => events.push(`error:${m}`),
  };
  return { sink, messages, events };
}
const handoffCallSse = (): string => [
  'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_handoff_1","type":"function","function":{"name":"handoff","arguments":"{\\"reason\\":\\"need a heavier model\\",\\"direction\\":\\"escalate\\"}"}}]}}]}',
  "",
  'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
  "",
  "data: [DONE]",
  "",
].join("\n");
describe("Agent handoff conversation integrity", () => {
  it("pushes a tool message answering the handoff tool_call, so the next request is valid", async () => {
    const tmp = await makeTmp();
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = new ModelRegistry();
    registry.load({
      models: [{
        id: "m1", label: "Only", tier: "high", contextWindow: 8000,
        costPer1mIn: 0, costPer1mOut: 0,
        providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }],
      }],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill LM", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
    });
    const store = new CheckpointStore({ dir: tmp });
    const { sink, messages, events } = makeSink();
    let reqNum = 0;
    let secondBody = "";
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(handoffCallSse(), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      secondBody = init?.body ? String(init.body) : "";
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"Continuing without handoff."}}]}',
        "",
        'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const agent = new Agent(registry, store, sink, {
        isMain: true,
        systemPrompt: "You are a test assistant.",
        enabledTools: new Set(["handoff"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        autoSessionNotes: false,
        toolContext: {},
      });
      await agent.send("please hand off");
      expect(reqNum).toBe(2);
      const body = JSON.parse(secondBody) as { messages: Array<{ role: string; tool_call_id?: string; tool_calls?: Array<{ id: string }> }> };
      const asstWithCall = body.messages.find((m) => m.role === "assistant" && m.tool_calls?.some((t) => t.id === "call_handoff_1"));
      const toolReply = body.messages.find((m) => m.role === "tool" && m.tool_call_id === "call_handoff_1");
      expect(asstWithCall).toBeDefined();
      expect(toolReply).toBeDefined();
      expect(body.messages.indexOf(toolReply!)).toBe(body.messages.indexOf(asstWithCall!) + 1);
      expect(events.some((e) => e.startsWith("error:"))).toBe(false);
      const lastAssistant = messages.filter((m) => m.role === "assistant").pop();
      expect(lastAssistant?.content).toBe("Continuing without handoff.");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("applies handoff model changes when a mode binds the model", async () => {
    const tmp = await makeTmp("arc-handoff-bound-");
    caps.markUnsupported("p1:krill-small", "responses");
    caps.markUnsupported("p1:krill-big", "responses");
    const registry = new ModelRegistry();
    registry.load({
      models: [
        { id: "small", label: "Small", tier: "medium", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-small" }] },
        { id: "big", label: "Big", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-big" }] },
      ],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
      currentModelId: "small",
    });
    const modes = new ModeRegistry();
    await modes.save({ slug: "bound", roleDefinition: "x", allowedTools: ["handoff"], description: "", whenToUse: "", model: "small" });
    const { sink } = makeSink();
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(init?.body ? String(init.body) : "");
      if (bodies.length === 1) return new Response(handoffCallSse(), { status: 200, headers: { "content-type": "text/event-stream" } });
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"finished"}}]}',
        "",
        'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const agent = new Agent(registry, new CheckpointStore({ dir: tmp }), sink, {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["handoff"]),
        mode: "bound",
        modeRegistry: modes,
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: {},
      });
      expect(agent.getModel()?.id).toBe("small");
      await agent.send("go");
      expect(bodies).toHaveLength(2);
      expect(agent.getModel()?.id).toBe("big");
      expect(agent.getSteps().filter((s) => s.id === "call_handoff_1")).toMatchObject([
        { type: "handoff", fromModel: "Small", toModel: "Big", reason: "need a heavier model", pending: false },
      ]);
      expect((JSON.parse(bodies[1]) as { model?: string }).model).toBe("krill-big");
      expect(bodies[1]).toContain("Handed off");
    } finally {
      globalThis.fetch = real;
    }
  });
});