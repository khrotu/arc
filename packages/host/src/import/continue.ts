import * as path from "node:path";
import type { ImportMcpServer, ImportPrompt, ImportRule, PendingChat } from "./types.js";
import { MAX_EXTRA_BYTES, rootIsObj, textBlocks, ts } from "./common.js";
import { readJson, readTextCapped, readdirSafe, walkFilesRecursive, type HomePaths } from "./paths.js";
import { parseSimpleFrontmatter, parseYamlDocument } from "./yaml.js";
import { appendMcpDedup, convertContinueMcpValue } from "./mcp.js";
import { parseLegacyMessages, reasoningTextFromMessage } from "./tasks.js";
import { finishChat, MAX_IMPORT_BYTES, MAX_IMPORT_CHATS, type EmitChat, type ImportCounts } from "./messages.js";
export function parseContinueConfigYaml(text: string, source = "config.yaml"): { models: { provider: string; model: string; baseUrl?: string; apiKey: string }[]; mcpServers: ImportMcpServer[] } {
  const doc = parseYamlDocument(text);
  const models: { provider: string; model: string; baseUrl?: string; apiKey: string }[] = [];
  const mcpServers: ImportMcpServer[] = [];
  if (!rootIsObj(doc)) return { models, mcpServers };
  const push = (item: unknown) => {
    if (!rootIsObj(item)) return;
    const apiKey = typeof item.apiKey === "string" ? item.apiKey : typeof item.api_key === "string" ? item.api_key : undefined;
    if (!apiKey) return;
    const provider = String(item.provider ?? item.model ?? "");
    const model = String(item.model ?? item.name ?? item.title ?? "");
    const baseUrl = typeof item.apiBase === "string" ? item.apiBase : typeof item.apiBaseUrl === "string" ? item.apiBaseUrl : typeof item.baseUrl === "string" ? item.baseUrl : undefined;
    models.push({ provider, model, baseUrl, apiKey });
  };
  const list = Array.isArray(doc.models) ? doc.models : rootIsObj(doc.models) ? Object.values(doc.models) : [];
  for (const m of list) push(m);
  if (rootIsObj(doc.model)) push(doc.model);
  mcpServers.push(...convertContinueMcpValue(doc.mcpServers, source));
  return { models, mcpServers };
}
export function scanContinuePrompts(promptDirs: string[], ruleDirs: string[], cap = 100): { prompts: ImportPrompt[]; rules: ImportRule[] } {
  const prompts: ImportPrompt[] = [];
  const rules: ImportRule[] = [];
  const addPrompt = (name: string, content: string, source: string) => {
    if (!name || prompts.some((p) => p.name === name) || prompts.length >= cap) return;
    prompts.push({ name, content: content.slice(0, MAX_EXTRA_BYTES), source });
  };
  const addRule = (name: string, body: string, source: string) => {
    if (!name || !body.trim() || rules.some((r) => r.name === name) || rules.length >= cap) return;
    rules.push({ name, body: body.trim().slice(0, MAX_EXTRA_BYTES), source });
  };
  for (const dir of promptDirs) {
    const files = walkFilesRecursive(dir, [".md", ".prompt"], cap);
    for (const full of files) {
      const raw = readTextCapped(full);
      if (!raw || !raw.trim()) continue;
      const ext = path.extname(full).toLowerCase();
      const { data, body } = parseSimpleFrontmatter(raw);
      const name = (data.name || path.basename(full).replace(/\.(md|prompt)$/i, "")).trim();
      addPrompt(name, raw, full);
      if (ext === ".md" && data.invokable !== "true") addRule(name, body, full);
    }
  }
  for (const dir of ruleDirs) {
    const files = walkFilesRecursive(dir, [".md", ".prompt"], cap);
    for (const full of files) {
      const raw = readTextCapped(full);
      if (!raw || !raw.trim()) continue;
      const ext = path.extname(full).toLowerCase();
      const { data, body } = parseSimpleFrontmatter(raw);
      const name = (data.name || path.basename(full).replace(/\.(md|prompt)$/i, "")).trim();
      if (ext === ".prompt" || data.invokable === "true") addPrompt(name, raw, full);
      else addRule(name, body, full);
    }
  }
  return { prompts, rules };
}
export function collectContinueMcpDir(out: ImportMcpServer[], dir: string): void {
  const files = walkFilesRecursive(dir, [".yaml", ".yml", ".json"], 200);
  for (const full of files) {
    const ext = path.extname(full).toLowerCase();
    if (ext === ".json") {
      const root = readJson(full);
      if (!root) continue;
      appendMcpDedup(out, convertContinueMcpValue(root, full, path.basename(full, ext)));
      continue;
    }
    const raw = readTextCapped(full, 64 * 1024);
    if (!raw) continue;
    appendMcpDedup(out, convertContinueMcpValue(parseYamlDocument(raw), full, path.basename(full, ext)));
  }
}
export function buildContinuePending(v: unknown, fallbackSessionId: string, baseTs: number): PendingChat | undefined {
  if (!rootIsObj(v) || !Array.isArray(v.history)) return undefined;
  const sessionId = String(v.sessionId ?? fallbackSessionId);
  const pending: PendingChat = {
    sessionId,
    title: typeof v.title === "string" ? v.title : undefined,
    createdAt: 0,
    updatedAt: 0,
    messages: [],
    steps: [],
    callsById: new Map(),
  };
  const entries: Record<string, unknown>[] = [];
  let pos = 0;
  for (const item of v.history as unknown[]) {
    const o = rootIsObj(item) && rootIsObj(item.message) ? item.message : rootIsObj(item) ? item : undefined;
    if (!o) { pos++; continue; }
    const t = ts((item as Record<string, unknown>).dateCreated) || ts(o.ts) || baseTs + pos;
    if (o.role === "thinking") {
      const thought = textBlocks(o.content) || reasoningTextFromMessage(o) || "";
      entries.push({ role: "assistant", type: "reasoning", text: thought, ts: t });
    } else if (o.role === "user") {
      entries.push({ role: "user", content: o.content, ts: t });
    } else if (o.role === "assistant") {
      const blocks: Record<string, unknown>[] = Array.isArray(o.content) ? o.content.filter(rootIsObj) as Record<string, unknown>[] : typeof o.content === "string" && o.content ? [{ type: "text", text: o.content }] : [];
      const rawCalls = o.toolCalls ?? o.tool_calls;
      if (Array.isArray(rawCalls)) for (const c of rawCalls) {
        if (!rootIsObj(c)) continue;
        const fn = rootIsObj(c.function) ? c.function : {};
        const rawArgs = fn.arguments ?? fn.args ?? c.arguments ?? c.args ?? c.input ?? "{}";
        let args: Record<string, unknown> = {};
        if (rootIsObj(rawArgs)) args = rawArgs;
        else if (typeof rawArgs === "string") { try { const parsed = JSON.parse(rawArgs); if (rootIsObj(parsed)) args = parsed; } catch { } }
        blocks.push({ type: "tool_use", id: String(c.id ?? ""), name: String(fn.name ?? c.name ?? "tool"), input: args });
      }
      entries.push({ ...o, role: "assistant", content: blocks, ts: t });
    } else if (o.role === "tool") {
      const toolCallId = o.toolCallId ? String(o.toolCallId) : o.tool_call_id ? String(o.tool_call_id) : undefined;
      entries.push({ role: "user", ts: t, content: [{ type: "tool_result", tool_use_id: toolCallId, content: o.content, is_error: o.isError === true || o.is_error === true }] });
    }
    pos++;
  }
  parseLegacyMessages(entries, pending, baseTs);
  return pending;
}
export function countContinueChat(v: unknown, fallbackSessionId: string): { chats: number; messages: number } {
  const pending = buildContinuePending(v, fallbackSessionId, 0);
  if (!pending) return { chats: 0, messages: 0 };
  const stats = finishChat(pending, "continue", () => {});
  return stats.emitted ? { chats: 1, messages: stats.messages } : { chats: 0, messages: 0 };
}
export function importContinueChats(p: HomePaths, counts: ImportCounts, emit: EmitChat, onProgress?: (done: number, total: number) => void): void {
  const indexDates = new Map<string, number>();
  const idx = readJson(path.join(p.continueSessions, "sessions.json"));
  if (Array.isArray(idx)) for (const e of idx) if (rootIsObj(e) && typeof e.sessionId === "string") indexDates.set(e.sessionId, ts(e.dateCreated));
  const files = readdirSafe(p.continueSessions)
    .filter((e) => e.isFile() && e.name.endsWith(".json") && e.name !== "sessions.json")
    .map((e) => path.join(p.continueSessions, e.name));
  const capped = files.slice(0, Math.max(0, MAX_IMPORT_CHATS - counts.chats));
  let done = 0;
  for (const file of capped) {
    if (counts.bytes >= MAX_IMPORT_BYTES) break;
    const v = readJson(file);
    if (!rootIsObj(v) || !Array.isArray(v.history)) { done++; continue; }
    const sessionId = String(v.sessionId ?? path.basename(file, ".json"));
    const baseTs = indexDates.get(sessionId) || ts(v.dateCreated) || Date.now();
    const pending = buildContinuePending(v, path.basename(file, ".json"), baseTs);
    if (pending) emit(pending);
    done++;
    onProgress?.(done, capped.length);
  }
}