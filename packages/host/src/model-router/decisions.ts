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
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    origin = baseUrl.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  }
  return `${origin}/api/alpha/decisions`;
}
function hasDecisionsModality(o: Record<string, unknown>): boolean {
  const arch = o.architecture as { output_modalities?: unknown } | undefined;
  const raw = arch && typeof arch === "object" ? arch.output_modalities : undefined;
  const modalities = Array.isArray(raw) ? raw.map(String) : [];
  return modalities.includes("decisions");
}
export function filterDecisionsModels(list: unknown): DecisionsModelEntry[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item))
    .filter((o) => typeof o.id === "string" && !!o.id && hasDecisionsModality(o))
    .map((o) => ({ id: o.id as string, name: typeof o.name === "string" && o.name ? (o.name as string) : (o.id as string) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
  if (!answer || typeof answer !== "object") return;
  const o = answer as DecisionsAnswer;
  if (o.type !== "score" || typeof o.score !== "number" || !Number.isFinite(o.score)) return;
  return Math.max(0, Math.min(1, o.score / 4));
}