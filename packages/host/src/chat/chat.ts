import { randomUUID } from "node:crypto";
import type { ChatMessage, TurnStatRecord } from "../protocol/protocol.js";export interface ChatMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  cost: number;
  promptTokens?: number;
  inputTokens?: number;
  completionTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheReadCost?: number;
  costIn?: number;
  costOut?: number;
}
export interface ChatSnapshot {
  chats: ChatMeta[];
  currentId?: string;
  messages: Record<string, unknown[]>;
  steps: Record<string, unknown[]>;
  turnStats?: Record<string, Record<string, TurnStatRecord>>;
}
const MAX_TURN_STATS_PER_CHAT = 5000;
function nonNegInt(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
}
export function stripHiddenMessages(msgs: ChatMessage[]): ChatMessage[] {
  let cleaned: ChatMessage[] | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    const id = typeof m?.id === "string" ? m.id : "";
    if (m?.hidden || (id && seen.has(id))) {
      if (!cleaned) cleaned = msgs.slice(0, i);
      continue;
    }
    if (id) seen.add(id);
    if (cleaned) cleaned.push(m);
  }
  return cleaned ?? msgs;
}
export class ChatHistory {
  private chats: ChatMeta[] = [];
  private currentId: string | undefined;
  private messages: Record<string, ChatMessage[]> = {};
  private steps: Record<string, unknown[]> = {};
  private turnStats: Record<string, Record<string, TurnStatRecord>> = {};
  private maxMessages = 100000;
  private maxSteps = 200000;
  private maxSerializedBytes = 512 * 1024 * 1024;
  load(input: { chats?: ChatMeta[]; currentId?: string; messages?: Record<string, unknown[]>; steps?: Record<string, unknown[]>; turnStats?: Record<string, Record<string, TurnStatRecord>> }) {
    const seen = new Set<string>();
    const metas = (input.chats ?? []).filter((c) => {
      if (!c || typeof c.id !== "string" || c.id.length === 0) return false;
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      if (typeof c.title !== "string" || !c.title) c.title = c.id;
      return true;
    });
    metas.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    this.chats = metas.slice(0, 1000);
    const kept = new Set(this.chats.map((c) => c.id));
    this.messages = pickChats(input.messages, kept);
    this.steps = pickChats(input.steps, kept);
    this.turnStats = sanitizeTurnStats(input.turnStats, kept);
    this.currentId = kept.has(input.currentId ?? "") ? input.currentId : this.chats[0]?.id;
    for (const c of this.chats) {
      this.messages[c.id] = this.messages[c.id] ?? [];
      this.steps[c.id] = this.steps[c.id] ?? [];
      this.turnStats[c.id] = this.turnStats[c.id] ?? {};
    }
    for (const id of Object.keys(this.messages)) this.trimChat(id);
  }
  snapshot(): ChatSnapshot {
    const messages: Record<string, unknown[]> = {};
    for (const [k, v] of Object.entries(this.messages)) {
      const cleaned = stripHiddenMessages(v);
      messages[k] = cleaned === v ? v : cleaned;
    }
    const steps: Record<string, unknown[]> = {};
    for (const [k, v] of Object.entries(this.steps)) steps[k] = v;
    const turnStats: Record<string, Record<string, TurnStatRecord>> = {};
    for (const [k, v] of Object.entries(this.turnStats)) turnStats[k] = v;
    return { chats: this.chats.map((c) => ({ ...c })), currentId: this.currentId, messages, steps, turnStats };
  }
  list(): ChatMeta[] {
    return this.chats.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  }
  current(): string | undefined {
    return this.currentId;
  }
  create(title?: string): ChatMeta {
    const now = Date.now();
    const c: ChatMeta = {
      id: randomUUID(),
      title: title?.trim() || `New chat \u00b7 ${new Date(now).toLocaleString()}`,
      createdAt: now,
      updatedAt: now,
      cost: 0,
    };
    this.chats.push(c);
    this.currentId = c.id;
    this.messages[c.id] = [];
    this.steps[c.id] = [];
    this.turnStats[c.id] = {};
    return c;
  }
  ensure(id?: string): ChatMeta {
    if (id) {
      const found = this.chats.find((c) => c.id === id);
      if (found) {
        this.currentId = found.id;
        return found;
      }
    }
    return this.create();
  }
  switch(id: string): ChatMeta | undefined {
    const c = this.chats.find((x) => x.id === id);
    if (c) this.currentId = c.id;
    return c;
  }
  rename(id: string, title: string): ChatMeta | undefined {
    const c = this.chats.find((x) => x.id === id);
    if (c) { c.title = title.trim() || c.title; c.updatedAt = Date.now(); }
    return c;
  }
  importChat(meta: ChatMeta, messages: ChatMessage[], steps?: unknown[]): boolean {
    if (!meta || typeof meta.id !== "string" || meta.id.length === 0) return false;
    if (this.chats.some((c) => c.id === meta.id)) return false;
    if (this.chats.length >= 1000) return false;
    const clean: ChatMeta = {
      id: meta.id,
      title: typeof meta.title === "string" ? meta.title : meta.id,
      createdAt: Number.isFinite(meta.createdAt) ? meta.createdAt : Date.now(),
      updatedAt: Number.isFinite(meta.updatedAt) ? meta.updatedAt : Date.now(),
      cost: Number.isFinite(meta.cost) ? meta.cost : 0,
    };
    for (const k of ["promptTokens", "inputTokens", "completionTokens", "cacheRead", "cacheWrite", "cacheReadCost", "costIn", "costOut"] as const) {
      const v = meta[k];
      if (Number.isFinite(v)) clean[k] = v as number;
    }
    this.chats.push(clean);
    this.messages[meta.id] = Array.isArray(messages) ? [...messages] : [];
    this.steps[meta.id] = Array.isArray(steps) ? [...steps] : [];
    this.turnStats[meta.id] = {};
    this.trimChat(meta.id);
    return true;
  }
  remove(id: string): void {
    this.chats = this.chats.filter((c) => c.id !== id);
    delete this.messages[id];
    delete this.steps[id];
    delete this.turnStats[id];
    if (this.currentId === id) {
      let latest: ChatMeta | undefined;
      for (const c of this.chats) {
        if (!latest || (c.updatedAt ?? 0) > (latest.updatedAt ?? 0)) latest = c;
      }
      this.currentId = latest?.id;
    }
  }
  bump(id: string, cost: number, detail?: { inputTokens?: number; cacheRead?: number; cacheWrite?: number; cacheReadCost?: number; costIn?: number; costOut?: number; completionTokens?: number }): void {
    const c = this.chats.find((x) => x.id === id);
    if (!c) return;
    c.updatedAt = Date.now();
    if (Number.isFinite(cost)) c.cost += cost;
    if (detail) {
      for (const k of ["inputTokens", "cacheRead", "cacheWrite", "cacheReadCost", "costIn", "costOut", "completionTokens"] as const) {
        const v = detail[k];
        if (Number.isFinite(v)) (c[k] as number) = ((c[k] as number | undefined) ?? 0) + (v as number);
      }
    }
  }
  bumpPromptTokens(id: string, promptTokens: number): void {
    const c = this.chats.find((x) => x.id === id);
    if (c && Number.isFinite(promptTokens) && promptTokens > (c.promptTokens ?? 0)) c.promptTokens = Math.max(0, Math.floor(promptTokens));
  }
  setPromptTokens(id: string, promptTokens: number): void {
    const c = this.chats.find((x) => x.id === id);
    if (c && Number.isFinite(promptTokens)) c.promptTokens = Math.max(0, Math.floor(promptTokens));
  }
  getMessages(id: string): unknown[] {
    return this.messages[id] ?? [];
  }
  setMessages(id: string, msgs: unknown[]): void {
    this.messages[id] = Array.isArray(msgs) ? [...(msgs as ChatMessage[])] : [];
    this.trimChat(id);
  }
  setSteps(id: string, s: unknown[]): void {
    this.steps[id] = Array.isArray(s) ? [...s] : [];
    this.trimChat(id);
  }
  getSteps(id: string): unknown[] {
    return this.steps[id] ?? [];
  }
  getTurnStats(id: string): Record<string, TurnStatRecord> {
    return this.turnStats[id] ?? {};
  }
  setTurnStats(id: string, stats: Record<string, TurnStatRecord>): void {
    const clean: Record<string, TurnStatRecord> = {};
    for (const [k, v] of Object.entries(stats ?? {})) {
      if (typeof k !== "string" || !k || v === null || typeof v !== "object") continue;
      const s = v as TurnStatRecord;
      if (!Number.isFinite(s.startTs)) continue;
      clean[k] = {
        startTs: Math.floor(s.startTs),
        ...(Number.isFinite(s.firstTokenTs) ? { firstTokenTs: Math.floor(s.firstTokenTs as number) } : {}),
        ...(Number.isFinite(s.endTs) ? { endTs: Math.floor(s.endTs as number) } : {}),
        prompt: nonNegInt(s.prompt),
        completion: nonNegInt(s.completion),
        thinking: nonNegInt(s.thinking),
        cost: typeof s.cost === "number" && Number.isFinite(s.cost) ? s.cost : 0,
        ...(typeof s.costIn === "number" && Number.isFinite(s.costIn) ? { costIn: s.costIn } : {}),
        ...(typeof s.costOut === "number" && Number.isFinite(s.costOut) ? { costOut: s.costOut } : {}),
      };
    }
    const ids = Object.keys(clean).sort((a, b) => (clean[a].startTs ?? 0) - (clean[b].startTs ?? 0));
    while (ids.length > MAX_TURN_STATS_PER_CHAT) {
      const drop = ids.shift()!;
      delete clean[drop];
    }
    this.turnStats[id] = clean;
  }
  search(query: string, limit = 50): { chat: ChatMeta; matches: { index: number; text: string }[] }[] {
    if (!query.trim()) return [];
    const lower = query.toLowerCase();
    const results: { chat: ChatMeta; matches: { index: number; text: string }[] }[] = [];
    for (const chat of this.chats) {
      const titleMatch = chat.title.toLowerCase().includes(lower);
      const msgs = this.messages[chat.id] ?? [];
      const matches: { index: number; text: string }[] = [];
      for (let i = 0; i < msgs.length; i++) {
        const texts = messageSearchTexts(msgs[i]);
        for (const t of texts) {
          if (t.toLowerCase().includes(lower)) {
            matches.push({ index: i, text: t.slice(0, 200) });
            break;
          }
        }
      }
      if (titleMatch || matches.length > 0) {
        results.push({ chat, matches: titleMatch && matches.length === 0 ? [{ index: -1, text: chat.title }] : matches.slice(0, 10) });
        if (results.length >= limit) break;
      }
    }
    return results;
  }
  private trimChat(id: string): void {
    const stores: [Record<string, unknown[]>, number][] = [[this.messages, this.maxMessages], [this.steps, this.maxSteps]];
    for (const [store, max] of stores) {
      const items = store[id];
      if (items && items.length > max) store[id] = items.slice(-max);
      if (store[id]) store[id] = trimSerialized(store[id], this.maxSerializedBytes);
    }
  }
}
function pickChats(src: Record<string, unknown[]> | undefined, seen: Set<string>): Record<string, ChatMessage[]> {
  const out: Record<string, ChatMessage[]> = {};
  for (const id of Object.keys(src ?? {})) {
    const v = src![id];
    if (seen.has(id) && Array.isArray(v)) out[id] = stripHiddenMessages(v as ChatMessage[]);
  }
  return out;
}
function sanitizeTurnStats(src: Record<string, Record<string, TurnStatRecord>> | undefined, seen: Set<string>): Record<string, Record<string, TurnStatRecord>> {
  const out: Record<string, Record<string, TurnStatRecord>> = {};
  for (const id of Object.keys(src ?? {})) {
    if (!seen.has(id)) continue;
    const perChat = (src as Record<string, Record<string, TurnStatRecord>>)[id];
    if (perChat === null || typeof perChat !== "object" || Array.isArray(perChat)) continue;
    const clean: Record<string, TurnStatRecord> = {};
    for (const [k, v] of Object.entries(perChat)) {
      if (typeof k !== "string" || !k || v === null || typeof v !== "object") continue;
      const s = v as TurnStatRecord;
      if (!Number.isFinite(s.startTs)) continue;
      clean[k] = {
        startTs: Math.floor(s.startTs),
        ...(Number.isFinite(s.firstTokenTs) ? { firstTokenTs: Math.floor(s.firstTokenTs as number) } : {}),
        ...(Number.isFinite(s.endTs) ? { endTs: Math.floor(s.endTs as number) } : {}),
        prompt: nonNegInt(s.prompt),
        completion: nonNegInt(s.completion),
        thinking: nonNegInt(s.thinking),
        cost: typeof s.cost === "number" && Number.isFinite(s.cost) ? s.cost : 0,
        ...(typeof s.costIn === "number" && Number.isFinite(s.costIn) ? { costIn: s.costIn } : {}),
        ...(typeof s.costOut === "number" && Number.isFinite(s.costOut) ? { costOut: s.costOut } : {}),
      };
    }
    const ids = Object.keys(clean).sort((a, b) => (clean[a].startTs ?? 0) - (clean[b].startTs ?? 0));
    while (ids.length > MAX_TURN_STATS_PER_CHAT) {
      const drop = ids.shift()!;
      delete clean[drop];
    }
    out[id] = clean;
  }
  return out;
}
function messageSearchTexts(m: unknown): string[] {
  const msg = m as {
    role?: string; content?: unknown; name?: string;
    toolCalls?: { id?: string; name?: string; args?: unknown; function?: { name?: string; arguments?: string } }[];
  };
  const texts: string[] = [];
  if (typeof msg.content === "string") texts.push(msg.content);
  else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (typeof part === "string") texts.push(part);
      else if (part && typeof (part as { text?: unknown }).text === "string") texts.push((part as { text: string }).text);
    }
  }
  if (msg.role === "assistant" && Array.isArray(msg.toolCalls)) {
    for (const tc of msg.toolCalls) {
      const name = tc?.name ?? tc?.function?.name;
      if (name) texts.push(name);
      const args = tc?.args ?? tc?.function?.arguments;
      if (typeof args === "string") texts.push(args);
      else if (args !== undefined) {
        try {
          const s = JSON.stringify(args);
          if (typeof s === "string") texts.push(s);
        } catch { }
      }
    }
  }
  if (msg.role === "tool" && typeof msg.name === "string") texts.push(msg.name);
  return texts;
}
function toolCallIds(m: unknown): string[] {
  const calls = (m as { toolCalls?: { id?: unknown }[] }).toolCalls;
  if (!Array.isArray(calls)) return [];
  return calls.map((c) => String(c?.id ?? "")).filter((s) => s.length > 0);
}
function msgBytes(v: unknown): number | undefined {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? undefined : Buffer.byteLength(s);
  } catch {
    return;
  }
}
function trimSerialized(items: unknown[], maxBytes: number): unknown[] {
  let bytes = 0;
  const kept: unknown[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const size = msgBytes(items[index]);
    if (size === undefined || size > maxBytes) continue;
    if (kept.length && bytes + size > maxBytes) break;
    bytes += size;
    kept.push(items[index]);
  }
  kept.reverse();
  while (kept.length > 0 && (kept[0] as { role?: string }).role === "tool") kept.shift();
  const provided = new Set<string>();
  for (const m of kept) for (const id of toolCallIds(m)) provided.add(id);
  const answered = new Set<string>();
  for (const m of kept) {
    if ((m as { role?: string }).role === "tool") {
      const rid = String((m as { toolCallId?: unknown }).toolCallId ?? "");
      if (rid && provided.has(rid)) answered.add(rid);
    }
  }
  const repaired = kept
    .map((m) => {
      const r = m as { role?: string; toolCalls?: { id?: unknown }[] };
      if (r.role === "assistant" && Array.isArray(r.toolCalls) && r.toolCalls.length > 0) {
        const live = r.toolCalls.filter((c) => answered.has(String(c?.id ?? "")));
        if (live.length !== r.toolCalls.length) {
          const copy = { ...(m as Record<string, unknown>) };
          if (live.length > 0) copy.toolCalls = live;
          else delete copy.toolCalls;
          return copy;
        }
      }
      return m;
    })
    .filter((m) => {
      if ((m as { role?: string }).role !== "tool") return true;
      return provided.has(String((m as { toolCallId?: unknown }).toolCallId ?? ""));
    });
  if (items.length > 0 && (items[0] as { role?: string }).role === "system" && !repaired.includes(items[0])) {
    try {
      if (Buffer.byteLength(JSON.stringify(items[0])) <= maxBytes - bytes) repaired.unshift(items[0]);
    } catch { }
  }
  if (repaired.length === 0 && items.length > 0) {
    const fallback = [...items].reverse().find((m) => (m as { role?: string }).role !== "tool") ?? items[0];
    return fallback && (fallback as { role?: string }).role !== "tool" ? [fallback] : [];
  }
  return repaired;
}