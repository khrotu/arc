import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { scanAgentImports, importAgentChats, importAgentCredentials, credentialTarget, maskKey, importAgentExtras, groupsToAllowedTools } from "../src/import/import";
import type { ImportedChat } from "../src/import/import";
import { chatEmitter, MAX_IMPORT_CHATS, type ImportCounts } from "../src/import/messages";
import { mapTool, catalogKind } from "../src/import/tool-map";
import type { PendingChat } from "../src/import/types";
let home: string;
let extraHome: string;
let chats: ImportedChat[];
const ISOLATED_ENV = [
  "CLINE_DIR", "CLINE_DATA_DIR", "CLINE_SESSION_DATA_DIR", "CLINE_DB_DATA_DIR",
  "CLINE_PROVIDER_SETTINGS_PATH", "CLINE_MCP_SETTINGS_PATH",
  "OneDrive", "OneDriveConsumer", "OneDriveCommercial",
  "XDG_DATA_HOME", "XDG_CONFIG_HOME", "KILO_CONFIG_DIR", "OPENCODE_CONFIG_DIR", "OPENCODE_DB",
  "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "CONTINUE_GLOBAL_DIR",
];
const savedEnv = new Map<string, string | undefined>();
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
  for (const key of ISOLATED_ENV) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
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
  extraHome = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-extra-"));
  const ex = extraHome;
  const zooBase = path.join(ex, "Library", "Application Support", "Code", "User", "globalStorage", "zoocodeorganization.zoo-code");
  const zooTaskDir = path.join(zooBase, "tasks", "zoo-task-1");
  fs.mkdirSync(zooTaskDir, { recursive: true });
  fs.writeFileSync(path.join(zooTaskDir, "history_item.json"), JSON.stringify({ id: "zoo-task-1", task: "Zoo task title", workspace: "/work", ts: 1700000300000, mode: "code" }));
  fs.writeFileSync(path.join(zooTaskDir, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: "<environment_details>\nignore me\n</environment_details>", ts: 1700000300000 },
    { role: "user", content: "<task>fix the bug</task>\n<environment_details>hidden</environment_details>", ts: 1700000301000 },
    { role: "assistant", reasoning_content: "zoo reasoning", content: [
      { type: "text", text: "checking" },
      { type: "tool_use", id: "z1", name: "read_file", input: { path: "z.ts" } },
    ], ts: 1700000302000 },
    { role: "user", content: [
      { type: "text", text: "<environment_details>skip</environment_details>" },
      { type: "tool_result", tool_use_id: "z1", content: "z contents" },
    ], ts: 1700000303000 },
    { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "attempt_completion", input: { result: "All done" } }], ts: 1700000304000 },
  ]));
  fs.mkdirSync(path.join(zooBase, "settings"), { recursive: true });
  fs.writeFileSync(path.join(zooBase, "secrets.json"), JSON.stringify({
    "roo_cline_config_api_config": JSON.stringify({ currentApiConfigName: "default", apiConfigs: { default: { id: "a", apiProvider: "anthropic", apiKey: "sk-ant-zoo-key-12345678" } } }),
    openRouterApiKey: "sk-or-zoo-key-12345678",
  }));
  fs.writeFileSync(path.join(zooBase, "global-state.json"), JSON.stringify({ apiConfigs: { other: { apiProvider: "openai", apiKey: "sk-openai-zoo-key-1234" } } }));
  fs.writeFileSync(path.join(zooBase, "settings", "mcp_settings.json"), JSON.stringify({
    mcpServers: { "zoo-mcp": { command: "npx", args: ["-y", "zoo-srv"], env: { ZOO: "1" }, cwd: "/tmp/zoo" } },
  }));
  fs.writeFileSync(path.join(zooBase, "settings", "custom_modes.yaml"), [
    "customModes:",
    "  - slug: zoomode",
    "    name: Zoo Mode",
    "    roleDefinition: You are a zoo.",
    "    groups: [read, edit]",
  ].join("\n"));
  fs.mkdirSync(path.join(ex, ".roo", "skills", "zoo-skill"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".roo", "skills", "zoo-skill", "SKILL.md"), ["---", "name: zoo-skill", "description: zoo skill desc", "---", "", "Zoo skill body."].join("\n"));
  fs.mkdirSync(path.join(ex, ".roo", "commands"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".roo", "commands", "zcmd.md"), "# ZCmd\nRun zcmd.");
  fs.mkdirSync(path.join(ex, ".roo", "rules", "nested"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".roo", "rules", "nested", "zrule.md"), "# ZRule\nZoo rule body.");
  const rooAltTask = path.join(ex, ".config", "Code", "User", "globalStorage", "roovscode.roo-code", "tasks", "roo-alt-task");
  fs.mkdirSync(rooAltTask, { recursive: true });
  fs.writeFileSync(path.join(rooAltTask, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: "<task>alt roo</task>", ts: 1700000400000 },
    { role: "assistant", content: "alt reply", ts: 1700000401000 },
  ]));
  const clineData = path.join(ex, ".cline", "data");
  fs.mkdirSync(path.join(clineData, "settings"), { recursive: true });
  fs.writeFileSync(path.join(clineData, "settings", "providers.json"), JSON.stringify({
    version: 1,
    providers: { openrouter: { settings: { apiKey: "sk-or-cline-provider-1234", baseUrl: "https://openrouter.ai/api/v1" }, updatedAt: "2026-01-01T00:00:00.000Z" } },
  }));
  const clineLegacyTask = path.join(clineData, "tasks", "shared-task");
  fs.mkdirSync(clineLegacyTask, { recursive: true });
  fs.writeFileSync(path.join(clineLegacyTask, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: "shared task q", ts: 1700000500000 },
    { role: "assistant", content: "shared task a", ts: 1700000501000 },
  ]));
  const clineSdkDir = path.join(clineData, "sessions", "sdk-sess-1");
  fs.mkdirSync(clineSdkDir, { recursive: true });
  fs.writeFileSync(path.join(clineData, "sessions", "sessions.index.json"), JSON.stringify({
    version: 1,
    sessions: { "sdk-sess-1": { sessionId: "sdk-sess-1", startedAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-02-01T00:00:05.000Z", messagesPath: path.join(clineSdkDir, "sdk-sess-1.messages.json"), metadata: { title: "SDK session" } } },
  }));
  fs.writeFileSync(path.join(clineSdkDir, "sdk-sess-1.messages.json"), JSON.stringify({
    version: 1,
    messages: [
      { role: "user", content: "sdk question", ts: 1700000600000 },
      { role: "assistant", content: [{ type: "thinking", thinking: "sdk thought" }, { type: "tool_use", id: "sdk-tool", name: "read_file", input: { path: "sdk.txt" } }], ts: 1700000601000 },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "sdk-tool", content: "sdk content" }], ts: 1700000602000 },
      { role: "assistant", content: "sdk answer", ts: 1700000603000 },
    ],
  }));
  fs.mkdirSync(path.join(ex, "Documents", "Cline", "Rules"), { recursive: true });
  fs.writeFileSync(path.join(ex, "Documents", "Cline", "Rules", "doc-rule.md"), "# Doc rule\nDocs rule body.");
  fs.mkdirSync(path.join(ex, "Documents", "Cline", "Workflows"), { recursive: true });
  fs.writeFileSync(path.join(ex, "Documents", "Cline", "Workflows", "doc-flow.md"), "# Doc flow\nDo flow.");
  fs.mkdirSync(path.join(ex, ".cline", "rules", "nested"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".cline", "rules", "nested", "deep.md"), "# Deep\nNested rule body.");
  const ocDir = path.join(ex, ".local", "share", "opencode");
  fs.mkdirSync(ocDir, { recursive: true });
  const ocV2Path = path.join(ocDir, "opencode.db");
  const ocV2 = makeSqlite(ocV2Path);
  ocV2.exec("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, directory TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER)");
  ocV2.exec("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)");
  ocV2.exec("CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER, PRIMARY KEY(message_id, ordinal))");
  ocV2.prepare("INSERT INTO session_v2 (id, title, directory, parent_id, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)").run("v2-main", "V2 chat", "/work/v2", null, 1700000700000, 1700000702000);
  ocV2.prepare("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)").run("m1", "v2-main", "user", 1, 1700000700000, 1700000700000, JSON.stringify({ text: "v2 question" }));
  ocV2.prepare("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)").run("m2", "v2-main", "assistant", 2, 1700000701000, 1700000701000, JSON.stringify({ content: [{ type: "text", text: "v2 answer" }] }));
  ocV2.prepare("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("m2", "v2-main", 0, "text", null, JSON.stringify({ type: "text", text: "part text" }), 1700000701000, 1700000701000);
  ocV2.prepare("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("m2", "v2-main", 1, "reasoning", null, JSON.stringify({ type: "reasoning", text: "v2 thought" }), 1700000701000, 1700000701000);
  ocV2.prepare("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("m2", "v2-main", 2, "tool", "call-1", JSON.stringify({ type: "tool", id: "call-1", name: "read", state: { status: "completed", input: { filePath: "src/v2.ts" }, content: [{ type: "text", text: "v2 file" }] } }), 1700000701000, 1700000701000);
  ocV2.prepare("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("m2", "v2-main", 3, "tool", "call-2", JSON.stringify({ type: "tool", id: "call-2", name: "glob", state: { status: "error", input: { pattern: "**/*.ts" }, error: { type: "tool", message: "permission denied" } } }), 1700000701000, 1700000701000);
  ocV2.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run("openai", JSON.stringify({ type: "key", key: "sk-openai-v2-key-12345678" }));
  ocV2.close();
  const ocBeta = makeSqlite(path.join(ocDir, "opencode-beta.db"));
  ocBeta.prepare("INSERT INTO session (id, title) VALUES (?, ?)").run("beta-1", "Beta chat");
  ocBeta.prepare("INSERT INTO message (id, session_id, role, data, time_created) VALUES (?, ?, ?, ?, ?)").run("bm1", "beta-1", "user", JSON.stringify({ role: "user" }), 1700000800000);
  ocBeta.prepare("INSERT INTO message (id, session_id, role, data, time_created) VALUES (?, ?, ?, ?, ?)").run("bm2", "beta-1", "assistant", JSON.stringify({ role: "assistant" }), 1700000801000);
  ocBeta.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run("bm1", "beta-1", JSON.stringify({ type: "text", text: "beta q" }));
  ocBeta.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run("bm2", "beta-1", JSON.stringify({ type: "text", text: "beta a" }));
  ocBeta.close();
  fs.writeFileSync(path.join(ocDir, "auth.json"), JSON.stringify({ openrouter: { apiKey: "sk-or-opencode-auth-1234" } }));
  fs.mkdirSync(path.join(ocDir, "storage", "session", "proj"), { recursive: true });
  fs.writeFileSync(path.join(ocDir, "storage", "session", "proj", "legacy-json.json"), JSON.stringify({ title: "Legacy JSON chat", time: { created: 1700000850000, updated: 1700000851000 } }));
  fs.mkdirSync(path.join(ocDir, "storage", "message", "legacy-json"), { recursive: true });
  fs.writeFileSync(path.join(ocDir, "storage", "message", "legacy-json", "j1.json"), JSON.stringify({ role: "user", time: { created: 1700000850000 } }));
  fs.writeFileSync(path.join(ocDir, "storage", "message", "legacy-json", "j2.json"), JSON.stringify({ role: "assistant", time: { created: 1700000851000 } }));
  fs.mkdirSync(path.join(ocDir, "storage", "part", "j1"), { recursive: true });
  fs.mkdirSync(path.join(ocDir, "storage", "part", "j2"), { recursive: true });
  fs.writeFileSync(path.join(ocDir, "storage", "part", "j1", "p1.json"), JSON.stringify({ type: "text", text: "json q" }));
  fs.writeFileSync(path.join(ocDir, "storage", "part", "j2", "p1.json"), JSON.stringify({ type: "text", text: "json a" }));
  fs.writeFileSync(path.join(ocDir, "storage", "part", "j2", "p2.json"), JSON.stringify({ type: "reasoning", text: "json thought" }));
  const kiloShare = path.join(ex, ".local", "share", "kilo");
  fs.mkdirSync(kiloShare, { recursive: true });
  const kiloChannel = makeSqlite(path.join(kiloShare, "kilo-beta.db"));
  kiloSession(kiloChannel, "kbeta-1", 2, 1700000900000);
  kiloChannel.prepare("INSERT INTO session (id, title) VALUES (?, ?)").run("kbeta-1", "Kilo beta chat");
  kiloChannel.prepare("INSERT INTO credential (integration_id, value) VALUES (?, ?)").run("anthropic", JSON.stringify({ type: "key", key: "sk-ant-kilo-beta-1234" }));
  kiloChannel.close();
  const kiloExtraBase = path.join(ex, "AppData", "Roaming", "Code", "User", "globalStorage", "kilocode.kilo-code");
  const kiloTask = path.join(kiloExtraBase, "tasks", "kilo-legacy-1");
  fs.mkdirSync(kiloTask, { recursive: true });
  fs.writeFileSync(path.join(kiloTask, "history_item.json"), JSON.stringify({ id: "kilo-legacy-1", task: "Legacy kilo task", ts: 1700000950000 }));
  fs.writeFileSync(path.join(kiloTask, "api_conversation_history.json"), JSON.stringify([
    { role: "user", content: "kilo legacy q", ts: 1700000950000 },
    { role: "assistant", reasoning_details: [{ text: "kilo legacy thought" }], content: "kilo legacy a", ts: 1700000951000 },
  ]));
  fs.writeFileSync(path.join(kiloExtraBase, "secrets.json"), JSON.stringify({ openRouterApiKey: "sk-or-kilo-legacy-1234" }));
  fs.mkdirSync(path.join(ex, ".config", "kilo", "skills", "kcfg-skill"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".config", "kilo", "skills", "kcfg-skill", "SKILL.md"), ["---", "name: kcfg-skill", "description: kcfg desc", "---", "", "kcfg body"].join("\n"));
  fs.mkdirSync(path.join(ex, ".config", "kilo", "commands"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".config", "kilo", "commands", "kcheck.md"), "# KCheck\nRun checks.");
  fs.mkdirSync(path.join(ex, ".config", "kilo", "rules", "nested"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".config", "kilo", "rules", "nested", "krule.md"), "# KRule\nKilo rule body.");
  fs.writeFileSync(path.join(ex, ".config", "kilo", "kilo.jsonc"), [
    "{",
    "  // comment",
    "  \"mcp\": {",
    "    \"kcfg-mcp\": { \"type\": \"local\", \"command\": [\"npx\", \"-y\", \"kcfg\"], \"environment\": { \"K\": \"1\" } },",
    "  },",
    "}",
  ].join("\n"));
  const zcodeRoot = path.join(ex, ".zcode");
  fs.mkdirSync(path.join(zcodeRoot, "v2"), { recursive: true });
  fs.mkdirSync(path.join(zcodeRoot, "cli"), { recursive: true });
  fs.writeFileSync(path.join(zcodeRoot, "v2", "provider_config.json"), JSON.stringify({
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "openai", providerName: "OpenAI", config: { access: { type: "api-key", apiKey: "sk-zcode-provider-config-1" }, api: { type: "openai-chat-completions", baseUrl: "https://z1.example/v1" } } },
          { providerId: "zhipu-plan", config: { access: { type: "zhipu-coding-plan-api-key", apiKey: "sk-zcode-plan-key-2" } } },
        ],
      },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    },
  }));
  fs.writeFileSync(path.join(zcodeRoot, "v2", "config.json"), JSON.stringify({ provider: { deepseek: { options: { apiKey: "sk-zcode-old-config-3", baseURL: "https://old.example/v1" } } } }));
  const customZcodeDb = path.join(ex, "custom-zcode", "state.sqlite");
  fs.writeFileSync(path.join(zcodeRoot, "cli", "config.json"), JSON.stringify({
    provider: { custom: { name: "Custom Provider", options: { apiKey: "sk-zcode-cli-key-4", baseURL: "https://cli.example/v1" } } },
    mcp: { servers: { "z-cli-mcp": { command: "npx", args: ["-y", "zcli"] } } },
    storage: { sessionDbPath: "~/custom-zcode/state.sqlite" },
  }));
  const zDb = makeSqlite(customZcodeDb);
  zDb.prepare("INSERT INTO session (id, title) VALUES (?, ?)").run("z-1", "ZCode chat");
  zDb.prepare("INSERT INTO message (id, session_id, role, data, time_created) VALUES (?, ?, ?, ?, ?)").run("zm1", "z-1", "user", JSON.stringify({ role: "user" }), 1700001000000);
  zDb.prepare("INSERT INTO message (id, session_id, role, data, time_created) VALUES (?, ?, ?, ?, ?)").run("zm2", "z-1", "assistant", JSON.stringify({ role: "assistant" }), 1700001001000);
  zDb.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run("zm1", "z-1", JSON.stringify({ type: "text", text: "z q" }));
  zDb.prepare("INSERT INTO part (message_id, session_id, data) VALUES (?, ?, ?)").run("zm2", "z-1", JSON.stringify({ type: "text", text: "z a" }));
  zDb.close();
  fs.mkdirSync(path.join(zcodeRoot, "commands"), { recursive: true });
  fs.writeFileSync(path.join(zcodeRoot, "commands", "zship.md"), "# ZShip\nShip z.");
  fs.mkdirSync(path.join(ex, ".agents", "commands"), { recursive: true });
  fs.writeFileSync(path.join(ex, ".agents", "commands", "zother.md"), "# ZOther\nOther z.");
  fs.mkdirSync(path.join(zcodeRoot, "agents"), { recursive: true });
  fs.writeFileSync(path.join(zcodeRoot, "agents", "reviewer.md"), "# Reviewer\nReview z.");
  fs.writeFileSync(path.join(zcodeRoot, "AGENTS.md"), "Always run ZCode checks.");
  const contDir = path.join(ex, ".continue");
  fs.mkdirSync(path.join(contDir, "prompts", "nested"), { recursive: true });
  fs.writeFileSync(path.join(contDir, "prompts", "nested", "deep-prompt.md"), ["---", "name: deep-prompt", "description: deep prompt", "invokable: true", "---", "", "Deep prompt body."].join("\n"));
  fs.writeFileSync(path.join(contDir, "prompts", "not-invokable.md"), ["---", "name: not-invokable", "description: not invokable", "invokable: false", "---", "", "Should also be a rule."].join("\n"));
  fs.mkdirSync(path.join(contDir, "rules", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(contDir, "rules", "frontend", "react.md"), ["---", "name: react", "globs: ['**/*.tsx']", "---", "", "Use hooks."].join("\n"));
  fs.mkdirSync(path.join(contDir, "mcpServers", "nested", "sub"), { recursive: true });
  fs.writeFileSync(path.join(contDir, "mcpServers", "nested", "sub", "extra2.json"), JSON.stringify({
    mcpServers: {
      "nested-mcp": { command: "npx", args: ["-y", "nested-srv"], env: { N: "2" }, cwd: "/tmp/nested" },
      "nested-sse": { type: "sse", url: "https://nested.example/sse", headers: { Authorization: "Bearer tok" } },
    },
  }));
  fs.writeFileSync(path.join(contDir, "config.yaml"), [
    "name: extra",
    "models:",
    "  - model: extra-model",
    "    provider: anthropic",
    "    apiKey: sk-continue-extra-key",
    "    apiBase: https://api.extra.example",
    "mcpServers:",
    "  - name: yaml-mcp",
    "    type: stdio",
    "    command: npx",
    "    args:",
    "      - -y",
    "      - yaml-srv",
    "    env:",
    "      Y: \"1\"",
    "    cwd: /tmp/yaml",
    "  - name: yaml-sse",
    "    type: sse",
    "    url: https://yaml.example/sse",
    "    headers: { Authorization: \"Bearer yaml-tok\" }",
  ].join("\n"));
  fs.mkdirSync(path.join(contDir, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(contDir, "sessions", "extra.json"), JSON.stringify({
    sessionId: "cont-extra",
    title: "extra continue",
    history: [
      { message: { role: "user", content: "extra q" } },
      { message: { role: "thinking", content: "", reasoning_content: "from reasoning_content" } },
      { message: { role: "assistant", content: "extra a", reasoning_details: [{ text: "assistant reasoning" }] } },
    ],
  }));
  chats = [];
});
afterAll(async () => {
  await fsp.rm(home, { recursive: true, force: true });
  await fsp.rm(extraHome, { recursive: true, force: true });
  for (const key of ISOLATED_ENV) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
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
  it("ignores empty and whitespace-only Continue histories", async () => {
    const h = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-empty-"));
    try {
      const sessions = path.join(h, ".continue", "sessions");
      fs.mkdirSync(sessions, { recursive: true });
      fs.writeFileSync(path.join(sessions, "empty.json"), JSON.stringify({ sessionId: "empty", history: [] }));
      fs.writeFileSync(path.join(sessions, "blank.json"), JSON.stringify({
        sessionId: "blank",
        history: [{ message: { role: "assistant", content: "   " } }],
      }));
      fs.writeFileSync(path.join(sessions, "valid.json"), JSON.stringify({
        sessionId: "valid",
        history: [{ message: { role: "user", content: "keep me" } }],
      }));
      const out: ImportedChat[] = [];
      const r = await importAgentChats("Continue", h, (c) => out.push(c));
      expect(r.chats).toBe(1);
      expect(out).toHaveLength(1);
      expect(out[0].id).toContain("valid");
    } finally {
      await fsp.rm(h, { recursive: true, force: true });
    }
  });
  it("keeps scanner and importer counts in parity for empty, thinking-only, and tool-call-only histories", async () => {
    const h = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-parity-"));
    try {
      const sessions = path.join(h, ".continue", "sessions");
      fs.mkdirSync(sessions, { recursive: true });
      fs.writeFileSync(path.join(sessions, "empty.json"), JSON.stringify({ sessionId: "empty", history: [] }));
      fs.writeFileSync(path.join(sessions, "blank.json"), JSON.stringify({
        sessionId: "blank",
        history: [{ message: { role: "assistant", content: "   " } }],
      }));
      fs.writeFileSync(path.join(sessions, "thinking.json"), JSON.stringify({
        sessionId: "thinking",
        history: [{ message: { role: "thinking", content: "deep thought" } }],
      }));
      fs.writeFileSync(path.join(sessions, "tool.json"), JSON.stringify({
        sessionId: "tool",
        history: [{
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call-1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.ts\"}" } }],
          },
        }],
      }));
      fs.writeFileSync(path.join(sessions, "valid.json"), JSON.stringify({
        sessionId: "valid",
        history: [{ message: { role: "user", content: "keep me" } }],
      }));
      const summary = (await scanAgentImports(h)).find((s) => s.agent === "Continue");
      const out: ImportedChat[] = [];
      const r = await importAgentChats("Continue", h, (c) => out.push(c));
      expect(r.chats).toBe(3);
      expect(r.messages).toBe(2);
      expect(out).toHaveLength(3);
      expect(summary?.chats).toBe(r.chats);
      expect(summary?.messages).toBe(r.messages);
    } finally {
      await fsp.rm(h, { recursive: true, force: true });
    }
  });
  it("caps Continue imports at MAX_IMPORT_CHATS", async () => {
    const h = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-cap-"));
    try {
      const sessions = path.join(h, ".continue", "sessions");
      fs.mkdirSync(sessions, { recursive: true });
      await Promise.all(Array.from({ length: MAX_IMPORT_CHATS + 5 }, (_, i) => fsp.writeFile(
        path.join(sessions, `s-${i}.json`),
        JSON.stringify({ sessionId: `s-${i}`, history: [{ message: { role: "user", content: `chat ${i}` } }] }),
      )));
      const out: ImportedChat[] = [];
      const r = await importAgentChats("Continue", h, (c) => out.push(c));
      expect(r.chats).toBe(MAX_IMPORT_CHATS);
      expect(out).toHaveLength(MAX_IMPORT_CHATS);
      expect(r.messages).toBe(MAX_IMPORT_CHATS);
    } finally {
      await fsp.rm(h, { recursive: true, force: true });
    }
  });
});
describe("import chat counting", () => {
  it("only counts chats that finishChat actually emits", () => {
    const counts: ImportCounts = { chats: 0, messages: 0, bytes: 0 };
    const emitted: string[] = [];
    const emit = chatEmitter("Test", (chat) => emitted.push(chat.id), counts);
    const base = { sessionId: "empty", createdAt: 0, updatedAt: 0, messages: [], steps: [], callsById: new Map() } as PendingChat;
    emit({ ...base });
    emit({ ...base, messages: [{ role: "assistant", content: "   ", ts: 0 }] });
    expect(counts).toEqual({ chats: 0, messages: 0, bytes: 0 });
    expect(emitted).toEqual([]);
    emit({ ...base, sessionId: "full", messages: [{ role: "user", content: "hello", ts: 0 }] });
    emit({ ...base, sessionId: "steps", steps: [{ id: "s1", type: "thought", title: "Thinking", ts: 0, content: "think" }] });
    expect(counts.chats).toBe(2);
    expect(counts.messages).toBe(1);
    expect(emitted).toEqual(["imp-test-full", "imp-test-steps"]);
  });
});
describe("tool mapping and group defaults", () => {
  it("does not resolve Object.prototype keys in tool and group lookups", () => {
    expect(mapTool("constructor", { path: "x" })).toEqual({ name: "constructor", args: { path: "x" } });
    expect(catalogKind("constructor").kind).toBe("openai-compatible");
    expect(catalogKind("__proto__").kind).toBe("openai-compatible");
    expect(groupsToAllowedTools(["constructor"])).toEqual(["file.read", "file.glob", "file.grep"]);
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
describe("newer agent formats and paths", () => {
  it("scans Zoo Code with nested credentials, settings, and shared Roo extras", async () => {
    const summaries = await scanAgentImports(extraHome);
    const zoo = summaries.find((s) => s.agent === "Zoo Code")!;
    expect(zoo).toBeDefined();
    expect(zoo.via).toContain("zoocodeorganization.zoo-code");
    expect(zoo.chats).toBe(1);
    expect(zoo.messages).toBe(5);
    expect(zoo.credentials.map((c) => `${c.provider}:${c.apiKey}`).sort()).toEqual([
      "anthropic:sk-ant-zoo-key-12345678",
      "openai:sk-openai-zoo-key-1234",
      "openrouter:sk-or-zoo-key-12345678",
    ]);
    const mcp = zoo.mcpServers.find((m) => m.name === "zoo-mcp")!;
    expect(mcp.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "zoo-srv"], env: { ZOO: "1" }, cwd: "/tmp/zoo" });
    expect(zoo.modes.map((m) => m.slug)).toContain("zoomode");
    expect(zoo.skills.map((s) => s.name)).toContain("zoo-skill");
    expect(zoo.prompts.map((p) => p.name)).toContain("zcmd");
    expect(zoo.rules.map((r) => r.name)).toContain("zrule");
  });
  it("imports Zoo Code chats with cleaned prompts, reasoning, tool results, and completion text", async () => {
    const out: ImportedChat[] = [];
    const r = await importAgentChats("Zoo Code", extraHome, (c) => out.push(c));
    expect(r).toMatchObject({ chats: 1, messages: 4 });
    const chat = out[0];
    expect(chat.id).toContain("zoo-task-1");
    expect(chat.title).toBe("Zoo task title");
    expect(chat.createdAt).toBe(1700000301000);
    expect(chat.messages.map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: fix the bug",
      "assistant: checking",
      "tool: z contents",
      "assistant: All done",
    ]);
    expect(chat.messages[1].thinking).toBe("zoo reasoning");
    expect(chat.messages[1].toolCalls).toEqual([{ id: "z1", name: "file.read", args: { path: "z.ts" } }]);
    expect(chat.messages[2].toolCallId).toBe("z1");
    expect(chat.steps?.find((s) => s.type === "thought")?.content).toBe("zoo reasoning");
    const toolStep = chat.steps?.find((s) => s.type === "tool")!;
    expect(toolStep.title).toBe("Read z.ts");
    expect(toolStep.output).toBe("z contents");
  });
  it("scans Roo Code from alternate extension roots", async () => {
    const summaries = await scanAgentImports(extraHome);
    const roo = summaries.find((s) => s.agent === "Roo Code")!;
    expect(roo.chats).toBe(1);
    expect(roo.messages).toBe(2);
    expect(roo.skills.map((s) => s.name)).toContain("zoo-skill");
    const out: ImportedChat[] = [];
    await importAgentChats("Roo Code", extraHome, (c) => out.push(c));
    expect(out[0].messages.map((m) => m.content)).toEqual(["alt roo", "alt reply"]);
  });
  it("scans and imports Cline shared data, providers.json, SDK sessions, and nested extras", async () => {
    const summaries = await scanAgentImports(extraHome);
    const cline = summaries.find((s) => s.agent === "Cline")!;
    expect(cline.chats).toBe(2);
    expect(cline.messages).toBe(6);
    expect(cline.credentials.map((c) => c.apiKey)).toEqual(["sk-or-cline-provider-1234"]);
    expect(cline.credentials[0].baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(cline.prompts.map((p) => p.name)).toContain("doc-flow");
    expect(cline.rules.map((r) => r.name)).toEqual(expect.arrayContaining(["deep", "doc-rule"]));
    const out: ImportedChat[] = [];
    await importAgentChats("Cline", extraHome, (c) => out.push(c));
    expect(out.length).toBe(2);
    const shared = out.find((c) => c.id.includes("shared-task"))!;
    expect(shared.messages.map((m) => m.content)).toEqual(["shared task q", "shared task a"]);
    const sdk = out.find((c) => c.id.includes("sdk-sess-1"))!;
    expect(sdk.title).toBe("SDK session");
    expect(sdk.messages.map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: sdk question",
      "assistant: ",
      "tool: sdk content",
      "assistant: sdk answer",
    ]);
    expect(sdk.messages[1].thinking).toBe("sdk thought");
    expect(sdk.messages[1].toolCalls).toEqual([{ id: "sdk-tool", name: "file.read", args: { path: "sdk.txt" } }]);
  });
  it("scans and imports Kilo Code channel DBs, legacy tasks, config MCP, and nested extras", async () => {
    const summaries = await scanAgentImports(extraHome);
    const kilo = summaries.find((s) => s.agent === "Kilo Code")!;
    expect(kilo.chats).toBe(2);
    expect(kilo.messages).toBe(4);
    expect(kilo.credentials.map((c) => c.apiKey).sort()).toEqual(["sk-ant-kilo-beta-1234", "sk-or-kilo-legacy-1234"]);
    const cfg = kilo.mcpServers.find((m) => m.name === "kcfg-mcp")!;
    expect(cfg.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "kcfg"], env: { K: "1" } });
    expect(kilo.skills.map((s) => s.name)).toContain("kcfg-skill");
    expect(kilo.prompts.map((p) => p.name)).toContain("kcheck");
    expect(kilo.rules.map((r) => r.name)).toContain("krule");
    const out: ImportedChat[] = [];
    await importAgentChats("Kilo Code", extraHome, (c) => out.push(c));
    expect(out.length).toBe(2);
    const legacy = out.find((c) => c.id.includes("kilo-legacy-1"))!;
    expect(legacy.title).toBe("Legacy kilo task");
    expect(legacy.messages[1].thinking).toBe("kilo legacy thought");
    const beta = out.find((c) => c.id.includes("kbeta-1"))!;
    expect(beta.title).toBe("Kilo beta chat");
    expect(beta.messages.map((m) => m.content)).toEqual(["user says 0", "assistant says 1", "listing 1"]);
  });
  it("scans and imports OpenCode V2 session tables plus channel databases", async () => {
    const summaries = await scanAgentImports(extraHome);
    const oc = summaries.find((s) => s.agent === "OpenCode")!;
    expect(oc.chats).toBe(3);
    expect(oc.messages).toBe(6);
    expect(oc.credentials.map((c) => c.apiKey).sort()).toEqual(["sk-openai-v2-key-12345678", "sk-or-opencode-auth-1234"]);
    const out: ImportedChat[] = [];
    const r = await importAgentChats("OpenCode", extraHome, (c) => out.push(c));
    expect(out.length).toBe(3);
    expect(r.messages).toBe(8);
    const legacyJson = out.find((c) => c.id.includes("legacy-json"))!;
    expect(legacyJson.title).toBe("Legacy JSON chat");
    expect(legacyJson.messages.map((m) => m.content)).toEqual(["json q", "json a"]);
    expect(legacyJson.messages[1].thinking).toBe("json thought");
    const v2 = out.find((c) => c.id.includes("v2-main"))!;
    expect(v2.title).toBe("V2 chat");
    expect(v2.messages.map((m) => `${m.role}: ${m.content}`)).toEqual([
      "user: v2 question",
      "assistant: part text\nv2 answer",
      "tool: v2 file",
      "tool: permission denied",
    ]);
    expect(v2.messages[1].thinking).toBe("v2 thought");
    expect(v2.messages[1].toolCalls).toEqual([
      { id: "call-1", name: "file.read", args: { path: "src/v2.ts" } },
      { id: "call-2", name: "file.glob", args: { pattern: "**/*.ts" } },
    ]);
    expect(v2.steps?.find((s) => s.type === "thought")?.content).toBe("v2 thought");
    expect(v2.steps?.find((s) => s.toolName === "file.read")?.title).toBe("Read src/v2.ts");
    expect(v2.steps?.find((s) => s.toolName === "file.glob")?.title).toBe("Glob failed: **/*.ts");
    expect(v2.steps?.find((s) => s.toolName === "file.glob")?.output).toBe("permission denied");
    const beta = out.find((c) => c.id.includes("beta-1"))!;
    expect(beta.messages.map((m) => m.content)).toEqual(["beta q", "beta a"]);
  });
  it("scans and imports ZCode provider_config, CLI provider map, storage override, and extras", async () => {
    const summaries = await scanAgentImports(extraHome);
    const zcode = summaries.find((s) => s.agent === "ZCode")!;
    expect(zcode.chats).toBe(1);
    expect(zcode.messages).toBe(2);
    expect(zcode.credentials.map((c) => c.apiKey).sort()).toEqual([
      "sk-zcode-cli-key-4",
      "sk-zcode-old-config-3",
      "sk-zcode-plan-key-2",
      "sk-zcode-provider-config-1",
    ]);
    const openaiCred = zcode.credentials.find((c) => c.apiKey === "sk-zcode-provider-config-1")!;
    expect(openaiCred.provider).toBe("openai");
    expect(openaiCred.baseUrl).toBe("https://z1.example/v1");
    const cliCred = zcode.credentials.find((c) => c.apiKey === "sk-zcode-cli-key-4")!;
    expect(cliCred.provider).toBe("custom");
    expect(cliCred.baseUrl).toBe("https://cli.example/v1");
    expect(zcode.mcpServers.map((m) => m.name)).toContain("z-cli-mcp");
    expect(zcode.prompts.map((p) => p.name)).toEqual(expect.arrayContaining(["zship", "zother", "reviewer"]));
    expect(zcode.rules.map((r) => r.name)).toContain("AGENTS");
    expect(zcode.rules[0].body).toContain("Always run ZCode checks");
    const out: ImportedChat[] = [];
    await importAgentChats("ZCode", extraHome, (c) => out.push(c));
    expect(out.length).toBe(1);
    expect(out[0].title).toBe("ZCode chat");
    expect(out[0].messages.map((m) => m.content)).toEqual(["z q", "z a"]);
  });
  it("scans and imports Continue config YAML with nested mcp/prompts/rules and reasoning fields", async () => {
    const summaries = await scanAgentImports(extraHome);
    const cont = summaries.find((s) => s.agent === "Continue")!;
    expect(cont.credentials[0].apiKey).toBe("sk-continue-extra-key");
    expect(cont.credentials[0].baseUrl).toBe("https://api.extra.example");
    const yamlMcp = cont.mcpServers.find((m) => m.name === "yaml-mcp")!;
    expect(yamlMcp.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "yaml-srv"], env: { Y: "1" }, cwd: "/tmp/yaml" });
    const yamlSse = cont.mcpServers.find((m) => m.name === "yaml-sse")!;
    expect(yamlSse.transport).toEqual({ type: "sse", url: "https://yaml.example/sse", headers: { Authorization: "Bearer yaml-tok" } });
    expect(cont.mcpServers.find((m) => m.name === "nested-mcp")?.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "nested-srv"], env: { N: "2" }, cwd: "/tmp/nested" });
    expect(cont.mcpServers.find((m) => m.name === "nested-sse")?.transport).toEqual({ type: "sse", url: "https://nested.example/sse", headers: { Authorization: "Bearer tok" } });
    expect(cont.prompts.map((p) => p.name)).toContain("deep-prompt");
    expect(cont.rules.map((r) => r.name)).toEqual(expect.arrayContaining(["react", "not-invokable"]));
    const out: ImportedChat[] = [];
    await importAgentChats("Continue", extraHome, (c) => out.push(c));
    const chat = out.find((c) => c.id.includes("cont-extra"))!;
    expect(chat.messages[0].content).toBe("extra q");
    expect(chat.messages[1]).toMatchObject({ role: "assistant", content: "extra a", thinking: "assistant reasoning" });
    expect(chat.steps?.filter((s) => s.type === "thought").map((s) => s.content)).toEqual(["from reasoning_content", "assistant reasoning"]);
  });
});
describe("agent import fallbacks", () => {
  it("falls back to claude_messages.json for scan counts and imports reasoning stored in content", async () => {
    const h = await fsp.mkdtemp(path.join(os.tmpdir(), "arc-import-regress-"));
    try {
      const globalStorage = path.join(h, "AppData", "Roaming", "Code", "User", "globalStorage");
      const clineTask = path.join(globalStorage, "saoudrizwan.claude-dev", "tasks", "fallback-task");
      fs.mkdirSync(clineTask, { recursive: true });
      fs.writeFileSync(path.join(clineTask, "claude_messages.json"), JSON.stringify([
        { role: "user", content: "fallback q", ts: 1700000000000 },
        { role: "assistant", content: "fallback a", ts: 1700000001000 },
      ]));
      const rooTask = path.join(globalStorage, "rooveterinaryinc.roo-cline", "tasks", "reason-task");
      fs.mkdirSync(rooTask, { recursive: true });
      fs.writeFileSync(path.join(rooTask, "api_conversation_history.json"), JSON.stringify([
        { role: "user", content: "reason q", ts: 1700000010000 },
        { role: "assistant", type: "reasoning", content: "legacy reasoning from content", ts: 1700000011000 },
        { role: "assistant", content: "reason a", ts: 1700000012000 },
      ]));
      const zcode = path.join(h, ".zcode");
      fs.mkdirSync(path.join(zcode, "v2"), { recursive: true });
      fs.writeFileSync(path.join(zcode, "v2", "config.json"), JSON.stringify({
        mcpServers: { "z-v2-mcp": { command: "npx", args: ["-y", "v2-srv"] } },
      }));
      fs.writeFileSync(path.join(zcode, "config.json"), JSON.stringify({
        mcp: { servers: { "z-legacy-mcp": { type: "sse", url: "https://legacy.example/sse", headers: { X: "1" } } } },
      }));
      const summaries = await scanAgentImports(h);
      const cline = summaries.find((s) => s.agent === "Cline")!;
      expect(cline.chats).toBe(1);
      expect(cline.messages).toBe(2);
      const clineChats: ImportedChat[] = [];
      await importAgentChats("Cline", h, (c) => clineChats.push(c));
      expect(clineChats[0].messages.map((m) => m.content)).toEqual(["fallback q", "fallback a"]);
      const roo = summaries.find((s) => s.agent === "Roo Code")!;
      expect(roo.chats).toBe(1);
      const rooChats: ImportedChat[] = [];
      await importAgentChats("Roo Code", h, (c) => rooChats.push(c));
      expect(rooChats[0].steps?.find((s) => s.type === "thought")?.content).toBe("legacy reasoning from content");
      const zcodeMcp = summaries.find((s) => s.agent === "ZCode")!.mcpServers;
      expect(zcodeMcp.find((m) => m.name === "z-v2-mcp")?.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "v2-srv"] });
      expect(zcodeMcp.find((m) => m.name === "z-legacy-mcp")?.transport).toEqual({ type: "sse", url: "https://legacy.example/sse", headers: { X: "1" } });
    } finally {
      await fsp.rm(h, { recursive: true, force: true });
    }
  });
});