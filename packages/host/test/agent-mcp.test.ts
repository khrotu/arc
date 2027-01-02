import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Agent, type AgentEventSink } from "../src/agent/agent";
import type { ToolContext } from "../src/agent/tools";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
import { getWorkspaceArcDir } from "../src/arc-dir";
const roots: string[] = [];
const originalFetch = globalThis.fetch;
async function makeTmp(prefix: string): Promise<string> {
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
function toolCallSse(name: string, args: string): string {
  return [
    `data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}`,
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{"content":"done"}}]}',
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");
}
function finalSse(text: string): string {
  return [
    `data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"${text}"}}]}`,
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");
}
function makeRegistry(): ModelRegistry {
  caps.markUnsupported("p1:krill-code-1", "responses");
  const registry = new ModelRegistry();
  registry.load({
    models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
    providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
  });
  return registry;
}
function makeSink(turnStart?: (id: string) => void): AgentEventSink {
  return {
    message: () => {},
    steps: () => {},
    turnStart: (id) => { turnStart?.(id); },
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
}
describe("Agent individual MCP tools", () => {
  it("allows individual MCP tool calls when the mode permits mcp.call", async () => {
    const tmp = await makeTmp("arc-agent-mcp-");
    const registry = makeRegistry();
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(init?.body ? String(init.body) : "");
      if (bodies.length === 1) return new Response(toolCallSse("tool.search", '{"query":"mcp call"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      if (bodies.length === 2) return new Response(toolCallSse("mcp__fs__read", '{"path":"a.txt"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      return new Response(finalSse("finished"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const mcp = {
        listTools: () => [{ server: "fs", name: "read", description: "Read a file", inputSchema: { type: "object", properties: {} } }],
        call: async (server: string, tool: string, args: Record<string, unknown>) => ({ ok: true, output: `${server}.${tool}:${String(args.path)}` }),
      } as unknown as NonNullable<ToolContext["mcp"]>;
      const agent = new Agent(registry, new CheckpointStore({ dir: tmp }), makeSink(), {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["mcp.call"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: { mcp },
      });
      agent.setAutoApproveMode("all");
      await agent.send("read a file");
      expect(bodies).toHaveLength(3);
      expect(bodies[1]).toContain("mcp__fs__read");
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs).toHaveLength(2);
      expect(toolMsgs[1].content).toContain("fs.read:a.txt");
      expect(toolMsgs[1].content).not.toContain("not allowed");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("applies the mcp.call session cap and workspace diff tracking to individual MCP tools", async () => {
    const tmp = await makeTmp("arc-agent-mcpgeneric-");
    const ckpt = await makeTmp("arc-agent-mcpgeneric-ckpt-");
    const registry = makeRegistry();
    let turnId = "";
    let writeTurnId = "";
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(init?.body ? String(init.body) : "");
      if (bodies.length === 1) return new Response(toolCallSse("tool.search", '{"query":"mcp call"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      if (bodies.length === 2 || bodies.length === 3) return new Response(toolCallSse("mcp__fs__write", '{"path":"out.txt"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      return new Response(finalSse("finished"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const prevCap = process.env.ARC_MAX_MCP_CALLS_PER_SESSION;
    process.env.ARC_MAX_MCP_CALLS_PER_SESSION = "1";
    try {
      const mcp = {
        listTools: () => [{ server: "fs", name: "write", description: "Write a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } }],
        call: async (_server: string, _tool: string, args: Record<string, unknown>) => {
          writeTurnId = turnId;
          await fs.writeFile(path.join(tmp, String(args.path)), "written by mcp");
          return { ok: true, output: "wrote" };
        },
      } as unknown as NonNullable<ToolContext["mcp"]>;
      const store = new CheckpointStore({ dir: ckpt });
      const agent = new Agent(registry, store, makeSink((id) => { turnId = id; }), {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["mcp.call"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: { mcp },
      });
      agent.setAutoApproveMode("all");
      await agent.send("write the file");
      expect(bodies).toHaveLength(4);
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs).toHaveLength(3);
      expect(toolMsgs[1].content).toContain("wrote");
      expect(toolMsgs[2].content).toContain("Session cap reached for mcp.call");
      const snap = await store.load(tmp, writeTurnId);
      expect(snap?.changed).toContain("out.txt");
    } finally {
      globalThis.fetch = real;
      if (prevCap === undefined) delete process.env.ARC_MAX_MCP_CALLS_PER_SESSION;
      else process.env.ARC_MAX_MCP_CALLS_PER_SESSION = prevCap;
    }
  });
  it("sends individually discovered MCP tools above the individual cap", async () => {
    const tmp = await makeTmp("arc-agent-mcpdiscover-");
    const registry = makeRegistry();
    const real = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(init?.body ? String(init.body) : "");
      if (bodies.length === 1) return new Response(toolCallSse("tool.search", '{"query":"t40"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      return new Response(finalSse("finished"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const many = Array.from({ length: 41 }, (_, i) => ({ server: "fs", name: `t${i}`, description: `Tool ${i}` }));
      const mcp = {
        listTools: () => many,
        call: async () => ({ ok: true, output: "ok" }),
      } as unknown as NonNullable<ToolContext["mcp"]>;
      const agent = new Agent(registry, new CheckpointStore({ dir: tmp }), makeSink(), {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["mcp.call"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        autoSessionNotes: false,
        toolContext: { mcp },
      });
      await agent.send("find the tool");
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).not.toContain("mcp__fs__t40");
      expect(bodies[1]).toContain("mcp__fs__t40");
    } finally {
      globalThis.fetch = real;
    }
  });
});