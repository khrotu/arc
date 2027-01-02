import { afterEach, describe, it, expect } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  DEFAULT_APPROVALS,
  PRESETS,
  initSession,
  resolveApproval,
  resolvePreset,
  loadApprovalsMemory,
  saveApprovalPrefix,
  type ApprovalsConfig,
} from "../src/approvals";
import { getWorkspaceArcDir } from "../src/arc-dir";
import { Agent, type AgentEventSink } from "../src/agent/agent";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
const roots: string[] = [];
afterEach(async () => {
  const dirs = roots.splice(0);
  await Promise.all(dirs.flatMap((root) => [
    fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
    fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  ]));
});
async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
function toolCallSse(name: string, args: string): string {
  return [
    `data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}`,
    "",
    `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`,
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{"content":"done"}}]}',
    "",
    'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");
}
function makeRegistry(): ModelRegistry {
  const registry = new ModelRegistry();
  registry.load({
    models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
    providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
  });
  return registry;
}
describe("resolvePreset", () => {
  it("resolves known presets and falls back to dev for prototype keys", () => {
    expect(resolvePreset("readonly")).toEqual(PRESETS.readonly);
    expect(resolvePreset("toString" as never)).toEqual(PRESETS.dev);
    expect(resolvePreset("bogus" as never)).toEqual(PRESETS.dev);
  });
});
describe("approval policy", () => {
  it("auto-approves checkpoint.revert in allowlist mode only", () => {
    const session = initSession();
    session.autoApproveMode = "allowlist";
    expect(resolveApproval(DEFAULT_APPROVALS, session, "none", { toolName: "checkpoint.revert" })).toBe("auto");
    session.autoApproveMode = "safe";
    expect(resolveApproval(DEFAULT_APPROVALS, session, "none", { toolName: "checkpoint.revert" })).toBe("ask");
  });
  it("applies browser and MCP tool overrides at the intended auto-approve levels", () => {
    const safe = { ...initSession(), autoApproveMode: "safe" as const };
    const allowlist = { ...initSession(), autoApproveMode: "allowlist" as const };
    expect(resolveApproval(DEFAULT_APPROVALS, safe, "browser", { toolName: "browser.evaluate" })).toBe("ask");
    expect(resolveApproval(DEFAULT_APPROVALS, allowlist, "browser", { toolName: "browser.evaluate" })).toBe("auto");
    expect(resolveApproval(DEFAULT_APPROVALS, safe, "code.execute", { toolName: "browser.runCode" })).toBe("ask");
    expect(resolveApproval(DEFAULT_APPROVALS, allowlist, "code.execute", { toolName: "browser.runCode" })).toBe("auto");
    expect(resolveApproval(DEFAULT_APPROVALS, safe, "mcp.configure", { toolName: "mcp.toggle" })).toBe("auto");
    expect(resolveApproval(DEFAULT_APPROVALS, safe, "mcp.configure", { toolName: "mcp.create" })).toBe("ask");
    expect(resolveApproval(DEFAULT_APPROVALS, allowlist, "mcp.configure", { toolName: "mcp.create" })).toBe("auto");
  });
  it("consults MCP per-server then default before generic auto-approval", () => {
    const safe = { ...initSession(), autoApproveMode: "safe" as const };
    const allowlist = { ...initSession(), autoApproveMode: "allowlist" as const };
    const config: ApprovalsConfig = { ...DEFAULT_APPROVALS, mcp: { default: "ask", perServer: { fs: "auto", locked: "ask" } } };
    expect(resolveApproval(config, safe, "mcp", { mcpServer: "fs" })).toBe("auto");
    expect(resolveApproval(config, safe, "mcp", { mcpServer: "locked" })).toBe("ask");
    expect(resolveApproval(config, allowlist, "mcp", { mcpServer: "locked" })).toBe("ask");
    expect(resolveApproval(config, safe, "mcp", { mcpServer: "unknown" })).toBe("ask");
    expect(resolveApproval(config, safe, "mcp")).toBe("ask");
    const autoDefault: ApprovalsConfig = { ...DEFAULT_APPROVALS, mcp: { default: "auto", perServer: { locked: "ask" } } };
    expect(resolveApproval(autoDefault, safe, "mcp", { mcpServer: "other" })).toBe("auto");
    expect(resolveApproval(autoDefault, allowlist, "mcp")).toBe("auto");
    expect(resolveApproval(autoDefault, safe, "mcp", { mcpServer: "locked" })).toBe("ask");
  });
  it("lets taskOverride override MCP server config and keeps off/all precedence", () => {
    const base: ApprovalsConfig = { ...DEFAULT_APPROVALS, mcp: { default: "auto", perServer: { fs: "auto" } } };
    const safe = { ...initSession(), autoApproveMode: "safe" as const };
    const override: ApprovalsConfig = { ...DEFAULT_APPROVALS, mcp: { default: "ask", perServer: { fs: "ask", other: "auto" } } };
    const task = { ...safe, taskOverride: override };
    expect(resolveApproval(base, task, "mcp", { mcpServer: "fs" })).toBe("ask");
    expect(resolveApproval(base, task, "mcp", { mcpServer: "other" })).toBe("auto");
    const off = initSession();
    expect(resolveApproval(base, off, "mcp", { mcpServer: "fs" })).toBe("ask");
    expect(resolveApproval(base, { ...off, taskOverride: override }, "mcp", { mcpServer: "other" })).toBe("ask");
    const all = { ...initSession(), autoApproveMode: "all" as const };
    expect(resolveApproval(base, { ...all, taskOverride: override }, "mcp", { mcpServer: "fs" })).toBe("auto");
  });
  it("handles missing or partial MCP config defensively", () => {
    const safe = { ...initSession(), autoApproveMode: "safe" as const };
    const partial = { ...DEFAULT_APPROVALS, mcp: { perServer: {} } } as unknown as ApprovalsConfig;
    expect(resolveApproval(DEFAULT_APPROVALS, { ...safe, taskOverride: partial }, "mcp", { mcpServer: "fs" })).toBe("auto");
    const missing = { ...DEFAULT_APPROVALS } as Partial<ApprovalsConfig>;
    delete missing.mcp;
    expect(resolveApproval(DEFAULT_APPROVALS, { ...safe, taskOverride: missing as ApprovalsConfig }, "mcp")).toBe("auto");
    const invalid = { ...DEFAULT_APPROVALS, mcp: { default: "bogus", perServer: { bad: "weird", fs: "auto" } } } as unknown as ApprovalsConfig;
    expect(resolveApproval(invalid, safe, "mcp", { mcpServer: "bad" })).toBe("auto");
    expect(resolveApproval(invalid, safe, "mcp", { mcpServer: "fs" })).toBe("auto");
  });
  it("classifies external writes and honors taskOverride", () => {
    const root = path.join(os.tmpdir(), "arc-approval-root");
    const outside = path.join(os.tmpdir(), "arc-approval-outside.txt");
    const safe = { ...initSession(), autoApproveMode: "safe" as const };
    const allowlist = { ...initSession(), autoApproveMode: "allowlist" as const };
    expect(resolveApproval(DEFAULT_APPROVALS, safe, "write.local", { toolName: "file.write", filePath: outside, workspaceRoot: root })).toBe("ask");
    expect(resolveApproval(DEFAULT_APPROVALS, allowlist, "write.external", { toolName: "file.write", filePath: outside, workspaceRoot: root })).toBe("auto");
    const override: ApprovalsConfig = { ...DEFAULT_APPROVALS, "write.external": "auto" };
    const task = { ...safe, taskOverride: override };
    expect(resolveApproval(DEFAULT_APPROVALS, task, "write.local", { toolName: "file.write", filePath: outside, workspaceRoot: root })).toBe("auto");
    const execTask = { ...safe, taskOverride: { ...DEFAULT_APPROVALS, "code.execute": "auto" as const } };
    expect(resolveApproval(DEFAULT_APPROVALS, execTask, "code.execute")).toBe("auto");
  });
  it("treats protected config paths case-insensitively", () => {
    const root = path.join(os.tmpdir(), "arc-p2-approvals");
    const config = { preset: "dev" } as ApprovalsConfig;
    const session = { ...initSession(), autoApproveMode: "safe" as const };
    const decide = (filePath: string) => resolveApproval(config, session, "write.local", { toolName: "file.edit", filePath, workspaceRoot: root });
    expect(decide("AGENTS.MD")).toBe("ask");
    expect(decide(".VSCODE/settings.json")).toBe("ask");
    expect(decide("src/normal.ts")).toBe("auto");
  });
  it("rejects prefix-allowlist matches for chained commands but keeps exact matches", () => {
    const root = path.join(os.tmpdir(), "arc-p2-approvals");
    const config = { preset: "dev" } as ApprovalsConfig;
    const session = {
      ...initSession(),
      autoApproveMode: "safe" as const,
      commandPrefixMemory: [{ prefix: "git status", createdAt: "" }],
      sessionCommandAllowlist: ["git log"],
    };
    const decide = (command: string) => resolveApproval(config, session, "shell.other", { toolName: "shell.run", command, workspaceRoot: root });
    expect(decide("git status")).toBe("auto");
    expect(decide("git status -s")).toBe("auto");
    expect(decide("  git status -s  ")).toBe("auto");
    expect(decide("git log")).toBe("auto");
    expect(decide("git log -1")).toBe("auto");
    for (const command of [
      "git status && rm -rf /",
      "git status; rm -rf /",
      "git status\nrm -rf /",
      "git status || rm -rf /",
      "git status | sh",
      "git status `rm -rf /`",
      "git status $(rm -rf /)",
      "git log && rm -rf /",
    ]) {
      expect(decide(command)).toBe("ask");
    }
    const exactSession = { ...initSession(), autoApproveMode: "safe" as const, sessionCommandAllowlist: ["git status && echo ok"] };
    expect(resolveApproval(config, exactSession, "shell.other", { toolName: "shell.run", command: "git status && echo ok" })).toBe("auto");
  });
});
describe("approvals memory", () => {
  it("filters malformed approvals memory entries and serializes concurrent saves", async () => {
    const root = await tempDir("arc-p2-appr-");
    const dir = getWorkspaceArcDir(root);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "approvals.json"), JSON.stringify([
      { prefix: "git ", createdAt: "2026-01-01T00:00:00.000Z" },
      5,
      { prefix: 123, createdAt: "x" },
      { prefix: "", createdAt: "x" },
      { prefix: "npm", createdAt: 1 },
    ]), "utf-8");
    expect(await loadApprovalsMemory(root)).toEqual([{ prefix: "git ", createdAt: "2026-01-01T00:00:00.000Z" }]);
    await Promise.all([
      saveApprovalPrefix(root, "pnpm "),
      saveApprovalPrefix(root, "node "),
      saveApprovalPrefix(root, "git "),
    ]);
    const all = (await loadApprovalsMemory(root)).map((e) => e.prefix).sort();
    expect(all).toEqual(["git ", "node ", "pnpm "]);
  });
  it("returns an empty list for missing or malformed memory files", async () => {
    const root = await tempDir("arc-p2-appr-bad-");
    expect(await loadApprovalsMemory(root)).toEqual([]);
    const dir = getWorkspaceArcDir(root);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "approvals.json"), "{bad", "utf-8");
    expect(await loadApprovalsMemory(root)).toEqual([]);
    await fs.writeFile(path.join(dir, "approvals.json"), JSON.stringify({ prefix: "git" }), "utf-8");
    expect(await loadApprovalsMemory(root)).toEqual([]);
  });
});
describe("agent approval integration", () => {
  it("honors auto-approve mode for subagent.spawn", async () => {
    const tmp = await tempDir("arc-approve-sub-");
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = makeRegistry();
    const sink: AgentEventSink = {
      message: () => {}, steps: () => {}, turnStart: () => {}, turnEnd: () => {}, usage: () => {},
      handoff: () => {}, todo: () => {}, clarification: () => {}, done: () => {}, error: () => {}, compaction: () => {},
      guidance: () => {},
    };
    const real = globalThis.fetch;
    let reqNum = 0;
    globalThis.fetch = (async () => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(toolCallSse("subagent.spawn", JSON.stringify({ name: "helper", instructions: "do work", modelId: "missing-model" })), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"done"}}]}',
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
        enabledTools: new Set(["subagent.spawn"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        toolContext: {},
      });
      agent.setAutoApproveMode("all");
      await agent.send("delegate");
      expect(reqNum).toBe(2);
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs.length).toBe(1);
      expect(toolMsgs[0].content).toContain("missing-model");
      expect(toolMsgs[0].content).not.toContain("denied");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("records a tool message when checkpoint.revert approval is denied", async () => {
    const tmp = await tempDir("arc-approve-cprevert-");
    caps.markUnsupported("p1:krill-code-1", "responses");
    const registry = makeRegistry();
    const sink: AgentEventSink = {
      message: () => {}, steps: () => {}, turnStart: () => {}, turnEnd: () => {}, usage: () => {},
      handoff: () => {}, todo: () => {}, clarification: () => {}, done: () => {}, error: () => {}, compaction: () => {},
      guidance: () => {},
    };
    const real = globalThis.fetch;
    let reqNum = 0;
    let secondBody = "";
    globalThis.fetch = (async (_url: string | URL | Request, init?: { body?: unknown }) => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(toolCallSse("checkpoint.revert", '{"turnId":"abc"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      secondBody = init?.body ? String(init.body) : "";
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"done"}}]}',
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
        enabledTools: new Set(["checkpoint.revert"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: tmp,
        toolContext: {},
        approveShell: async () => false,
      });
      await agent.send("revert");
      expect(reqNum).toBe(2);
      expect(secondBody).toContain("Checkpoint restore denied by user.");
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs.length).toBe(1);
      expect(toolMsgs[0].content).toContain("Checkpoint restore denied by user.");
    } finally {
      globalThis.fetch = real;
    }
  });
});