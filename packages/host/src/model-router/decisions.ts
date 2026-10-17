export interface DecisionsModelEntry {
  id: string;
  name: string;
}
export interface DecisionsScoreQuestion {
  type: "score";
  instructions: string;
  criteria: string[];
}
export interface DecisionsRequest {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, DecisionsScoreQuestion>;
}
export interface DecisionsAnswer {
  type?: unknown;
  score?: unknown;
  probabilities?: unknown;
  confidence?: unknown;
}
export function isOpenRouterProvider(kind: string, baseUrl?: string): boolean {
  if (kind === "openrouter") return true;
  const host = (baseUrl ?? "").toLowerCase();
  return host.includes("openrouter.ai");
}
export function decisionsEndpointUrl(baseUrl: string): string {
  try {
    return `${new URL(baseUrl).origin}/api/alpha/decisions`;
  } catch {
    return `${baseUrl.replace(/\/+$/, "").replace(/\/api\/v1$/, "")}/api/alpha/decisions`;
  }
}
export function filterDecisionsModels(list: unknown): DecisionsModelEntry[] {
  if (!Array.isArray(list)) return [];
  const out: DecisionsModelEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id) continue;
    const arch = o.architecture && typeof o.architecture === "object" ? o.architecture as Record<string, unknown> : undefined;
    const modalities = Array.isArray(arch?.output_modalities) ? (arch.output_modalities as unknown[]).map(String) : [];
    if (!modalities.includes("decisions")) continue;
    out.push({ id: o.id, name: typeof o.name === "string" && o.name ? o.name : o.id });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
const DIFFICULTY_RUBRIC = [
  "Trivial: FAQ, lookup, or single fact; answerable from the text alone",
  "Easy: one inference step, no tools, no computation",
  "Medium: multi-step reasoning or one tool, code, or lookup call",
  "Hard: long chain, multi-tool use, ambiguous spec, or expert knowledge",
  "Extreme: open-ended, adversarial, or unanswerable reliably by a small model",
];
export function buildDifficultyRequest(model: string, text: string): DecisionsRequest {
  return {
    model,
    state: { "prompt.text": text.slice(0, 6000), "prompt.len_chars": text.length },
    questions: {
      difficulty: {
        type: "score",
        instructions: "How hard is `prompt.text` for a small chat model to answer correctly on the first try?",
        criteria: DIFFICULTY_RUBRIC,
      },
    },
  };
}
export function parseDifficultyAnswer(answer: unknown): number | undefined {
  if (!answer || typeof answer !== "object") return undefined;
  const o = answer as DecisionsAnswer;
  if (o.type !== "score" || typeof o.score !== "number" || !Number.isFinite(o.score)) return undefined;
  return Math.max(0, Math.min(1, o.score / 4));
}