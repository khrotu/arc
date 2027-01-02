import { describe, it, expect, afterEach } from "vitest";
import { Agent, type AgentEventSink } from "../src/agent/agent";
import type { ToolContext } from "../src/agent/tools";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import type { ChatMessage } from "../src/protocol/protocol";
import type { ProcessStep } from "../src/protocol/process";
import { caps } from "../src/providers/capability-tracker";
import { getWorkspaceArcDir } from "../src/arc-dir";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
const roots: string[] = [];
const originalFetch = globalThis.fetch;
async function makeTmp(prefix = "arc-agent-tools-"): Promise<string> {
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
  let lastSteps: ProcessStep[] = [];
  const sink: AgentEventSink = {
    message: (m) => messages.push(m),
    steps: (s) => { lastSteps = s.map((x) => ({ ...x })); },
    turnStart: () => events.push("turnStart"),
    turnEnd: () => events.push("turnEnd"),
    usage: () => {},
    handoff: () => {},
    todo: () => {},
    clarification: () => {},
    done: () => events.push("done"),
    error: () => {},
    compaction: () => {},
    guidance: () => {},
  };
  return { sink, messages, events, getSteps: () => lastSteps };
}
const toolCallSse = (name: string, argFragments: string[]): string => {
  const lines: string[] = [];
  lines.push(`data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"${name}","arguments":""}}]}}]}`);
  lines.push("");
  for (const frag of argFragments) {
    lines.push(`data: {"id":"x","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"${frag.replace(/"/g, '\\"')}"}}]}}]}`);
    lines.push("");
  }
  lines.push(`data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`);
  lines.push("");
  lines.push(`data: {"id":"x","choices":[{"index":0,"delta":{"content":"done"}}]}`);
  lines.push("");
  lines.push(`data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`);
  lines.push("");
  lines.push("data: [DONE]");
  lines.push("");
  return lines.join("\n");
};
describe("Agent tool calling", () => {
  it("invokes a registered tool and feeds the result back to the model", async () => {
    const tmp = await makeTmp();
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = new ModelRegistry();
    registry.load({
      models: [{
        id: "m1", label: "Test", tier: "high", contextWindow: 8000,
        costPer1mIn: 0, costPer1mOut: 0,
        providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }],
      }],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill LM", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
    });
    const store = new CheckpointStore({ dir: tmp });
    const { sink, messages, events, getSteps } = makeSink();
    const real = globalThis.fetch;
    let reqNum = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      reqNum++;
      const body = init?.body ? String(init.body) : "";
      if (reqNum === 1) {
        return new Response(toolCallSse("todowrite", ["{\"items\":[{\"id\":\"a\",\"text\":\"alpha\",\"state\":\"in_progress\"}]}"]), {
          status: 200, headers: { "content-type": "text/event-stream" },
        });
      }
      expect(body).toContain("tool_call_id");
      expect(body).toContain("call_abc");
      expect(body).toContain("Todo list updated");
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"tool result processed"}}]}',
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
        enabledTools: new Set(["todo.write"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        autoSessionNotes: false,
        toolContext: { problems: async () => [], problemsFor: async () => [], summaryForFiles: async () => ({ hasErrors: false, hasWarnings: false, text: "" }) },
      });
      await agent.send("demonstrate todo");
      const lastAssistant = messages.filter((m) => m.role === "assistant").pop();
      expect(lastAssistant).toBeDefined();
      expect(lastAssistant?.content).toBe("tool result processed");
      const todo = getSteps().find((s) => s.type === "todo_list");
      expect(todo).toBeDefined();
      expect(todo?.todos?.[0]?.text).toBe("alpha");
      expect(getSteps().some((s) => s.type === "tool")).toBe(false);
      expect(events).toContain("turnStart");
      expect(events).toContain("turnEnd");
      expect(events).toContain("done");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("records a tool message when memory edit rejects an invalid index", async () => {
    const tmp = await makeTmp("arc-agent-memory-");
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = new ModelRegistry();
    registry.load({
      models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
    });
    const { sink } = makeSink();
    const real = globalThis.fetch;
    let reqNum = 0;
    let secondBody = "";
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(toolCallSse("memory", ['{"action":"edit","index":99,"content":"x"}']), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      secondBody = init?.body ? String(init.body) : "";
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"recovered"}}]}',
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
        enabledTools: new Set(["memory"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: {},
      });
      await agent.send("edit memory");
      expect(reqNum).toBe(2);
      expect(secondBody).toContain("Invalid index 99");
      expect(secondBody).toContain("call_abc");
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs).toHaveLength(1);
      expect(toolMsgs[0].content).toContain("Invalid index 99");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("records a tool error when a pseudo-tool throws instead of aborting the turn", async () => {
    const tmp = await makeTmp("arc-agent-pseudothrow-");
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = new ModelRegistry();
    registry.load({
      models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
    });
    const { sink } = makeSink();
    const real = globalThis.fetch;
    let reqNum = 0;
    globalThis.fetch = (async () => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(toolCallSse("skill", ['{"name":"broken"}']), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"continued"}}]}',
        "",
        'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const skillRegistry = {
        get: () => ({ name: "broken", scripts: [], references: [], assets: [] }),
        list: () => [],
        readBody: async () => { throw new Error("boom"); },
      };
      const agent = new Agent(registry, new CheckpointStore({ dir: tmp }), sink, {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["skill"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: { skillRegistry } as unknown as ToolContext,
      });
      await agent.send("load skill");
      expect(reqNum).toBe(2);
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs).toHaveLength(1);
      expect(toolMsgs[0].content).toContain("Tool error: boom");
      expect(agent.getMessages().filter((m) => m.role === "assistant" && m.content === "continued")).toHaveLength(1);
    } finally {
      globalThis.fetch = real;
    }
  });
});