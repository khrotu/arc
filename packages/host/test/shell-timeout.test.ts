import { describe, it, expect, afterAll, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { runProcess, terminateProcessTree } from "../src/util/process";
import { tools, killActiveProcesses, listBackgroundProcesses, parseTimeoutSec, resolveShellTimeoutSec, DEFAULT_SHELL_TIMEOUT_SEC } from "../src/agent/tools";
import { truncateMiddleOutput } from "../src/agent/agent";
import { collapseCarriageReturns, normalizeTerminalOutput, clipHeadTail } from "../src/util/terminal-text";
import type { ToolContext } from "../src/agent/tools";
import type { ChildProcess } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
afterAll(() => { killActiveProcesses(); });
const tempDirs: string[] = [];
afterEach(async () => {
  killActiveProcesses();
  await new Promise((r) => setTimeout(r, 200));
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})));
});
async function tempRoot(prefix = "arc-sh-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function shellAvailable(): boolean {
  if (process.platform !== "win32") return true;
  try {
    return spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-Command", "$true"], { timeout: 20_000 }).status === 0;
  } catch {
    return false;
  }
}
const hasShell = shellAvailable();
describe("runProcess timeout adoption", () => {
  it("kills the process on timeout when no adopt hook is given", async () => {
    const tmp = await tempRoot();
    const result = await runProcess(process.execPath, ["-e", "console.log('partial-work-done'); setInterval(function(){}, 1000);"], { cwd: tmp, timeoutMs: 900 });
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("Process timed out after 900ms");
    expect(result.stdout).toContain("partial-work-done");
  });
  it("hands the still-running process to the adopt hook instead of killing it", async () => {
    const tmp = await tempRoot();
    let adopted: ChildProcess | undefined;
    let adoptedStdout = "";
    const result = await runProcess(process.execPath, ["-e", "console.log('partial-work-done'); setInterval(function(){}, 1000);"], {
      cwd: tmp,
      timeoutMs: 900,
      timeoutAdopt: (proc, stdout) => { adopted = proc; adoptedStdout = stdout; return true; },
    });
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("Process timed out after 900ms");
    expect(result.stdout).toContain("partial-work-done");
    expect(adopted).toBeTruthy();
    expect(adoptedStdout).toContain("partial-work-done");
    await new Promise((r) => setTimeout(r, 300));
    expect(adopted!.exitCode).toBeNull();
    expect(adopted!.killed).toBe(false);
    terminateProcessTree(adopted!);
    await new Promise<void>((resolve) => {
      if (adopted!.exitCode !== null || adopted!.signalCode) return resolve();
      adopted!.once("exit", () => resolve());
      setTimeout(resolve, 5000);
    });
    expect(adopted!.exitCode ?? adopted!.signalCode).not.toBeNull();
  });
  it("keeps delivering output to listeners attached by the adopt hook", async () => {
    const tmp = await tempRoot();
    let adoptedProc: ChildProcess | undefined;
    let chunks = "";
    await runProcess(process.execPath, ["-e", "const t=setInterval(()=>console.log('tick'),50); process.on('SIGTERM',()=>clearInterval(t));"], {
      cwd: tmp,
      timeoutMs: 500,
      timeoutAdopt: (proc) => {
        adoptedProc = proc;
        proc.stdout?.on("data", (d: Buffer) => { chunks += d.toString(); });
        return true;
      },
    });
    await new Promise((r) => setTimeout(r, 400));
    if (adoptedProc) terminateProcessTree(adoptedProc);
    expect(chunks).toContain("tick");
  });
});
describe("parseTimeoutSec", () => {
  it("accepts numbers, numeric strings, and suffixed strings without ever returning NaN", () => {
    expect(parseTimeoutSec(3)).toBe(3);
    expect(parseTimeoutSec("3")).toBe(3);
    expect(parseTimeoutSec("3s")).toBe(3);
    expect(parseTimeoutSec("3 seconds")).toBe(3);
    expect(parseTimeoutSec("1500ms")).toBe(1.5);
    expect(parseTimeoutSec("2m")).toBe(120);
    expect(parseTimeoutSec(-1)).toBe(-1);
    expect(parseTimeoutSec(0)).toBe(0);
    expect(parseTimeoutSec(undefined)).toBe(-1);
    expect(parseTimeoutSec("")).toBe(-1);
    expect(parseTimeoutSec("soon")).toBe(-1);
    expect(parseTimeoutSec(Number.NaN)).toBe(-1);
    for (const v of [3, "3", "3s", undefined, "soon", Number.NaN]) {
      expect(Number.isNaN(parseTimeoutSec(v))).toBe(false);
    }
  });
});
describe("shell.run timeout moves the process to the background", () => {
  it.skipIf(!hasShell)("returns a background id and the process stays pollable", { timeout: 30_000 }, async () => {
    const tmp = await tempRoot();
    const scriptPath = path.join(tmp, "sleeper.js");
    await fs.writeFile(scriptPath, "console.log('partial-work-done'); setInterval(function(){}, 1000);\n");
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const run = await tools["shell.run"].fn({ command: `node "${scriptPath}"`, timeout: 5 }, ctx);
    expect(run.ok).toBe(false);
    expect(run.output).toContain("partial-work-done");
    expect(run.output).toMatch(/\[timed out after 5s\] Still running in the background \(id: \d+\)/);
    const id = run.output.match(/background \(id: (\d+)\)/)![1];
    const check = await tools["shell.check"].fn({ id }, ctx);
    expect(check.ok).toBe(true);
    expect(check.output).toContain("[running]");
    expect(check.output).toContain("partial-work-done");
    expect(listBackgroundProcesses().some((p) => p.id === id && !p.exited)).toBe(true);
  });
  it.skipIf(!hasShell)("engages the timeout for suffixed string timeouts", { timeout: 30_000 }, async () => {
    const tmp = await tempRoot();
    const scriptPath = path.join(tmp, "sleeper.js");
    await fs.writeFile(scriptPath, "console.log('partial-work-done'); setInterval(function(){}, 1000);\n");
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const run = await tools["shell.run"].fn({ command: `node "${scriptPath}"`, timeout: "1s" }, ctx);
    expect(run.ok).toBe(false);
    expect(run.output).toMatch(/\[timed out after 1s\] Still running in the background \(id: \d+\)/);
  });
});
describe("shell.write delivers lines to background stdin", () => {
  it.skipIf(!hasShell)("appends a trailing newline so Read-Host style readers consume input", { timeout: 30_000 }, async () => {
    const tmp = await tempRoot();
    const scriptPath = path.join(tmp, "asker.js");
    await fs.writeFile(
      scriptPath,
      "const rl = require('readline').createInterface({ input: process.stdin });\n" +
      "rl.on('line', (l) => { console.log('got:' + l); process.exit(0); });\n",
    );
    const ctx = { root: tmp, workspacePath: tmp } as unknown as ToolContext;
    const started = await tools["shell.backgroundRun"].fn({ command: `node "${scriptPath}"` }, ctx);
    expect(started.ok).toBe(true);
    const id = started.output.match(/\(id: (\d+)\)/)![1];
    const sent = await tools["shell.write"].fn({ id, input: "hello" }, ctx);
    expect(sent.ok).toBe(true);
    let seen = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const check = await tools["shell.check"].fn({ id }, ctx);
      seen = check.output;
      if (seen.includes("got:hello")) break;
    }
    expect(seen).toContain("got:hello");
  });
});
describe("shell timeout defaults and output shaping", () => {
  it("defaults to 300s and treats invalid timeouts as default, with explicit -1 still unlimited", () => {
    expect(DEFAULT_SHELL_TIMEOUT_SEC).toBe(300);
    expect(resolveShellTimeoutSec(undefined)).toBe(300);
    expect(resolveShellTimeoutSec("")).toBe(300);
    expect(resolveShellTimeoutSec("soon")).toBe(300);
    expect(resolveShellTimeoutSec(0)).toBe(300);
    expect(resolveShellTimeoutSec(5)).toBe(5);
    expect(resolveShellTimeoutSec("2m")).toBe(120);
    expect(resolveShellTimeoutSec(-1)).toBe(-1);
    expect(resolveShellTimeoutSec("-1")).toBe(-1);
  });
  it("honors ARC_SHELL_TIMEOUT for defaults without overriding explicit values", () => {
    const prior = process.env.ARC_SHELL_TIMEOUT;
    process.env.ARC_SHELL_TIMEOUT = "45";
    try {
      expect(resolveShellTimeoutSec(undefined)).toBe(45);
      expect(resolveShellTimeoutSec(5)).toBe(5);
      process.env.ARC_SHELL_TIMEOUT = "not-a-number";
      expect(resolveShellTimeoutSec(undefined)).toBe(300);
    } finally {
      if (prior === undefined) delete process.env.ARC_SHELL_TIMEOUT;
      else process.env.ARC_SHELL_TIMEOUT = prior;
    }
  });
  it("collapses carriage-return progress bars and strips ANSI", () => {
    expect(collapseCarriageReturns("10%\r20%\r100%\ndone\r\nnext")).toBe("100%\ndone\nnext");
    expect(normalizeTerminalOutput("\u001b[31merr\u001b[0m \u001b]0;title\u0007ok")).toBe("err ok");
  });
  it("keeps 1/3 head and 2/3 tail for long outputs", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line-${i + 1}`).join("\n");
    const out = truncateMiddleOutput(text, 120, "/tmp/full.log").text;
    expect(out).toContain("line-1\n");
    expect(out).toContain("line-100");
    expect(out).toContain("chars omitted");
    expect(out).toContain("/tmp/full.log");
    expect(out).toContain("grep -n");
    expect(clipHeadTail("abcdefghij", 6)).toContain("omitted");
  });
  it("progress-bar output is collapsed in shell.run results", { timeout: 30_000 }, async () => {
    const tmp = await tempRoot("arc-progress-");
    const r = await tools["shell.run"].fn({
      command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('10%\\\\r50%\\\\r100%\\\\n')"`,
    }, { root: tmp, workspacePath: tmp } as unknown as ToolContext);
    expect(r.ok).toBe(true);
    expect(r.output).toContain("100%");
    expect(r.output).not.toContain("10%");
  });
  it("does not kill or fail a command that exceeds the output cap", { timeout: 30_000 }, async () => {
    const tmp = await tempRoot("arc-cap-");
    const r = await runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(2 * 1024 * 1024));"], {
      cwd: tmp,
      timeoutMs: 30_000,
    });
    expect(r.ok).toBe(true);
    expect(r.truncated).toBe(true);
  });
});