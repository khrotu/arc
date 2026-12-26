import { randomUUID } from "node:crypto";
import { ModelRegistry } from "../routing/registry.js";
import { collectTierModels, streamTextOnce } from "./oneshot.js";
import type { ChatMessage } from "../protocol/protocol.js";
export type GroupSummaryMode = "count" | "tools" | "ai";
export const GROUP_SUMMARY_MAX_CHARS = 50;
export async function llmGroupSummary(
  registry: ModelRegistry,
  titles: string[],
  proxyUrl?: string,
): Promise<string | undefined> {
  const candidates = collectTierModels(registry, ["low", "medium"] as const);
  if (!candidates.length || !titles.length) return;
  const bulletList = titles.slice(0, 60).map((t) => `- ${t}`).join("\n");
  const prompt: ChatMessage[] = [
    {
      id: randomUUID(),
      role: "system",
      content: `Summarize what the assistant did in this tool-call chain in at most 6 words (under 50 characters). Use a plain past-tense phrase like "Read auth module and fixed routes". No punctuation at the end, no quotes, no explanation. HARD LIMIT: your entire reply must be 50 characters or fewer.`,
      ts: Date.now(),
    },
    { id: randomUUID(), role: "user", content: `Tool calls:\n${bulletList}`, ts: Date.now() },
  ];
  for (const model of candidates) {
    const { text } = await streamTextOnce(registry, model, prompt, { timeoutMs: 10_000, proxyUrl });
    const cleaned = text.replace(/^["'\s]+|["'\s.]+$/g, "").split("\n")[0].trim();
    if (!cleaned) continue;
    return cleaned.length > GROUP_SUMMARY_MAX_CHARS ? `${cleaned.slice(0, GROUP_SUMMARY_MAX_CHARS - 1)}...` : cleaned;
  }
  return;
}