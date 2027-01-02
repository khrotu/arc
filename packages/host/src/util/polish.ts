import { randomUUID } from "node:crypto";
import { ModelRegistry } from "../routing/registry.js";
import { pickProvider } from "../routing/router.js";
import { collectTierModels, streamTextOnce } from "./oneshot.js";
import type { ChatMessage, ModelDescriptor, ModelTier } from "../protocol/protocol.js";
export type PolishLevel = "off" | "basic" | "polish";
const POLISH_PROMPTS: Record<Exclude<PolishLevel, "off">, string> = {
  basic:
    "You are a prompt editor. Fix ONLY grammar and spelling errors in the user's message. Keep the meaning, structure, and every technical detail (paths, commands, code, filenames) identical. Do not add, remove, or rewrite anything beyond corrections. Reply with ONLY the corrected text - no quotes, no explanations, no prefix.",
  polish:
    "You are a prompt editor for an agentic coding assistant. Improve the user's prompt: fix grammar and spelling, sharpen clarity and intent, organize jumbled instructions into a logical order, and make the goal explicit. Keep every technical detail (paths, commands, code, filenames, error strings) verbatim and preserve the original meaning exactly. Reply with ONLY the polished prompt - no quotes, no explanations, no prefix.",
};
function polishSystemPrompt(level: Exclude<PolishLevel, "off">): string {
  return POLISH_PROMPTS[level];
}
export type PolishAttempt = { model: string; provider: string; error?: string };
export type PolishOutcome =
  | { ok: true; polished: string; attempts: PolishAttempt[] }
  | { ok: false; reason: "no-model" | "error" | "identical"; attempts: PolishAttempt[] };
export async function polishPrompt(
  registry: ModelRegistry,
  text: string,
  level: Exclude<PolishLevel, "off">,
  proxyUrl?: string,
): Promise<PolishOutcome> {
  const tierPrefs = level === "basic" ? (["low", "medium"] as ModelTier[]) : (["medium"] as ModelTier[]);
  const candidates = collectTierModels(registry, tierPrefs);
  const cur = registry.getCurrent();
  if (cur && !candidates.some((m) => m.id === cur.id) && pickProvider(registry, cur)) candidates.push(cur);
  if (!candidates.length) return { ok: false, reason: "no-model", attempts: [] };
  const attempts: PolishAttempt[] = [];
  for (const model of candidates) {
    const attempt = await tryOnce(registry, model, text, level, proxyUrl);
    attempts.push(attempt.attempt);
    if (attempt.outcome.ok) return { ok: true, polished: attempt.outcome.polished, attempts };
    if (attempt.attempt.error === "identical") break;
  }
  return { ok: false, reason: attempts.some((a) => a.error === "identical") ? "identical" : "error", attempts };
}
async function tryOnce(
  registry: ModelRegistry,
  model: ModelDescriptor,
  text: string,
  level: Exclude<PolishLevel, "off">,
  proxyUrl?: string,
): Promise<{ attempt: PolishAttempt; outcome: { ok: true; polished: string } | { ok: false } }> {
  const decision = pickProvider(registry, model);
  const attempt: PolishAttempt = { model: model.id, provider: decision?.provider.label || decision?.provider.id || "?" };
  if (!decision) {
    attempt.error = "no provider";
    return { attempt, outcome: { ok: false } };
  }
  const messages: ChatMessage[] = [
    { id: randomUUID(), role: "system", content: polishSystemPrompt(level), ts: Date.now() },
    { id: randomUUID(), role: "user", content: text, ts: Date.now() },
  ];
  const { text: polished, error } = await streamTextOnce(registry, model, messages, { timeoutMs: 20_000, proxyUrl });
  if (!polished) {
    attempt.error = error ?? "empty response";
    return { attempt, outcome: { ok: false } };
  }
  if (polished === text) {
    attempt.error = "identical";
    return { attempt, outcome: { ok: false } };
  }
  return { attempt, outcome: { ok: true, polished } };
}