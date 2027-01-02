import { afterEach, describe, it, expect } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runHooks, runPreWriteHooks, runPostEditHooks, type HookEntry, type PreWriteHook, type PostEditHook } from "../src/hooks/hooks";
import { getWorkspaceArcDir } from "../src/arc-dir";
import { Agent, type AgentEventSink } from "../src/agent/agent";
import { ModelRegistry } from "../src/routing/registry";
import { CheckpointStore } from "../src/checkpoint/store";
import { ModeRegistry } from "../src/modes/index";
import { caps } from "../src/providers/capability-tracker";
import type { ChatMessage } from "../src/protocol/protocol";
import { rmWithRetry } from "./util/helpers";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rmWithRetry(root);
    await rmWithRetry(getWorkspaceArcDir(root));
  }
});
async function setup(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}
async function writeConfig(root: string, cfg: { hooks?: HookEntry[]; preWrite?: PreWriteHook[]; postEdit?: PostEditHook[] }): Promise<void> {
  const dir = getWorkspaceArcDir(root);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "hooks.json"), JSON.stringify(cfg), "utf-8");
}
async function script(root: string, name: string, body: string): Promise<void> {
  await fs.writeFile(path.join(root, name), body, "utf-8");
}
const decisionScript = (decision: unknown): string => `console.log(${JSON.stringify(JSON.stringify(decision))});`;
describe("runHooks decisions", () => {
  it("passes through allow with modifiedArgs, ask, and contextMessage decisions", async () => {
    const root = await setup("arc-hooks-");
    await script(root, "allow.cjs", decisionScript({ decision: "allow", modifiedArgs: { path: "safe.txt" } }));
    await script(root, "ask.cjs", decisionScript({ decision: "ask", message: "confirm?" }));
    await script(root, "ctx.cjs", decisionScript({ decision: "allow", contextMessage: "extra context" }));
    await writeConfig(root, {
      hooks: [
        { event: "pre.tool", command: "node allow.cjs", matchers: { tool: "file.edit" } },
        { event: "pre.tool", command: "node ask.cjs", matchers: { tool: "shell.run" } },
        { event: "user.submit", command: "node ctx.cjs" },
      ],
    });
    expect(await runHooks({ event: "pre.tool", tool: "file.edit", workspaceRoot: root })).toEqual([
      { decision: "allow", modifiedArgs: { path: "safe.txt" } },
    ]);
    expect(await runHooks({ event: "pre.tool", tool: "shell.run", workspaceRoot: root })).toEqual([
      { decision: "ask", message: "confirm?" },
    ]);
    expect(await runHooks({ event: "user.submit", workspaceRoot: root })).toEqual([
      { decision: "allow", contextMessage: "extra context" },
    ]);
  });
  it("denies unknown decisions and invalid JSON", async () => {
    const root = await setup("arc-hooks-bad-");
    await script(root, "unknown.cjs", decisionScript({ decision: "maybe" }));
    await script(root, "invalid.cjs", "process.stdout.write('not json');\n");
    await writeConfig(root, {
      hooks: [
        { event: "pre.tool", command: "node unknown.cjs" },
        { event: "post.tool", command: "node invalid.cjs" },
      ],
    });
    const unknown = await runHooks({ event: "pre.tool", tool: "file.read", workspaceRoot: root });
    expect(unknown).toHaveLength(1);
    expect(unknown[0].decision).toBe("deny");
    expect(unknown[0].message).toContain("unknown decision");
    const invalid = await runHooks({ event: "post.tool", tool: "file.read", workspaceRoot: root });
    expect(invalid).toHaveLength(1);
    expect(invalid[0].decision).toBe("deny");
    expect(invalid[0].message).toContain("invalid JSON");
  });
  it("short-circuits after deny and swallows non-pre.tool failures", async () => {
    const root = await setup("arc-hooks-deny-");
    const marker = path.join(root, "second-ran.txt");
    await script(root, "first.cjs", decisionScript({ decision: "deny", message: "first" }));
    await script(root, "second.cjs", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");\n${decisionScript({ decision: "deny", message: "second" })}`);
    await script(root, "fail.cjs", "process.stderr.write('boom'); process.exit(1);\n");
    await writeConfig(root, {
      hooks: [
        { event: "pre.tool", command: "node first.cjs" },
        { event: "pre.tool", command: "node second.cjs" },
        { event: "post.tool", command: "node fail.cjs" },
      ],
    });
    const decisions = await runHooks({ event: "pre.tool", tool: "file.read", workspaceRoot: root });
    expect(decisions).toEqual([{ decision: "deny", message: "first" }]);
    await expect(fs.stat(marker)).rejects.toThrow();
    expect(await runHooks({ event: "post.tool", tool: "file.read", workspaceRoot: root })).toEqual([]);
  });
  it("matches mode and legacy model-tier matchers", async () => {
    const root = await setup("arc-hooks-match-");
    await script(root, "match.cjs", decisionScript({ decision: "allow", contextMessage: "matched" }));
    await script(root, "skip.cjs", decisionScript({ decision: "deny", message: "should not run" }));
    await writeConfig(root, {
      hooks: [
        { event: "notification", command: "node match.cjs", matchers: { mode: "plan", modelTier: "free" } },
        { event: "notification", command: "node skip.cjs", matchers: { tool: "shell.run" } },
      ],
    });
    const hit = await runHooks({ event: "notification", workspaceRoot: root, mode: "plan", modelTier: "low" });
    expect(hit).toEqual([{ decision: "allow", contextMessage: "matched" }]);
    const miss = await runHooks({ event: "notification", workspaceRoot: root, mode: "code", modelTier: "low" });
    expect(miss).toEqual([]);
  });
  it("fails closed for pre.tool hook failures only", async () => {
    const root = await setup("arc-hooks-fail-");
    await script(root, "fail.cjs", "process.stderr.write('boom'); process.exit(1);\n");
    await writeConfig(root, {
      hooks: [
        { event: "pre.tool", command: "node fail.cjs" },
        { event: "post.tool", command: "node fail.cjs" },
      ],
    });
    const pre = await runHooks({ event: "pre.tool", tool: "file.read", workspaceRoot: root });
    expect(pre).toHaveLength(1);
    expect(pre[0].decision).toBe("deny");
    expect(pre[0].message).toContain("Pre-tool hook failed closed");
    expect(await runHooks({ event: "post.tool", tool: "file.read", workspaceRoot: root })).toEqual([]);
  });
  it("prefers command_windows on win32 and command elsewhere", async () => {
    const root = await setup("arc-hooks-win-");
    await script(root, "posix.cjs", decisionScript({ decision: "allow", contextMessage: "posix" }));
    await script(root, "win.cjs", decisionScript({ decision: "allow", contextMessage: "win" }));
    await writeConfig(root, {
      hooks: [{ event: "stop", command: "node posix.cjs", command_windows: "node win.cjs" }],
    });
    const decisions = await runHooks({ event: "stop", workspaceRoot: root });
    expect(decisions[0].contextMessage).toBe(process.platform === "win32" ? "win" : "posix");
  });
});
describe("post-edit hooks", () => {
  it("runs in the edited file's directory with relative paths", async () => {
    const root = await setup("arc-posthook-cwd-");
    await fs.mkdir(path.join(root, "sub"), { recursive: true });
    await fs.writeFile(path.join(root, "sub", "a.txt"), "x", "utf-8");
    await writeConfig(root, {
      postEdit: [{ type: "command", command: "node -e \"process.stdout.write(process.cwd())\"", glob: "sub/*.txt", label: "cwdcheck" }],
    });
    const r = await runPostEditHooks(path.join("sub", "a.txt"), root);
    const expected = path.resolve(root, "sub").toLowerCase().replace(/\\/g, "/");
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ").toLowerCase().replace(/\\/g, "/")).toContain(expected);
  });
  it("records failing command hooks as errors and returns ok false", async () => {
    const root = await setup("arc-posthook-fail-");
    await script(root, "fail.cjs", "process.stderr.write('lint exploded'); process.exit(2);\n");
    await fs.writeFile(path.join(root, "a.txt"), "x", "utf-8");
    await writeConfig(root, {
      postEdit: [
        { type: "command", command: "node fail.cjs", label: "lint" },
        { type: "command", command: "node missing-script-xyz.cjs", label: "missing" },
      ],
    });
    const r = await runPostEditHooks("a.txt", root);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain('Post-edit hook "lint" failed');
    expect(r.errors.join(" ")).toContain("lint exploded");
    expect(r.errors.join(" ")).toContain('Post-edit hook "missing" failed');
    expect(r.warnings).toEqual([]);
  });
  it("keeps successful hook stdout and stderr as warnings", async () => {
    const root = await setup("arc-posthook-ok-");
    await script(root, "ok.cjs", "process.stdout.write('formatted'); process.stderr.write('notice');\n");
    await fs.writeFile(path.join(root, "a.txt"), "x", "utf-8");
    await writeConfig(root, { postEdit: [{ type: "command", command: "node ok.cjs", label: "ok" }] });
    const r = await runPostEditHooks("a.txt", root);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ")).toContain("[ok] formatted");
    expect(r.warnings.join(" ")).toContain("[ok] notice");
  });
  it("reports malformed globs as errors and skips those hooks", async () => {
    const root = await setup("arc-posthook-badglob-");
    const marker = path.join(root, "bad-marker.txt");
    await script(root, "mark.cjs", `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    await fs.writeFile(path.join(root, "a.txt"), "x", "utf-8");
    await writeConfig(root, {
      postEdit: [
        { type: "command", command: "node mark.cjs", glob: "src/[bad", label: "unclosed" },
        { type: "command", command: "node mark.cjs", glob: "src/{a,b", label: "unbalanced" },
        { type: "command", command: "node mark.cjs", glob: "", label: "empty" },
        { type: "command", command: "node mark.cjs", glob: "src/\0bad", label: "nul" },
      ],
    });
    const r = await runPostEditHooks("a.txt", root);
    expect(r.ok).toBe(false);
    expect(r.errors).toHaveLength(4);
    for (const e of r.errors) expect(e).toContain("Invalid post-edit hook glob");
    expect(r.errors.join(" ")).toContain("unclosed character class");
    expect(r.errors.join(" ")).toContain("unbalanced brace");
    expect(r.errors.join(" ")).toContain("empty or invalid pattern");
    await expect(fs.stat(marker)).rejects.toThrow();
  });
  it("keeps valid braced and escaped globs working", async () => {
    const root = await setup("arc-posthook-goodglob-");
    const bracedMarker = path.join(root, "braced.txt");
    const escapedMarker = path.join(root, "escaped.txt");
    await script(root, "braced.cjs", `require("fs").writeFileSync(${JSON.stringify(bracedMarker)}, "ran");\n`);
    await script(root, "escaped.cjs", `require("fs").writeFileSync(${JSON.stringify(escapedMarker)}, "ran");\n`);
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), "x", "utf-8");
    await fs.writeFile(path.join(root, "src", "[x].ts"), "x", "utf-8");
    await writeConfig(root, {
      postEdit: [
        { type: "command", command: "node ../braced.cjs", glob: "src/{a,b}.ts", label: "braced" },
        { type: "command", command: "node ../escaped.cjs", glob: "src/\\[x\\].ts", label: "escaped" },
      ],
    });
    const braced = await runPostEditHooks(path.join("src", "a.ts"), root);
    expect(braced.errors).toEqual([]);
    expect(await fs.readFile(bracedMarker, "utf-8")).toBe("ran");
    await expect(fs.stat(escapedMarker)).rejects.toThrow();
    const escaped = await runPostEditHooks(path.join("src", "[x].ts"), root);
    expect(escaped.errors).toEqual([]);
    expect(await fs.readFile(escapedMarker, "utf-8")).toBe("ran");
  });
  it("skips hooks whose glob does not match and runs those that do", async () => {
    const root = await setup("arc-posthook-glob-");
    const marker = path.join(root, "marker.txt");
    await script(root, "mark.cjs", `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.ts"), "x", "utf-8");
    await writeConfig(root, {
      postEdit: [{ type: "command", command: `node ${JSON.stringify(path.join(root, "mark.cjs"))}`, glob: "src/*.ts", label: "mark" }],
    });
    const skipped = await runPostEditHooks("other.md", root);
    expect(skipped.ok).toBe(true);
    await expect(fs.stat(marker)).rejects.toThrow();
    const ran = await runPostEditHooks(path.join("src", "a.ts"), root);
    expect(ran.ok).toBe(true);
    expect(await fs.readFile(marker, "utf-8")).toBe("ran");
  });
});
describe("pre-write custom hooks", () => {
  it("pipes content via stdin and ARC_FILE to custom commands", async () => {
    const root = await setup("arc-prewrite-cmd-");
    await script(root, "check.cjs", [
      "let s = '';",
      "process.stdin.on('data', (d) => { s += d; });",
      "process.stdin.on('end', () => {",
      "  if (!process.env.ARC_FILE || !process.env.ARC_FILE.endsWith('a.ts')) { process.stderr.write('bad env'); process.exit(3); }",
      "  if (s.includes('BAD')) { process.stderr.write('bad content'); process.exit(1); }",
      "  process.stdout.write('checked ok');",
      "});",
    ].join("\n"));
    await writeConfig(root, { preWrite: [{ type: "custom", command: "node check.cjs" }] });
    const bad = await runPreWriteHooks("a.ts", "BAD content", root);
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(" ")).toContain("Pre-write hook");
    expect(bad.errors.join(" ")).toContain("bad content");
    const good = await runPreWriteHooks("a.ts", "fine content", root);
    expect(good.ok).toBe(true);
    expect(good.errors).toEqual([]);
    expect(good.warnings.join(" ")).toContain("checked ok");
  });
});
describe("pre.tool hooks for pseudo-tools", () => {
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
  it("runs pre.tool hooks for pseudo-tools like memory", async () => {
    const root = await setup("arc-hooks-memory-");
    caps.markUnsupported("p1:krill-code-1", "responses");
    await fs.writeFile(path.join(root, "deny-hook.cjs"), "console.log(JSON.stringify({ decision: 'deny', message: 'blocked by pre.tool hook' }));\n", "utf-8");
    await writeConfig(root, {
      hooks: [{ event: "pre.tool", command: "node deny-hook.cjs", matchers: { tool: "memory" }, timeout_sec: 10 }],
    });
    const registry = new ModelRegistry();
    registry.load({
      models: [{ id: "m1", label: "Test", tier: "high", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [{ id: "p1", kind: "openai-compatible", priority: 0, remoteModel: "krill-code-1" }] }],
      providers: [{ id: "p1", kind: "openai-compatible", label: "Krill", enabled: true, baseUrl: "https://api.deepseek.com/v1" }],
    });
    const messages: ChatMessage[] = [];
    const sink: AgentEventSink = {
      message: (m) => messages.push(m), steps: () => {}, turnStart: () => {}, turnEnd: () => {}, usage: () => {},
      handoff: () => {}, todo: () => {}, clarification: () => {}, done: () => {}, error: () => {}, compaction: () => {},
      guidance: () => {},
    };
    const real = globalThis.fetch;
    let reqNum = 0;
    globalThis.fetch = (async () => {
      reqNum++;
      if (reqNum === 1) {
        return new Response(toolCallSse("memory", '{"action":"list"}'), { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response([
        'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"blocked"}}]}',
        "",
        'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const agent = new Agent(registry, new CheckpointStore({ dir: root }), sink, {
        isMain: true,
        systemPrompt: "test",
        enabledTools: new Set(["memory"]),
        mode: "code",
        modeRegistry: new ModeRegistry(),
        workspaceRoot: root,
        toolContext: {},
      });
      await agent.send("list memory");
      const toolMsgs = agent.getMessages().filter((m) => m.role === "tool");
      expect(toolMsgs.length).toBe(1);
      expect(toolMsgs[0].content).toContain("blocked by pre.tool hook");
      expect(messages.length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = real;
    }
  });
});