import { describe, it, expect, vi, afterEach } from "vitest";
import type { ChatMessage, McpTransport } from "@arc/host";
vi.mock("vscode", () => ({}));
import {
  type Session,
  broadcast,
  sessionSnapshot,
  agentContextFromTranscript,
  buildAfterContentFromHunks,
  buildBeforeContentFromHunks,
  classifyError,
  extractTitle,
  interpolateMcpEnv,
  isNewerVersion,
  mcpOAuthSecretKey,
  mcpSecretKey,
  parseDirectProcessCommand,
  releaseNotesUrl,
  roughMessageSize,
  safeTransportSummary,
  scoreMcpServer,
  toolCategory,
} from "../src/extension/ext-utils.ts";
describe("shared chat views", () => {
  it("replays a running chat, then clears completed work and alerts only once", () => {
    const sidebar = vi.fn();
    const panel = vi.fn();
    const session = {
      id: "chat", view: { visible: true, webview: { postMessage: sidebar } },
      messages: [{ id: "user", role: "user", content: "Check search", ts: 1 }],
      steps: [{ id: "test", type: "tool", pending: true, title: "Run tests" }],
      live: { approvals: [], draft: { text: "Follow up" } },
      liveTurn: { userMsgId: "user", turnStarted: true, startTs: 1, prompt: 10, completion: 2, thinking: 0, cost: 0.02 },
    } as unknown as Session;
    broadcast(session, { type: "session/turnStart", turnId: "turn" });
    session.live.partial = { id: "a", text: "Checking", ts: 2 };
    broadcast(session, { type: "approval/request", id: "cmd", description: "Run tests?", kind: "shell" });
    broadcast(session, { type: "session/queue", queued: { id: "q", mode: "queued", text: "Next" } });
    session.panel = { active: true, webview: { postMessage: panel } } as unknown as Session["panel"];
    expect(sessionSnapshot(session, {})).toMatchObject({
      sessionId: "chat", messages: session.messages, steps: session.steps, turnStats: { user: { cost: 0.02 } },
      live: { turnId: "turn", partial: { text: "Checking" }, approvals: [{ id: "cmd" }], queued: { text: "Next" }, draft: { text: "Follow up" } },
    });
    expect(sidebar).toHaveBeenCalledTimes(3);
    broadcast(session, { type: "approval/resolved", id: "cmd" });
    broadcast(session, { type: "session/message", message: { id: "a", role: "assistant", content: "Checked", ts: 2 } });
    expect(session.live.partial).toBeUndefined();
    broadcast(session, { type: "session/turnEnd", turnId: "turn", ok: true });
    expect(session.live.turnId).toBeUndefined();
    expect(session.live.approvals).toEqual([]);
    expect(panel).toHaveBeenLastCalledWith({ type: "session/turnEnd", turnId: "turn", ok: true });
    expect(sidebar).toHaveBeenLastCalledWith({ type: "session/turnEnd", turnId: "turn", ok: true, silent: true });
  });
});
describe("parseDirectProcessCommand", () => {
  it("splits executable and arguments", () => {
    expect(parseDirectProcessCommand("npx -y pkg@1.0")).toEqual({ executable: "npx", args: ["-y", "pkg@1.0"] });
  });
  it("keeps quoted arguments with spaces and empty quoted arguments", () => {
    expect(parseDirectProcessCommand('node "my script.js" --name "a b"')).toEqual({
      executable: "node",
      args: ["my script.js", "--name", "a b"],
    });
    expect(parseDirectProcessCommand('tool "" --empty ""')).toEqual({
      executable: "tool",
      args: ["", "--empty", ""],
    });
  });
  it("handles backslash escapes inside double quotes without escaping single quotes", () => {
    expect(parseDirectProcessCommand('node "a\\"b" "c\\\\d"')).toEqual({ executable: "node", args: ['a"b', "c\\d"] });
    expect(parseDirectProcessCommand("node 'a\\b'")).toEqual({ executable: "node", args: ["a\\b"] });
  });
  it("rejects shell metacharacters and unclosed quotes", () => {
    expect(parseDirectProcessCommand("echo hi && rm -rf /")).toBeUndefined();
    expect(parseDirectProcessCommand("echo 'unclosed")).toBeUndefined();
    expect(parseDirectProcessCommand("echo hi; ls")).toBeUndefined();
    expect(parseDirectProcessCommand("echo $(whoami)")).toBeUndefined();
    expect(parseDirectProcessCommand("   ")).toBeUndefined();
  });
});
describe("extractTitle", () => {
  it("unwraps bold titles without inner spaces", () => {
    expect(extractTitle("**Fix login timeout**")).toBe("Fix login timeout");
    expect(extractTitle("__Fix login timeout__")).toBe("Fix login timeout");
    expect(extractTitle("**Fix login timeout**\n\nExplanation")).toBe("Fix login timeout");
  });
  it("keeps existing star-space and plain/heading formats", () => {
    expect(extractTitle("* Fix login timeout")).toBe("Fix login timeout");
    expect(extractTitle("# Fix login timeout")).toBe("Fix login timeout");
    expect(extractTitle("Fix login timeout")).toBe("Fix login timeout");
  });
  it("rejects leading assistant preamble lines and empty input", () => {
    expect(extractTitle("Here are some options")).toBeNull();
    expect(extractTitle("**Here are some options**")).toBeNull();
    expect(extractTitle("   ")).toBeNull();
  });
});
describe("version helpers", () => {
  it("compares dotted numeric versions", () => {
    expect(isNewerVersion("0.9.0", "0.8.0")).toBe(true);
    expect(isNewerVersion("0.10.0", "0.9.9")).toBe(true);
    expect(isNewerVersion("0.8.0", "0.8.0")).toBe(false);
    expect(isNewerVersion("1.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("0.8.0", "0.9.0")).toBe(false);
  });
  it("builds changelog anchors from release versions", () => {
    expect(releaseNotesUrl("0.8.0")).toBe("http://khrotu.org/arc/changelog#v0-8-0");
  });
});
describe("secret key derivation", () => {
  it("is deterministic and scoped by root, server name, and oauth variant", () => {
    const key = mcpSecretKey("/workspace/a", "github");
    expect(key).toMatch(/^arc\.mcpHeaders\.[0-9a-f]{64}$/);
    expect(mcpSecretKey("/workspace/a", "github")).toBe(key);
    expect(mcpSecretKey("/workspace/b", "github")).not.toBe(key);
    expect(mcpSecretKey("/workspace/a", "other")).not.toBe(key);
    expect(mcpOAuthSecretKey("/workspace/a", "github")).toBe(`${key}.oauth`);
  });
});
describe("scoreMcpServer", () => {
  it("ranks official, packaged, remote entries by metadata when the query is empty", () => {
    const official = { _meta: { "io.modelcontextprotocol.registry/official": { status: "active" } } };
    expect(scoreMcpServer({ name: "a", packages: [{}], remotes: [{}], ...official }, "")).toBe(130);
    expect(scoreMcpServer({ name: "a", packages: [{}] }, "")).toBe(20);
    expect(scoreMcpServer({ name: "a" }, "")).toBe(0);
  });
  it("prefers exact name matches over substring and description matches", () => {
    const exact = scoreMcpServer({ name: "slack" }, "slack");
    const partial = scoreMcpServer({ name: "slack-helper" }, "slack");
    const desc = scoreMcpServer({ name: "chat", description: "slack bridge" }, "slack");
    expect(exact).toBeGreaterThan(partial);
    expect(partial).toBeGreaterThan(desc);
    expect(desc).toBeGreaterThan(0);
  });
});
describe("safeTransportSummary", () => {
  it("never exposes header values, env values, or arguments for http and stdio transports", () => {
    const http = safeTransportSummary({
      type: "http",
      url: "https://mcp.example/server",
      headers: { Authorization: "Bearer super-secret" },
      auth: "oauth",
    });
    expect(http).toEqual({ type: "http", url: "https://mcp.example/server", hasHeaders: true, auth: "oauth" });
    expect(JSON.stringify(http)).not.toContain("super-secret");
    const stdio = safeTransportSummary({
      type: "stdio",
      command: "npx",
      args: ["--token", "secret-arg"],
      env: { API_KEY: "secret-env" },
    });
    expect(stdio).toEqual({ type: "stdio", command: "npx", hasArgs: true, hasEnv: true });
    expect(JSON.stringify(stdio)).not.toContain("secret");
    expect(safeTransportSummary({ type: "sse", url: "https://x", headers: {}, auth: undefined })).toEqual({
      type: "sse",
      url: "https://x",
      hasHeaders: false,
      auth: undefined,
    });
  });
});
describe("interpolateMcpEnv", () => {
  const saved = process.env.ARC_TEST_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.ARC_TEST_TOKEN;
    else process.env.ARC_TEST_TOKEN = saved;
  });
  it("substitutes ${env:NAME} across http url and headers and leaves missing vars empty", () => {
    process.env.ARC_TEST_TOKEN = "tok-123";
    const input: McpTransport = {
      type: "http",
      url: "https://mcp.example/${env:ARC_TEST_TOKEN}",
      headers: { Authorization: "Bearer ${env:ARC_TEST_TOKEN}", "X-Missing": "${env:ARC_TEST_UNSET_XYZ}" },
    };
    const out = interpolateMcpEnv(input);
    expect(out).toEqual({
      type: "http",
      url: "https://mcp.example/tok-123",
      headers: { Authorization: "Bearer tok-123", "X-Missing": "" },
    });
    expect(input.headers?.Authorization).toBe("Bearer ${env:ARC_TEST_TOKEN}");
  });
  it("substitutes stdio command, args, env, and cwd", () => {
    process.env.ARC_TEST_TOKEN = "tok-123";
    const out = interpolateMcpEnv({
      type: "stdio",
      command: "${env:ARC_TEST_TOKEN}",
      args: ["--token=${env:ARC_TEST_TOKEN}", "${env:ARC_TEST_UNSET_XYZ}"],
      env: { TOKEN: "${env:ARC_TEST_TOKEN}" },
      cwd: "/work/${env:ARC_TEST_TOKEN}",
    });
    expect(out).toEqual({
      type: "stdio",
      command: "tok-123",
      args: ["--token=tok-123", ""],
      env: { TOKEN: "tok-123" },
      cwd: "/work/tok-123",
    });
  });
});
describe("agentContextFromTranscript", () => {
  const msg = (role: string, content: string, extra: Record<string, unknown> = {}): ChatMessage =>
    ({ id: `${role}-${content.slice(0, 4)}`, role, content, ts: 1, ...extra }) as unknown as ChatMessage;
  it("drops leading system messages when there is no compaction summary", () => {
    const msgs = [msg("system", "sys"), msg("user", "hello"), msg("assistant", "hi")];
    expect(agentContextFromTranscript(msgs)).toEqual(msgs.slice(1));
  });
  it("keeps only noCompact messages before the last summary and everything from it onward", () => {
    const msgs = [
      msg("system", "sys"),
      msg("user", "kept", { noCompact: true }),
      msg("assistant", "dropped"),
      msg("system", "## Compaction summary of old"),
      msg("user", "older-after-first-summary"),
      msg("system", "## Compaction summary of newer"),
      msg("assistant", "post-summary"),
    ];
    const out = agentContextFromTranscript(msgs);
    expect(out.map((m) => m.content)).toEqual([
      "kept",
      "## Compaction summary of newer",
      "post-summary",
    ]);
  });
});
describe("diff hunk helpers", () => {
  const hunks = [
    { added: false, removed: false, value: "same\n" },
    { added: false, removed: true, value: "-old\n" },
    { added: true, removed: false, value: "+new\n" },
    { added: true, removed: true, value: "~mod\n" },
  ];
  it("builds before content by excluding pure additions", () => {
    expect(buildBeforeContentFromHunks(hunks)).toBe("same\n-old\n~mod\n");
  });
  it("builds after content by excluding pure removals", () => {
    expect(buildAfterContentFromHunks(hunks)).toBe("same\n+new\n~mod\n");
  });
});
describe("classifyError", () => {
  it("returns the first matching category using the documented precedence", () => {
    expect(classifyError("Request aborted after timeout")).toBe("timeout");
    expect(classifyError("HTTP 429 rate limit")).toBe("rate_limit");
    expect(classifyError("401 unauthorized after cancel")).toBe("auth");
    expect(classifyError("Request was aborted")).toBe("aborted");
    expect(classifyError("fetch failed: ECONNREFUSED")).toBe("network");
    expect(classifyError("Unexpected token in JSON")).toBe("malformed");
    expect(classifyError("HTTP 502")).toBe("provider");
    expect(classifyError("something else")).toBeUndefined();
  });
});
describe("roughMessageSize", () => {
  it("estimates strings, primitives, arrays, and nested objects consistently", () => {
    expect(roughMessageSize("abcd")).toBe(4);
    expect(roughMessageSize(42)).toBe(8);
    expect(roughMessageSize(true)).toBe(8);
    expect(roughMessageSize(null)).toBe(0);
    expect(roughMessageSize([ "ab", 1 ])).toBe(2 + 8);
    expect(roughMessageSize({ a: "xy", b: [true] })).toBe(1 + 2 + 1 + 8);
  });
  it("handles circular objects and arrays without throwing", () => {
    const obj: Record<string, unknown> = { a: "xy" };
    obj.self = obj;
    expect(() => roughMessageSize(obj)).not.toThrow();
    expect(roughMessageSize(obj)).toBe(1 + 2 + "self".length);
    const arr: unknown[] = ["ab"];
    arr.push(arr);
    expect(roughMessageSize(arr)).toBe(2);
    expect(Number.isFinite(roughMessageSize(arr))).toBe(true);
    const shared = { k: "v" };
    expect(roughMessageSize([shared, shared])).toBe(1 + 1);
  });
});
describe("toolCategory", () => {
  it("maps tool prefixes and special tool names", () => {
    expect(toolCategory("file.read")).toBe("File");
    expect(toolCategory("lsp.hover")).toBe("Code intelligence");
    expect(toolCategory("syms.find")).toBe("Code intelligence");
    expect(toolCategory("todo.write")).toBe("Session");
    expect(toolCategory("subagent.spawn")).toBe("Orchestration");
    expect(toolCategory("hooks.run")).toBe("Hooks");
    expect(toolCategory("mcp.call")).toBe("MCP");
    expect(toolCategory("unknown.tool")).toBe("Other");
  });
});