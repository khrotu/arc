import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ImportCredential } from "./types.js";
import { pickStr, tryParse, ts } from "./common.js";
import { uniqPaths } from "./paths.js";
import { pushCredential } from "./credentials.js";
export type SqliteDb = { prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[]; get(...params: unknown[]): Record<string, unknown> | undefined; iterate(...params: unknown[]): IterableIterator<Record<string, unknown>> }; close(): void };
export type SqliteOpened = { db: SqliteDb; dispose: () => Promise<void> };
let sqliteModule: { DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => SqliteDb } | null | undefined;
export function openSqlite(dbPath: string): SqliteOpened | undefined {
  if (sqliteModule === null) return;
  if (!sqliteModule) {
    try { sqliteModule = require("node:sqlite"); } catch { sqliteModule = null; return; }
  }
  const mod = sqliteModule;
  if (!mod) return;
  const { DatabaseSync } = mod;
  try { const db = new DatabaseSync(dbPath, { readOnly: true }); return { db, dispose: async () => { try { db.close(); } catch { } } }; } catch { }
  const tmp = path.join(os.tmpdir(), `arc-import-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    let totalBytes = 0;
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = dbPath + suffix;
      if (!fs.existsSync(src)) continue;
      totalBytes += fs.statSync(src).size;
      if (totalBytes > 512 * 1024 * 1024) return;
    }
    fs.mkdirSync(tmp, { recursive: true });
    for (const suffix of ["", "-wal", "-shm"]) {
      const src = dbPath + suffix;
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, path.basename(dbPath) + suffix));
    }
    const db = new DatabaseSync(path.join(tmp, path.basename(dbPath)), { readOnly: true });
    return { db, dispose: async () => { try { db.close(); } catch { } await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); } };
  } catch {
    void fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    return;
  }
}
export type SqliteCatalogRow = { sessionId: string; schema: "old" | "v2"; messages: number; t: number };
export type SqliteInfo = { tables: Set<string>; cols: (table: string) => Set<string> };
export function sqliteTables(db: SqliteDb): Set<string> {
  try { return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name))); }
  catch { return new Set(); }
}
function sqliteColumns(db: SqliteDb, table: string): Set<string> {
  try { return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => String(r.name))); }
  catch { return new Set(); }
}
export function sqliteInfo(db: SqliteDb): SqliteInfo {
  const tables = sqliteTables(db);
  const cache = new Map<string, Set<string>>();
  return { tables, cols: (table) => { let cols = cache.get(table); if (!cols) { cols = sqliteColumns(db, table); cache.set(table, cols); } return cols; } };
}
export function readSqliteCatalog(db: SqliteDb, info: SqliteInfo = sqliteInfo(db)): { sessions: SqliteCatalogRow[]; titles: Map<string, string> } {
  const { tables, cols } = info;
  const titles = new Map<string, string>();
  for (const table of ["session_v2", "session"]) {
    if (!tables.has(table)) continue;
    try {
      const hasTitle = cols(table).has("title");
      for (const r of db.prepare(`SELECT id${hasTitle ? ", title" : ", NULL AS title"} FROM "${table}"`).all()) {
        const id = r.id ? String(r.id) : "";
        const title = typeof r.title === "string" ? r.title.trim() : "";
        if (id && title && !/^(new|child|subagent) session - /i.test(title)) titles.set(id, title);
      }
    } catch { }
  }
  const byId = new Map<string, SqliteCatalogRow>();
  if (tables.has("message")) {
    try {
      const timeExpr = cols("message").has("time_created") ? "MAX(time_created)" : "0";
      for (const r of db.prepare(`SELECT session_id, COUNT(*) AS n, ${timeExpr} AS t FROM message GROUP BY session_id`).all()) {
        if (!r.session_id) continue;
        byId.set(String(r.session_id), { sessionId: String(r.session_id), schema: "old", messages: Number(r.n ?? 0), t: ts(r.t) });
      }
    } catch { }
  }
  if (tables.has("session_message")) {
    try {
      const c = cols("session_message");
      const timeExpr = c.has("time_updated") ? "MAX(time_updated)" : c.has("time_created") ? "MAX(time_created)" : "0";
      const where = c.has("type") ? "WHERE type IN ('user', 'assistant')" : "";
      for (const r of db.prepare(`SELECT session_id, COUNT(*) AS n, ${timeExpr} AS t FROM session_message ${where} GROUP BY session_id`).all()) {
        if (!r.session_id) continue;
        byId.set(String(r.session_id), { sessionId: String(r.session_id), schema: "v2", messages: Number(r.n ?? 0), t: ts(r.t) });
      }
    } catch { }
  }
  return { sessions: [...byId.values()], titles };
}
export function collectSqliteCredentialsFromDb(out: ImportCredential[], agent: string, db: SqliteDb, info?: SqliteInfo) {
  if (info && !info.tables.has("credential")) return;
  try {
    for (const row of db.prepare("SELECT integration_id, value FROM credential").all()) {
      if (!row.integration_id) continue;
      const parsed = tryParse(row.value) ?? {};
      if (parsed.type === "oauth" || typeof parsed.refresh === "string") continue;
      const key = pickStr(parsed, "key", "apiKey", "token");
      if (!key || key === "opencode-oauth-dummy-key") continue;
      pushCredential(out, agent, { provider: String(row.integration_id), baseUrl: pickStr(parsed, "baseUrl", "base_url"), apiKey: key });
    }
  } catch { }
}
export async function inspectSqliteDbs(dbPaths: string[], agent?: string): Promise<{ chats: number; messages: number; ids: Set<string>; credentials: ImportCredential[]; failedPath?: string }> {
  const seen = new Map<string, { schema: "old" | "v2"; messages: number }>();
  const credentials: ImportCredential[] = [];
  let failedPath: string | undefined;
  for (const dbPath of uniqPaths(dbPaths)) {
    if (!fs.existsSync(dbPath)) continue;
    const opened = openSqlite(dbPath);
    if (!opened) { failedPath = dbPath; continue; }
    try {
      const info = sqliteInfo(opened.db);
      for (const s of readSqliteCatalog(opened.db, info).sessions) {
        const prev = seen.get(s.sessionId);
        if (!prev || (prev.schema !== "v2" && s.schema === "v2")) seen.set(s.sessionId, { schema: s.schema, messages: s.messages });
      }
      if (agent) collectSqliteCredentialsFromDb(credentials, agent, opened.db, info);
    } finally { await opened.dispose(); }
  }
  return {
    chats: seen.size,
    messages: [...seen.values()].reduce((n, s) => n + s.messages, 0),
    ids: new Set(seen.keys()),
    credentials,
    ...(failedPath ? { failedPath } : {}),
  };
}