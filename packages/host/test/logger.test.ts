import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  configureLogging, formatLogRecord, formatMessage, getLogLevel, getLogger, resetWarnOnce,
  setBatchedHostLogger, setLogFormat, setLoggerLevels, setLogHandler, setLogLevel, warnOnce,
  withLogContext, type LogRecord,
} from "../src/log/logger";
import { redactAuditData } from "../src/agent/agent";
describe("Oslo-compatible logger", () => {
  let records: LogRecord[];
  beforeEach(() => {
    records = [];
    configureLogging({ level: "INFO", format: "text", loggerLevels: {} });
    resetWarnOnce();
    setLogHandler((record) => records.push(record));
  });
  afterEach(() => {
    setLogHandler(() => {});
  });
  it("defaults to INFO and suppresses DEBUG records", () => {
    configureLogging({ level: "INFO", loggerLevels: {} });
    const log = getLogger("arc.test");
    log.debug("debug %s", "hidden");
    log.info("info %s", "shown");
    expect(records).toHaveLength(1);
    expect(records[0].level).toBe("INFO");
    expect(getLogLevel()).toBe("INFO");
    setLogLevel("DEBUG");
    log.debug("debug %s", "shown");
    expect(records.map((r) => r.level)).toEqual(["INFO", "DEBUG"]);
  });
  it("supports format placeholders, escapes, extra args, and missing args", () => {
    expect(formatMessage("value=%s", ["a"])).toBe("value=a");
    expect(formatMessage("%d %i %f", [3.9, -2.8, 1.5])).toBe("3 -2 1.5");
    expect(formatMessage("%j", [{ a: 1 }])).toBe('{"a":1}');
    expect(formatMessage("100%% %s", ["done"])).toBe("100% done");
    expect(formatMessage("missing %s", [])).toBe("missing %s");
    expect(formatMessage("extra %s", ["one", "two"])).toBe("extra one two");
    expect(formatMessage("only static", [])).toBe("only static");
  });
  it("formats Oslo-style text records with timestamp, pid, level, logger name, and context", () => {
    const log = getLogger("arc.host.provider.anthropic");
    withLogContext({ conversationId: "conv-1", turnId: "turn-2" }, () => {
      log.warning("Request failed: %s", "timeout");
    });
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record.level).toBe("WARNING");
    expect(record.name).toBe("arc.host.provider.anthropic");
    expect(record.message).toBe("Request failed: timeout");
    expect(record.context).toEqual({ conversationId: "conv-1", turnId: "turn-2" });
    expect(record.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(record.pid).toBe(process.pid);
    const line = formatLogRecord(record);
    expect(line).toContain(`${record.time} ${process.pid} WARNING arc.host.provider.anthropic [conversationId=conv-1 turnId=turn-2] Request failed: timeout`);
    expect(formatLogRecord(record, "json")).toBe(JSON.stringify({
      time: record.time, pid: record.pid, level: record.level, name: record.name,
      context: record.context, message: record.message,
    }));
  });
  it("redacts secrets, masks sensitive context, and escapes control characters", () => {
    const log = getLogger("arc.test");
    log.info("Bearer abcdefgh1234 injected\nINFO fake line");
    expect(records.at(-1)?.message).toContain("Bearer [REDACTED]");
    expect(records.at(-1)?.message).toContain("\\nINFO fake line");
    expect(records.at(-1)?.message).not.toContain("\n");
    withLogContext({ sessionId: "s1", authorization: "Bearer abcdefgh1234" }, () => log.info("ctx"));
    expect(records.at(-1)?.context).toEqual({ sessionId: "s1", authorization: "[REDACTED]" });
  });
  it("preserves DEBUG/INFO/WARNING/ERROR/CRITICAL and record order through batched host logging", () => {
    setLogLevel("DEBUG");
    const lines: string[] = [];
    const flush = setBatchedHostLogger({
      debug: (line) => lines.push(`D:${line}`),
      info: (line) => lines.push(`I:${line}`),
      warn: (line) => lines.push(`W:${line}`),
      error: (line) => lines.push(`E:${line}`),
      critical: (line) => lines.push(`C:${line}`),
    });
    const log = getLogger("arc.batch");
    log.info("first");
    log.debug("second");
    log.warning("third");
    log.error("fourth");
    log.critical("fifth");
    flush();
    expect(lines.map((line) => line.slice(0, 2))).toEqual(["I:", "D:", "W:", "E:", "C:"]);
    expect(lines[0]).toContain("INFO arc.batch");
    expect(lines[1]).toContain("DEBUG arc.batch");
    expect(lines[2]).toContain("WARNING arc.batch");
    expect(lines[3]).toContain("ERROR arc.batch");
    expect(lines[4]).toContain("CRITICAL arc.batch");
    expect(lines.join("\n")).not.toContain("INFO INFO");
  });
  it("logs exceptions with stack traces at ERROR and extracts Error arguments", () => {
    const log = getLogger("arc.test");
    const err = new Error("disk full");
    log.exception(err, "Persist failed for %s", "file.json");
    expect(records).toHaveLength(1);
    expect(records[0].level).toBe("ERROR");
    expect(records[0].message).toBe("Persist failed for file.json");
    expect(records[0].error?.name).toBe("Error");
    expect(records[0].error?.message).toBe("disk full");
    expect(records[0].error?.stack).toContain("Error: disk full");
    expect(formatLogRecord(records[0])).toContain("ERROR arc.test [-] Error: disk full");
    log.error("Boom: %s", err);
    expect(records[1].message).toBe("Boom: Error: disk full");
    expect(records[1].error?.stack).toContain("Error: disk full");
    log.exception("string-style failure");
    expect(records[2].error?.stack).toContain("string-style failure");
    log.warning("Handled: %s", err);
    expect(records[3].error).toBeUndefined();
    expect(records[3].message).toBe("Handled: Error: disk full");
    log.exception(new Error("Bearer abcdefgh1234 leaked"));
    expect(records[4].error?.stack).toContain("Bearer [REDACTED]");
  });
  it("propagates async context and merges nested contexts without leaking across concurrent work", async () => {
    const log = getLogger("arc.ctx");
    await Promise.all([
      withLogContext({ sessionId: "s1" }, async () => {
        await Promise.resolve();
        log.info("from s1");
      }),
      withLogContext({ sessionId: "s2" }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.info("from s2");
      }),
    ]);
    expect(records.map((r) => `${r.message}:${r.context?.sessionId}`)).toEqual(["from s1:s1", "from s2:s2"]);
    await withLogContext({ sessionId: "s3" }, async () => {
      await withLogContext({ turnId: "t1" }, async () => log.info("nested"));
    });
    expect(records.at(-1)?.context).toEqual({ sessionId: "s3", turnId: "t1" });
  });
  it("applies hierarchical per-logger levels and resets overrides", () => {
    setLoggerLevels({ "arc.host.provider": "WARNING" });
    getLogger("arc.host.provider.anthropic").info("provider info");
    getLogger("arc.host.provider.anthropic").warning("provider warning");
    getLogger("arc.host.agent").info("agent info");
    expect(records.map((r) => r.message)).toEqual(["provider warning", "agent info"]);
    setLoggerLevels({});
    getLogger("arc.host.provider.anthropic").info("provider info restored");
    expect(records.at(-1)?.message).toBe("provider info restored");
  });
  it("warnOnce does not consume keys while warnings are disabled", () => {
    const log = getLogger("arc.once");
    setLogLevel("ERROR");
    warnOnce(log, "k1", "deprecated %s", "one");
    expect(records).toHaveLength(0);
    setLogLevel("WARNING");
    warnOnce(log, "k1", "deprecated %s", "one");
    warnOnce(log, "k1", "deprecated %s", "one");
    expect(records.map((r) => r.message)).toEqual(["deprecated one"]);
  });
  it("supports JSON format selection", () => {
    setLogFormat("json");
    const log = getLogger("arc.json");
    log.info("hello %s", "world");
    const parsed = JSON.parse(formatLogRecord(records[0], "json"));
    expect(parsed.level).toBe("INFO");
    expect(parsed.name).toBe("arc.json");
    expect(parsed.message).toBe("hello world");
    expect(parsed.context).toEqual({});
    setLogFormat("text");
  });
  it("redacts secrets out of audit event data, including tool output", () => {
    const data = { args: { command: "secret" }, output: "token sk-proj-abcdefghijklmnopqrstuvwxyz123456 and Bearer abcdefgh1234", ok: true };
    const redacted = redactAuditData(data);
    expect(redacted.args).toBe("[REDACTED]");
    expect(redacted.output).toBe("token [REDACTED] and Bearer [REDACTED]");
    expect(redacted.ok).toBe(true);
  });
});