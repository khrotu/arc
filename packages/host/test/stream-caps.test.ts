import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { runProcess } from "../src/util/process";
import { Agent } from "../src/agent/agent";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { initSession } from "../src/approvals/engine";
import type { ChatMessage } from "../src/protocol/protocol";
describe("runProcess chunk coalescing", () => {
  it("delivers the full output while coalescing onChunk and capping live text", async () => {
    const seen: string[] = [];
    const r = await runProcess(process.execPath, ["-e", "for (let i = 0; i < 2000; i++) console.log('line-' + i + '-' + 'x'.repeat(20))"], {
      cwd: process.cwd(),
      timeoutMs: 30_000,
      onChunk: (_s, text) => seen.push(text),
    });
    expect(r.ok).toBe(true);
    expect(r.stdout).toContain("line-1999");
    const live = seen.join("");
    expect(live.length).toBeLessThan(r.stdout.length);
    expect(live.length).toBeLessThanOrEqual(8 * 1024 + 200);
  });
  it("still reports small outputs through onChunk", async () => {
    const seen: string[] = [];
    const r = await runProcess(process.execPath, ["-e", "console.log('hi')"], {
      cwd: process.cwd(),
      timeoutMs: 30_000,
      onChunk: (_s, text) => seen.push(text),
    });
    expect(r.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(seen.join("")).toContain("hi");
  });
});
describe("agent transcript caps", () => {
  it("caps archivedMessages growth", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-agent-cap-"));
    const registry = new ModelRegistry();
    registry.load({ models: [], providers: [] });
    const store = new CheckpointStore({ dir: tmp });
    const modes = new ModeRegistry(tmp);
    const sink = {
      message: () => {}, steps: () => {}, turnStart: () => {}, turnEnd: () => {},
      usage: () => {}, handoff: () => {}, todo: () => {}, clarification: () => {},
      done: () => {}, error: () => {}, compaction: () => {}, guidance: () => {},
    };
    const agent = new Agent(registry, store, sink, {
      systemPrompt: "x",
      enabledTools: new Set<string>(),
      workspaceRoot: tmp,
      mode: "code",
      modeRegistry: modes,
      sessionApprovals: initSession(),
      isMain: false,
      toolContext: { root: tmp, workspacePath: tmp, approvalsConfig: { mode: "off" } as never, sessionApprovals: initSession() },
    });
    const internal = agent as unknown as { messages: ChatMessage[]; archivedMessages: ChatMessage[]; capArchivedMessages: () => void; getTranscriptView: () => { messages: readonly ChatMessage[]; archived: readonly ChatMessage[] } };
    for (let i = 0; i < 2500; i++) {
      internal.archivedMessages.push({ id: `m${i}`, role: "user", content: `msg ${i}`, ts: i });
    }
    internal.capArchivedMessages();
    expect(internal.archivedMessages.length).toBeLessThanOrEqual(2000);
    const view = agent.getTranscriptView();
    expect(view.archived).toBe(internal.archivedMessages);
    expect(view.messages).toBe(internal.messages);
  });
});