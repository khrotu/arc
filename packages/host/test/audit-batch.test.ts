import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { appendAuditEntry, readAuditLog, verifyAuditChain, auditLogPath, clearAuditHeadCache } from "../src/audit/audit";
async function tmpRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "arc-audit-batch-"));
}
describe("audit batching", () => {
  it("flushes the head immediately when the chain is idle", async () => {
    clearAuditHeadCache();
    const root = await tmpRoot();
    const e1 = await appendAuditEntry(root, "tool_call", { i: 1 });
    const e2 = await appendAuditEntry(root, "tool_call", { i: 2 });
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries).toHaveLength(2);
    expect(verifyAuditChain(entries).ok).toBe(true);
    expect(e2.prevHash).toBe(e1.hash);
  });
  it("keeps the chain valid across a concurrent burst", async () => {
    clearAuditHeadCache();
    const root = await tmpRoot();
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => appendAuditEntry(root, "burst", { i })));
    expect(results).toHaveLength(25);
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries).toHaveLength(25);
    expect(entries.map((e) => e.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(verifyAuditChain(entries).ok).toBe(true);
  });
  it("serves repeats from the in-memory head without rereading the tail", async () => {
    clearAuditHeadCache();
    const root = await tmpRoot();
    await appendAuditEntry(root, "a", {});
    await appendAuditEntry(root, "b", {});
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries.at(-1)?.seq).toBe(1);
  });
});