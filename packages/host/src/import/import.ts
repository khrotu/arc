import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PROVIDERS } from "../providers/catalog.js";
import { splitFrontmatter, parseFlatFrontmatter } from "../util/frontmatter.js";
import { prettyToolTitle } from "../agent/agent.js";
import type { ProviderKind } from "../protocol/protocol.js";
export interface ImportCredential {
  key: string;
  agent: string;
  provider: string;
  label: string;
  kind: ProviderKind;
  baseUrl?: string;
  apiKey: string;
}
export interface ImportCredentialPreview {
  key: string;
  provider: string;
  label: string;
  baseUrl?: string;
  kind: ProviderKind;
  keyPreview: string;
}
export interface ImportMcpServer {
  name: string;
  transport: { type: "stdio"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string } | { type: "http" | "sse"; url: string; headers?: Record<string, string> };
  enabled: boolean;
  source: string;
}
export interface ImportMcpPreview {
  name: string;
  transport: string;
  enabled: boolean;
}
export interface ImportSkill {
  name: string;
  description: string;
  content: string;
  source: string;
}
export interface ImportSkillPreview {
  name: string;
  description: string;
}
export interface ImportMemory {
  category: string;
  content: string;
  source: string;
}
export interface ImportMemoryPreview {
  category: string;
  preview: string;
}
export interface ImportRule {
  name: string;
  body: string;
  source: string;
}
export interface ImportRulePreview {
  name: string;
  preview: string;
}
export interface ImportMode {
  slug: string;
  name: string;
  roleDefinition: string;
  description: string;
  whenToUse: string;
  customInstructions?: string;
  groups: string[];
  source: string;
}
export interface ImportModePreview {
  slug: string;
  name: string;
}
export interface ImportPrompt {
  name: string;
  content: string;
  source: string;
}
export interface ImportPromptPreview {
  name: string;
  preview: string;
}
export interface ImportAgentSummary {
  agent: string;
  via: string;
  chats: number;
  messages: number;
  credentials: ImportCredential[];
  mcpServers: ImportMcpServer[];
  skills: ImportSkill[];
  memories: ImportMemory[];
  rules: ImportRule[];
  modes: ImportMode[];
  prompts: ImportPrompt[];
}
export interface ImportAgentSummaryPreview {
  agent: string;
  via: string;
  chats: number;
  messages: number;
  credentials: ImportCredentialPreview[];
  mcpServers: ImportMcpPreview[];
  skills: ImportSkillPreview[];
  memories: ImportMemoryPreview[];
  rules: ImportRulePreview[];
  modes: ImportModePreview[];
  prompts: ImportPromptPreview[];
}
export interface ImportedMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  ts: number;
  thinking?: string;
  toolCalls?: { id: string; name: string; args: Record<string, unknown> }[];
  toolCallId?: string;
}
export interface ImportedStep {
  id: string;
  type: "thought" | "tool";
  title: string;
  ts: number;
  content?: string;
  output?: string;
  toolName?: string;
}
export interface ImportedChat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ImportedMessage[];
  steps?: ImportedStep[];
}
export interface ImportChatsResult {
  chats: number;
  messages: number;
  bytes: number;
}
const KIND_ALIASES: Record<string, string> = {
  moonshotai: "kimi", "moonshotai-cn": "kimi-cn", "moonshot": "kimi",
  "z.ai": "z-ai", "zai": "z-ai", "zai-cn": "z-ai-cn", "zai-coding-plan": "zai-coding-plan",
  "z.ai - coding plan": "zai-coding-plan", "zhipu": "z-ai",
  "openai-native": "openai", "openai compatible": "openai-compatible", "openricompatible": "openai-compatible",
  "qwen": "dashscope", "qwen-code": "dashscope", "nousresearch": "openai-compatible", "litellm": "litellm-proxy",
  "claude-code": "anthropic", "vscode-lm": "openai-compatible", "lmstudio": "openai-compatible",
  "huggingface": "openai-compatible", "sapaicore": "openai-compatible", "amazon-bedrock": "openai-compatible",
  "google-vertex": "openai-compatible", "gemini": "google", "claude": "anthropic", "claudemin": "anthropic",
};
export function maskKey(key: string): string {
  if (key.length <= 12) return "\u2022\u2022\u2022";
  return `${key.slice(0, 4)}\u2022\u2022\u2022${key.slice(-4)}`;
}
function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
const TOOL_KIND_MAP: Record<string, string> = {
  read: "file.read", readfile: "file.read", view: "file.read", openfile: "file.read",
  write: "file.write", writefile: "file.write", writetofile: "file.write", createnewfile: "file.write", writecontent: "file.write",
  edit: "file.edit", editfile: "file.edit", replaceinfile: "file.edit", applydiff: "file.edit", applypatch: "file.edit", insertcontent: "file.edit", searchandreplace: "file.edit", multiedit: "file.edit", strreplace: "file.edit", editnotebook: "file.edit",
  grep: "file.grep", grepsearch: "file.grep", searchfiles: "file.grep", searchfilecontent: "file.grep", ripgrepsearch: "file.grep", contentsearch: "file.grep",
  glob: "file.glob", globfilesearch: "file.glob", fileglobsearch: "file.glob", globsearch: "file.glob", findfiles: "file.glob",
  ls: "file.glob", list: "file.glob", listfiles: "file.glob", listdir: "file.glob", listdirtoplevel: "file.glob", listrecursivebymatchtype: "file.glob",
  bash: "shell.run", command: "shell.run", executecommand: "shell.run", runterminalcommand: "shell.run", runterminalcmd: "shell.run", terminalcommand: "shell.run",
  webfetch: "web.fetch", fetchwebpage: "web.fetch", readurlcontent: "web.fetch", fetch: "web.fetch",
  websearch: "web.search", searchweb: "web.search", searchwebfromquery: "web.search",
  browseraction: "browser.navigate", inspectsite: "browser.navigate", browsernavigate: "browser.navigate",
  usemcptool: "mcp.call",
  newtask: "subagent.spawn", subtask: "subagent.spawn", task: "subagent.spawn", spawnagent: "subagent.spawn",
  todowrite: "todo.write",
};
function mapTool(name: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const arc = TOOL_KIND_MAP[key];
  if (!arc) return { name, args };
  const p = (...ks: string[]): string | undefined => {
    for (const k of ks) {
      const v = args[k];
      if (typeof v === "string" && v) return v;
    }
    return undefined;
  };
  let conv: Record<string, unknown> | undefined;
  if (arc === "file.read") {
    const path = p("path", "filepath", "file_path", "filePath", "filename", "target_file");
    if (path) conv = { path };
  } else if (arc === "file.write") {
    const path = p("path", "filepath", "file_path", "filePath", "filename", "target_file");
    const content = typeof args.content === "string" ? args.content : undefined;
    if (path || content !== undefined) conv = { ...(path ? { path } : {}), ...(content !== undefined ? { content } : {}) };
  } else if (arc === "file.edit") {
    const path = p("path", "filepath", "file_path", "filePath", "filename", "target_file");
    const search = p("search", "old_string", "oldstring", "oldString", "find_text", "diff");
    const replace = p("replace", "new_string", "newstring", "newString", "replacement");
    if (path || search || replace) conv = { ...(path ? { path } : {}), ...(search ? { search } : {}), ...(replace ? { replace } : {}) };
  } else if (arc === "file.grep") {
    const pattern = p("pattern", "query", "regex", "search_query", "query_to_search");
    const include = p("include", "file_pattern", "filePattern");
    if (pattern || include) conv = { ...(pattern ? { pattern } : {}), ...(include ? { include } : {}) };
  } else if (arc === "file.glob") {
    const pattern = p("pattern", "glob", "dirPath", "dirpath", "directory", "path");
    if (pattern) conv = { pattern };
  } else if (arc === "shell.run") {
    const command = p("command", "cmd");
    const cwd = p("cwd", "working_dir", "workingDir");
    if (command || cwd) conv = { ...(command ? { command } : {}), ...(cwd ? { cwd } : {}) };
  } else if (arc === "web.fetch") {
    const url = p("url", "uri", "baseUrl");
    if (url) conv = { url };
  } else if (arc === "web.search") {
    const query = p("query", "q", "search_query");
    if (query) conv = { query };
  }
  return { name: arc, args: conv && Object.keys(conv).length ? conv : args };
}
function catalogKind(provider: string): { kind: ProviderKind; label?: string; baseUrl?: string } {
  const lower = provider.toLowerCase();
  const alias = KIND_ALIASES[lower] ?? KIND_ALIASES[slug(lower)];
  const target = (alias ?? slug(lower)).replace(/[^a-z0-9.-]/g, "");
  const spec = PROVIDERS.find((p) => p.kind === target);
  if (spec) return { kind: spec.kind, label: spec.label, baseUrl: spec.defaultBaseUrl };
  return { kind: "openai-compatible" };
}
function labelFor(provider: string, kind: ProviderKind): string {
  const spec = PROVIDERS.find((p) => p.kind === kind);
  return spec?.label ?? provider.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
function ts(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? (/^\d+$/.test(v) ? Number(v) : Date.parse(v)) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n < 1e12 ? n * 1000 : n);
}
function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((b) => b && typeof b === "object" && (b as Record<string, unknown>).type === "text" && typeof (b as Record<string, unknown>).text === "string").map((b) => (b as Record<string, unknown>).text as string).join("\n");
  }
  return "";
}
function tryParse(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== "string") return undefined;
  try { const p = JSON.parse(v); return p && typeof p === "object" && !Array.isArray(p) ? p as Record<string, unknown> : undefined; } catch { return undefined; }
}
type SqliteDb = { prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[]; get(...params: unknown[]): Record<string, unknown> | undefined; iterate(...params: unknown[]): IterableIterator<Record<string, unknown>> }; close(): void };
let sqliteLoader: (() => { DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => SqliteDb }) | undefined;
function openSqlite(dbPath: string): { db: SqliteDb; dispose: () => Promise<void> } | undefined {
  if (!sqliteLoader) {
    try { sqliteLoader = () => require("node:sqlite"); } catch { return undefined; }
  }
  let DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => SqliteDb;
  try { ({ DatabaseSync } = sqliteLoader()); } catch { return undefined; }
  try { const db = new DatabaseSync(dbPath, { readOnly: true }); return { db, dispose: async () => { try { db.close(); } catch { } } }; } catch { }
  const tmp = path.join(os.tmpdir(), `arc-import-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    let totalBytes = 0;
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = dbPath + suffix;
      if (!fs.existsSync(src)) continue;
      totalBytes += fs.statSync(src).size;
      if (totalBytes > 512 * 1024 * 1024) return undefined;
    }
    fs.mkdirSync(tmp, { recursive: true });
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = dbPath + suffix;
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, path.basename(dbPath) + suffix));
    }
    return { db: new DatabaseSync(path.join(tmp, path.basename(dbPath)), { readOnly: true }), dispose: async () => { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); } };
  } catch {
    void fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    return undefined;
  }
}
function homePaths(home: string) {
  const appData = path.join(home, "AppData", "Roaming");
  const codeBases = [path.join(appData, "Code"), path.join(appData, "Code - Insiders")];
  const rooTasks = codeBases.map((b) => path.join(b, "User", "globalStorage", "rooveterinaryinc.roo-cline", "tasks"));
  const rooBases = codeBases.map((b) => path.join(b, "User", "globalStorage", "rooveterinaryinc.roo-cline"));
  const kiloBases = codeBases.map((b) => path.join(b, "User", "globalStorage", "kilocode.kilo-code"));
  return {
    clineSecrets: path.join(home, ".cline", "data", "secrets.json"),
    clineTasks: [path.join(appData, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "tasks"), path.join(appData, "Code - Insiders", "User", "globalStorage", "saoudrizwan.claude-dev", "tasks")],
    clineMcp: [
      path.join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
      path.join(appData, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "settings", "cline_mcp_settings.json"),
    ],
    clineSkills: [path.join(home, ".cline", "skills"), path.join(home, ".agents", "skills")],
    clineWorkflows: [path.join(home, ".cline", "workflows")],
    clineRules: [path.join(home, ".cline", "rules")],
    kiloDb: path.join(home, ".local", "share", "kilo", "kilo.db"),
    kiloMemoryDir: path.join(home, ".local", "share", "kilo", "memory"),
    kiloMcp: kiloBases.map((b) => path.join(b, "settings", "mcp_settings.json")),
    kiloModes: kiloBases.map((b) => path.join(b, "settings", "custom_modes.yaml")),
    kiloSkills: [path.join(home, ".kilo", "skills"), path.join(home, ".kilocode", "skills")],
    kiloWorkflows: [path.join(home, ".kilo", "workflows"), path.join(home, ".kilocode", "workflows")],
    kiloRules: [path.join(home, ".kilo", "rules"), path.join(home, ".kilocode", "rules")],
    rooTasks,
    rooBases,
    rooSecrets: rooBases.map((b) => path.join(b, "secrets.json")),
    rooState: rooBases.map((b) => path.join(b, "global-state.json")),
    rooMcp: rooBases.map((b) => path.join(b, "settings", "mcp_settings.json")),
    rooModes: rooBases.map((b) => path.join(b, "settings", "custom_modes.yaml")),
    rooSkills: [path.join(home, ".roo", "skills"), path.join(home, ".agents", "skills")],
    rooCommands: [path.join(home, ".roo", "commands")],
    rooRules: [path.join(home, ".roo", "rules")],
    opencodeDb: path.join(home, ".local", "share", "opencode", "opencode.db"),
    opencodeAuth: path.join(home, ".local", "share", "opencode", "auth.json"),
    opencodeConfig: path.join(home, ".config", "opencode", "opencode.json"),
    opencodeSkills: [path.join(home, ".config", "opencode", "skill"), path.join(home, ".config", "opencode", "skills")],
    opencodeCommands: [path.join(home, ".config", "opencode", "command"), path.join(home, ".config", "opencode", "commands")],
    opencodeAgents: [path.join(home, ".config", "opencode", "agent"), path.join(home, ".config", "opencode", "agents")],
    zcodeDb: path.join(home, ".zcode", "cli", "db", "db.sqlite"),
    zcodeConfig: path.join(home, ".zcode", "v2", "config.json"),
    zcodeCliConfig: path.join(home, ".zcode", "cli", "config.json"),
    zcodeSkills: [path.join(home, ".zcode", "skills"), path.join(home, ".agents", "skills")],
    continueSessions: path.join(home, ".continue", "sessions"),
    continueConfig: path.join(home, ".continue", "config.yaml"),
    continueMcpDir: path.join(home, ".continue", "mcpServers"),
    continuePrompts: path.join(home, ".continue", "prompts"),
    continueRules: path.join(home, ".continue", "rules"),
  };
}
function readJson(p: string): unknown {
  try {
    const stat = fs.statSync(p);
    if (stat.size > 64 * 1024 * 1024) return undefined;
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch { return undefined; }
}
const MAX_SCAN_ENTRIES = 2000;
function pushCredential(out: ImportCredential[], agent: string, rec: { provider: string; id?: string; baseUrl?: string; apiKey: unknown }) {
  const key = typeof rec.apiKey === "string" ? rec.apiKey : "";
  if (!key) return;
  const mapped = catalogKind(rec.provider);
  out.push({
    key: `${agent}|${slug(rec.provider)}|${key.slice(-8)}`,
    agent,
    provider: rec.provider,
    label: labelFor(rec.provider, mapped.kind),
    kind: mapped.kind,
    baseUrl: rec.baseUrl ?? mapped.baseUrl,
    apiKey: key,
  });
}
function dedupeCredentials(creds: ImportCredential[]): ImportCredential[] {
  const seen = new Set<string>();
  return creds.filter((c) => {
    const fingerprint = `${c.provider}|${c.apiKey}`;
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
}
function collectSqliteCredentials(out: ImportCredential[], agent: string, dbPath: string, table: string) {
  const opened = openSqlite(dbPath);
  if (!opened) return;
  const { db, dispose } = opened;
  try {
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all()) {
      if (!row.integration_id) continue;
      const parsed = tryParse(row.value) ?? {};
      if (parsed.type === "oauth" || typeof parsed.refresh === "string") continue;
      const provider = String(row.integration_id);
      const key = typeof parsed.key === "string" ? parsed.key : typeof parsed.apiKey === "string" ? parsed.apiKey : typeof parsed.token === "string" ? parsed.token : undefined;
      if (!key || key === "opencode-oauth-dummy-key") continue;
      pushCredential(out, agent, { provider, baseUrl: (parsed.baseUrl ?? parsed.base_url) as string | undefined, apiKey: key });
    }
  } catch { } finally { void dispose(); }
}
function collectJsonCredentials(out: ImportCredential[], agent: string, filePath: string) {
  const root = readJson(filePath);
  if (!root || typeof root !== "object") return;
  if (path.basename(filePath) === "secrets.json" || path.basename(filePath) === "auth.json") {
    for (const [k, v] of Object.entries(root as Record<string, unknown>)) {
      if (/(oauth|nonce|secrets|credentials|accountid|sessiontoken|refreshtoken|accesstoken)$/i.test(k) || /^(cline|api)$/i.test(k.replace(/(ApiKey|Token)$/i, ""))) continue;
      if (typeof v === "string") pushCredential(out, agent, { provider: k.replace(/(ApiKey|Token)$/i, ""), apiKey: v });
      else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        if (o.type === "oauth") continue;
        pushCredential(out, agent, { provider: k, apiKey: o.key ?? o.apiKey ?? o.token, baseUrl: (typeof o.baseUrl === "string" ? o.baseUrl : undefined) });
      }
    }
    return;
  }
  const providers = (root as Record<string, unknown>).provider;
  if (!providers || typeof providers !== "object") return;
  for (const [pid, pv] of Object.entries(providers as Record<string, unknown>)) {
    const o = pv && typeof pv === "object" ? (pv as Record<string, unknown>).options as Record<string, unknown> | undefined : undefined;
    if (!o || typeof o.apiKey !== "string" || !o.apiKey) continue;
    pushCredential(out, agent, { provider: String((pv as Record<string, unknown>).name ?? pid), baseUrl: typeof o.baseURL === "string" ? o.baseURL : typeof o.baseUrl === "string" ? o.baseUrl : undefined, apiKey: o.apiKey });
  }
}
function parseContinueYaml(text: string): { provider: string; model: string; baseUrl?: string; apiKey: string }[] {
  const out: { provider: string; model: string; baseUrl?: string; apiKey: string }[] = [];
  let current: Partial<{ provider: string; model: string; baseUrl: string; apiKey: string }> | null = null;
  const flush = () => { if (current?.apiKey) out.push(current as { provider: string; model: string; baseUrl?: string; apiKey: string }); current = null; };
  const unquote = (s: string) => s.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1").trim();
  let inModels = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    const kv = /^(\w+)\s*:\s*(.*)$/.exec(line);
    if (indent === 0) { flush(); inModels = kv?.[1] === "models"; continue; }
    if (line.startsWith("- ")) {
      flush();
      if (inModels) current = {};
      const first = /^-\s*(\w+)\s*:\s*(.*)$/.exec(line);
      if (current && first) (current as Record<string, unknown>)[first[1]] = unquote(first[2]);
      continue;
    }
    if (kv && current) {
      if (kv[1] === "model") current.model = unquote(kv[2]);
      else if (kv[1] === "provider") current.provider = unquote(kv[2]);
      else if (kv[1] === "apiBase") current.baseUrl = unquote(kv[2]);
      else if (kv[1] === "apiKey") current.apiKey = unquote(kv[2]);
      else (current as Record<string, unknown>)[kv[1]] = unquote(kv[2]);
    }
  }
  flush();
  return out;
}
const MAX_EXTRA_BYTES = 256 * 1024;
function readTextCapped(p: string, cap = MAX_EXTRA_BYTES): string | undefined {
  try {
    const stat = fs.statSync(p);
    if (stat.size > cap * 4) return undefined;
    const raw = fs.readFileSync(p, "utf8");
    return raw.length > cap * 4 ? raw.slice(0, cap * 4) : raw;
  } catch { return undefined; }
}
function parseSimpleFrontmatter(raw: string): { data: Record<string, string>; body: string } {
  const block = splitFrontmatter(raw, ["---", "..."]);
  return { data: parseFlatFrontmatter(block.front, true), body: block.body };
}
function normalizeMcpServers(root: unknown, source: string): ImportMcpServer[] {
  const out: ImportMcpServer[] = [];
  if (!root || typeof root !== "object") return out;
  const rec = root as Record<string, unknown>;
  const mcpObj = rec.mcp && typeof rec.mcp === "object" ? rec.mcp as Record<string, unknown> : undefined;
  const container = (rec.mcpServers && typeof rec.mcpServers === "object" ? rec.mcpServers : mcpObj?.servers && typeof mcpObj.servers === "object" ? mcpObj.servers : mcpObj && Object.keys(mcpObj).length && Object.values(mcpObj).every((v) => v && typeof v === "object") ? mcpObj : undefined) as Record<string, unknown> | undefined;
  const servers = container ?? (rec.servers && typeof rec.servers === "object" ? rec.servers as Record<string, unknown> : undefined);
  if (!servers || typeof servers !== "object") return out;
  for (const [name, v] of Object.entries(servers)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const enabled = o.disabled === true ? false : o.enabled === false ? false : true;
    const transportType = typeof o.type === "string" ? o.type.toLowerCase() : typeof o.transportType === "string" ? String(o.transportType).toLowerCase() : undefined;
    const nested = o.transport && typeof o.transport === "object" ? o.transport as Record<string, unknown> : undefined;
    const getStr = (k: string): string | undefined => typeof o[k] === "string" && (o[k] as string) ? o[k] as string : nested && typeof nested[k] === "string" ? nested[k] as string : undefined;
    const getCmd = (): { command: string; args?: string[] } | undefined => {
      const direct = o.command ?? nested?.command;
      if (typeof direct === "string" && direct) return { command: direct };
      if (Array.isArray(direct) && direct.length) return { command: String(direct[0]), args: direct.slice(1).map(String) };
      return undefined;
    };
    const cmd = getCmd();
    const command = cmd?.command;
    const url = getStr("url");
    if (command) {
      const rawArgs = (o.args ?? nested?.args) as unknown;
      const args = cmd?.args ?? (Array.isArray(rawArgs) ? rawArgs.map(String) : typeof rawArgs === "string" ? [rawArgs] : undefined);
      const rawEnv = (o.env ?? o.environment ?? nested?.env ?? nested?.environment) as unknown;
      const env: Record<string, string> | undefined = rawEnv && typeof rawEnv === "object" ? Object.fromEntries(Object.entries(rawEnv as Record<string, unknown>).filter(([, vv]) => typeof vv === "string").map(([kk, vv]) => [kk, vv as string])) : undefined;
      const cwd = getStr("cwd");
      out.push({ name, transport: { type: "stdio", command, ...(args ? { args } : {}), ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) }, enabled, source });
    } else if (url) {
      const rawHeaders = (o.headers ?? nested?.headers) as unknown;
      const headers: Record<string, string> | undefined = rawHeaders && typeof rawHeaders === "object" ? Object.fromEntries(Object.entries(rawHeaders as Record<string, unknown>).filter(([, vv]) => typeof vv === "string").map(([kk, vv]) => [kk, vv as string])) : undefined;
      const t = transportType === "sse" ? "sse" as const : "http" as const;
      out.push({ name, transport: { type: t, url, ...(headers ? { headers } : {}) }, enabled, source });
    }
  }
  return out;
}
function collectMcpFile(out: ImportMcpServer[], filePath: string) {
  const root = readJson(filePath);
  if (!root) return;
  for (const s of normalizeMcpServers(root, filePath)) {
    if (!out.some((e) => e.name === s.name && JSON.stringify(e.transport) === JSON.stringify(s.transport))) out.push(s);
  }
}
function collectContinueMcpDir(out: ImportMcpServer[], dir: string) {
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir).filter((e) => e.endsWith(".yaml") || e.endsWith(".yml") || e.endsWith(".json")).slice(0, 200); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e);
    if (e.endsWith(".json")) { collectMcpFile(out, full); continue; }
    const raw = readTextCapped(full, 64 * 1024);
    if (!raw) continue;
    const blocks = raw.split(/^\s*-\s+/m);
    for (const b of blocks) {
      const name = /^\s*name\s*:\s*(.+)$/m.exec(b)?.[1]?.replace(/["']/g, "").trim();
      const command = /^\s*command\s*:\s*(.+)$/m.exec(b)?.[1]?.replace(/["']/g, "").trim();
      const url = /^\s*url\s*:\s*(.+)$/m.exec(b)?.[1]?.replace(/["']/g, "").trim();
      if (!name) continue;
      if (command && !out.some((s) => s.name === name)) {
        const argsM = /^\s*args\s*:\s*\[(.*)\]/m.exec(b)?.[1];
        const args = argsM ? argsM.split(",").map((s) => s.trim().replace(/["']/g, "")).filter(Boolean) : undefined;
        out.push({ name, transport: { type: "stdio", command, ...(args?.length ? { args } : {}) }, enabled: true, source: full });
      } else if (url && !out.some((s) => s.name === name)) {
        out.push({ name, transport: { type: "http", url }, enabled: true, source: full });
      }
    }
    try { const asJson = JSON.parse(raw); for (const s of normalizeMcpServers(asJson, full)) if (!out.some((e) => e.name === s.name)) out.push(s); } catch { }
  }
}
function parseContinueMcpYaml(text: string): ImportMcpServer[] {
  const out: ImportMcpServer[] = [];
  const lines = text.split(/\r?\n/);
  let inMcp = false;
  let current: { name?: string; command?: string; url?: string; args?: string[] } | null = null;
  const flush = () => {
    if (current?.name && (current.command || current.url)) {
      out.push(current.url && !current.command
        ? { name: current.name, transport: { type: "http", url: current.url }, enabled: true, source: "config.yaml" }
        : { name: current.name!, transport: { type: "stdio", command: current.command!, ...(current.args?.length ? { args: current.args } : {}) }, enabled: true, source: "config.yaml" });
    }
    current = null;
  };
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) { flush(); inMcp = /^mcpServers\s*:/.test(line); continue; }
    if (!inMcp) continue;
    if (line.startsWith("- ")) {
      flush(); current = {};
      const m = /^-\s*(\w+)\s*:\s*(.*)$/.exec(line);
      if (m && current) (current as Record<string, unknown>)[m[1]] = m[2].replace(/^["']|["']$/g, "");
      continue;
    }
    const kv = /^(\w+)\s*:\s*(.*)$/.exec(line);
    if (kv && current) {
      const v = kv[2].replace(/^["']|["']$/g, "").trim();
      if (kv[1] === "name" || kv[1] === "command" || kv[1] === "url") (current as Record<string, unknown>)[kv[1]] = v;
      else if (kv[1] === "args") current.args = v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
  }
  flush();
  return out;
}
async function scanMdFiles<T>(dirs: string[], cap: number, suffixes: string[], map: (file: string, raw: string) => T | undefined, keyOf: (item: T) => string): Promise<T[]> {
  const out: T[] = [];
  for (const dir of dirs) {
    let entries: string[] = [];
    try { entries = (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && suffixes.some((s) => e.name.endsWith(s))).map((e) => e.name).slice(0, cap); } catch { continue; }
    for (const file of entries) {
      const full = path.join(dir, file);
      const raw = readTextCapped(full);
      if (!raw) continue;
      const item = map(full, raw);
      if (!item || out.some((s) => keyOf(s) === keyOf(item))) continue;
      out.push(item);
      if (out.length >= cap) return out;
    }
  }
  return out;
}
async function scanSkillsDir(dirs: string[], cap = 100): Promise<ImportSkill[]> {
  const out: ImportSkill[] = [];
  for (const dir of dirs) {
    let entries: string[] = [];
    try { entries = (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).slice(0, cap); } catch { continue; }
    for (const name of entries) {
      const md = path.join(dir, name, "SKILL.md");
      const raw = readTextCapped(md);
      if (!raw) continue;
      const { data, body } = parseSimpleFrontmatter(raw);
      const skillName = (data.name || name).trim();
      if (!/^[a-z0-9-]+$/.test(skillName)) continue;
      const description = (data.description || body.split("\n")[0] || "").slice(0, 500);
      if (!description) continue;
      if (out.some((s) => s.name === skillName)) continue;
      out.push({ name: skillName, description, content: raw.slice(0, MAX_EXTRA_BYTES), source: md });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
async function scanWorkflowsDir(dirs: string[], cap = 100): Promise<ImportPrompt[]> {
  return scanMdFiles(dirs, cap, [".md"], (full, raw) => ({ name: path.basename(full, ".md"), content: raw.slice(0, MAX_EXTRA_BYTES), source: full }), (s) => s.name);
}
async function scanRulesDir(dirs: string[], cap = 100): Promise<ImportRule[]> {
  return scanMdFiles(dirs, cap, [".md"], (full, raw) => {
    if (!raw.trim()) return undefined;
    return { name: path.basename(full, ".md"), body: raw.slice(0, MAX_EXTRA_BYTES), source: full };
  }, (s) => s.name);
}
async function scanPromptsDir(dirs: string[], cap = 100): Promise<ImportPrompt[]> {
  return scanMdFiles(dirs, cap, [".md", ".prompt"], (full, raw) => {
    if (!raw.trim()) return undefined;
    const { data: promptFm } = parseSimpleFrontmatter(raw);
    if (promptFm.invokable === "false") return undefined;
    const name = (promptFm.name || path.basename(full).replace(/\.(md|prompt)$/, "")).trim();
    if (!name) return undefined;
    return { name, content: raw.slice(0, MAX_EXTRA_BYTES), source: full };
  }, (s) => s.name);
}
function parseCustomModesYaml(text: string): ImportMode[] {
  const out: ImportMode[] = [];
  try {
    const asJson = JSON.parse(text);
    const list = Array.isArray(asJson) ? asJson : Array.isArray((asJson as Record<string, unknown>).customModes) ? (asJson as Record<string, unknown>).customModes as Record<string, unknown>[] : [];
    for (const m of list) {
      if (!m || typeof m !== "object") continue;
      const slug = String((m as Record<string, unknown>).slug ?? "");
      if (!/^[A-Za-z0-9-]+$/.test(slug) || out.some((e) => e.slug === slug.toLowerCase())) continue;
      const groupsRaw = (m as Record<string, unknown>).groups;
      const groups = Array.isArray(groupsRaw) ? groupsRaw.map((g) => Array.isArray(g) ? String(g[0]) : String(g)) : [];
      out.push({
        slug: slug.toLowerCase(), name: String((m as Record<string, unknown>).name ?? slug),
        roleDefinition: String((m as Record<string, unknown>).roleDefinition ?? ""),
        description: String((m as Record<string, unknown>).description ?? ""),
        whenToUse: String((m as Record<string, unknown>).whenToUse ?? ""),
        customInstructions: typeof (m as Record<string, unknown>).customInstructions === "string" ? (m as Record<string, unknown>).customInstructions as string : undefined,
        groups, source: "custom_modes",
      });
    }
    if (out.length) return out;
  } catch { }
  const blocks = text.split(/^\s*-\s+slug\s*:/m);
  for (let i = 1; i < blocks.length; i++) {
    const b = `slug:${blocks[i]}`;
    const get = (k: string): string => {
      const m = new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, "m").exec(b);
      return m?.[1]?.replace(/^["']|["']$/g, "").trim() ?? "";
    };
    const slug = get("slug");
    if (!/^[A-Za-z0-9-]+$/.test(slug) || out.some((e) => e.slug === slug.toLowerCase())) continue;
    const roleDefinition = get("roleDefinition");
    const groupsM = /groups\s*:\s*\[(.*)\]/s.exec(b)?.[1] ?? "";
    const groups = groupsM.split(",").map((s) => s.trim().replace(/["'\[\]]/g, "")).filter(Boolean);
    out.push({
      slug: slug.toLowerCase(), name: get("name") || slug, roleDefinition,
      description: get("description"), whenToUse: get("whenToUse"),
      customInstructions: get("customInstructions") || undefined, groups, source: "custom_modes",
    });
  }
  return out.filter((m) => m.slug);
}
const KILO_NATIVE_MODES = new Set(["code", "architect", "ask", "debug", "orchestrator", "review"]);
function collectCustomModes(out: ImportMode[], files: string[]) {
  for (const f of files) {
    const raw = readTextCapped(f, 256 * 1024);
    if (!raw) continue;
    for (const m of parseCustomModesYaml(raw)) {
      if (KILO_NATIVE_MODES.has(m.slug) && !m.roleDefinition) continue;
      if (out.some((e) => e.slug === m.slug)) continue;
      out.push({ ...m, source: f });
    }
  }
}
const GROUP_TO_ARC_TOOLS: Record<string, string[]> = {
  read: ["file.read", "file.glob", "file.grep"],
  edit: ["file.read", "file.write", "file.edit"],
  command: ["shell.run"], browser: ["browser.navigate", "web.fetch", "web.search"],
  mcp: ["mcp.call"], modes: ["subagent.spawn"], memories: ["todo.write"],
};
export function groupsToAllowedTools(groups: string[]): string[] {
  const out = new Set<string>();
  for (const g of groups) {
    const mapped = GROUP_TO_ARC_TOOLS[g] ?? GROUP_TO_ARC_TOOLS[g.toLowerCase()];
    if (mapped) for (const t of mapped) out.add(t);
    else if (g.toLowerCase() === "read" || g.toLowerCase() === "edit") for (const t of GROUP_TO_ARC_TOOLS[g.toLowerCase()]!) out.add(t);
  }
  if (!out.size) for (const t of ["file.read", "file.glob", "file.grep"]) out.add(t);
  return [...out];
}
async function scanKiloMemory(dataDir: string, cap = 50): Promise<ImportMemory[]> {
  const out: ImportMemory[] = [];
  let entries: string[] = [];
  try { entries = (await fsp.readdir(dataDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).slice(0, 200); } catch { return out; }
  for (const dir of entries) {
    for (const file of ["project.md", "environment.md", "corrections.md"]) {
      const full = path.join(dataDir, dir, file);
      const raw = readTextCapped(full, 64 * 1024);
      if (!raw || !raw.trim()) continue;
      out.push({ category: `${dir}/${file.replace(".md", "")}`, content: raw.slice(0, 8000), source: full });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
function collectOpencodeConfigExtras(home: string, out: { mcp: ImportMcpServer[]; rules: ImportRule[] }) {
  const p = homePaths(home);
  const raw = readJson(p.opencodeConfig);
  if (!rootIsObj(raw)) return;
  for (const s of normalizeMcpServers(raw, p.opencodeConfig)) if (!out.mcp.some((e) => e.name === s.name)) out.mcp.push(s);
  const instructions = (raw as Record<string, unknown>).instructions;
  const list = Array.isArray(instructions) ? instructions.map(String).filter(Boolean) : typeof instructions === "string" ? [instructions] : [];
  for (const body of list.slice(0, 20)) {
    if (!body.trim() || out.rules.some((r) => r.body === body)) continue;
    out.rules.push({ name: `opencode-instructions-${out.rules.length + 1}`, body: body.slice(0, MAX_EXTRA_BYTES), source: p.opencodeConfig });
  }
}
function collectZcodeConfigMcp(home: string, out: ImportMcpServer[]) {
  const p = homePaths(home);
  const root = readJson(p.zcodeCliConfig);
  if (!rootIsObj(root)) return;
  const mcp = (root as Record<string, unknown>).mcp;
  if (mcp && typeof mcp === "object") {
    const servers = ((mcp as Record<string, unknown>).servers ?? mcp) as unknown;
    for (const s of normalizeMcpServers({ mcpServers: servers }, p.zcodeCliConfig)) if (!out.some((e) => e.name === s.name)) out.push(s);
  }
}
function rootIsObj(v: unknown): v is Record<string, unknown> { return !!v && typeof v === "object" && !Array.isArray(v); }
function collectRooCredentials(out: ImportCredential[], agent: string, files: string[]) {
  for (const f of files) {
    const root = readJson(f);
    if (!rootIsObj(root)) continue;
    for (const [k, v] of Object.entries(root)) {
      if (!/api.*key|token/i.test(k)) continue;
      if (/(nonce|accountid|sessiontoken)$/i.test(k)) continue;
      if (typeof v === "string" && v) pushCredential(out, agent, { provider: k.replace(/(ApiKey|Token)$/i, ""), apiKey: v });
    }
  }
}
async function countApiHistories(tasksDirs: string[]): Promise<{ chats: number; messages: number }> {
  let chats = 0, messages = 0;
  for (const tasksDir of tasksDirs) {
    let dirs: string[] = [];
    try { dirs = (await fsp.readdir(tasksDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).slice(0, MAX_SCAN_ENTRIES); } catch { continue; }
    for (const dir of dirs) {
      const v = readJson(path.join(tasksDir, dir, "api_conversation_history.json"));
      if (Array.isArray(v)) { chats++; messages += v.length; }
    }
  }
  return { chats, messages };
}
export async function scanAgentImports(home: string = os.homedir()): Promise<ImportAgentSummary[]> {
  const p = homePaths(home);
  const out: ImportAgentSummary[] = [];
  const exists = (f: string) => { try { return fs.existsSync(f); } catch { return false; } };
  const emptyExtras = () => ({ mcpServers: [] as ImportMcpServer[], skills: [] as ImportSkill[], memories: [] as ImportMemory[], rules: [] as ImportRule[], modes: [] as ImportMode[], prompts: [] as ImportPrompt[] });
  if (exists(p.clineSecrets) || p.clineTasks.some((t) => exists(t)) || p.clineMcp.some((f) => exists(f))) {
    const creds: ImportCredential[] = [];
    collectJsonCredentials(creds, "Cline", p.clineSecrets);
    const { chats, messages } = await countApiHistories(p.clineTasks);
    const ex = emptyExtras();
    for (const f of p.clineMcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    ex.skills = await scanSkillsDir(p.clineSkills);
    ex.prompts = await scanWorkflowsDir(p.clineWorkflows);
    ex.rules = await scanRulesDir(p.clineRules);
    out.push({ agent: "Cline", via: "VS Code extension saoudrizwan.claude-dev", chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (p.rooTasks.some((t) => exists(t)) || p.rooBases.some((b) => exists(b))) {
    const creds: ImportCredential[] = [];
    collectRooCredentials(creds, "Roo Code", p.rooSecrets);
    collectRooCredentials(creds, "Roo Code", p.rooState);
    const { chats, messages } = await countApiHistories(p.rooTasks);
    const ex = emptyExtras();
    for (const f of p.rooMcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    collectCustomModes(ex.modes, p.rooModes.filter((f) => exists(f)));
    ex.skills = await scanSkillsDir(p.rooSkills);
    ex.prompts = await scanWorkflowsDir(p.rooCommands);
    ex.rules = await scanRulesDir(p.rooRules);
    out.push({ agent: "Roo Code", via: "VS Code extension rooveterinaryinc.roo-cline", chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (exists(p.kiloDb) || p.kiloMcp.some((f) => exists(f)) || p.kiloModes.some((f) => exists(f))) {
    const creds: ImportCredential[] = [];
    collectSqliteCredentials(creds, "Kilo Code", p.kiloDb, "credential");
    const opened = openSqlite(p.kiloDb);
    let chats = 0, messages = 0;
    if (opened) {
      try {
        const row = opened.db.prepare("SELECT COUNT(DISTINCT session_id) chats, COUNT(*) messages FROM message").get();
        chats = Number(row?.chats ?? 0); messages = Number(row?.messages ?? 0);
      } catch { } finally { void opened.dispose(); }
    }
    const ex = emptyExtras();
    for (const f of p.kiloMcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    collectCustomModes(ex.modes, p.kiloModes.filter((f) => exists(f)));
    ex.skills = await scanSkillsDir(p.kiloSkills);
    const wf = await scanWorkflowsDir(p.kiloWorkflows);
    ex.prompts = wf;
    ex.rules = await scanRulesDir(p.kiloRules);
    ex.memories = await scanKiloMemory(p.kiloMemoryDir);
    out.push({ agent: "Kilo Code", via: p.kiloDb.replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (exists(p.opencodeDb) || exists(p.opencodeAuth) || exists(p.opencodeConfig)) {
    const creds: ImportCredential[] = [];
    collectJsonCredentials(creds, "OpenCode", p.opencodeAuth);
    const opened = exists(p.opencodeDb) ? openSqlite(p.opencodeDb) : undefined;
    let chats = 0, messages = 0;
    if (opened) {
      try {
        const row = opened.db.prepare("SELECT COUNT(DISTINCT session_id) chats, COUNT(*) messages FROM message").get();
        chats = Number(row?.chats ?? 0); messages = Number(row?.messages ?? 0);
      } catch { } finally { void opened.dispose(); }
    }
    const ex = emptyExtras();
    const cfgExtras: { mcp: ImportMcpServer[]; rules: ImportRule[] } = { mcp: [], rules: [] };
    if (exists(p.opencodeConfig)) collectOpencodeConfigExtras(home, cfgExtras);
    ex.mcpServers = cfgExtras.mcp;
    ex.rules = cfgExtras.rules;
    ex.skills = await scanSkillsDir(p.opencodeSkills);
    ex.prompts = [...(await scanWorkflowsDir(p.opencodeCommands)), ...(await scanWorkflowsDir(p.opencodeAgents))];
    out.push({ agent: "OpenCode", via: p.opencodeDb.replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (exists(p.zcodeDb) || exists(p.zcodeConfig) || exists(p.zcodeCliConfig)) {
    const creds: ImportCredential[] = [];
    collectJsonCredentials(creds, "ZCode", p.zcodeConfig);
    try {
      const cliRoot = readJson(p.zcodeCliConfig);
      if (rootIsObj(cliRoot)) {
        const providers = (cliRoot as Record<string, unknown>).providers;
        if (providers && typeof providers === "object") {
          for (const [pid, pv] of Object.entries(providers as Record<string, unknown>)) {
            if (!pv || typeof pv !== "object") continue;
            const o = pv as Record<string, unknown>;
            const access = o.access && typeof o.access === "object" ? o.access as Record<string, unknown> : undefined;
            const api = o.api && typeof o.api === "object" ? o.api as Record<string, unknown> : undefined;
            const apiKey = typeof access?.apiKey === "string" ? access.apiKey : typeof o.apiKey === "string" ? o.apiKey as string : undefined;
            const baseUrl = typeof api?.baseUrl === "string" ? api.baseUrl : typeof o.baseUrl === "string" ? o.baseUrl as string : undefined;
            if (apiKey) pushCredential(creds, "ZCode", { provider: pid, baseUrl, apiKey });
          }
        }
      }
    } catch { }
    const opened = exists(p.zcodeDb) ? openSqlite(p.zcodeDb) : undefined;
    let chats = 0, messages = 0;
    if (opened) {
      try {
        const row = opened.db.prepare("SELECT COUNT(DISTINCT session_id) chats, COUNT(*) messages FROM message").get();
        chats = Number(row?.chats ?? 0); messages = Number(row?.messages ?? 0);
      } catch { } finally { void opened.dispose(); }
    }
    const ex = emptyExtras();
    collectZcodeConfigMcp(home, ex.mcpServers);
    ex.skills = await scanSkillsDir(p.zcodeSkills);
    out.push({ agent: "ZCode", via: p.zcodeDb.replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (exists(p.continueSessions) || exists(p.continueConfig)) {
    const creds: ImportCredential[] = [];
    let continueText = "";
    try {
      continueText = fs.readFileSync(p.continueConfig, "utf8");
      for (const rec of parseContinueYaml(continueText)) pushCredential(creds, "Continue", { provider: rec.provider || rec.model, baseUrl: rec.baseUrl, apiKey: rec.apiKey });
    } catch { }
    let chats = 0, messages = 0;
    try {
      const entries = await fsp.readdir(p.continueSessions, { withFileTypes: true });
      let scanned = 0;
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith(".json") || e.name === "sessions.json") continue;
        if (++scanned > MAX_SCAN_ENTRIES) break;
        const v = readJson(path.join(p.continueSessions, e.name));
        if (!v || typeof v !== "object" || !Array.isArray((v as Record<string, unknown>).history)) continue;
        chats++;
        for (const item of (v as Record<string, unknown>).history as unknown[]) {
          const o = item && typeof item === "object" && (item as Record<string, unknown>).message && typeof (item as Record<string, unknown>).message === "object" ? (item as Record<string, unknown>).message as Record<string, unknown> : item as Record<string, unknown>;
          if (o?.role !== "user" && o?.role !== "assistant" && o?.role !== "thinking") continue;
          if (textBlocks(o.content).trim()) messages++;
        }
      }
    } catch { }
    const ex = emptyExtras();
    if (continueText) for (const s of parseContinueMcpYaml(continueText)) if (!ex.mcpServers.some((e) => e.name === s.name)) ex.mcpServers.push(s);
    collectContinueMcpDir(ex.mcpServers, p.continueMcpDir);
    ex.prompts = await scanPromptsDir([p.continuePrompts]);
    ex.rules = await scanRulesDir([p.continueRules]);
    out.push({ agent: "Continue", via: p.continueSessions.replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  return out;
}
export async function importAgentCredentials(summaries: ImportAgentSummary[], agent: string, keys: string[]): Promise<ImportCredential[]> {
  const summary = summaries.find((s) => s.agent === agent);
  if (!summary) return [];
  const wanted = new Set(keys);
  return summary.credentials.filter((c) => wanted.has(c.key));
}
export interface ImportProviderRef { id: string; kind: string; baseUrl?: string; apiKey?: string; apiKeys?: string[] }
export type CredentialPlan = { action: "create" } | { action: "append"; id: string; index: number } | { action: "skip"; id: string };
export function credentialTarget(providers: ImportProviderRef[], cred: ImportCredential): CredentialPlan {
  const existing = providers.find((p) => {
    if (p.kind !== cred.kind) return false;
    if (p.baseUrl && cred.baseUrl) return p.baseUrl === cred.baseUrl;
    if (cred.kind === "openai-compatible") return false;
    return true;
  });
  if (!existing) return { action: "create" };
  const cur = existing.apiKeys?.length ? existing.apiKeys : existing.apiKey ? [existing.apiKey] : [];
  if (cur.includes(cred.apiKey)) return { action: "skip", id: existing.id };
  return { action: "append", id: existing.id, index: cur.length };
}
type PendingChat = { sessionId: string; title?: string; createdAt: number; updatedAt: number; messages: ImportedMessage[]; steps: ImportedStep[]; callsById: Map<string, { name: string; args: Record<string, unknown> }> };
function finishChat(pending: PendingChat, agentSlug: string, sink: (chat: ImportedChat) => void): { messages: number; bytes: number } {
  const kept = pending.messages.filter((m) => m.content.trim() || m.toolCalls?.length || (m.role === "tool" && m.toolCallId));
  if (!kept.length && !pending.steps.length) return { messages: 0, bytes: 0 };
  const createdAt = kept[0]?.ts || pending.createdAt || Date.now();
  const updatedAt = kept[kept.length - 1]?.ts || pending.updatedAt || createdAt;
  const title = (pending.title ?? kept.find((m) => m.role === "user")?.content ?? pending.sessionId).slice(0, 60).trim() || pending.sessionId;
  sink({ id: `imp-${agentSlug}-${pending.sessionId}`.slice(0, 120), title, createdAt, updatedAt, messages: kept, steps: pending.steps });
  return { messages: kept.length, bytes: kept.reduce((n, m) => n + m.content.length + (m.thinking?.length ?? 0), 0) + pending.steps.reduce((n, s) => n + (s.content?.length ?? 0) + (s.output?.length ?? 0), 0) };
}
export async function importAgentChats(agent: string, home: string, sink: (chat: ImportedChat) => void, onProgress?: (done: number, total: number) => void): Promise<ImportChatsResult> {
  const p = homePaths(home);
  const agentSlug = slug(agent);
  const MAX_IMPORT_CHATS = 200;
  const MAX_IMPORT_BYTES = 256 * 1024 * 1024;
  let chats = 0, messages = 0, bytes = 0;
  if (agent === "Cline" || agent === "Roo Code") {
    const tasksDirs = agent === "Cline" ? p.clineTasks : p.rooTasks;
    let dirs: string[] = [];
    for (const tasksDir of tasksDirs) {
      try { dirs = dirs.concat((await fsp.readdir(tasksDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).map((n) => path.join(tasksDir, n))); } catch { }
    }
    const capped = dirs.slice(0, MAX_IMPORT_CHATS);
    let done = 0;
    for (const dir of capped) {
      if (bytes >= MAX_IMPORT_BYTES) break;
      const v = readJson(path.join(dir, "api_conversation_history.json"));
      if (!Array.isArray(v)) { done++; continue; }
      const pending: PendingChat = { sessionId: path.basename(dir), createdAt: 0, updatedAt: 0, messages: [], steps: [], callsById: new Map() };
      for (const m of v) {
        if (!m || typeof m !== "object") continue;
        const o = m as Record<string, unknown>;
        const t = ts(o.ts);
        const blocks = Array.isArray(o.content) ? o.content as Record<string, unknown>[] : typeof o.content === "string" ? [{ type: "text", text: o.content }] : [];
        const texts: string[] = [];
        let thinking: string | undefined;
        const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
        const results: { toolCallId?: string; content: string }[] = [];
        for (const b of blocks) {
          if (!b || typeof b !== "object") continue;
          if (b.type === "text" && typeof b.text === "string") texts.push(b.text);
          else if (b.type === "thinking" || b.type === "reasoning") {
            const s = typeof b.thinking === "string" ? b.thinking : typeof b.text === "string" ? b.text : "";
            if (s) thinking = thinking ? `${thinking}\n${s}` : s;
          } else if (b.type === "tool_use") {
            const mapped = mapTool(String(b.name ?? "tool"), (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>);
            calls.push({ id: String(b.id ?? ""), name: mapped.name, args: mapped.args });
          } else if (b.type === "tool_result") {
            const inner = typeof b.content === "string" ? b.content : textBlocks(b.content);
            if (inner) results.push({ toolCallId: typeof b.tool_use_id === "string" ? b.tool_use_id : undefined, content: inner });
          }
        }
        if (o.role === "assistant") {
          pending.messages.push({ role: "assistant", content: texts.join("\n"), ts: t, ...(thinking ? { thinking } : {}), ...(calls.length ? { toolCalls: calls } : {}) });
          if (thinking) pending.steps.push({ id: `${o.ts ?? t}-thought`, type: "thought", title: "Thinking", ts: t, content: thinking });
          for (const c of calls) {
            pending.callsById.set(c.id, c);
            pending.steps.push({ id: c.id || `${o.ts}-${c.name}`, type: "tool", title: prettyToolTitle(c.name, c.args, "processing"), ts: t, toolName: c.name });
          }
        } else if (o.role === "user") {
          if (texts.join("\n").trim()) pending.messages.push({ role: "user", content: texts.join("\n"), ts: t });
          for (const r of results) {
            pending.messages.push({ role: "tool", content: r.content, ts: t, ...(r.toolCallId ? { toolCallId: r.toolCallId } : {}) });
            if (r.toolCallId) {
              const st = pending.steps.find((s) => s.type === "tool" && s.id === r.toolCallId);
              if (st) {
                st.output = r.content;
                const call = pending.callsById.get(r.toolCallId);
                if (call) st.title = prettyToolTitle(call.name, call.args, "done");
              }
            }
          }
        } else continue;
        if (t && (!pending.createdAt || t < pending.createdAt)) pending.createdAt = t;
        if (t && t > pending.updatedAt) pending.updatedAt = t;
      }
      const r = finishChat(pending, agentSlug, sink);
      chats++; messages += r.messages; bytes += r.bytes;
      done++;
      if (done % 5 === 0 || done === capped.length) onProgress?.(done, capped.length);
    }
  } else if (agent === "Continue") {
    const indexDates = new Map<string, number>();
    try {
      const idx = readJson(path.join(p.continueSessions, "sessions.json"));
      if (Array.isArray(idx)) {
        for (const e of idx) {
          if (!e || typeof e !== "object" || typeof (e as Record<string, unknown>).sessionId !== "string") continue;
          indexDates.set((e as Record<string, unknown>).sessionId as string, ts((e as Record<string, unknown>).dateCreated));
        }
      }
    } catch { }
    let files: string[] = [];
    try { files = (await fsp.readdir(p.continueSessions, { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".json") && e.name !== "sessions.json").map((e) => path.join(p.continueSessions, e.name)); } catch { }
    const capped = files.slice(0, MAX_IMPORT_CHATS);
    let done = 0;
    for (const file of capped) {
      if (bytes >= MAX_IMPORT_BYTES) break;
      const v = readJson(file);
      if (!v || typeof v !== "object") { done++; continue; }
      const sess = v as Record<string, unknown>;
      if (!Array.isArray(sess.history)) { done++; continue; }
      const pending: PendingChat = { sessionId: String(sess.sessionId ?? path.basename(file, ".json")), title: typeof sess.title === "string" ? sess.title : undefined, createdAt: 0, updatedAt: 0, messages: [], steps: [], callsById: new Map() };
      const baseTs = indexDates.get(pending.sessionId) || ts(sess.dateCreated) || Date.now();
      let idx = 0;
      for (const item of sess.history) {
        if (!item || typeof item !== "object") { idx++; continue; }
        const o = (item as Record<string, unknown>).message && typeof (item as Record<string, unknown>).message === "object" ? (item as Record<string, unknown>).message as Record<string, unknown> : item as Record<string, unknown>;
        const role = o.role === "assistant" || o.role === "thinking" ? "assistant" : o.role === "user" || o.role === "tool" ? o.role : undefined;
        if (!role) { idx++; continue; }
        const t = ts((item as Record<string, unknown>).dateCreated) || baseTs + idx;
        const content = textBlocks(o.content);
        if (o.role === "thinking") {
          if (content.trim()) pending.steps.push({ id: `${pending.sessionId}-t${idx}`, type: "thought", title: "Thinking", ts: t, content });
        } else if (role === "assistant") {
          const toolCalls = Array.isArray(o.toolCalls) ? (o.toolCalls as Record<string, unknown>[]).map((c) => {
            const fn = c.function && typeof c.function === "object" ? c.function as Record<string, unknown> : {};
            let args: Record<string, unknown> = {};
            try { const p = JSON.parse(String(fn.arguments ?? "{}")); if (p && typeof p === "object") args = p as Record<string, unknown>; } catch { }
            const mapped = mapTool(String(fn.name ?? c.name ?? "tool"), args);
            return { id: String(c.id ?? ""), name: mapped.name, args: mapped.args };
          }).filter((c) => c.id) : undefined;
          pending.messages.push({ role, content, ts: t, ...(toolCalls?.length ? { toolCalls } : {}) });
          for (const c of toolCalls ?? []) {
            pending.callsById.set(c.id, c);
            pending.steps.push({ id: c.id, type: "tool", title: prettyToolTitle(c.name, c.args, "processing"), ts: t, toolName: c.name });
          }
        } else {
          const toolCallId = o.toolCallId ? String(o.toolCallId) : undefined;
          pending.messages.push({ role, content, ts: t, ...(toolCallId ? { toolCallId } : {}) });
          if (role === "tool" && toolCallId && content) {
            const st = pending.steps.find((s) => s.type === "tool" && s.id === toolCallId);
            if (st) {
              st.output = content;
              const call = pending.callsById.get(toolCallId);
              if (call) st.title = prettyToolTitle(call.name, call.args, "done");
            }
          }
        }
        if (t && (!pending.createdAt || t < pending.createdAt)) pending.createdAt = t;
        if (t && t > pending.updatedAt) pending.updatedAt = t;
        idx++;
      }
      const r = finishChat(pending, agentSlug, sink);
      chats++; messages += r.messages; bytes += r.bytes;
      done++;
      onProgress?.(done, capped.length);
    }
  } else {
    const dbPath = agent === "Kilo Code" ? p.kiloDb : agent === "ZCode" ? p.zcodeDb : agent === "OpenCode" ? p.opencodeDb : undefined;
    if (!dbPath) throw new Error(`Unknown agent: ${agent}`);
    const opened = openSqlite(dbPath);
    if (!opened) throw new Error(`SQLite is unavailable in this runtime; cannot import ${agent} chats.`);
    const { db, dispose } = opened;
    try {
      let sessions: { session_id: string; t: number }[] = [];
      try { sessions = db.prepare("SELECT session_id, MAX(time_created) t FROM message GROUP BY session_id ORDER BY t DESC").all().map((r) => ({ session_id: String(r.session_id), t: Number(r.t ?? 0) })); } catch { }
      const capped = sessions.slice(0, MAX_IMPORT_CHATS);
      const titles = new Map<string, string>();
      try {
        for (const r of db.prepare("SELECT id, title FROM session").all()) {
          const t = typeof r.title === "string" ? r.title : "";
          if (r.id && t && !/^(new|child) session - /i.test(t)) titles.set(String(r.id), t);
        }
      } catch { }
      let done = 0;
      for (const sess of capped) {
        if (bytes >= MAX_IMPORT_BYTES) break;
        const texts = new Map<string, string[]>();
        const thoughts = new Map<string, string[]>();
        const toolCalls = new Map<string, { calls: { id: string; name: string; args: Record<string, unknown> }[]; results: Map<string, string>; failed: Set<string> }>();
        try {
          for (const part of db.prepare(`SELECT message_id, data FROM part WHERE session_id = ? AND (data LIKE '%"type":"text"%' OR data LIKE '%"type":"reasoning"%' OR data LIKE '%"type":"tool"%') ORDER BY rowid`).iterate(sess.session_id)) {
            const parsed = tryParse(part.data);
            if (!parsed) continue;
            const parsedText = typeof parsed.text === "string" ? parsed.text : undefined;
            if (!parsedText && parsed.type !== "tool") continue;
            const mid = String(part.message_id);
            if (parsed.type === "reasoning") {
              const list = thoughts.get(mid) ?? [];
              if (list.length === 0 || list[list.length - 1] !== parsedText) list.push(parsedText!);
              thoughts.set(mid, list);
            } else if (parsed.type === "tool") {
              const state = parsed.state && typeof parsed.state === "object" ? parsed.state as Record<string, unknown> : {};
              const entry = toolCalls.get(mid) ?? { calls: [], results: new Map<string, string>(), failed: new Set<string>() };
              const callId = String(parsed.callID ?? `call-${mid}-${entry.calls.length}`);
              const mapped = mapTool(String(parsed.tool ?? "tool"), (state.input && typeof state.input === "object" ? state.input : {}) as Record<string, unknown>);
              entry.calls.push({ id: callId, name: mapped.name, args: mapped.args });
              if (typeof state.output === "string") entry.results.set(callId, state.output);
              else if (state.status === "error" && typeof state.error === "string") entry.results.set(callId, state.error);
              if (state.status === "error") entry.failed.add(callId);
              toolCalls.set(mid, entry);
            } else {
              const list = texts.get(mid) ?? [];
              if (list.length === 0 || list[list.length - 1] !== parsedText) list.push(parsedText!);
              texts.set(mid, list);
            }
          }
        } catch { }
        const pending: PendingChat = { sessionId: sess.session_id, title: titles.get(sess.session_id), createdAt: sess.t || 0, updatedAt: sess.t || 0, messages: [], steps: [], callsById: new Map() };
        try {
          for (const m of db.prepare("SELECT id, data, time_created FROM message WHERE session_id = ? ORDER BY time_created").iterate(sess.session_id)) {
            const meta = tryParse(m.data) ?? {};
            const role = meta.role === "assistant" ? "assistant" : meta.role === "user" ? "user" : undefined;
            if (!role) continue;
            const mid = String(m.id ?? "");
            const content = (texts.get(mid) ?? []).join("\n");
            const thinking = (thoughts.get(mid) ?? []).join("\n");
            const tcs = toolCalls.get(mid);
            const t = Number(m.time_created ?? 0);
            const tsMs = t > 0 ? Math.floor(t < 1e12 ? t * 1000 : t) : 0;
            const msg: ImportedMessage = { role, content, ts: tsMs };
            if (thinking) { msg.thinking = thinking; pending.steps.push({ id: `${mid}-thought`, type: "thought", title: "Thinking", ts: tsMs, content: thinking }); }
            if (tcs?.calls.length) msg.toolCalls = tcs.calls;
            pending.messages.push(msg);
            for (const [callId, output] of tcs?.results ?? []) {
              const call = tcs!.calls.find((c) => c.id === callId);
              pending.messages.push({ role: "tool", content: output, ts: tsMs, toolCallId: callId });
              pending.steps.push({ id: `${mid}-${callId}`, type: "tool", title: prettyToolTitle(call?.name ?? "tool", call?.args ?? {}, tcs!.failed.has(callId) ? "error" : "done"), ts: tsMs, output, toolName: call?.name });
            }
            if (t > 0) { const ms = t < 1e12 ? t * 1000 : t; if (!pending.createdAt || ms < pending.createdAt) pending.createdAt = ms; if (ms > pending.updatedAt) pending.updatedAt = ms; }
          }
        } catch { }
        const r = finishChat(pending, agentSlug, sink);
        chats++; messages += r.messages; bytes += r.bytes;
        done++;
        onProgress?.(done, capped.length);
      }
    } finally { void dispose(); }
  }
  return { chats, messages, bytes };
}
export type ImportExtraKind = "mcp" | "skill" | "memory" | "rule" | "mode" | "prompt";
export function listAgentExtras(summary: ImportAgentSummary, kind: ImportExtraKind): { key: string; label: string; preview: string }[] {
  switch (kind) {
    case "mcp": return summary.mcpServers.map((s) => ({ key: `mcp:${s.name}`, label: `MCP ${s.name}`, preview: s.transport.type === "stdio" ? (s.transport as { command: string }).command : (s.transport as { url: string }).url }));
    case "skill": return summary.skills.map((s) => ({ key: `skill:${s.name}`, label: `Skill ${s.name}`, preview: s.description.slice(0, 80) }));
    case "memory": return summary.memories.map((m, i) => ({ key: `memory:${i}:${m.category}`, label: `Memory ${m.category}`, preview: m.content.slice(0, 80) }));
    case "rule": return summary.rules.map((r) => ({ key: `rule:${r.name}`, label: `Rule ${r.name}`, preview: r.body.slice(0, 80).replace(/\n/g, " ") }));
    case "mode": return summary.modes.map((m) => ({ key: `mode:${m.slug}`, label: `Mode ${m.slug}`, preview: m.name }));
    case "prompt": return summary.prompts.map((s) => ({ key: `prompt:${s.name}`, label: `Prompt ${s.name}`, preview: s.content.slice(0, 80).replace(/\n/g, " ") }));
  }
}
export async function importAgentExtras(summaries: ImportAgentSummary[], agent: string, kind: ImportExtraKind, keys: string[]): Promise<{ mcp: ImportMcpServer[]; skills: ImportSkill[]; memories: ImportMemory[]; rules: ImportRule[]; modes: ImportMode[]; prompts: ImportPrompt[] }> {
  const summary = summaries.find((s) => s.agent === agent);
  const empty = { mcp: [] as ImportMcpServer[], skills: [] as ImportSkill[], memories: [] as ImportMemory[], rules: [] as ImportRule[], modes: [] as ImportMode[], prompts: [] as ImportPrompt[] };
  if (!summary) return empty;
  const wanted = new Set(keys);
  if (kind === "mcp") empty.mcp = summary.mcpServers.filter((s) => wanted.has(`mcp:${s.name}`) || wanted.has(s.name));
  else if (kind === "skill") empty.skills = summary.skills.filter((s) => wanted.has(`skill:${s.name}`) || wanted.has(s.name));
  else if (kind === "memory") empty.memories = summary.memories.filter((_, i) => [...wanted].some((k) => k.startsWith("memory:") || k === String(i)));
  else if (kind === "rule") empty.rules = summary.rules.filter((r) => wanted.has(`rule:${r.name}`) || wanted.has(r.name));
  else if (kind === "mode") empty.modes = summary.modes.filter((m) => wanted.has(`mode:${m.slug}`) || wanted.has(m.slug));
  else if (kind === "prompt") empty.prompts = summary.prompts.filter((s) => wanted.has(`prompt:${s.name}`) || wanted.has(s.name));
  return empty;
}