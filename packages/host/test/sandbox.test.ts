import { describe, it, expect } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getSandboxArgs, sandboxBinaryAvailable, wrapSandbox } from "../src/sandbox/sandbox";
import { powershellPath, windowsSandboxAvailable } from "../src/sandbox/win-sandbox";
describe("sandbox profile off", () => {
  it("passes commands through unchanged and reports availability", () => {
    const root = path.join(os.tmpdir(), "arc-sandbox-off");
    expect(getSandboxArgs("off", root)).toEqual([]);
    expect(sandboxBinaryAvailable("off")).toBe(true);
    expect(wrapSandbox("off", root, "node", ["-e", "1"])).toEqual({ executable: "node", args: ["-e", "1"] });
  });
  it("detects Windows PowerShell availability from its resolved path", async () => {
    const exists = await fs.stat(powershellPath()).then(() => true, () => false);
    expect(windowsSandboxAvailable()).toBe(process.platform === "win32" && exists);
  });
});