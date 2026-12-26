import { normalizeModelTier, parseModelTier, type ModelDescriptor, type ModelTier } from "../protocol/protocol.js";
import { pickModel } from "../routing/router.js";
import type { ModelRegistry } from "../routing/registry.js";
export type HandoffDirection = "escalate" | "de-escalate";
export interface HandoffPolicy {
  maxEscalations: number;
  costCeiling: number;
  confidenceThreshold: number;
}
export const defaultPolicy: HandoffPolicy = {
  maxEscalations: 3,
  costCeiling: 5.0,
  confidenceThreshold: 0.4,
};
export interface HandoffRecord {
  turnId: string;
  direction: HandoffDirection;
  fromModelId: string;
  toModelId: string;
  reason: string;
  ts: number;
  costIncurred: number;
}
export const TIER_LADDER: ModelTier[] = ["low", "medium", "high", "max"];
export interface HandoffTargetOptions {
  tier?: ModelTier;
  maxCostPer1mIn?: number;
  maxCostPer1mOut?: number;
}
export function nextModelForHandoff(
  registry: ModelRegistry,
  current: ModelDescriptor,
  direction: HandoffDirection,
  policy: HandoffPolicy = defaultPolicy,
  history: HandoffRecord[] = [],
  options: HandoffTargetOptions = {},
): ModelDescriptor | undefined {
  const currentIdx = TIER_LADDER.indexOf(normalizeModelTier(current.tier));
  const requestedTier = parseModelTier(options.tier);
  const targetTier = requestedTier ?? TIER_LADDER[currentIdx + (direction === "escalate" ? 1 : -1)];
  if (!targetTier) return;
  const targetIdx = TIER_LADDER.indexOf(targetTier);
  const escalating = targetIdx > currentIdx;
  const escalations = history.filter((h) => h.direction === "escalate").length;
  if (escalating && escalations >= policy.maxEscalations) return;
  const spent = history.reduce((s, h) => s + (Number.isFinite(h.costIncurred) ? h.costIncurred : 0), 0);
  if (spent >= policy.costCeiling) return;
  const candidate = pickModel(registry, {
    tier: targetTier,
    maxCostPer1mIn: options.maxCostPer1mIn,
    maxCostPer1mOut: options.maxCostPer1mOut,
  });
  if (!candidate || candidate.id === current.id) return;
  const last = history.length > 0 ? history[history.length - 1] : undefined;
  if (candidate.id === last?.fromModelId && Date.now() - (last?.ts ?? 0) < 60_000) return;
  return candidate;
}
export function subagentTierFor(current: ModelDescriptor, hint?: ModelTier): ModelTier {
  const parsedHint = parseModelTier(hint);
  if (parsedHint) return parsedHint;
  const i = TIER_LADDER.indexOf(normalizeModelTier(current.tier));
  return TIER_LADDER[Math.max(0, i - 1)];
}