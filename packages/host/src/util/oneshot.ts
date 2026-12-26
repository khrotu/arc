import type { ChatMessage, ModelDescriptor, ModelTier } from "../protocol/protocol.js";
import { ModelRegistry } from "../routing/registry.js";
import { pickProvider } from "../routing/router.js";
import { transportFor } from "../providers/transport.js";
export interface OneShotOptions {
  timeoutMs?: number;
  proxyUrl?: string;
}
export interface OneShotResult {
  text: string;
  error?: string;
}
export function collectTierModels(
  registry: ModelRegistry,
  tiers: readonly ModelTier[],
): ModelDescriptor[] {
  const out: ModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const tier of tiers) {
    for (const m of registry.list()) {
      if (m.tier !== tier || seen.has(m.id)) continue;
      if (pickProvider(registry, m)) {
        seen.add(m.id);
        out.push(m);
      }
    }
  }
  return out;
}
export async function streamTextOnce(registry: ModelRegistry, model: ModelDescriptor, messages: ChatMessage[], opts: OneShotOptions = {}): Promise<OneShotResult> {
  const decision = pickProvider(registry, model);
  if (!decision) return { text: "", error: "no provider" };
  try {
    const transport = transportFor(decision.provider);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), opts.timeoutMs ?? 20_000);
    try {
      const stream = await transport.stream({ model, provider: decision.provider, messages, signal: abort.signal, proxyUrl: opts.proxyUrl });
      let out = "";
      let streamError = "";
      for await (const ev of stream.events) {
        if (ev.type === "text") out += ev.delta;
        if (ev.type === "error") { streamError = ev.message; break; }
        if (ev.type === "done") break;
      }
      const text = out.trim();
      if (!text) return { text: "", error: streamError || "empty response" };
      return streamError ? { text, error: streamError } : { text };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return { text: "", error: (e as Error)?.message ?? String(e) };
  }
}