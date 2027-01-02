import * as fs from "node:fs";
import type { HomePaths } from "./paths.js";
import { uniqPaths } from "./paths.js";
import type { PendingChat } from "./types.js";
import { rootIsObj, tryParse, ts } from "./common.js";
import { openSqlite, sqliteInfo, readSqliteCatalog, type SqliteCatalogRow, type SqliteInfo, type SqliteOpened } from "./sqlite.js";
import { readOpencodeJsonStorage } from "./opencode-json.js";
import { addParsedItems, MAX_IMPORT_BYTES, MAX_IMPORT_CHATS, type EmitChat, type ImportCounts } from "./messages.js";
export async function importSqliteChats(p: HomePaths, agent: string, counts: ImportCounts, emit: EmitChat, onProgress?: (done: number, total: number) => void): Promise<void> {
  if (counts.chats >= MAX_IMPORT_CHATS || counts.bytes >= MAX_IMPORT_BYTES) return;
  const dbPaths = (agent === "Kilo Code" ? p.kiloDbs : agent === "OpenCode" ? p.opencodeDbs : [p.zcodeDb]).filter((f) => fs.existsSync(f));
  type DbCtx = { opened: SqliteOpened; info: SqliteInfo; catalog: { sessions: SqliteCatalogRow[]; titles: Map<string, string> } };
  const contexts = new Map<string, DbCtx>();
  let failedPath: string | undefined;
  const contextFor = (dbPath: string): DbCtx | undefined => {
    const existing = contexts.get(dbPath);
    if (existing) return existing;
    const opened = openSqlite(dbPath);
    if (!opened) { failedPath = dbPath; return undefined; }
    const info = sqliteInfo(opened.db);
    const ctx = { opened, info, catalog: readSqliteCatalog(opened.db, info) };
    contexts.set(dbPath, ctx);
    return ctx;
  };
  try {
    const jsonSessions = agent === "OpenCode" ? readOpencodeJsonStorage(p.opencodeDataDir) : [];
    const seenSession = new Map<string, { schema: "old" | "v2"; t: number; dbPath: string }>();
    for (const dbPath of uniqPaths(dbPaths)) {
      const ctx = contextFor(dbPath);
      if (!ctx) continue;
      for (const s of ctx.catalog.sessions) {
        const prev = seenSession.get(s.sessionId);
        if (!prev || (prev.schema !== "v2" && s.schema === "v2")) seenSession.set(s.sessionId, { schema: s.schema, t: s.t, dbPath });
      }
    }
    const candidates = [...seenSession.entries()].map(([sessionId, x]) => ({ sessionId, ...x }));
    if (!candidates.length && failedPath && !jsonSessions.length) throw new Error(`SQLite is unavailable in this runtime; cannot import ${agent} chats`);
    candidates.sort((a, b) => b.t - a.t || a.sessionId.localeCompare(b.sessionId));
    const progressTotal = Math.max(1, Math.min(MAX_IMPORT_CHATS, counts.chats + candidates.length));
    for (const cand of candidates.slice(0, Math.max(0, MAX_IMPORT_CHATS - counts.chats))) {
      if (counts.bytes >= MAX_IMPORT_BYTES) break;
      const ctx = contextFor(cand.dbPath);
      if (!ctx) throw new Error(`SQLite is unavailable in this runtime; cannot import ${agent} chats`);
      const { db } = ctx.opened;
      const { tables, cols } = ctx.info;
      const pending: PendingChat = { sessionId: cand.sessionId, title: ctx.catalog.titles.get(cand.sessionId), createdAt: cand.t || 0, updatedAt: cand.t || 0, messages: [], steps: [], callsById: new Map() };
      if (cand.schema === "v2" && tables.has("session_message")) {
        const partMap = new Map<string, Record<string, unknown>[]>();
        if (tables.has("session_part")) {
          const pcols = cols("session_part");
          if (pcols.has("message_id") && pcols.has("data")) {
            const order = pcols.has("ordinal") ? "ordinal" : "rowid";
            const typeExpr = pcols.has("type") ? "type" : "NULL AS type";
            const callExpr = pcols.has("call_id") ? "call_id" : "NULL AS call_id";
            try {
              for (const part of db.prepare(`SELECT message_id, ${typeExpr}, ${callExpr}, data FROM session_part WHERE session_id = ? ORDER BY ${order}`).iterate(cand.sessionId)) {
                const parsed = tryParse(part.data);
                if (!parsed) continue;
                if (!parsed.type && typeof part.type === "string") parsed.type = part.type;
                if (!parsed.id && typeof part.call_id === "string" && part.call_id) parsed.id = part.call_id;
                const mid = String(part.message_id ?? "");
                if (!mid) continue;
                const list = partMap.get(mid);
                if (list) list.push(parsed); else partMap.set(mid, [parsed]);
              }
            } catch { }
          }
        }
        const mcols = cols("session_message");
        const order = mcols.has("seq") ? "seq" : mcols.has("time_created") ? "time_created, id" : "id";
        const typeFilter = mcols.has("type") ? "WHERE session_id = ? AND type IN ('user', 'assistant')" : "WHERE session_id = ?";
        const typeExpr = mcols.has("type") ? "type" : "NULL AS type";
        const timeExpr = mcols.has("time_created") ? "time_created" : "NULL AS time_created";
        const rows = db.prepare(`SELECT id, ${typeExpr}, data, ${timeExpr} FROM session_message ${typeFilter} ORDER BY ${order}`).all(cand.sessionId);
        for (const m of rows) {
          const meta = tryParse(m.data) ?? {};
          const rowType = typeof m.type === "string" ? m.type : "";
          const role = rowType === "assistant" ? "assistant" : rowType === "user" ? "user" : meta.role === "assistant" ? "assistant" : meta.role === "user" ? "user" : undefined;
          if (!role) continue;
          const mid = String(m.id ?? "");
          const tsMs = ts(m.time_created ?? (rootIsObj(meta.time) ? meta.time.created : undefined));
          const inline = Array.isArray(meta.content) ? meta.content.filter(rootIsObj) as Record<string, unknown>[] : [];
          if (role === "user") addParsedItems(pending, mid, tsMs, "user", inline, typeof meta.text === "string" ? meta.text : undefined);
          else addParsedItems(pending, mid, tsMs, "assistant", [...(partMap.get(mid) ?? []), ...inline]);
        }
      } else if (tables.has("message")) {
        const partsByMid = new Map<string, Record<string, unknown>[]>();
        if (tables.has("part")) {
          const pcols = cols("part");
          if (pcols.has("message_id") && pcols.has("data")) {
            try {
              const pOrder = pcols.has("sequence") ? "sequence, rowid" : "rowid";
              for (const part of db.prepare(`SELECT message_id, data FROM part WHERE session_id = ? ORDER BY ${pOrder}`).iterate(cand.sessionId)) {
                const parsed = tryParse(part.data);
                const mid = String(part.message_id ?? "");
                if (!parsed || !mid) continue;
                const list = partsByMid.get(mid);
                if (list) list.push(parsed); else partsByMid.set(mid, [parsed]);
              }
            } catch { }
          }
        }
        const mcols = cols("message");
        const order = mcols.has("time_created") ? "time_created, rowid" : "rowid";
        try {
          for (const m of db.prepare(`SELECT * FROM message WHERE session_id = ? ORDER BY ${order}`).iterate(cand.sessionId)) {
            const meta = tryParse(m.data) ?? {};
            const rawRole = meta.role ?? m.role;
            const role = rawRole === "assistant" ? "assistant" : rawRole === "user" ? "user" : undefined;
            if (!role) continue;
            const mid = String(m.id ?? "");
            const tsMs = ts(m.time_created ?? (rootIsObj(meta.time) ? meta.time.created : m.time_updated));
            const inline = Array.isArray(meta.content) ? meta.content.filter(rootIsObj) as Record<string, unknown>[] : [];
            addParsedItems(pending, mid, tsMs, role, [...(partsByMid.get(mid) ?? []), ...inline], typeof meta.text === "string" ? meta.text : undefined);
          }
        } catch { }
      }
      emit(pending);
      onProgress?.(counts.chats, progressTotal);
    }
    if (agent === "OpenCode") {
      for (const js of jsonSessions) {
        if (seenSession.has(js.id)) continue;
        if (counts.chats >= MAX_IMPORT_CHATS || counts.bytes >= MAX_IMPORT_BYTES) break;
        const pending: PendingChat = { sessionId: js.id, title: js.title, createdAt: js.t || 0, updatedAt: js.t || 0, messages: [], steps: [], callsById: new Map() };
        for (let idx = 0; idx < js.messages.length; idx++) {
          const msg = js.messages[idx]!;
          const role = msg.meta.role === "assistant" ? "assistant" : msg.meta.role === "user" ? "user" : undefined;
          if (!role) continue;
          const t = msg.t || (js.t ? js.t + idx : 0);
          const inline = Array.isArray(msg.meta.content) ? msg.meta.content.filter(rootIsObj) as Record<string, unknown>[] : [];
          addParsedItems(pending, msg.id, t, role, [...(js.partsByMessage.get(msg.id) ?? []), ...inline], typeof msg.meta.text === "string" ? msg.meta.text : undefined);
        }
        emit(pending);
      }
    }
  } finally {
    await Promise.all([...contexts.values()].map((ctx) => ctx.opened.dispose()));
  }
}