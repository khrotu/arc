import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { CheckpointStore } from "../src/checkpoint/store";
describe("CheckpointStore todo round-trip", () => {
  it("persists and restores todo state", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-todo-snap-"));
    const store = new CheckpointStore({ dir: tmp });
    const todos = [
      { id: "1", text: "first", state: "done" as const },
      { id: "2", text: "second", state: "in_progress" as const },
    ];
    await store.snapshot("t1", tmp, [], todos);
    const loaded = await store.load(tmp, "t1");
    expect(loaded?.todoItems).toEqual(todos);
  });
  it("retract restores the todo state from the snapshot", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-todo-retract-"));
    const target = path.join(tmp, "a.txt");
    await fs.writeFile(target, "v1", "utf-8");
    const store = new CheckpointStore({ dir: tmp });
    await store.snapshot("t1", tmp, ["a.txt"], [
      { id: "1", text: "alpha", state: "done" },
      { id: "2", text: "beta", state: "in_progress" },
    ]);
    await store.snapshot("t2", tmp, ["a.txt"], [
      { id: "1", text: "alpha", state: "done" },
      { id: "2", text: "beta", state: "done" },
      { id: "3", text: "gamma (sub:writer)", state: "in_progress" },
    ]);
    const r = await store.restore(tmp, "t1");
    expect(r.restored).toContain("a.txt");
    const loaded = await store.load(tmp, "t1");
    expect(loaded?.todoItems?.map((t) => t.id)).toEqual(["1", "2"]);
  });
});