import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { loadMemory, addMemory, editMemory, deleteMemory } from "../src/memory/store";
import { getWorkspaceArcDir } from "../src/arc-dir";
const roots: string[] = [];
async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "arc-memory-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true });
  }
});
describe("memory store", () => {
  it("round-trips multiline content, backslashes, and sanitized categories", async () => {
    const root = await makeRoot();
    const content = "line1\n## not a heading\n- **fake**: value \\ path";
    const entry = await addMemory(root, "prefs\nwith\rnewlines", content);
    expect(entry.content).toBe(content);
    expect(entry.category).toBe("prefs with newlines");
    let entries = await loadMemory(root);
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toBe(content);
    expect(entries[0].category).toBe(entry.category);
    const blankCategory = await addMemory(root, " \n ", "fallback category");
    expect(blankCategory.category).toBe("general");
    expect(await editMemory(root, 0, "updated\ncontent")).toBe(true);
    entries = await loadMemory(root);
    expect(entries).toHaveLength(2);
    expect(entries[0].content).toBe("updated\ncontent");
    expect(entries[1]).toMatchObject({ category: "general", content: "fallback category" });
    expect(await deleteMemory(root, 1)).toBe(true);
    expect(await deleteMemory(root, 0)).toBe(true);
    expect(await loadMemory(root)).toEqual([]);
  });
  it("appends team store entries with a team category suffix", async () => {
    const root = await makeRoot();
    const teamFile = path.join(root, "team-memory.md");
    await fs.writeFile(teamFile, "## Shared\n- **2026-01-01T00:00:00.000Z**: team rule\n", "utf-8");
    await addMemory(root, "Local", "workspace rule");
    const entries = await loadMemory(root, "workspace", [teamFile]);
    expect(entries.map((e) => [e.category, e.content])).toEqual([
      ["Local", "workspace rule"],
      ["Shared (team)", "team rule"],
    ]);
  });
  it("serializes concurrent writes without losing entries", async () => {
    const root = await makeRoot();
    await Promise.all(Array.from({ length: 8 }, (_, i) => addMemory(root, "bulk", `entry ${i}`)));
    const entries = await loadMemory(root);
    expect(entries).toHaveLength(8);
    expect(entries.map((e) => e.content).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `entry ${i}`).sort());
  });
  it("rejects invalid indices and invalid inputs without throwing", async () => {
    const root = await makeRoot();
    await addMemory(root, "general", "first");
    expect(await editMemory(root, 0.5, "nope")).toBe(false);
    expect(await editMemory(root, -1, "nope")).toBe(false);
    expect(await deleteMemory(root, Number.NaN)).toBe(false);
    expect(await deleteMemory(root, 99)).toBe(false);
    expect(await editMemory(root, 0, "updated")).toBe(true);
  });
});