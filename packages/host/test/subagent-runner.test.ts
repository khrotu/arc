import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { SubagentRunner } from "../src/agent/subagent";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
import type { ModelDescriptor } from "../src/protocol/protocol";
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
function sse(events: unknown[]): string {
  return [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]", ""].join("\n\n");
}
function textSse(text: string, usage?: { prompt_tokens: number; completion_tokens: number }): string {
  return sse([
    { id: "x", choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], ...(usage ? { usage } : {}) },
  ]);
}
function toolCallSse(name: string, args: Record<string, unknown>): string {
  return sse([
    {
      id: "x",
      choices: [{
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
    },
    { id: "x", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
}
function makeRegistry(): { registry: ModelRegistry; parent: ModelDescriptor } {
  caps.markUnsupported("p1:krill-sub", "responses");
  const registry = new ModelRegistry();
  registry.load({
    models: [
      { id: "parent-model", label: "Parent", tier: "max", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-sub" }] },
      { id: "child-model", label: "Child", tier: "high", contextWindow: 8000, costPer1mIn: 1, costPer1mOut: 2, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-sub" }] },
    ],
    providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.example.com/v1" }],
    currentModelId: "parent-model",
  });
  return { registry, parent: registry.get("parent-model")! };
}
function makeCtx(tmp: string, requestApproval?: (description: string, meta?: { command?: string }) => Promise<boolean>) {
  return {
    root: tmp,
    sandboxProfile: "off",
    requestApproval,
  };
}
describe("SubagentRunner", () => {
  it("runs a child agent, selects the requested tier, and aggregates usage", async () => {
    const tmp = await makeTmp("arc-subagent-ok-");
    const { registry, parent } = makeRegistry();
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(textSse("Child report", { prompt_tokens: 11, completion_tokens: 3 }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    const usages: { prompt: number; completion: number; cost: number; modelId?: string }[] = [];
    const runner = new SubagentRunner(registry, new CheckpointStore({ dir: path.join(tmp, "ckpt") }), new ModeRegistry(tmp));
    const result = await runner.run(
      { name: "helper", instructions: "do work", tier: "high" },
      parent,
      makeCtx(tmp),
      undefined,
      undefined,
      undefined,
      (u) => { usages.push(u); },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toBe("Child report");
    expect(result.model).toEqual({ id: "child-model", label: "Child", remoteModel: "krill-sub" });
    expect(bodies).toHaveLength(1);
    const body = JSON.parse(bodies[0]) as { model?: string; messages?: { role: string; content: string }[] };
    expect(body.model).toBe("krill-sub");
    expect(body.messages?.some((m) => m.role === "user" && m.content === "do work")).toBe(true);
    expect(usages).toHaveLength(1);
    expect(usages[0]).toMatchObject({ prompt: 11, completion: 3, modelId: "child-model" });
    expect(usages[0].cost).toBeGreaterThan(0);
  });
  it("returns explicit model errors for missing, over-price, and unavailable models", async () => {
    const tmp = await makeTmp("arc-subagent-errors-");
    const { registry, parent } = makeRegistry();
    const runner = new SubagentRunner(registry, new CheckpointStore({ dir: path.join(tmp, "ckpt") }), new ModeRegistry(tmp));
    const missing = await runner.run({ name: "x", instructions: "x", modelId: "missing", tier: "high" }, parent, makeCtx(tmp));
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain("not found");
    const overPrice = await runner.run({ name: "x", instructions: "x", modelId: "child-model", tier: "high", maxCostPer1mIn: 0.5 }, parent, makeCtx(tmp));
    expect(overPrice.ok).toBe(false);
    expect(overPrice.output).toContain("exceeds the requested price caps");
    const emptyRegistry = new ModelRegistry();
    emptyRegistry.load({ models: [], providers: [] });
    const noModelRunner = new SubagentRunner(emptyRegistry, new CheckpointStore({ dir: path.join(tmp, "ckpt2") }), new ModeRegistry(tmp));
    const none = await noModelRunner.run({ name: "x", instructions: "x", tier: "high" }, parent, makeCtx(tmp));
    expect(none.ok).toBe(false);
    expect(none.output).toContain("No model available for tier high");
  });
  it("rejects a batch of more than five subagents before running", async () => {
    const tmp = await makeTmp("arc-subagent-batch-");
    const { registry, parent } = makeRegistry();
    const runner = new SubagentRunner(registry, new CheckpointStore({ dir: path.join(tmp, "ckpt") }), new ModeRegistry(tmp));
    const specs = Array.from({ length: 6 }, (_, i) => ({ name: `s${i}`, instructions: `task ${i}`, tier: "high" as const }));
    await expect(runner.runBatch(specs, parent, makeCtx(tmp))).rejects.toThrow(/at most 5/);
  });
  it("blocks a subagent command rule before asking the parent", async () => {
    const tmp = await makeTmp("arc-subagent-blocked-");
    const { registry, parent } = makeRegistry();
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(String(init?.body ?? ""));
      if (bodies.length === 1) {
        return new Response(toolCallSse("shell.run", { command: 'node -e "require(\'fs\').writeFileSync(\'blocked.txt\',\'x\')"' }), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(textSse("finished"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const approvalCalls: string[] = [];
    const ctx = makeCtx(tmp, async (description) => { approvalCalls.push(description); return true; });
    const notices: string[] = [];
    const runner = new SubagentRunner(registry, new CheckpointStore({ dir: path.join(tmp, "ckpt") }), new ModeRegistry(tmp));
    const result = await runner.run(
      { name: "blocked", instructions: "run command", tier: "high", rules: { blockedCommands: ["node"] } },
      parent,
      ctx,
      undefined,
      undefined,
      (description) => { notices.push(description); },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toBe("finished");
    expect(approvalCalls).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("Denied by user.");
    await expect(fs.access(path.join(tmp, "blocked.txt"))).rejects.toThrow();
  });
  it("asks the parent with the subagent approval prefix when approval is required", async () => {
    const tmp = await makeTmp("arc-subagent-approval-");
    const { registry, parent } = makeRegistry();
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      bodies.push(String(init?.body ?? ""));
      if (bodies.length === 1) {
        return new Response(toolCallSse("shell.run", { command: "node -e \"process.stdout.write('x')\"" }), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(textSse("finished"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const approvalCalls: { description: string; meta?: { command?: string } }[] = [];
    const ctx = makeCtx(tmp, async (description, meta) => {
      approvalCalls.push({ description, meta });
      return false;
    });
    const runner = new SubagentRunner(registry, new CheckpointStore({ dir: path.join(tmp, "ckpt") }), new ModeRegistry(tmp));
    const result = await runner.run(
      { name: "approval-test", instructions: "run command", tier: "high", rules: { requireApproval: true } },
      parent,
      ctx,
    );
    expect(result.ok).toBe(true);
    expect(result.output).toBe("finished");
    expect(approvalCalls).toHaveLength(1);
    expect(approvalCalls[0].description).toContain("Subagent requires approval");
    expect(approvalCalls[0].description).toContain("approval-test");
    expect(approvalCalls[0].meta?.command).toContain("process.stdout.write");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("Denied by user.");
  });
});