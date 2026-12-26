import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { appendAuditEntry, clearAuditHeadCache, configureAuditSecurity, readAuditLog, verifyAuditChain, verifyAuditLogFile, auditLogPath } from "../src/audit/audit";
async function tmpRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "arc-audit-"));
}
describe("audit log hash chain", () => {
  it("appends entries with a chained sha-256 hash", async () => {
    const root = await tmpRoot();
    await appendAuditEntry(root, "tool_call", { toolName: "file.read" });
    await appendAuditEntry(root, "tool_call", { toolName: "file.edit" });
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries).toHaveLength(2);
    expect(entries[0].seq).toBe(0);
    expect(entries[1].seq).toBe(1);
    expect(entries[1].prevHash).toBe(entries[0].hash);
    expect(entries[0].prevHash).toMatch(/^0{64}$/);
  });
  it("verifies an untampered chain as ok", async () => {
    const root = await tmpRoot();
    for (let i = 0; i < 5; i++) await appendAuditEntry(root, "user_message", { i });
    const result = await verifyAuditLogFile(auditLogPath(root));
    expect(result.ok).toBe(true);
    expect(result.entries).toBe(5);
  });
  it("detects a tampered entry (mutated data breaks the hash)", async () => {
    const root = await tmpRoot();
    await appendAuditEntry(root, "approval", { toolName: "shell.run", allowed: true });
    await appendAuditEntry(root, "approval", { toolName: "shell.run", allowed: false });
    const entries = await readAuditLog(auditLogPath(root));
    entries[0].data = { toolName: "shell.run", allowed: false };
    const result = verifyAuditChain(entries);
    expect(result.ok).toBe(false);
    expect(result.brokenAtSeq).toBe(0);
    expect(result.reason).toContain("tampered");
  });
  it("detects a deleted entry (breaks prevHash linkage)", async () => {
    const root = await tmpRoot();
    await appendAuditEntry(root, "turn.start", { turnId: "a" });
    await appendAuditEntry(root, "turn.start", { turnId: "b" });
    await appendAuditEntry(root, "turn.start", { turnId: "c" });
    const entries = await readAuditLog(auditLogPath(root));
    entries.splice(1, 1);
    const result = verifyAuditChain(entries);
    expect(result.ok).toBe(false);
  });
  it("handles concurrent appends without corrupting the chain", async () => {
    const root = await tmpRoot();
    await Promise.all(Array.from({ length: 10 }, (_, i) => appendAuditEntry(root, "tool_call", { i })));
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries).toHaveLength(10);
    expect(entries.map((e) => e.seq).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const result = verifyAuditChain(entries);
    expect(result.ok).toBe(true);
  });
  it("keeps appending after an entry larger than the tail-read window", async () => {
    const root = await tmpRoot();
    await appendAuditEntry(root, "big", { blob: "x".repeat(20_000) });
    clearAuditHeadCache();
    const second = await appendAuditEntry(root, "after", { i: 2 });
    expect(second.seq).toBe(1);
    const entries = await readAuditLog(auditLogPath(root));
    expect(entries).toHaveLength(2);
    expect(verifyAuditChain(entries).ok).toBe(true);
  });
  it("fails closed for an empty/nonexistent log", async () => {
    const root = await tmpRoot();
    const result = await verifyAuditLogFile(auditLogPath(root));
    expect(result.ok).toBe(false);
    expect(result.entries).toBe(0);
  });
  it("fails closed for a malformed log", async () => {
    const root = await tmpRoot();
    const file = auditLogPath(root);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "not json\n", "utf-8");
    const result = await verifyAuditLogFile(file);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("Malformed");
  });
  it("rejects truncation relative to a protected HMAC anchor", async () => {
    const root = await tmpRoot();
    let head: string | undefined;
    configureAuditSecurity({ getKey: async () => "test-key", getHead: async () => head, setHead: async (_root, hash) => { head = hash; } });
    try {
      await appendAuditEntry(root, "tool_call", { path: "a.ts" });
      await appendAuditEntry(root, "tool_call", { path: "b.ts" });
      const entries = await readAuditLog(auditLogPath(root));
      await fs.writeFile(auditLogPath(root), JSON.stringify(entries[0]) + "\n", "utf-8");
      await expect(appendAuditEntry(root, "tool_call", { path: "c.ts" })).rejects.toThrow("rolled back");
      const result = await verifyAuditLogFile(auditLogPath(root), root);
      expect(result.ok).toBe(false);
    } finally {
      configureAuditSecurity({});
    }
  });
  it("heals a stale anchor when the entry was written but the head persist failed", async () => {
    const root = await tmpRoot();
    let head: string | undefined;
    let dropHead = false;
    configureAuditSecurity({
      getKey: async () => "test-key",
      getHead: async () => head,
      setHead: async (_root, hash) => { if (!dropHead) head = hash; },
    });
    try {
      await appendAuditEntry(root, "tool_call", { path: "a.ts" });
      const anchored = head;
      dropHead = true; 
      await appendAuditEntry(root, "tool_call", { path: "b.ts" });
      expect(head).toBe(anchored); 
      dropHead = false;
      const entry = await appendAuditEntry(root, "tool_call", { path: "c.ts" });
      expect(entry.seq).toBe(2);
      const entries = await readAuditLog(auditLogPath(root));
      expect(entries).toHaveLength(3);
      expect(verifyAuditChain(entries, "test-key").ok).toBe(true);
      expect(head).toBe(entries.at(-1)?.hash);
    } finally {
      configureAuditSecurity({});
    }
  });
  it("resumes with an auditable gap marker when the log file is missing but an anchor exists", async () => {
    const root = await tmpRoot();
    let head: string | undefined;
    configureAuditSecurity({ getKey: async () => "test-key", getHead: async () => head, setHead: async (_root, hash) => { head = hash; } });
    try {
      await appendAuditEntry(root, "tool_call", { path: "a.ts" });
      const anchored = head;
      await fs.writeFile(auditLogPath(root), "", "utf-8"); 
      const entry = await appendAuditEntry(root, "tool_call", { path: "b.ts" });
      const entries = await readAuditLog(auditLogPath(root));
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe("audit_gap");
      expect((entries[0].data as Record<string, unknown>).previousHead).toBe(anchored);
      expect(entry.seq).toBe(1);
      expect(verifyAuditChain(entries, "test-key").ok).toBe(true);
      expect(head).toBe(entries.at(-1)?.hash);
    } finally {
      configureAuditSecurity({});
    }
  });
  it("fails verification when the HMAC key is wrong", async () => {
    const root = await tmpRoot();
    configureAuditSecurity({ getKey: async () => "correct-key" });
    try {
      await appendAuditEntry(root, "tool_call", { path: "a.ts" });
      const entries = await readAuditLog(auditLogPath(root));
      expect(entries[0].algorithm).toBe("hmac-sha256");
      expect(verifyAuditChain(entries, "correct-key").ok).toBe(true);
      const tampered = verifyAuditChain(entries, "wrong-key");
      expect(tampered.ok).toBe(false);
      expect(tampered.brokenAtSeq).toBe(0);
    } finally {
      configureAuditSecurity({});
    }
  });
  it("detects reordered entries (broken prevHash linkage)", async () => {
    const root = await tmpRoot();
    await appendAuditEntry(root, "turn.start", { turnId: "a" });
    await appendAuditEntry(root, "turn.start", { turnId: "b" });
    const entries = await readAuditLog(auditLogPath(root));
    const swapped = [entries[1], entries[0]];
    const result = verifyAuditChain(swapped);
    expect(result.ok).toBe(false);
  });
});