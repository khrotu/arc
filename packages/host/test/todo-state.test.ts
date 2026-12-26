import { describe, it, expect } from "vitest";
import {
  normalizeTodoState,
  coerceTodoItems,
  isTodoTerminal,
  todoProgress,
  TODO_STATES,
} from "../src/todo/state";
describe("canonical todo state machine", () => {
  it("accepts all six states without coercion", () => {
    for (const s of TODO_STATES) {
      expect(normalizeTodoState(s)).toBe(s);
    }
  });
  it("falls back to pending for unknown/legacy input", () => {
    expect(normalizeTodoState("done-ish")).toBe("pending");
    expect(normalizeTodoState(undefined)).toBe("pending");
  });
  it("coerces tool args while preserving blocked/failed/skipped", () => {
    const out = coerceTodoItems([
      { id: "a", text: "x", state: "blocked" },
      { id: "b", text: "y", state: "failed" },
      { id: "c", text: "z", state: "skipped" },
      { id: "d", text: "w", state: "bogus" },
    ]);
    expect(out.map((t) => t.state)).toEqual(["blocked", "failed", "skipped", "pending"]);
  });
  it("classifies terminal states so progress stays honest", () => {
    expect(isTodoTerminal("done")).toBe(true);
    expect(isTodoTerminal("skipped")).toBe(true);
    expect(isTodoTerminal("failed")).toBe(true);
    expect(isTodoTerminal("blocked")).toBe(false);
    expect(isTodoTerminal("in_progress")).toBe(false);
    const p = todoProgress([
      { state: "done" },
      { state: "in_progress" },
      { state: "blocked" },
      { state: "failed" },
    ]);
    expect(p.done).toBe(1);
    expect(p.total).toBe(4);
    expect(p.open).toBe(2);
  });
});