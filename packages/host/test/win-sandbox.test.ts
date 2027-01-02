import { afterEach, describe, it, expect } from "vitest";
import { runProcess } from "../src/util/process";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { scratchDirFor } from "../src/sandbox/win-sandbox";
import { rmWithRetry } from "./util/helpers";
const isWin = process.platform === "win32";
const workDirs: string[] = [];
afterEach(async () => {
  for (const dir of workDirs.splice(0)) {
    await rmWithRetry(dir);
    await rmWithRetry(scratchDirFor(path.join(dir, "ws"))).catch(() => {});
  }
});
async function setupWorkspace(): Promise<{ work: string; root: string }> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "arc-sbx-"));
  workDirs.push(work);
  const root = path.join(work, "ws");
  await fs.mkdir(root, { recursive: true });
  return { work, root };
}
describe.skipIf(!isWin)("Windows sandbox (restricted token + Job Object)", { timeout: 300_000 }, () => {
  it("runs a command that writes inside the workspace", async () => {
    const { root } = await setupWorkspace();
    const r = await runProcess(process.execPath, ["-e", "require('fs').writeFileSync('inside.txt', 'ok'); console.log('WROTE-INSIDE');"], {
      cwd: root, workspaceRoot: root, sandboxProfile: "workspace", timeoutMs: 120_000, env: { ...process.env } as NodeJS.ProcessEnv,
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("WROTE-INSIDE");
    expect(r.ok).toBe(true);
    const content = await fs.readFile(path.join(root, "inside.txt"), "utf-8");
    expect(content).toBe("ok");
  });
  it("blocks writes outside the workspace", async () => {
    const { work, root } = await setupWorkspace();
    const outside = path.join(work, "outside-probe.txt");
    const script = `require('fs').writeFileSync(${JSON.stringify(outside)}, 'nope'); console.log('WROTE-OUTSIDE');`;
    const r = await runProcess(process.execPath, ["-e", script], {
      cwd: root, workspaceRoot: root, sandboxProfile: "workspace", timeoutMs: 120_000, env: { ...process.env } as NodeJS.ProcessEnv,
    });
    expect(r.ok).toBe(false);
    expect(r.stdout).not.toContain("WROTE-OUTSIDE");
    const exists = await fs.stat(outside).then(() => true, () => false);
    expect(exists).toBe(false);
  });
  it("blocks writes in a read-only sandbox", async () => {
    const { root } = await setupWorkspace();
    await fs.writeFile(path.join(root, "seed.txt"), "seed");
    const r = await runProcess(process.execPath, ["-e", "require('fs').writeFileSync('seed.txt', 'mutated'); console.log('WROTE-RO');"], {
      cwd: root, workspaceRoot: root, sandboxProfile: "read-only", timeoutMs: 120_000, env: { ...process.env } as NodeJS.ProcessEnv,
    });
    expect(r.ok).toBe(false);
    expect(r.stdout).not.toContain("WROTE-RO");
    expect(await fs.readFile(path.join(root, "seed.txt"), "utf-8")).toBe("seed");
  });
  it("system profile: writes outside the workspace but blocks system files", async () => {
    const { work, root } = await setupWorkspace();
    const outside = path.join(work, "system-outside-probe.txt");
    const script = `try { require('fs').writeFileSync(${JSON.stringify(outside)}, 'ok'); console.log('WROTE-OUTSIDE'); } catch (e) { console.log('DENIED-OUTSIDE'); }`;
    const r = await runProcess(process.execPath, ["-e", script], {
      cwd: root, workspaceRoot: root, sandboxProfile: "system", timeoutMs: 120_000, env: { ...process.env } as NodeJS.ProcessEnv,
    });
    expect(r.ok).toBe(true);
    expect(r.stdout).toContain("WROTE-OUTSIDE");
    const sysTarget = path.join(process.env.SystemRoot ?? "C:\\Windows", "arc-sbx-system-probe.txt");
    const script2 = `try { require('fs').writeFileSync(${JSON.stringify(sysTarget)}, 'nope'); console.log('WROTE-SYSTEM'); } catch (e) { console.log('DENIED-SYSTEM'); }`;
    const r2 = await runProcess(process.execPath, ["-e", script2], {
      cwd: root, workspaceRoot: root, sandboxProfile: "system", timeoutMs: 120_000, env: { ...process.env } as NodeJS.ProcessEnv,
    });
    expect(r2.stdout).toContain("DENIED-SYSTEM");
    const exists = await fs.stat(sysTarget).then(() => true, () => false);
    expect(exists).toBe(false);
  });
});