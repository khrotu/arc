export type TodoState =
  | "pending"
  | "in_progress"
  | "done"
  | "skipped"
  | "blocked"
  | "failed";
export const TODO_STATES: readonly TodoState[] = [
  "pending",
  "in_progress",
  "done",
  "skipped",
  "blocked",
  "failed",
] as const;
export const TODO_TERMINAL_STATES: readonly TodoState[] = [
  "done",
  "skipped",
  "failed",
] as const;
export function isTodoState(raw: unknown): raw is TodoState {
  return (TODO_STATES as readonly unknown[]).includes(raw);
}
export function normalizeTodoState(raw: unknown): TodoState {
  return isTodoState(raw) ? raw : "pending";
}
export function isTodoTerminal(state: TodoState): boolean {
  return state === "done" || state === "skipped" || state === "failed";
}
export function isTodoOpen(state: TodoState): boolean {
  return !isTodoTerminal(state);
}
export interface CoercibleTodo {
  id: unknown;
  text: unknown;
  state: unknown;
}
export function coerceTodoItems(raw: unknown): { id: string; text: string; state: TodoState }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((it) => it !== null && typeof it === "object")
    .map((it) => {
      const row = it as Record<string, unknown>;
      return {
        id: String(row.id ?? ""),
        text: String(row.text ?? ""),
        state: normalizeTodoState(row.state),
      };
    });
}
export function todoProgress(items: readonly { state: TodoState }[]): {
  done: number;
  total: number;
  open: number;
  blocked: number;
  failed: number;
} {
  let done = 0;
  let open = 0;
  let blocked = 0;
  let failed = 0;
  for (const t of items) {
    if (t.state === "done") done++;
    if (t.state === "blocked") blocked++;
    if (t.state === "failed") failed++;
    if (!isTodoTerminal(t.state)) open++;
  }
  return { done, total: items.length, open, blocked, failed };
}
export function describeTodoState(state: TodoState): string {
  switch (state) {
    case "pending": return "Not started yet.";
    case "in_progress": return "Actively being worked on (at most one per plan is conventional).";
    case "done": return "Verified complete.";
    case "skipped": return "Deliberately not doing this; no further work needed.";
    case "blocked": return "Cannot proceed without outside input; resume with in_progress once unblocked.";
    case "failed": return "Attempted but did not succeed; retry via in_progress or skip deliberately.";
  }
}