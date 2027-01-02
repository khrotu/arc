import * as path from "node:path";
import type { ImportedMessage, ImportedStep, PendingChat } from "./types.js";
import { MAX_SCAN_ENTRIES, pickStr, rootIsObj, textBlocks, ts } from "./common.js";
import { mapTool } from "./tool-map.js";
import { prettyToolTitle } from "../agent/agent.js";
import { readJson, readdirSafe } from "./paths.js";
export function countApiHistories(tasksDirs: string[]): { chats: number; messages: number } {
  let chats = 0, messages = 0;
  const seen = new Set<string>();
  for (const tasksDir of tasksDirs) {
    const dirs = readdirSafe(tasksDir)
      .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("."))
      .map((e) => e.name)
      .slice(0, MAX_SCAN_ENTRIES);
    for (const dir of dirs) {
      const key = `${path.resolve(tasksDir)}\0${dir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const full = path.join(tasksDir, dir);
      const v = readJson(path.join(full, "api_conversation_history.json")) ?? readJson(path.join(full, "claude_messages.json"));
      if (Array.isArray(v)) { chats++; messages += v.length; }
    }
  }
  return { chats, messages };
}
export type TaskMeta = { id: string; task?: string; workspace?: string; ts?: number; mode?: string };
function metaFields(v: Record<string, unknown>, base: TaskMeta): TaskMeta {
  const task = pickStr(v, "task", "title")?.trim();
  const t = v.ts !== undefined ? ts(v.ts) : v.dateCreated !== undefined ? ts(v.dateCreated) : 0;
  return {
    id: base.id,
    task: task || base.task,
    workspace: pickStr(v, "workspace") || base.workspace,
    mode: pickStr(v, "mode") || base.mode,
    ts: t > 0 ? t : base.ts,
  };
}
export function loadTaskMetaMap(tasksDirs: string[], historyFiles: string[]): Map<string, TaskMeta> {
  const map = new Map<string, TaskMeta>();
  const readEntry = (v: unknown) => {
    if (!rootIsObj(v) || typeof v.id !== "string" || !v.id) return;
    map.set(v.id, metaFields(v, map.get(v.id) ?? { id: v.id }));
  };
  for (const tasksDir of tasksDirs) {
    const idx = readJson(path.join(tasksDir, "_index.json"));
    if (Array.isArray(idx)) idx.forEach(readEntry);
    else if (rootIsObj(idx) && Array.isArray(idx.entries)) idx.entries.forEach(readEntry);
  }
  for (const file of historyFiles) {
    const hist = readJson(file);
    if (Array.isArray(hist)) hist.forEach(readEntry);
    else if (rootIsObj(hist) && Array.isArray(hist.entries)) hist.entries.forEach(readEntry);
  }
  return map;
}
export function readTaskDirMeta(dir: string, id: string, map?: Map<string, TaskMeta>): TaskMeta {
  const base = map?.get(id) ?? { id };
  for (const file of ["history_item.json", "task_metadata.json"]) {
    const raw = readJson(path.join(dir, file));
    if (rootIsObj(raw)) return metaFields(raw, base);
  }
  return base;
}
function cleanLegacyTaskText(input: string): string {
  const task = input.match(/<task>([\s\S]*?)<\/task>/i)?.[1]?.trim();
  if (task) return task;
  return input.replace(/\s*<environment_details>[\s\S]*?<\/environment_details>\s*/gi, "").trim();
}
export function reasoningTextFromMessage(o: Record<string, unknown>): string | undefined {
  if (o.type === "reasoning") {
    if (typeof o.text === "string" && o.text.trim()) return o.text;
    if (typeof o.reasoning === "string" && o.reasoning.trim()) return o.reasoning.trim();
    if (typeof o.content === "string" && o.content.trim()) return o.content;
  }
  if (typeof o.reasoning_content === "string" && o.reasoning_content.trim()) return o.reasoning_content.trim();
  if (typeof o.reasoning === "string" && o.reasoning.trim()) return o.reasoning.trim();
  if (Array.isArray(o.reasoning_details)) {
    const arr = o.reasoning_details as unknown[];
    const parts: string[] = [];
    for (const item of arr) {
      if (!rootIsObj(item)) continue;
      if (typeof item.text === "string" && item.text) parts.push(item.text);
      else if (typeof item.reasoning === "string" && item.reasoning) parts.push(item.reasoning);
      else if (typeof item.summary === "string" && item.summary) parts.push(item.summary);
    }
    const text = parts.join("\n").trim();
    if (text) return text;
  }
  return undefined;
}
export function parseLegacyMessages(entries: unknown[], pending: PendingChat, baseTs = 0): void {
  let msgIndex = 0;
  const stepByCall = new Map<string, ImportedStep>();
  for (const raw of entries) {
    const idx = msgIndex++;
    if (!rootIsObj(raw)) continue;
    const o = raw;
    if (o.role !== "user" && o.role !== "assistant") continue;
    const t = ts(o.ts) || (baseTs ? baseTs + idx : 0);
    const texts: string[] = [];
    let thinking: string | undefined;
    const addThinking = (s: string | undefined) => {
      if (!s || !s.trim()) return;
      thinking = thinking ? `${thinking}\n${s}` : s;
    };
    const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
    const results: { toolCallId?: string; content: string; isError?: boolean }[] = [];
    if (o.type === "reasoning") {
      const rt = reasoningTextFromMessage(o);
      addThinking(rt);
      if (!Array.isArray(o.content)) {
        if (rt) pending.steps.push({ id: `${pending.sessionId}-thought-${idx}`, type: "thought", title: "Thinking", ts: t, content: rt });
        if (t) { if (!pending.createdAt || t < pending.createdAt) pending.createdAt = t; if (t > pending.updatedAt) pending.updatedAt = t; }
        continue;
      }
    } else {
      addThinking(reasoningTextFromMessage(o));
    }
    const blocks: Record<string, unknown>[] = Array.isArray(o.content)
      ? o.content.filter(rootIsObj) as Record<string, unknown>[]
      : typeof o.content === "string" ? [{ type: "text", text: o.content }] : [];
    for (let bi = 0; bi < blocks.length; bi++) {
      const b = blocks[bi]!;
      const btype = typeof b.type === "string" ? b.type : "";
      if (btype === "text" && typeof b.text === "string") {
        const cleaned = o.role === "user" ? cleanLegacyTaskText(b.text) : b.text;
        if (cleaned.trim()) texts.push(cleaned);
      } else if (btype === "thinking" || btype === "reasoning") {
        const s = typeof b.thinking === "string" ? b.thinking : typeof b.text === "string" ? b.text : typeof b.reasoning === "string" ? b.reasoning : "";
        addThinking(s);
      } else if (btype === "tool_use") {
        const toolName = String(b.name ?? "tool");
        const input = rootIsObj(b.input) ? b.input : rootIsObj(b.arguments) ? b.arguments : {};
        if (toolName === "attempt_completion" && typeof input.result === "string" && input.result.trim()) {
          texts.push(input.result);
          continue;
        }
        const mapped = mapTool(toolName, input);
        const callId = typeof b.id === "string" && b.id ? b.id : typeof b.tool_use_id === "string" && b.tool_use_id ? b.tool_use_id : `call-${pending.sessionId}-${idx}-${bi}`;
        calls.push({ id: callId, name: mapped.name, args: mapped.args });
      } else if (btype === "tool_result") {
        const inner = typeof b.content === "string" ? b.content : textBlocks(b.content);
        const feedbackM = inner.match(/<feedback>([\s\S]*?)<\/feedback>/i)?.[1]?.trim();
        if (feedbackM) texts.push(feedbackM);
        const toolCallId = typeof b.tool_use_id === "string" ? b.tool_use_id : typeof b.toolCallId === "string" ? b.toolCallId : undefined;
        if (inner || toolCallId) results.push({ toolCallId, content: inner, isError: b.is_error === true || b.isError === true });
      }
    }
    if (o.role === "assistant") {
      const content = texts.join("\n");
      const msg: ImportedMessage = { role: "assistant", content, ts: t };
      if (thinking) msg.thinking = thinking;
      if (calls.length) msg.toolCalls = calls;
      if (content.trim() || calls.length || thinking) pending.messages.push(msg);
      if (thinking) pending.steps.push({ id: `${pending.sessionId}-thought-${idx}`, type: "thought", title: "Thinking", ts: t, content: thinking });
      for (let ci = 0; ci < calls.length; ci++) {
        const c = calls[ci]!;
        pending.callsById.set(c.id, c);
        const stepId = c.id || `${pending.sessionId}-call-${idx}-${ci}`;
        const step: ImportedStep = { id: stepId, type: "tool", title: prettyToolTitle(c.name, c.args, "processing"), ts: t, toolName: c.name };
        pending.steps.push(step);
        if (!stepByCall.has(stepId)) stepByCall.set(stepId, step);
      }
    } else {
      const content = texts.join("\n");
      if (content.trim()) pending.messages.push({ role: "user", content, ts: t });
      for (const r of results) {
        pending.messages.push({ role: "tool", content: r.content, ts: t, ...(r.toolCallId ? { toolCallId: r.toolCallId } : {}) });
        if (r.toolCallId) {
          const st = stepByCall.get(r.toolCallId);
          if (st) {
            st.output = r.content;
            const call = pending.callsById.get(r.toolCallId);
            if (call) st.title = prettyToolTitle(call.name, call.args, r.isError ? "error" : "done");
          }
        }
      }
    }
    if (t) { if (!pending.createdAt || t < pending.createdAt) pending.createdAt = t; if (t > pending.updatedAt) pending.updatedAt = t; }
  }
}