import { describe, it, expect, afterEach } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { runPreWriteHooks } from "../src/hooks/hooks";
import { getWorkspaceArcDir } from "../src/arc-dir";
describe("pre-write hook secret scanning", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).flatMap((root) => [
      fs.rm(root, { recursive: true, force: true }),
      fs.rm(getWorkspaceArcDir(root), { recursive: true, force: true }),
    ]));
  });
  async function rootWithHooks(preWrite: unknown[]): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "arc-hookscan-"));
    roots.push(root);
    const dir = getWorkspaceArcDir(root);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "hooks.json"), JSON.stringify({ preWrite }), "utf-8");
    return root;
  }
  it("blocks content matching a custom secret-scan pattern", async () => {
    const root = await rootWithHooks([{ type: "secret-scan", pattern: "INTERNAL-[0-9]{6}", message: "custom leak" }]);
    const blocked = await runPreWriteHooks("a.ts", "key = INTERNAL-123456", root);
    expect(blocked.ok).toBe(false);
    expect(blocked.errors.join(" ")).toContain("custom leak");
    const clean = await runPreWriteHooks("a.ts", "nothing sensitive here", root);
    expect(clean.ok).toBe(true);
  });
  it("skips invalid custom patterns with a warning instead of failing closed", async () => {
    const root = await rootWithHooks([{ type: "secret-scan", pattern: "([invalid" }]);
    const result = await runPreWriteHooks("a.ts", "harmless content", root);
    expect(result.ok).toBe(true);
    expect(result.warnings.join(" ")).toContain("Invalid custom secret-scan pattern");
  });
  it("still applies built-in patterns when a pattern-less hook overrides the message", async () => {
    const root = await rootWithHooks([{ type: "secret-scan", message: "do not commit tokens" }]);
    const result = await runPreWriteHooks("a.ts", "AKIAIOSFODNN7EXAMPLE", root);
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("AWS access key");
    expect(result.errors.join(" ")).toContain("do not commit tokens");
  });
});