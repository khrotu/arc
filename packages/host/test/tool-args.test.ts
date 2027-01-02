import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { normalizeToolArgs, validateToolArgs } from "../src/agent/tool-args";
import { tools } from "../src/agent/tools";
import { getWorkspaceArcDir } from "../src/arc-dir";
const roots: string[] = [];
async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "arc-tool-args-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true });
  }
});
describe("tool argument normalization and validation", () => {
  it("accepts aliases used by other harnesses", () => {
    expect(normalizeToolArgs("file.read", { file_path: "a.ts", start_line: 2, lines: 10 })).toEqual({ path: "a.ts", offset: 2, limit: 10 });
    expect(normalizeToolArgs("file.edit", { file_path: "a.ts", old_string: "x", new_string: "y" })).toEqual({ path: "a.ts", search: "x", replace: "y" });
    expect(normalizeToolArgs("file.edit", { edits: [{ file_path: "a.ts", old_string: "x", new_string: "y" }] })).toEqual({ edits: [{ file: "a.ts", search: "x", replace: "y" }] });
    expect(normalizeToolArgs("shell.run", { cmd: "ls", timeoutSeconds: 5 })).toEqual({ command: "ls", timeout: 5 });
    expect(normalizeToolArgs("file.write", { file_path: "b.txt", text: "hi" })).toEqual({ path: "b.txt", content: "hi" });
    expect(normalizeToolArgs("todo.write", { todos: [] })).toEqual({ items: [] });
  });
  it("normalizes the remaining alias families and drops null edits", () => {
    expect(normalizeToolArgs("notebook.read", { file_path: "n.ipynb" })).toEqual({ path: "n.ipynb" });
    expect(normalizeToolArgs("file.edit", { path: "a.ts", search: "x", replace: null })).toEqual({ path: "a.ts", search: "x" });
    expect(normalizeToolArgs("file.grep", { regex: "x", glob: "*.ts" })).toEqual({ pattern: "x", include: "*.ts" });
    expect(normalizeToolArgs("shell.backgroundRun", { cmd: "x", timeout_seconds: 3, working_directory: "sub" })).toEqual({ command: "x", timeout: 3, cwd: "sub" });
    expect(normalizeToolArgs("shell.write", { process_id: "7", input_escaped: "ls\n" })).toEqual({ id: "7", inputEscaped: "ls\n" });
    expect(normalizeToolArgs("web.search", { max_results: 4, query: "q" })).toEqual({ count: 4, query: "q" });
    expect(normalizeToolArgs("subagent.spawn", { task: "do it" })).toEqual({ instructions: "do it" });
  });
  it("reports missing required arguments loudly with parameter names", () => {
    const out = validateToolArgs("shell.run", {});
    expect(out).toContain("command");
    expect(out).toContain("timeout");
    expect(validateToolArgs("file.write", { path: "x" })).toContain("content");
    expect(validateToolArgs("todo.write", {})).toContain("items");
    expect(validateToolArgs("file.read", { path: "a", offset: 0 })).toContain("offset");
    expect(validateToolArgs("shell.run", { command: "echo hi" })).toBeUndefined();
    expect(validateToolArgs("file.edit", { path: "a", search: "x", replace: null })).toContain("replace");
    expect(validateToolArgs("file.edit", { edits: "nope" })).toContain("array");
    expect(validateToolArgs("file.read", { path: "a", limit: 0 })).toContain("limit");
    expect(validateToolArgs("file.read", { path: "a", offset: 1.5 })).toContain("offset");
    expect(validateToolArgs("file.grep", {})).toContain("pattern");
    expect(validateToolArgs("file.glob", { pattern: "" })).toContain("pattern");
    expect(validateToolArgs("shell.write", { id: "1" })).toContain("input");
    expect(validateToolArgs("web.fetch", { url: "  " })).toContain("url");
    expect(validateToolArgs("web.search", { query: "" })).toContain("query");
    expect(validateToolArgs("syms.context", { query: " " })).toContain("query");
    expect(validateToolArgs("context.retrieve", { id: "" })).toContain("id");
    expect(validateToolArgs("skill", { name: "" })).toContain("name");
    expect(validateToolArgs("notebook.read", { path: "n.ipynb", cellIndex: -1 })).toMatch(/non-negative/);
    expect(validateToolArgs("notebook.addCell", { path: "n.ipynb", index: 0, cellType: "html", source: "x" })).toContain("code, markdown, raw");
    expect(validateToolArgs("notebook.editCell", { path: "n.ipynb", cellIndex: 0 })).toContain("source");
  });
  it("shell tools reject a missing command instead of running 'undefined'", async () => {
    const tmp = await makeRoot();
    const ctx = { root: tmp, workspacePath: tmp } as unknown as Parameters<typeof tools["shell.run"]["fn"]>[1];
    const r = await tools["shell.run"].fn({}, ctx);
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/command/);
    const bg = await tools["shell.backgroundRun"].fn({}, ctx);
    expect(bg.ok).toBe(false);
  });
});