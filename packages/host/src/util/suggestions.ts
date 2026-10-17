export interface SuggestionItem {
  kind: "mcp" | "tool" | "skill" | "rule" | "memory";
  id: string;
  label: string;
  detail?: string;
  tokens: number;
  idleMs?: number;
  unload: { action: "disableMcp" | "disableTool" | "dismiss"; target: string };
}
export function estimateTokensForText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
export function mcpTokens(toolCount: number): number {
  return 150 + toolCount * 500;
}
const lastUsed = new Map<string, number>();
const MAX_TRACKED_KEYS = 5000;
let sessionStart = Date.now();
export function markUsed(kind: string, id: string): void {
  const key = `${kind}:${id}`;
  lastUsed.delete(key);
  lastUsed.set(key, Date.now());
  if (lastUsed.size > MAX_TRACKED_KEYS) {
    const oldest = lastUsed.keys().next().value as string | undefined;
    if (oldest !== undefined) lastUsed.delete(oldest);
  }
}
export function idleMsFor(kind: string, id: string): number | undefined {
  const t = lastUsed.get(`${kind}:${id}`);
  if (t === undefined) return undefined;
  return Date.now() - t;
}
export function sessionAgeMs(): number {
  return Date.now() - sessionStart;
}