import type { ChatMessage } from "../protocol/protocol.js";
import type { CompactionStats } from "./pure.js";
export {
  clampKeepTail,
  splitPreserved,
  buildSummaryMessage,
  compact,
  compactAsync,
  compactionCostTarget,
  decideCompaction,
  isPriorSummary,
  renderForSummary,
  summarizeInProcess,
  fastJsonLength,
  estimateTokens,
  clearEstimateTokensCache,
  SUMMARY_TOTAL_BUDGET,
  COMPACTION_SUMMARY_HEADER,
  defaultCompactionConfig,
  type CompactionConfig,
  type CompactionStats,
  type CompactionDecision,
  type CompactionCostTarget,
  type CompactionStrategy,
} from "./pure.js";
export const MAX_RETAINED_IMAGE_MESSAGES = 1;
const STRIPPED_IMAGE_MARKER = "[image dropped; re-read if needed]";
export function stripOldImages(messages: ChatMessage[], keepLast: number = MAX_RETAINED_IMAGE_MESSAGES): number {
  const keep = Number.isFinite(keepLast) ? Math.max(0, Math.floor(keepLast)) : MAX_RETAINED_IMAGE_MESSAGES;
  const withImages: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].images?.length) withImages.push(i);
  }
  if (withImages.length <= keep) return 0;
  const drop = new Set(withImages.slice(0, withImages.length - keep));
  let stripped = 0;
  for (const idx of drop) {
    const msg = messages[idx];
    if (!msg.images?.length) continue;
    const n = msg.images.length;
    msg.images = undefined;
    if (typeof msg.content === "string" && !msg.content.includes(STRIPPED_IMAGE_MARKER)) {
      msg.content = msg.content ? `${msg.content}\n${STRIPPED_IMAGE_MARKER} (${n} image${n === 1 ? "" : "s"})` : `${STRIPPED_IMAGE_MARKER} (${n} image${n === 1 ? "" : "s"})`;
    }
    stripped += n;
  }
  return stripped;
}
export class CompactionTracker {
  private stats = new Map<string, CompactionStats>();
  observe(modelId: string, usage: { prompt: number; completion: number; thinking: number; cacheRead?: number; cacheWrite?: number }, userTokens: number = 0) {
    const s = this.stats.get(modelId) ?? { avgOutput: 0, avgPrompt: 0, avgUser: 0, avgHitRate: 0, avgSummary: 0, samples: 0 };
    const alpha = 0.2;
    const out = usage.completion + usage.thinking;
    s.avgOutput = s.avgOutput * (1 - alpha) + out * alpha;
    s.avgPrompt = s.avgPrompt * (1 - alpha) + usage.prompt * alpha;
    s.avgUser = s.avgUser * (1 - alpha) + userTokens * alpha;
    const hit = usage.cacheRead ?? 0;
    s.avgHitRate = s.avgHitRate * (1 - alpha) + (usage.prompt > 0 ? Math.min(1, Math.max(0, hit / usage.prompt)) : 0) * alpha;
    s.samples += 1;
    this.stats.set(modelId, s);
  }
  noteSummary(modelId: string, summaryTokens: number) {
    const s = this.stats.get(modelId) ?? { avgOutput: 0, avgPrompt: 0, avgUser: 0, avgHitRate: 0, avgSummary: 0, samples: 0 };
    s.avgSummary = s.avgSummary > 0 ? s.avgSummary * 0.7 + summaryTokens * 0.3 : summaryTokens;
    this.stats.set(modelId, s);
  }
  for(modelId: string): CompactionStats | undefined {
    const s = this.stats.get(modelId);
    return s && s.samples >= 3 ? s : undefined;
  }
}