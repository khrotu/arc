import type { ProviderKind } from "../protocol/protocol.js";
import type { ChatMessage } from "../protocol/protocol.js";
import { getProviderSpec } from "./catalog.js";
import { getLogger } from "../log/logger.js";
import { caps } from "./capability-tracker.js";
import { detectApiStyle, isApiStyleMismatch, stripApiEndpoint, type ApiStyle } from "./api-style.js";
const LOG = getLogger("arc.host.transport");
let sanitizeMemo: { ref: ChatMessage[]; len: number; out: ChatMessage[] } | undefined;
export function clearSanitizeCache(): void {
  sanitizeMemo = undefined;
}
export function sanitizeToolChains(messages: ChatMessage[]): ChatMessage[] {
  const memo = sanitizeMemo;
  if (memo && memo.ref === messages && memo.len === messages.length) {
    return memo.out.slice();
  }
  const out = sanitizeToolChainsUncached(messages);
  sanitizeMemo = { ref: messages, len: messages.length, out };
  return out;
}
function sanitizeToolChainsUncached(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let dropped = 0;
  for (const m of messages) {
    if (m.role === "tool") {
      const id = (m.toolCallId ?? "").trim();
      if (!id) {
        out.push(m);
        continue;
      }
      let i = out.length - 1;
      while (i >= 0 && out[i].role === "tool") i--;
      const prev = out[i];
      if (!prev || prev.role !== "assistant" || !prev.toolCalls?.some((t) => t.id === id)) {
        dropped++;
        continue;
      }
      const consumed = new Set<string>();
      for (let j = out.length - 1; j >= 0 && out[j].role === "tool"; j--) {
        const cid = out[j].toolCallId;
        if (cid) consumed.add(cid);
      }
      if (consumed.has(id)) {
        dropped++;
        continue;
      }
    }
    out.push(m);
  }
  const removeIdx = new Set<number>();
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m.role !== "assistant" || !m.toolCalls?.length) continue;
    const unique = new Map<string, NonNullable<ChatMessage["toolCalls"]>[number]>();
    for (const t of m.toolCalls) {
      if (!unique.has(t.id)) unique.set(t.id, t);
    }
    const ids = [...unique.keys()];
    const answered = new Set<string>();
    for (let j = i + 1; j < out.length && out[j].role === "tool"; j++) {
      const cid = out[j].toolCallId;
      if (cid) answered.add(cid);
    }
    const complete = ids.every((id) => answered.has(id));
    if (!complete) {
      const kept = m.toolCalls.filter((t) => answered.has(t.id));
      if (kept.length > 0) {
        out[i] = { ...m, toolCalls: kept };
      } else if (m.content) {
        out[i] = { ...m, toolCalls: undefined };
      } else {
        removeIdx.add(i);
      }
      dropped++;
    } else if (unique.size !== m.toolCalls.length) {
      out[i] = { ...m, toolCalls: [...unique.values()] };
    }
  }
  const cleaned = removeIdx.size > 0 ? out.filter((_, i) => !removeIdx.has(i)) : out;
  if (dropped > 0) {
    LOG.debug("Tool chains sanitized: %s dropped", dropped);
  }
  return cleaned;
}
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_call_delta"; id: string; name: string; argsDelta: string }
  | { type: "usage"; usage: TurnUsage }
  | { type: "ping" }
  | { type: "error"; message: string }
  | { type: "done" };
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export const toApiToolName = (name: string): string =>
  name.replace(/_/g, "_u").replace(/\./g, "").replace(/\//g, "_s");
export function fromApiToolName(name: string): string {
  return name.replace(/_([us])/g, (m) => (m === "_u" ? "_" : "/"));
}
const squeezeApiToolName = (name: string): string => name.replace(/_([us])/g, "$1");
export function createToolNameResolver(tools: { name: string }[]): (raw: string) => string {
  const byApi = new Map<string, string>();
  const squeezed = new Map<string, string>();
  for (const t of tools) {
    const api = toApiToolName(t.name);
    if (!byApi.has(api)) byApi.set(api, t.name);
    const k = squeezeApiToolName(api);
    const prior = squeezed.get(k);
    if (prior === undefined) squeezed.set(k, api);
    else if (prior !== api) squeezed.set(k, "");
  }
  return (raw: string): string => {
    const api = byApi.has(raw) ? raw : squeezed.get(squeezeApiToolName(raw));
    if (!api) return raw;
    return byApi.get(api) ?? raw;
  };
}
export interface StreamRequest {
  model: import("../protocol/protocol.js").ModelDescriptor;
  provider: import("../protocol/protocol.js").ProviderConfig;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  proxyUrl?: string;
  reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  conversationId?: string;
  workspaceRoot?: string;
}
export interface StreamHandle {
  events: AsyncIterable<StreamEvent>;
  abort: () => void;
}
export interface Transport {
  kind: ProviderKind;
  stream(req: StreamRequest): Promise<StreamHandle>;
}
export const MAX_STREAM_CONTENT_BYTES = 4 * 1024 * 1024;
export interface StreamContentBudget {
  bytes: number;
}
export class StreamContentLimitError extends Error {
  constructor() {
    super("Provider stream exceeded 4 MiB.");
    this.name = "StreamContentLimitError";
  }
}
export function chargeStreamContent(budget: StreamContentBudget, delta: string): void {
  budget.bytes += Buffer.byteLength(delta);
  if (budget.bytes > MAX_STREAM_CONTENT_BYTES) throw new StreamContentLimitError();
}
export type TransportFactory = (provider: import("../protocol/protocol.js").ProviderConfig) => Transport | undefined;
const customTransportFactories = new Map<string, TransportFactory>();
export function registerTransport(kind: string, factory: TransportFactory): void {
  customTransportFactories.set(kind, factory);
}
import { openAICompatibleTransport } from "./openai-compatible.js";
import { anthropicTransport } from "./anthropic.js";
import { ollamaTransport } from "./ollama.js";
export { openAICompatibleTransport, anthropicTransport, ollamaTransport };
import type { TurnUsage } from "../protocol/protocol.js";
export function transportFor(provider: import("../protocol/protocol.js").ProviderConfig): Transport {
  const custom = customTransportFactories.get(provider.kind);
  if (custom) {
    const t = custom(provider);
    if (t) return t;
  }
  if (provider.kind === "vscode-lm") {
    throw new Error("vscode-lm transport is wired by the extension host, not the generic transportFor() helper");
  }
  const spec = getProviderSpec(provider.kind);
  const base = provider.baseUrl || spec?.defaultBaseUrl || "";
  if (provider.kind === "ollama") return ollamaTransport.withBase(base);
  return styleFallbackTransport(provider, base, detectApiStyle(provider, base));
}
function apiStyleAttempts(preferred: ApiStyle, modelKey: string): ApiStyle[] {
  const supported = (style: ApiStyle) => caps.isSupported(modelKey, style);
  const first: ApiStyle = supported(preferred) ? preferred : preferred === "openai" ? "anthropic" : "openai";
  const second: ApiStyle = first === "openai" ? "anthropic" : "openai";
  const attempts: ApiStyle[] = [first];
  if (supported(second) || !supported(first)) attempts.push(second);
  return attempts;
}
function styleFallbackTransport(provider: import("../protocol/protocol.js").ProviderConfig, base: string, preferred: ApiStyle): Transport {
  return {
    kind: provider.kind,
    async stream(req) {
      const effectiveBase = base || req.provider.baseUrl || "";
      const remoteModel = req.model.providers.find((p) => p.id === req.provider.id)?.remoteModel ?? req.model.id;
      const modelKey = `${req.provider.id}:${remoteModel}`;
      const attempts = apiStyleAttempts(preferred, modelKey);
      let lastErr: unknown;
      for (let i = 0; i < attempts.length; i++) {
        const style = attempts[i];
        const targetBase = stripApiEndpoint(effectiveBase);
        const transport = style === "anthropic" ? anthropicTransport.withBase(targetBase) : openAICompatibleTransport.withBase(targetBase);
        try {
          return await transport.stream(req);
        } catch (e) {
          lastErr = e;
          const msg = (e as Error)?.message ?? String(e);
          if ((e as Error)?.name === "AbortError" || i === attempts.length - 1 || !isApiStyleMismatch(msg, style)) throw e;
          caps.markUnsupported(modelKey, style);
          LOG.debug("Provider API style %s failed for %s; falling back to %s: %s", style, modelKey, attempts[i + 1], msg);
        }
      }
      throw lastErr;
    },
  };
}