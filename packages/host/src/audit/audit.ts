import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, createHmac } from "node:crypto";
import { getWorkspaceArcDir } from "../arc-dir.js";
import { settled } from "../util/error.js";
import { getLogger, errText } from "../log/logger.js";
const LOG = getLogger("arc.host.audit");
export interface AuditEntry {
  seq: number;
  ts: string;
  type: string;
  data: unknown;
  prevHash: string;
  hash: string;
  algorithm?: "sha256" | "hmac-sha256";
}
export interface AuditVerifyResult {
  ok: boolean;
  entries: number;
  brokenAtSeq?: number;
  reason?: string;
}
const GENESIS_HASH = "0".repeat(64);
interface AuditSecurity {
  getKey?: (workspaceRoot: string) => Promise<string | undefined>;
  getHead?: (workspaceRoot: string) => Promise<string | undefined>;
  setHead?: (workspaceRoot: string, hash: string) => Promise<void>;
}
let security: AuditSecurity = {};
export function configureAuditSecurity(next: AuditSecurity): void { security = next; }
function entryHash(key: string | undefined, prevHash: string, seq: number, ts: string, type: string, data: unknown): string {
  const payload = JSON.stringify({ seq, ts, type, data, prevHash });
  return key ? createHmac("sha256", key).update(payload).digest("hex") : createHash("sha256").update(payload).digest("hex");
}
export function auditLogPath(workspaceRoot: string): string {
  return path.join(getWorkspaceArcDir(workspaceRoot), "audit.jsonl");
}
export async function readAuditLog(filePath: string): Promise<AuditEntry[]> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return raw.split("\n").filter((l) => l.trim().length > 0).map((line, index) => {
      try { return JSON.parse(line) as AuditEntry; }
      catch { throw new Error(`Malformed audit entry at line ${index + 1}`); }
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
const chains = new Map<string, Promise<unknown>>();
const LOCK_STALE_MS = 5_000;
const LOCK_ACQUIRE_ATTEMPTS = 600;
const LOCK_ACQUIRE_WAIT_MS = 25;
const MAX_ENTRY_DATA_BYTES = 64 * 1024;
const HEAD_BATCH_MS = 1000;
interface CachedHead {
  seq: number;
  hash: string;
  size: number;
  mtimeMs: number;
}
const headCache = new Map<string, CachedHead>();
const pendingHeadFlush = new Map<string, { hash: string; timer: ReturnType<typeof setTimeout> }>();
export function clearAuditHeadCache(): void {
  for (const [, p] of pendingHeadFlush) clearTimeout(p.timer);
  pendingHeadFlush.clear();
  headCache.clear();
}
function scheduleHeadFlush(workspaceRoot: string, hash: string): void {
  const existing = pendingHeadFlush.get(workspaceRoot);
  if (existing) {
    existing.hash = hash;
    return;
  }
  const timer = setTimeout(() => {
    const cur = pendingHeadFlush.get(workspaceRoot);
    pendingHeadFlush.delete(workspaceRoot);
    try {
      const task = security.setHead?.(workspaceRoot, cur?.hash ?? hash);
      if (task) void task.catch((e) => LOG.exception(e, "Audit head anchor update failed for %s", workspaceRoot));
    } catch (e) {
      LOG.exception(e, "Audit head anchor update failed for %s", workspaceRoot);
    }
  }, HEAD_BATCH_MS);
  try {
    timer.unref?.();
  } catch { }
  pendingHeadFlush.set(workspaceRoot, { hash, timer });
}
async function readLastAuditEntry(filePath: string): Promise<AuditEntry | undefined> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(filePath, "r");
    const { size } = await fh.stat();
    if (size === 0) return;
    const tailLen = Math.min(size, 8192);
    const buf = Buffer.alloc(tailLen);
    await fh.read(buf, 0, tailLen, size - tailLen);
    const tail = buf.toString("utf-8");
    const lines = tail.split("\n").filter((l) => l.trim().length > 0);
    if (!lines.length) return;
    if (tailLen < size && !tail.includes("\n")) return (await readAuditLog(filePath)).at(-1);
    try {
      return JSON.parse(lines[lines.length - 1]) as AuditEntry;
    } catch {
      return (await readAuditLog(filePath)).at(-1);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  } finally {
    await settled(fh?.close());
  }
}
async function acquireFileLock(filePath: string): Promise<fs.FileHandle> {
  const lockPath = `${filePath}.lock`;
  for (let attempt = 0; attempt < LOCK_ACQUIRE_ATTEMPTS; attempt++) {
    try { return await fs.open(lockPath, "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const stale = await fs.stat(lockPath).then((stat) => Date.now() - stat.mtimeMs > LOCK_STALE_MS).catch(() => false);
      if (stale) { await fs.rm(lockPath, { force: true }); continue; }
      if (attempt === LOCK_ACQUIRE_ATTEMPTS - 1) throw new Error("Timed out acquiring audit log lock");
      await new Promise((resolve) => setTimeout(resolve, LOCK_ACQUIRE_WAIT_MS));
    }
  }
  throw new Error("Timed out acquiring audit log lock");
}
async function writeAuditEntry(filePath: string, key: string | undefined, seq: number, prevHash: string, type: string, data: unknown): Promise<AuditEntry> {
  const ts = new Date().toISOString();
  const truncated = truncateEntryData(data);
  const entry: AuditEntry = { seq, ts, type, data: truncated, prevHash, hash: "", algorithm: key ? "hmac-sha256" : "sha256" };
  entry.hash = entryHash(key, prevHash, seq, ts, type, entry.data);
  await fs.appendFile(filePath, JSON.stringify(entry) + "\n", { encoding: "utf-8", mode: 0o600 });
  return entry;
}
function isGapResumeEntry(last: AuditEntry, anchoredHead: string): boolean {
  if (last.type !== "audit_gap" || typeof last.data !== "object" || last.data === null) return false;
  return (last.data as Record<string, unknown>).previousHead === anchoredHead;
}
function effectiveHead(workspaceRoot: string): Promise<string | undefined> {
  const pending = pendingHeadFlush.get(workspaceRoot);
  if (pending) return Promise.resolve(pending.hash);
  return security.getHead?.(workspaceRoot) ?? Promise.resolve(undefined);
}
async function flushHeadNow(workspaceRoot: string, hash: string): Promise<void> {
  const pending = pendingHeadFlush.get(workspaceRoot);
  if (pending) {
    clearTimeout(pending.timer);
    pendingHeadFlush.delete(workspaceRoot);
  }
  await security.setHead?.(workspaceRoot, hash);
}
async function readLastCached(filePath: string): Promise<AuditEntry | undefined> {
  let stat: { size: number; mtimeMs: number } | undefined;
  try {
    const st = await fs.stat(filePath);
    stat = { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    headCache.delete(filePath);
    return;
  }
  const cached = headCache.get(filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { seq: cached.seq, ts: "", type: "__cached__", data: null, prevHash: "", hash: cached.hash };
  }
  const last = await readLastAuditEntry(filePath);
  if (last && stat.size > 0) {
    headCache.set(filePath, { seq: last.seq, hash: last.hash, size: stat.size, mtimeMs: stat.mtimeMs });
  } else if (!last) {
    headCache.delete(filePath);
  }
  return last;
}
function noteAppended(filePath: string, entry: AuditEntry): void {
  headCache.delete(filePath);
  fs.stat(filePath).then((st) => {
    headCache.set(filePath, { seq: entry.seq, hash: entry.hash, size: st.size, mtimeMs: st.mtimeMs });
  }).catch((e) => {
    headCache.delete(filePath);
    LOG.debug("Audit cache stat failed for %s: %s", filePath, errText(e));
  });
}
export async function appendAuditEntry(workspaceRoot: string, type: string, data: unknown): Promise<AuditEntry> {
  const filePath = auditLogPath(workspaceRoot);
  const prior = chains.get(filePath) ?? Promise.resolve();
  let trackedRef: Promise<unknown> | undefined;
  const task = prior.then(async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const lock = await acquireFileLock(filePath);
    try {
      const key = await security.getKey?.(workspaceRoot);
      let last = await readLastCached(filePath);
      const anchoredHead = await effectiveHead(workspaceRoot);
      if (anchoredHead && last?.hash !== anchoredHead) {
        if (last && last.type !== "__cached__" && (last.prevHash === anchoredHead || isGapResumeEntry(last, anchoredHead))) {
          await flushHeadNow(workspaceRoot, last.hash);
        } else if (last && last.type === "__cached__" && last.hash !== anchoredHead) {
          const fresh = await readLastAuditEntry(filePath);
          if (fresh && (fresh.prevHash === anchoredHead || isGapResumeEntry(fresh, anchoredHead))) {
            await flushHeadNow(workspaceRoot, fresh.hash);
            last = fresh;
          } else if (!fresh) {
            last = await writeAuditEntry(filePath, key, 0, GENESIS_HASH, "audit_gap", { resumed: true, previousHead: anchoredHead });
            noteAppended(filePath, last);
            await flushHeadNow(workspaceRoot, last.hash);
          } else {
            throw new Error("Audit log is missing, truncated, or rolled back relative to its protected anchor");
          }
        } else if (!last) {
          last = await writeAuditEntry(filePath, key, 0, GENESIS_HASH, "audit_gap", { resumed: true, previousHead: anchoredHead });
          noteAppended(filePath, last);
          await flushHeadNow(workspaceRoot, last.hash);
        } else {
          throw new Error("Audit log is missing, truncated, or rolled back relative to its protected anchor");
        }
      }
      const seq = last ? last.seq + 1 : 0;
      const prevHash = last?.hash ?? GENESIS_HASH;
      const entry = await writeAuditEntry(filePath, key, seq, prevHash, type, data);
      noteAppended(filePath, entry);
      if (chains.get(filePath) === trackedRef || chains.get(filePath) === undefined) {
        await flushHeadNow(workspaceRoot, entry.hash);
      } else {
        scheduleHeadFlush(workspaceRoot, entry.hash);
      }
      return entry;
    } finally {
      await lock.close();
      await fs.rm(`${filePath}.lock`, { force: true });
    }
  });
  const tracked = task.catch(() => undefined).finally(() => {
    if (chains.get(filePath) === tracked) chains.delete(filePath);
  });
  trackedRef = tracked;
  chains.set(filePath, tracked);
  return task;
}
function sliceUtf8Bytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, "utf-8") <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(s.slice(0, mid), "utf-8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  let out = s.slice(0, lo);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out;
}
function truncateEntryData(data: unknown): unknown {
  try {
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json, "utf-8") <= MAX_ENTRY_DATA_BYTES) return data;
    return { truncated: true, preview: sliceUtf8Bytes(json, MAX_ENTRY_DATA_BYTES) };
  } catch {
    return { truncated: true, preview: String(data).slice(0, 1024) };
  }
}
export function verifyAuditChain(entries: AuditEntry[], key?: string): AuditVerifyResult {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.seq !== i) {
      return { ok: false, entries: entries.length, brokenAtSeq: e.seq, reason: `expected sequence ${i}, got ${e.seq}` };
    }
    if (e.prevHash !== prevHash) {
      return { ok: false, entries: entries.length, brokenAtSeq: e.seq, reason: "prevHash does not match the preceding entry's hash" };
    }
    if (key && e.algorithm !== "hmac-sha256") {
      return { ok: false, entries: entries.length, brokenAtSeq: e.seq, reason: "hash algorithm downgrade detected" };
    }
    const expectedHash = entryHash(key, e.prevHash, e.seq, e.ts, e.type, e.data);
    if (expectedHash !== e.hash) {
      return { ok: false, entries: entries.length, brokenAtSeq: e.seq, reason: "hash mismatch - entry has been tampered with" };
    }
    prevHash = e.hash;
  }
  return { ok: true, entries: entries.length };
}
export async function verifyAuditLogFile(filePath: string, workspaceRoot?: string): Promise<AuditVerifyResult> {
  let entries: AuditEntry[];
  try { entries = await readAuditLog(filePath); }
  catch (error) { return { ok: false, entries: 0, reason: (error as Error).message }; }
  if (!entries.length) return { ok: false, entries: 0, reason: "audit log is missing or empty" };
  const key = workspaceRoot ? await security.getKey?.(workspaceRoot) : undefined;
  const result = verifyAuditChain(entries, key);
  if (!result.ok || !workspaceRoot) return result;
  const expectedHead = await security.getHead?.(workspaceRoot);
  if (!expectedHead || expectedHead !== entries.at(-1)?.hash) return { ok: false, entries: entries.length, reason: "audit head does not match the protected anchor" };
  return result;
}