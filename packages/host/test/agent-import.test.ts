import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { scanAgentImports, importAgentChats, importAgentCredentials, credentialTarget, maskKey, importAgentExtras, groupsToAllowedTools } from "../src/import/import";
import type { ImportedChat } from "../src/import/import";
let home: string;
let chats: ImportedChat[];
function makeSqlite(dbPath: string) {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT)");
  db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, data TEXT, time_created INTEGER)");
  db.exec("CREATE TABLE part (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT, data TEXT)");
  db.exec("CREATE TABLE credential (integration_id TEXT, value TEXT)");
  return db;
}
function kiloSession(db: unknown, sessionId: string, count: number, startTs: number) {
  const d = db as { prepare(sql: string): { run(...p: unknown[]): unknown } };
  for (let i = 0; i < count; i++) {
    const role = i % 2 === 0 ? "user" : "assistant";
    const mid = `${sessionId}-m${i}`;
    const ts = startTs + i * 1000;
    d.prepare("INSERT INTO message (id, session_id, role, data, time_created) VALUES (?, ?, ?, ?, ?)").run(mid, sessionId, role, JSON.stringify({ role }), ts);
    d.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run(mid, sessionId, JSON.stringify({ type: "text", text: `${role} says ${i}` }));
    if (role === "assistant") {
      d.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run(mid, sessionId, JSON.stringify({ type: "reasoning", text: `thinking ${i}` }));
      d.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run(mid, sessionId, JSON.stringify({ type: "tool", callID: `${mid}-call`, tool: i === 1 ? "read" : "glob", state: i === 3 ? { status: "error", input: { pattern: "**/*.ts" }, error: `boom ${i}` } : { status: "completed", input: { filepath: "src/a.ts" }, output: `listing ${i}` } }));
    }
  }
}
beforeAll(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-test-"));
  const appData = path.join(home, "AppData", "Roaming");
  const kilo = makeSqlite(path.join(home, ".local", "share", "kilo", "kilo.db"));
  for (let s = 0; s < 3; s++) kiloSession(kilo, `sess-${s}`, 4, 1700000000000 + s * 100000);
  kilo.prepare("INSERT INTO session (id, title) VALUES (?, ?)").run("sess-0", "Kilo auto-titled chat");
  kilo.prepare("INSERT INTO session (id, title) VALUES (?, ?)").run("sess-1", "New session - 2026-01-01T00:00:00.000Z");
  kilo.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run("kilocode", JSON.stringify({ type: "key", key: "kilo-key-abcdefgh" }));
  kilo.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run("anthropic", JSON.stringify({ type: "oauth", refresh: "r", access: "a", expires: 1 }));
  kilo.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run("openai", JSON.stringify({ type: "key", key: "opencode-oauth-dummy-key" }));
  kilo.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run(null, JSON.stringify({ type: "key", key: "orphan-key-123456" }));
  kilo.close();
  const taskDir = path.join(appData, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "tasks", "task-1");
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: [{ type: "text", text: "hello cline" }], ts: 1700000001000 },
    { role: "assistant", content: [{ type: "text", text: "hi there" }], ts: 1700000002000 },
  ]));
  const taskDir2 = path.join(appData, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "tasks", "task-2");
  fs.mkdirSync(taskDir2, { recursive: true });
  fs.writeFileSync(path.join(taskDir2, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: [{ type: "text", text: "use a tool" }], ts: 1700000003000 },
    { role: "assistant", content: [{ type: "thinking", thinking: "I will read the file" }, { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.txt" } }], ts: 1700000004000 },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "file contents here" }], ts: 1700000005000 },
    { role: "assistant", content: [{ type: "text", text: "The file says hi" }], ts: 1700000006000 },
  ]));
  fs.mkdirSync(path.join(home, ".cline", "data"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cline", "data", "secrets.json"), JSON.stringify({
    "anthropicApiKey": "sk-ant-cline-key-12345678",
    "openRouterApiKey": "sk-or-cline-key-87654321",
    "openAiNativeApiKey": "sk-oai-cline-key-11223344",
    "clineAccountId": "should-be-skipped",
    "awsSessionToken": "should-be-skipped-too",
    "mcpOAuthSecrets": "{}",
    "authNonce": "nope",
  }));
  fs.mkdirSync(path.join(home, ".continue", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(home, ".continue", "sessions", "s1.json"), JSON.stringify({
    sessionId: "cont-1", title: "continue chat",
    history: [{ message: { role: "user", content: "continue q" } }, { message: { role: "assistant", content: "continue a" } }],
  }));
  fs.writeFileSync(path.join(home, ".continue", "sessions", "s2.json"), JSON.stringify({
    sessionId: "cont-2", title: "agent mode chat",
    history: [
      { message: { role: "user", content: [{ type: "text", text: "run ls" }] } },
      { message: { role: "assistant", content: "", toolCalls: [{ id: "call-1", type: "function", function: { name: "ls", arguments: "{\"dirPath\":\"/\"}" } }] } },
      { message: { role: "thinking", content: "I should list files first", reasoning_details: [] } },
      { message: { role: "tool", toolCallId: "call-1", content: "file1\nfile2" } },
      { message: { role: "assistant", content: "", toolCalls: [{ id: "call-2", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }] } },
      { message: { role: "thinking", content: "now I can answer" } },
      { message: { role: "assistant", content: "here is the listing" } },
    ],
  }));
  fs.writeFileSync(path.join(home, ".continue", "sessions", "sessions.json"), JSON.stringify([
    { sessionId: "cont-1", title: "continue chat", dateCreated: "1700000100000" },
    { sessionId: "cont-2", title: "agent mode chat", dateCreated: 1700000200000 },
  ]));
  fs.writeFileSync(path.join(home, ".continue", "config.yaml"), [
    "name: local assistant",
    "models:",
    "  - model: claude-x",
    "    provider: anthropic",
    "    apiKey: sk-continue-key-abcdef",
    "mcpServers:",
    "  - name: cont-mcp",
    "    command: npx",
  ].join("\n"));
  fs.mkdirSync(path.join(home, ".continue", "prompts"), { recursive: true });
  fs.writeFileSync(path.join(home, ".continue", "prompts", "review.md"), ["---", "name: review", "description: review code", "invokable: true", "---", "", "Review this code."].join("\n"));
  fs.mkdirSync(path.join(home, ".continue", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".continue", "rules", "style.md"), ["---", "name: style", "---", "", "Use tabs."].join("\n"));
  fs.mkdirSync(path.join(home, ".continue", "mcpServers"), { recursive: true });
  fs.writeFileSync(path.join(home, ".continue", "mcpServers", "extra.yaml"), ["- name: dir-mcp", "  command: uvx", "  args: [mcp-server]"].join("\n"));
  const opencode = makeSqlite(path.join(home, ".local", "share", "opencode", "opencode.db"));
  kiloSession(opencode, "oc-1", 2, 1700000050000);
  opencode.close();
  fs.mkdirSync(path.join(home, ".local", "share", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "share", "opencode", "auth.json"), JSON.stringify({ "openai": { apiKey: "sk-openai-opencode-9999" } }));
  fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), JSON.stringify({
    mcp: { "oc-mcp": { type: "stdio", command: ["npx", "-y", "srv"], enabled: true } },
    instructions: ["Always use tabs."],
  }));
  fs.mkdirSync(path.join(home, ".config", "opencode", "skill", "oc-skill"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "opencode", "skill", "oc-skill", "SKILL.md"), ["---", "name: oc-skill", "description: oc skill desc", "---", "", "Do oc things."].join("\n"));
  fs.mkdirSync(path.join(home, ".config", "opencode", "command"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "opencode", "command", "ship.md"), "# Ship\nShip it.");
  fs.mkdirSync(path.join(home, ".cline", "data", "settings"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cline", "data", "settings", "cline_mcp_settings.json"), JSON.stringify({
    mcpServers: {
      "cline-mcp": { type: "stdio", command: "npx", args: ["-y", "srv"], env: { T: "1" } },
      "cline-remote": { type: "sse", url: "https://example.com/sse" },
    },
  }));
  fs.mkdirSync(path.join(home, ".cline", "skills", "cline-skill"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cline", "skills", "cline-skill", "SKILL.md"), ["---", "name: cline-skill", "description: cline skill desc", "---", "", "Cline skill body."].join("\n"));
  fs.mkdirSync(path.join(home, ".cline", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cline", "workflows", "deploy.md"), "# Deploy\nDeploy steps.");
  fs.mkdirSync(path.join(home, ".cline", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cline", "rules", "general.md"), "# General\nBe nice.");
  const rooTaskDir = path.join(appData, "Code", "User", "globalStorage", "rooveterinaryinc.roo-cline", "tasks", "roo-task-1");
  fs.mkdirSync(rooTaskDir, { recursive: true });
  fs.writeFileSync(path.join(rooTaskDir, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: [{ type: "text", text: "hello roo" }], ts: 1700000001000 },
    { role: "assistant", content: [{ type: "text", text: "hi roo" }], ts: 1700000002000 },
  ]));
  const rooBase = path.join(appData, "Code", "User", "globalStorage", "rooveterinaryinc.roo-cline");
  fs.mkdirSync(path.join(rooBase, "settings"), { recursive: true });
  fs.writeFileSync(path.join(rooBase, "secrets.json"), JSON.stringify({ openRouterApiKey: "sk-or-roo-key-12345678" }));
  fs.writeFileSync(path.join(rooBase, "settings", "mcp_settings.json"), JSON.stringify({
    mcpServers: { "roo-mcp": { command: "npx", args: ["-y", "roo-srv"] } },
  }));
  fs.writeFileSync(path.join(rooBase, "settings", "custom_modes.yaml"), [
    "customModes:",
    "  - slug: testmode",
    "    name: Test Mode",
    "    roleDefinition: You are a tester.",
    "    groups: [read, edit]",
  ].join("\n"));
  fs.mkdirSync(path.join(home, ".roo", "skills", "roo-skill"), { recursive: true });
  fs.writeFileSync(path.join(home, ".roo", "skills", "roo-skill", "SKILL.md"), ["---", "name: roo-skill", "description: roo skill desc", "---", "", "Roo skill body."].join("\n"));
  fs.mkdirSync(path.join(home, ".roo", "commands"), { recursive: true });
  fs.writeFileSync(path.join(home, ".roo", "commands", "plan.md"), "# Plan\nPlan body.");
  fs.mkdirSync(path.join(home, ".roo", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".roo", "rules", "general.md"), "# Roo rules\nBe helpful.");
  const kiloBase = path.join(appData, "Code", "User", "globalStorage", "kilocode.kilo-code");
  fs.mkdirSync(path.join(kiloBase, "settings"), { recursive: true });
  fs.writeFileSync(path.join(kiloBase, "settings", "mcp_settings.json"), JSON.stringify({
    mcpServers: { "kilo-mcp": { command: "npx", args: ["-y", "kilo-srv"] } },
  }));
  fs.writeFileSync(path.join(kiloBase, "settings", "custom_modes.yaml"), JSON.stringify({
    customModes: [{ slug: "kilomode", name: "Kilo Mode", roleDefinition: "You are kilo.", groups: ["read"] }],
  }));
  fs.mkdirSync(path.join(home, ".kilo", "skills", "kilo-skill"), { recursive: true });
  fs.writeFileSync(path.join(home, ".kilo", "skills", "kilo-skill", "SKILL.md"), ["---", "name: kilo-skill", "description: kilo skill desc", "---", "", "Kilo skill body."].join("\n"));
  fs.mkdirSync(path.join(home, ".kilo", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".kilo", "rules", "general.md"), "# Kilo rules\nBe concise.");
  fs.mkdirSync(path.join(home, ".local", "share", "kilo", "memory", "proj-abc123"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "share", "kilo", "memory", "proj-abc123", "project.md"), "# Project memory\nPrefers tabs.");
  fs.mkdirSync(path.join(home, ".zcode", "cli"), { recursive: true });
  fs.writeFileSync(path.join(home, ".zcode", "cli", "config.json"), JSON.stringify({
    mcp: { servers: { "z-mcp": { command: "npx", args: ["-y", "z-srv"] } } },
  }));
  fs.mkdirSync(path.join(home, ".zcode", "skills", "z-skill"), { recursive: true });
  fs.writeFileSync(path.join(home, ".zcode", "skills", "z-skill", "SKILL.md"), ["---", "name: z-skill", "description: z skill desc", "---", "", "Z skill body."].join("\n"));
  chats = [];
});
afterAll(async () => {
  await fsp.rm(home, { recursive: true, force: true });
});
describe("maskKey", () => {
  it("masks short keys fully and long keys with head+tail", () => {
    expect(maskKey("shortkey")).toBe("\u2022\u2022\u2022");
    const masked = maskKey("sk-ant-very-long-api-key-value");
    expect(masked.startsWith("sk-a")).toBe(true);
    expect(masked.endsWith("alue")).toBe(true);
    expect(masked).not.toContain("very-long");
  });
});
describe("scanAgentImports", () => {
  it("detects all five agents with chat and credential counts", async () => {
    const summaries = await scanAgentImports(home);
    const byAgent = new Map(summaries.map((s) => [s.agent, s]));
    expect(byAgent.get("Kilo Code")?.chats).toBe(3);
    expect(byAgent.get("Kilo Code")?.messages).toBe(12);
    expect(byAgent.get("Kilo Code")?.credentials.length).toBe(1);
    expect(byAgent.get("Cline")?.chats).toBe(2);
    expect(byAgent.get("Cline")?.credentials.length).toBe(3);
    expect(byAgent.get("Continue")?.chats).toBe(2);
    expect(byAgent.get("Continue")?.credentials.length).toBe(1);
    expect(byAgent.get("OpenCode")?.chats).toBe(1);
    expect(byAgent.get("OpenCode")?.credentials.length).toBe(1);
    expect(byAgent.get("ZCode")?.mcpServers.map((m) => m.name)).toContain("z-mcp");
    expect(byAgent.get("ZCode")?.skills.map((m) => m.name)).toContain("z-skill");
  });
  it("detects Roo Code chats and credentials separately from Cline", async () => {
    const summaries = await scanAgentImports(home);
    const roo = summaries.find((s) => s.agent === "Roo Code")!;
    expect(roo).toBeDefined();
    expect(roo.chats).toBe(1);
    expect(roo.messages).toBe(2);
    expect(roo.via).toContain("rooveterinaryinc.roo-cline");
    expect(roo.credentials.length).toBe(1);
    expect(roo.mcpServers.map((m) => m.name)).toContain("roo-mcp");
    expect(roo.modes.map((m) => m.slug)).toContain("testmode");
    expect(roo.skills.map((m) => m.name)).toContain("roo-skill");
    expect(roo.prompts.map((m) => m.name)).toContain("plan");
    expect(roo.rules.map((m) => m.name)).toContain("general");
  });
  it("scans MCPs, skills, rules, modes, memories, and prompts for every agent", async () => {
    const summaries = await scanAgentImports(home);
    const byAgent = new Map(summaries.map((s) => [s.agent, s]));
    expect(byAgent.get("Cline")?.mcpServers.map((m) => m.name).sort()).toEqual(["cline-mcp", "cline-remote"]);
    expect(byAgent.get("Cline")?.skills.map((m) => m.name)).toContain("cline-skill");
    expect(byAgent.get("Cline")?.prompts.map((m) => m.name)).toContain("deploy");
    expect(byAgent.get("Cline")?.rules.map((m) => m.name)).toContain("general");
    expect(byAgent.get("Kilo Code")?.mcpServers.map((m) => m.name)).toContain("kilo-mcp");
    expect(byAgent.get("Kilo Code")?.modes.map((m) => m.slug)).toContain("kilomode");
    expect(byAgent.get("Kilo Code")?.skills.map((m) => m.name)).toContain("kilo-skill");
    expect(byAgent.get("Kilo Code")?.memories.length).toBe(1);
    expect(byAgent.get("Kilo Code")?.memories[0].content).toContain("Prefers tabs");
    expect(byAgent.get("Continue")?.mcpServers.map((m) => m.name)).toEqual(expect.arrayContaining(["cont-mcp", "dir-mcp"]));
    expect(byAgent.get("Continue")?.prompts.map((m) => m.name)).toContain("review");
    expect(byAgent.get("Continue")?.rules.map((m) => m.name)).toContain("style");
    expect(byAgent.get("OpenCode")?.mcpServers.map((m) => m.name)).toContain("oc-mcp");
    expect(byAgent.get("OpenCode")?.skills.map((m) => m.name)).toContain("oc-skill");
    expect(byAgent.get("OpenCode")?.prompts.map((m) => m.name)).toContain("ship");
    expect(byAgent.get("OpenCode")?.rules[0].body).toContain("Always use tabs");
  });
});
describe("importAgentCredentials", () => {
  it("returns only the requested keys with mapped kinds and no raw keys in previews", async () => {
    const summaries = await scanAgentImports(home);
    const kilo = summaries.find((s) => s.agent === "Kilo Code")!;
    const creds = await importAgentCredentials(summaries, "Kilo Code", [kilo.credentials[0].key]);
    expect(creds.length).toBe(1);
    expect(creds[0].apiKey).toBe("kilo-key-abcdefgh");
    expect(creds[0].kind).toBe("openai-compatible");
    expect(await importAgentCredentials(summaries, "Kilo Code", [])).toEqual([]);
  });
});
describe("credentialTarget", () => {
  const cred = { key: "k|openrouter|abcd1234", agent: "Cline", provider: "openrouter", label: "OpenRouter", kind: "openrouter" as const, baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-new-key" };
  it("creates a provider when none matches kind and baseUrl", () => {
    expect(credentialTarget([], cred)).toEqual({ action: "create" });
    expect(credentialTarget([{ id: "p1", kind: "openrouter", baseUrl: "https://other/v1" }], cred)).toEqual({ action: "create" });
    expect(credentialTarget([{ id: "p1", kind: "anthropic" }], cred)).toEqual({ action: "create" });
  });
  it("appends the key to an existing matching provider at the next index", () => {
    const providers = [{ id: "mine", kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-old", apiKeys: ["sk-old"] }];
    expect(credentialTarget(providers, cred)).toEqual({ action: "append", id: "mine", index: 1 });
    expect(credentialTarget([{ id: "mine", kind: "openrouter", apiKey: "sk-old" }], { ...cred, baseUrl: undefined })).toEqual({ action: "append", id: "mine", index: 1 });
  });
  it("skips when the provider already holds the same key", () => {
    expect(credentialTarget([{ id: "mine", kind: "openrouter", apiKey: "sk-new-key" }], cred)).toEqual({ action: "skip", id: "mine" });
  });
  it("never merges openai-compatible keys without an exact baseUrl match", () => {
    const compat = { ...cred, kind: "openai-compatible" as const, baseUrl: undefined };
    expect(credentialTarget([{ id: "any", kind: "openai-compatible" }], compat)).toEqual({ action: "create" });
    expect(credentialTarget([{ id: "any", kind: "openai-compatible", baseUrl: "http://x/v1" }], { ...compat, baseUrl: "http://x/v1" })).toEqual({ action: "append", id: "any", index: 0 });
  });
});
describe("importAgentChats", () => {
  it("imports Kilo chats with content, thinking, and tool chains from part rows", async () => {
    const r = await importAgentChats("Kilo Code", home, (c) => chats.push(c));
    expect(r.chats).toBe(3);
    expect(r.messages).toBe(18);
    const sess2 = chats.find((c) => c.id.includes("sess-2"));
    expect(chats.find((c) => c.id.includes("sess-0"))?.title).toBe("Kilo auto-titled chat");
    expect(chats.find((c) => c.id.includes("sess-1"))?.title).toBe("user says 0");
    expect(sess2?.messages[0].content).toBe("user says 0");
    expect(sess2?.messages[0].role).toBe("user");
    const a1 = sess2?.messages[1];
    expect(a1?.content).toBe("assistant says 1");
    expect(a1?.thinking).toBe("thinking 1");
    expect(a1?.toolCalls).toEqual([{ id: "sess-2-m1-call", name: "file.read", args: { path: "src/a.ts" } }]);
    expect(sess2?.steps?.find((s) => s.type === "thought")?.content).toBe("thinking 1");
    const toolStep = sess2?.steps?.find((s) => s.type === "tool" && s.toolName === "file.read");
    expect(toolStep?.title).toBe("Read src/a.ts");
    expect(toolStep?.output).toBe("listing 1");
    expect(sess2?.steps?.find((s) => s.type === "tool" && s.toolName === "file.glob")?.title).toBe("Glob failed: **/*.ts");
    expect(sess2?.steps?.find((s) => s.type === "tool" && s.toolName === "file.glob")?.output).toBe("boom 3");
  });
  it("imports Cline chats from task JSON", async () => {
    const out: ImportedChat[] = [];
    await importAgentChats("Cline", home, (c) => out.push(c));
    expect(out.length).toBe(2);
    const simple = out.find((c) => c.id.includes("task-1"))!;
    expect(simple.messages.map((m) => m.content)).toEqual(["hello cline", "hi there"]);
    expect(simple.title).toBe("hello cline");
    const toolChat = out.find((c) => c.id.includes("task-2"))!;
    expect(toolChat.messages.map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: use a tool",
      "assistant: ",
      "tool: file contents here",
      "assistant: The file says hi",
    ]);
    const callMsg = toolChat.messages[1];
    expect(callMsg.toolCalls).toEqual([{ id: "toolu_1", name: "file.read", args: { path: "a.txt" } }]);
    expect(callMsg.thinking).toBe("I will read the file");
    expect(toolChat.messages[2].toolCallId).toBe("toolu_1");
    const step = toolChat.steps?.find((s) => s.id === "toolu_1");
    expect(step?.title).toBe("Read a.txt");
    expect(step?.output).toBe("file contents here");
    expect(toolChat.steps?.find((s) => s.type === "thought")?.content).toBe("I will read the file");
  });
  it("imports Continue chats and OpenCode chats", async () => {
    const cont: ImportedChat[] = [];
    await importAgentChats("Continue", home, (c) => cont.push(c));
    expect(cont.length).toBe(2);
    expect(cont.find((c) => c.id.includes("cont-1"))?.messages.length).toBe(2);
    expect(cont.find((c) => c.id.includes("cont-1"))?.createdAt).toBe(1700000100000);
    const agent = cont.find((c) => c.id.includes("cont-2"))!;
    expect(agent.messages.map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: run ls",
      "assistant: ",
      "tool: file1\nfile2",
      "assistant: ",
      "assistant: here is the listing",
    ]);
    expect(agent.messages[1].toolCalls).toEqual([{ id: "call-1", name: "file.glob", args: { pattern: "/" } }]);
    expect(agent.messages[2].toolCallId).toBe("call-1");
    expect(agent.messages[2].ts).toBeGreaterThan(agent.messages[1].ts);
    const lsStep = agent.steps?.find((s) => s.id === "call-1");
    expect(lsStep?.title).toBe("Globbed /");
    expect(lsStep?.output).toBe("file1\nfile2");
    expect(agent.steps?.filter((s) => s.type === "thought").map((s) => s.content)).toEqual(["I should list files first", "now I can answer"]);
    expect(agent.createdAt).toBe(1700000200000);
    expect(agent.updatedAt).toBe(1700000200006);
    const oc: ImportedChat[] = [];
    await importAgentChats("OpenCode", home, (c) => oc.push(c));
    expect(oc.length).toBe(1);
    expect(oc[0].messages[0].content).toBe("user says 0");
    expect(oc[0].messages[1].thinking).toBe("thinking 1");
  });
  it("imports every chat and message without caps", async () => {
    const out: ImportedChat[] = [];
    const r = await importAgentChats("Kilo Code", home, (c) => out.push(c));
    expect(out.length).toBe(3);
    expect(out.every((c) => c.messages.length === 6)).toBe(true);
    expect(r.messages).toBe(18);
  });
  it("imports Roo Code chats with the same Cline format but isolated paths", async () => {
    const out: ImportedChat[] = [];
    const r = await importAgentChats("Roo Code", home, (c) => out.push(c));
    expect(r.chats).toBe(1);
    expect(out.length).toBe(1);
    expect(out[0].id).toContain("roo-task-1");
    expect(out[0].messages.map((m) => m.content)).toEqual(["hello roo", "hi roo"]);
    expect(out[0].title).toBe("hello roo");
  });
  it("throws for unknown agents", async () => {
    await expect(importAgentChats("Nope", home, () => {})).rejects.toThrow("Unknown agent");
  });
});
describe("importAgentExtras", () => {
  it("selects MCPs, skills, modes, rules, prompts, and memories by key", async () => {
    const summaries = await scanAgentImports(home);
    const mcp = await importAgentExtras(summaries, "Cline", "mcp", ["mcp:cline-mcp"]);
    expect(mcp.mcp.map((m) => m.name)).toEqual(["cline-mcp"]);
    expect(mcp.mcp[0].transport.type).toBe("stdio");
    const skills = await importAgentExtras(summaries, "Roo Code", "skill", ["skill:roo-skill"]);
    expect(skills.skills[0].content).toContain("Roo skill body");
    const modes = await importAgentExtras(summaries, "Roo Code", "mode", ["mode:testmode"]);
    expect(modes.modes[0].roleDefinition).toContain("tester");
    const mem = await importAgentExtras(summaries, "Kilo Code", "memory", ["memory:0:proj-abc123/project"]);
    expect(mem.memories.length).toBe(1);
    const rules = await importAgentExtras(summaries, "Continue", "rule", ["rule:style"]);
    expect(rules.rules[0].body).toContain("Use tabs");
    const prompts = await importAgentExtras(summaries, "Continue", "prompt", ["prompt:review"]);
    expect(prompts.prompts[0].content).toContain("Review this code");
    expect(await importAgentExtras(summaries, "Nope", "mcp", ["mcp:x"])).toEqual({ mcp: [], skills: [], memories: [], rules: [], modes: [], prompts: [] });
  });
  it("maps Kilo/Roo groups to Arc allowed tools", () => {
    expect(groupsToAllowedTools(["read", "edit"])).toEqual(expect.arrayContaining(["file.read", "file.write", "file.edit"]));
    expect(groupsToAllowedTools(["command"])).toContain("shell.run");
    expect(groupsToAllowedTools(["mcp"])).toContain("mcp.call");
    expect(groupsToAllowedTools([])).toContain("file.read");
  });
});