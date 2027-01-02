import { describe, it, expect } from "vitest";
import { createCliLogger } from "../scripts/cli-log.mjs";
describe("CLI logger", () => {
  it("formats printf placeholders and routes levels to stdout/stderr", () => {
    const out: string[] = [];
    const err: string[] = [];
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => { err.push(String(chunk)); return true; }) as typeof process.stderr.write;
    try {
      const log = createCliLogger("test.cli");
      log.info("Files processed: %d, changed %d", 295, 0);
      log.info("100%% %s %j", "ok", { a: 1 });
      log.info("extra %s", "a", "b");
      log.info("missing %d");
      log.warning("warn %f", 1.5);
      log.error("err %s", new Error("boom"));
    } finally {
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    }
    const stdoutText = out.join("");
    const stderrText = err.join("");
    expect(stdoutText).toContain("INFO test.cli Files processed: 295, changed 0");
    expect(stdoutText).toContain('INFO test.cli 100% ok {"a":1}');
    expect(stdoutText).toContain("INFO test.cli extra a b");
    expect(stdoutText).toContain("INFO test.cli missing %d");
    expect(stderrText).toContain("WARNING test.cli warn 1.5");
    expect(stderrText).toContain("ERROR test.cli err Error: boom");
  });
});