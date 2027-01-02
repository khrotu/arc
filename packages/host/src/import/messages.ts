import { prettyToolTitle } from "../agent/agent.js";
import type { ImportedChat, ImportedMessage, PendingChat } from "./types.js";
import { rootIsObj, slug, textBlocks, tryParse } from "./common.js";
import { mapTool } from "./tool-map.js";
export const MAX_IMPORT_CHATS = 200;
export const MAX_IMPORT_BYTES = 256 * 1024 * 1024;
export type ImportCounts = { chats: number; messages: number; bytes: number };
export type EmitChat = (pending: PendingChat) => void;
export function finishChat(pending: PendingChat, agentSlug: string, sink: (chat: ImportedChat) => void): { messages: number; bytes: number; emitted: boolean } {
  const kept = pending.messages.filter((m) => m.content.trim() || m.toolCalls?.length || (m.role === "tool" && m.toolCallId));
  if (!kept.length && !pending.steps.length) return { messages: 0, bytes: 0, emitted: false };
  const createdAt = kept[0]?.ts || pending.createdAt || Date.now();
  const updatedAt = kept[kept.length - 1]?.ts || pending.updatedAt || createdAt;
  const title = (pending.title ?? kept.find((m) => m.role === "user")?.content ?? pending.sessionId).slice(0, 60).trim() || pending.sessionId;
  sink({ id: `imp-${agentSlug}-${pending.sessionId}`.slice(0, 120), title, createdAt, updatedAt, messages: kept, steps: pending.steps });
  return { messages: kept.length, bytes: kept.reduce((n, m) => n + m.content.length + (m.thinking?.length ?? 0), 0) + pending.steps.reduce((n, s) => n + (s.content?.length ?? 0) + (s.output?.length ?? 0), 0), emitted: true };
}
export function chatEmitter(agent: string, sink: (chat: ImportedChat) => void, counts: ImportCounts): EmitChat {
  const agentSlug = slug(agent);
  return (pending) => {
    const r = finishChat(pending, agentSlug, sink);
    if (!r.emitted) return;
    counts.chats++;
    counts.messages += r.messages;
    counts.bytes += r.bytes;
  };
}
function sqliteToolStateInfo(state: Record<string, unknown>): { output?: string; failed: boolean } {
  let output: string | undefined;
  if (typeof state.output === "string") output = state.output;
  else if (typeof state.content === "string") output = state.content;
  else if (Array.isArray(state.content)) output = textBlocks(state.content);
  else if (typeof state.result === "string") output = state.result;
  const err = state.error;
  let errorText: string | undefined;
  if (typeof err === "string" && err) errorText = err;
  else if (rootIsObj(err) && typeof err.message === "string" && err.message) errorText = err.message;
  const failed = state.status === "error" || !!errorText;
  if (errorText) output = output ? `${output}\n${errorText}` : errorText;
  return { output, failed };
}
function parseSqliteToolPart(parsed: Record<string, unknown>, mid: string, index: number): { callId: string; mapped: { name: string; args: Record<string, unknown> }; output?: string; failed: boolean } {
  const state = rootIsObj(parsed.state) ? parsed.state : {};
  let input: Record<string, unknown> = rootIsObj(state.input) ? state.input : {};
  if (!Object.keys(input).length && typeof state.input === "string") input = tryParse(state.input) ?? {};
  if (!Object.keys(input).length) {
    const alt = parsed.input ?? parsed.arguments ?? state.arguments;
    if (rootIsObj(alt)) input = alt;
    else if (typeof alt === "string") input = tryParse(alt) ?? {};
  }
  const mapped = mapTool(String(parsed.tool ?? parsed.name ?? parsed.toolName ?? "tool"), input);
  const callId = String(parsed.callID ?? parsed.callId ?? parsed.call_id ?? parsed.id ?? parsed.toolCallId ?? `call-${mid}-${index}`);
  const info = sqliteToolStateInfo(state);
  return { callId, mapped, ...(info.output !== undefined ? { output: info.output } : {}), failed: info.failed };
}
export function addParsedItems(pending: PendingChat, mid: string, tsMs: number, role: "user" | "assistant", items: Record<string, unknown>[], plainText?: string) {
  const texts: string[] = [];
  const thoughts: string[] = [];
  const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
  const results: { id: string; output: string; failed: boolean }[] = [];
  if (plainText && plainText.trim()) texts.push(plainText);
  let toolIdx = 0;
  for (const item of items) {
    if (item.synthetic === true) continue;
    const type = typeof item.type === "string" ? item.type : "";
    const text = typeof item.text === "string" ? item.text : undefined;
    if (type === "text" || (!type && text !== undefined)) {
      if (text && texts[texts.length - 1] !== text) texts.push(text);
    } else if (type === "reasoning" || type === "thinking") {
      const s = typeof item.thinking === "string" ? item.thinking : text;
      if (s && thoughts[thoughts.length - 1] !== s) thoughts.push(s);
    } else if (type === "tool") {
      const parsedTool = parseSqliteToolPart(item, mid, toolIdx++);
      calls.push({ id: parsedTool.callId, name: parsedTool.mapped.name, args: parsedTool.mapped.args });
      if (parsedTool.output !== undefined) results.push({ id: parsedTool.callId, output: parsedTool.output, failed: parsedTool.failed });
    }
  }
  if (role === "user") {
    const content = texts.join("\n");
    if (content.trim()) pending.messages.push({ role: "user", content, ts: tsMs });
  } else {
    const content = texts.join("\n");
    const thinking = thoughts.join("\n");
    const msg: ImportedMessage = { role: "assistant", content, ts: tsMs };
    if (thinking) {
      msg.thinking = thinking;
      pending.steps.push({ id: `${mid}-thought`, type: "thought", title: "Thinking", ts: tsMs, content: thinking });
    }
    if (calls.length) msg.toolCalls = calls;
    if (content.trim() || calls.length || thinking) pending.messages.push(msg);
    const callById = new Map<string, { id: string; name: string; args: Record<string, unknown> }>();
    for (const c of calls) if (!callById.has(c.id)) callById.set(c.id, c);
    for (const r of results) {
      const call = callById.get(r.id);
      pending.messages.push({ role: "tool", content: r.output, ts: tsMs, toolCallId: r.id });
      pending.steps.push({ id: `${mid}-${r.id}`, type: "tool", title: prettyToolTitle(call?.name ?? "tool", call?.args ?? {}, r.failed ? "error" : "done"), ts: tsMs, output: r.output, toolName: call?.name });
    }
  }
  if (tsMs) { if (!pending.createdAt || tsMs < pending.createdAt) pending.createdAt = tsMs; if (tsMs > pending.updatedAt) pending.updatedAt = tsMs; }
}