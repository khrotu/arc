import * as fs from "node:fs";
import * as path from "node:path";
import { rootIsObj, tryParse, ts } from "./common.js";
import { readJson, readdirSafe, type HomePaths } from "./paths.js";
import { openSqlite, sqliteTables } from "./sqlite.js";
export type ClineSdkSession = { id: string; messagesPath: string; title?: string; startedAt: number; updatedAt: number; prompt?: string; workspace?: string };
export function resolveClineSdkSessions(p: HomePaths): ClineSdkSession[] {
  const rows = new Map<string, { id: string; messagesPath?: string; title?: string; startedAt?: unknown; updatedAt?: unknown; prompt?: string; workspace?: string }>();
  const mergeRow = (id: string, row: Record<string, unknown>) => {
    if (!id) return;
    const existing = rows.get(id) ?? { id };
    const metadata = typeof row.metadata_json === "string" ? tryParse(row.metadata_json) : rootIsObj(row.metadata) ? row.metadata : undefined;
    const messagesPath = typeof row.messagesPath === "string" ? row.messagesPath : typeof row.messages_path === "string" ? row.messages_path : existing.messagesPath;
    const title = metadata && typeof metadata.title === "string" ? metadata.title : existing.title;
    rows.set(id, {
      id,
      messagesPath: messagesPath || existing.messagesPath,
      title: title || existing.title,
      startedAt: row.startedAt ?? row.started_at ?? existing.startedAt,
      updatedAt: row.updatedAt ?? row.updated_at ?? existing.updatedAt,
      prompt: typeof row.prompt === "string" ? row.prompt : existing.prompt,
      workspace: typeof row.workspaceRoot === "string" ? row.workspaceRoot : typeof row.workspace_root === "string" ? row.workspace_root : existing.workspace,
    });
  };
  const findMessagesFile = (dir: string, id: string): string | undefined => {
    const candidate = path.join(dir, `${id}.messages.json`);
    if (fs.existsSync(candidate)) return candidate;
    const file = readdirSafe(dir).find((f) => f.isFile() && (f.name.endsWith(".messages.json") || f.name === "messages.json"));
    return file ? path.join(dir, file.name) : undefined;
  };
  const idx = readJson(p.clineSdkIndex);
  if (rootIsObj(idx) && rootIsObj(idx.sessions)) {
    for (const [id, row] of Object.entries(idx.sessions)) if (rootIsObj(row)) mergeRow(typeof row.sessionId === "string" ? row.sessionId : id, row);
  }
  if (fs.existsSync(p.clineSdkDb)) {
    const opened = openSqlite(p.clineSdkDb);
    if (opened) {
      try {
        if (sqliteTables(opened.db).has("sessions")) {
          for (const row of opened.db.prepare("SELECT * FROM sessions").all()) {
            const id = typeof row.session_id === "string" ? row.session_id : typeof row.sessionId === "string" ? row.sessionId : "";
            if (id) mergeRow(id, row);
          }
        }
      } catch { } finally { void opened.dispose(); }
    }
  }
  for (const e of readdirSafe(p.clineSdkSessions)) {
    if (!e.isDirectory()) continue;
    const dir = path.join(p.clineSdkSessions, e.name);
    const manifest = readJson(path.join(dir, `${e.name}.json`));
    let id = e.name;
    if (rootIsObj(manifest)) {
      id = typeof manifest.session_id === "string" ? manifest.session_id : e.name;
      mergeRow(id, {
        started_at: manifest.started_at,
        metadata: manifest.metadata,
        prompt: manifest.prompt,
        workspace_root: manifest.workspace_root,
        messages_path: manifest.messages_path,
      });
    }
    const row = rows.get(id);
    if (!row) {
      const file = findMessagesFile(dir, id);
      if (file) rows.set(id, { id, messagesPath: file });
    } else if (!row.messagesPath) {
      row.messagesPath = findMessagesFile(dir, id);
    }
  }
  const out: ClineSdkSession[] = [];
  for (const row of rows.values()) {
    let messagesPath = row.messagesPath ?? findMessagesFile(path.join(p.clineSdkSessions, row.id), row.id);
    if (!messagesPath) continue;
    if (!path.isAbsolute(messagesPath)) {
      for (const root of [p.clineSdkSessions, p.clineDataDir, p.clineDir]) {
        const resolved = path.resolve(root, messagesPath);
        if (fs.existsSync(resolved)) { messagesPath = resolved; break; }
      }
    }
    if (!fs.existsSync(messagesPath)) {
      const fallback = findMessagesFile(path.join(p.clineSdkSessions, row.id), row.id);
      if (!fallback) continue;
      messagesPath = fallback;
    }
    const started = ts(row.startedAt);
    out.push({ id: row.id, messagesPath, title: row.title, startedAt: started, updatedAt: ts(row.updatedAt) || started, prompt: row.prompt, workspace: row.workspace });
  }
  return out;
}
export function readClineSdkMessages(messagesPath: string): unknown[] | undefined {
  const raw = readJson(messagesPath);
  if (Array.isArray(raw)) return raw;
  if (rootIsObj(raw) && Array.isArray(raw.messages)) return raw.messages;
  return undefined;
}