import { describe, it, expect, afterEach } from "vitest";
import { proxyEnvironment, runProcess } from "../../src/util/process";
import { createTempDirs } from "./helpers";
const temp = createTempDirs();
afterEach(async () => {
  await temp.cleanup();
});
describe("runProcess output and stdin handling", () => {
  it("keeps the final stdout written right before exit", async () => {
    const dir = await temp.dir("arc-p2-proc-");
    const marker = "tail-" + "x".repeat(4000);
    const r = await runProcess(process.execPath, ["-e", `process.stdout.write(${JSON.stringify(marker)})`], {
      cwd: dir,
      timeoutMs: 15_000,
    });
    expect(r.ok).toBe(true);
    expect(r.stdout).toBe(marker);
  });
  it("survives stdin EPIPE when the child exits before reading input", async () => {
    const dir = await temp.dir("arc-p2-proc-");
    const r = await runProcess(process.execPath, ["-e", "process.exit(0)"], {
      cwd: dir,
      timeoutMs: 15_000,
      input: "x".repeat(1024 * 1024),
    });
    expect(r.ok).toBe(true);
  });
});
describe("proxyEnvironment", () => {
  it("sets all proxy variables with credentials stripped and ignores invalid URLs", () => {
    const env = proxyEnvironment("http://user:secret@proxy.example:8080/path");
    expect(env).toEqual({
      HTTP_PROXY: "http://proxy.example:8080/path",
      HTTPS_PROXY: "http://proxy.example:8080/path",
      http_proxy: "http://proxy.example:8080/path",
      https_proxy: "http://proxy.example:8080/path",
    });
    expect(proxyEnvironment(undefined)).toBeUndefined();
    expect(proxyEnvironment("not a url")).toBeUndefined();
  });
});