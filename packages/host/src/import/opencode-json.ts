import * as fs from "node:fs";
import * as path from "node:path";
import { rootIsObj, ts } from "./common.js";
import { readJson, readdirSafe, walkFilesRecursive } from "./paths.js";
export type OpencodeJsonMessage = { id: string; meta: Record<string, unknown>; t: number };
export type OpencodeJsonSession = { id: string; title?: string; t: number; messages: OpencodeJsonMessage[]; partsByMessage: Map<string, Record<string, unknown>[]> };
export function readOpencodeJsonStorage(dataDir: string): OpencodeJsonSession[] {
  const storageDir = path.join(dataDir, "storage");
  if (!fs.existsSync(storageDir)) return [];
  const sessionMeta = new Map<string, { title?: string; t: number }>();
  const addSessions = (files: string[]) => {
    for (const file of files) {
      const id = path.basename(file, ".json");
      const data = readJson(file);
      if (!id || !rootIsObj(data)) continue;
      const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : undefined;
      const t = ts(rootIsObj(data.time) ? data.time.created ?? data.time.updated : undefined) || (typeof data.time_created === "number" ? ts(data.time_created) : 0);
      sessionMeta.set(id, { title: title ?? sessionMeta.get(id)?.title, t: t || sessionMeta.get(id)?.t || 0 });
    }
  };
  const sessionRoot = path.join(storageDir, "session");
  addSessions(walkFilesRecursive(sessionRoot, [".json"], 2000, 2, ["message", "part"]));
  const projectDirs = readdirSafe(path.join(dataDir, "project")).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const project of projectDirs) addSessions(walkFilesRecursive(path.join(dataDir, "project", project, "storage", "session", "info"), [".json"], 2000, 1));
  const messagesBySession = new Map<string, OpencodeJsonMessage[]>();
  const messageRoots = [path.join(storageDir, "message"), ...projectDirs.map((p) => path.join(dataDir, "project", p, "storage", "session", "message"))];
  for (const root of messageRoots) {
    for (const dir of readdirSafe(root)) {
      if (!dir.isDirectory()) continue;
      for (const e of readdirSafe(path.join(root, dir.name))) {
        if (!e.isFile() || !e.name.endsWith(".json")) continue;
        const meta = readJson(path.join(root, dir.name, e.name));
        if (!rootIsObj(meta)) continue;
        const id = e.name.slice(0, -5);
        const t = ts(rootIsObj(meta.time) ? meta.time.created ?? meta.time.updated : undefined) || (typeof meta.time_created === "number" ? ts(meta.time_created) : 0);
        const list = messagesBySession.get(dir.name);
        if (list) list.push({ id, meta, t }); else messagesBySession.set(dir.name, [{ id, meta, t }]);
      }
    }
  }
  const partsByMessage = new Map<string, Record<string, unknown>[]>();
  const addPartFiles = (messageId: string, files: string[]) => {
    for (const file of files) {
      const parsed = readJson(file);
      if (!rootIsObj(parsed)) continue;
      const list = partsByMessage.get(messageId);
      if (list) list.push(parsed); else partsByMessage.set(messageId, [parsed]);
    }
  };
  const partRoots = [path.join(storageDir, "part"), ...projectDirs.map((p) => path.join(dataDir, "project", p, "storage", "session", "part"))];
  for (const root of partRoots) {
    for (const dir of readdirSafe(root)) {
      if (!dir.isDirectory()) continue;
      const entries = readdirSafe(path.join(root, dir.name));
      const directFiles = entries.filter((e) => e.isFile() && e.name.endsWith(".json")).map((e) => path.join(root, dir.name, e.name)).sort();
      if (directFiles.length) addPartFiles(dir.name, directFiles);
      for (const sub of entries) {
        if (!sub.isDirectory()) continue;
        const files = readdirSafe(path.join(root, dir.name, sub.name)).filter((e) => e.isFile() && e.name.endsWith(".json")).map((e) => path.join(root, dir.name, sub.name, e.name)).sort();
        if (files.length) addPartFiles(sub.name, files);
      }
    }
  }
  const out: OpencodeJsonSession[] = [];
  for (const [sessionId, list] of messagesBySession) {
    if (!list.length) continue;
    list.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
    const meta = sessionMeta.get(sessionId);
    const lastMsgTime = list.reduce((max, m) => Math.max(max, m.t), 0);
    out.push({ id: sessionId, title: meta?.title, t: meta?.t || lastMsgTime, messages: list, partsByMessage: new Map(list.map((m) => [m.id, partsByMessage.get(m.id) ?? []])) });
  }
  return out;
}