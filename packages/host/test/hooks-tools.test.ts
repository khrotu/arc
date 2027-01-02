import { afterEach, describe, it, expect } from "vitest";
import { tools } from "../src/agent/tools";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { getWorkspaceArcDir } from "../src/arc-dir";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).flatMap((root) => [
    fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
    fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  ]));
});
async function makeCtx(): Promise<{ ctx: { workspacePath: string }; root: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "arc-hooks-"));
  roots.push(root);
  return { ctx: { workspacePath: root }, root };
}
const draft = { event: "post.tool", tool: "shell.run", command: "echo hook-ran", timeout: 5 };
describe("hooks tools", () => {
  it("creates, lists, updates, and deletes hooks in the workspace hooks file", async () => {
    const { ctx: c, root } = await makeCtx();
    const created = await tools["hooks.create"].fn(draft, c as never);
    expect(created.ok).toBe(true);
    expect(created.output).toContain("index 0");
    const list = await tools["hooks.list"].fn({}, c as never);
    expect(list.output).toContain("[post.tool]");
    expect(list.output).toContain("matcher: shell.run");
    expect(list.output).toContain("echo hook-ran");
    const updated = await tools["hooks.update"].fn({ index: 0, command: "echo updated", timeout: 15 }, c as never);
    expect(updated.ok).toBe(true);
    const list2 = await tools["hooks.list"].fn({}, c as never);
    expect(list2.output).toContain("echo updated");
    expect(list2.output).toContain("timeout: 15s");
    expect(list2.output).toContain("matcher: shell.run");
    const deleted = await tools["hooks.delete"].fn({ index: 0 }, c as never);
    expect(deleted.ok).toBe(true);
    const list3 = await tools["hooks.list"].fn({}, c as never);
    expect(list3.output).toContain("No hooks configured");
    const saved = JSON.parse(await fs.readFile(path.join(getWorkspaceArcDir(root), "hooks.json"), "utf-8")) as { hooks: unknown[] };
    expect(saved.hooks).toEqual([]);
  });
  it("rejects unknown events, missing commands, and bad indices", async () => {
    const { ctx: c } = await makeCtx();
    expect((await tools["hooks.create"].fn({ event: "nope", command: "x" }, c as never)).ok).toBe(false);
    expect((await tools["hooks.create"].fn({ event: "stop" }, c as never)).output).toContain("command is required");
    expect((await tools["hooks.create"].fn({ event: "stop", command: "x", tier: "bogus" }, c as never)).output).toContain("tier must be one of");
    expect((await tools["hooks.delete"].fn({ index: 9 }, c as never)).ok).toBe(false);
    const badTimeout = await tools["hooks.create"].fn({ event: "stop", command: "x", timeout: -1 }, c as never);
    expect(badTimeout.output).toContain("timeout must be a positive number");
  });
  it("preserves other keys in the hooks file across writes", async () => {
    const { ctx: c, root } = await makeCtx();
    const dir = getWorkspaceArcDir(root);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "hooks.json"), JSON.stringify({ version: 3, custom: { nested: true }, hooks: [] }), "utf-8");
    await tools["hooks.create"].fn({ event: "stop", command: "echo done" }, c as never);
    await tools["hooks.update"].fn({ index: 0, command: "echo done2" }, c as never);
    const saved = JSON.parse(await fs.readFile(path.join(dir, "hooks.json"), "utf-8")) as { version?: number; custom?: { nested?: boolean }; hooks: { command: string }[] };
    expect(saved.version).toBe(3);
    expect(saved.custom?.nested).toBe(true);
    expect(saved.hooks[0].command).toBe("echo done2");
    expect((await tools["hooks.list"].fn({}, c as never)).output).toContain("echo done2");
  });
});