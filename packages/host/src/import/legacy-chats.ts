import * as path from "node:path";
import type { HomePaths } from "./paths.js";
import { readJson, readdirSafe } from "./paths.js";
import type { PendingChat } from "./types.js";
import { MAX_SCAN_ENTRIES } from "./common.js";
import { loadTaskMetaMap, parseLegacyMessages, readTaskDirMeta } from "./tasks.js";
import { readClineSdkMessages, resolveClineSdkSessions } from "./cline.js";
import { MAX_IMPORT_BYTES, MAX_IMPORT_CHATS, type EmitChat, type ImportCounts } from "./messages.js";
export function importLegacyChats(p: HomePaths, agent: string, counts: ImportCounts, emit: EmitChat, onProgress?: (done: number, total: number) => void): void {
  const tasksDirs = agent === "Cline" ? p.clineTasks : agent === "Roo Code" ? p.rooTasks : agent === "Zoo Code" ? p.zooTasks : p.kiloTasks;
  const historyFiles = agent === "Cline" ? p.clineTaskHistory : [];
  const metaMap = loadTaskMetaMap(tasksDirs, historyFiles);
  const dirs: string[] = [];
  const seenDirs = new Set<string>();
  for (const tasksDir of tasksDirs) {
    if (dirs.length >= MAX_SCAN_ENTRIES) break;
    for (const e of readdirSafe(tasksDir)) {
      if (dirs.length >= MAX_SCAN_ENTRIES) break;
      if (!e.isDirectory() || e.name.startsWith("_") || e.name.startsWith(".")) continue;
      const full = path.join(tasksDir, e.name);
      const key = path.resolve(full);
      if (seenDirs.has(key)) continue;
      seenDirs.add(key);
      dirs.push(full);
    }
  }
  const totalTask = Math.min(dirs.length, Math.max(0, MAX_IMPORT_CHATS - counts.chats));
  let done = 0;
  for (const dir of dirs) {
    if (counts.chats >= MAX_IMPORT_CHATS || counts.bytes >= MAX_IMPORT_BYTES) break;
    const sessionId = path.basename(dir);
    const meta = readTaskDirMeta(dir, sessionId, metaMap);
    const v = readJson(path.join(dir, "api_conversation_history.json")) ?? readJson(path.join(dir, "claude_messages.json"));
    if (!Array.isArray(v)) { done++; continue; }
    const pending: PendingChat = { sessionId, title: meta.task, createdAt: meta.ts ?? 0, updatedAt: meta.ts ?? 0, messages: [], steps: [], callsById: new Map() };
    parseLegacyMessages(v, pending, meta.ts ?? 0);
    emit(pending);
    done++;
    if (done % 5 === 0 || done === totalTask) onProgress?.(done, totalTask);
  }
  if (agent === "Cline" && counts.chats < MAX_IMPORT_CHATS && counts.bytes < MAX_IMPORT_BYTES) {
    for (const s of resolveClineSdkSessions(p)) {
      if (counts.chats >= MAX_IMPORT_CHATS || counts.bytes >= MAX_IMPORT_BYTES) break;
      const msgs = readClineSdkMessages(s.messagesPath);
      if (!Array.isArray(msgs)) { done++; continue; }
      const pending: PendingChat = { sessionId: s.id, title: s.title ?? s.prompt, createdAt: s.startedAt ?? 0, updatedAt: s.updatedAt ?? 0, messages: [], steps: [], callsById: new Map() };
      parseLegacyMessages(msgs, pending, s.startedAt ?? 0);
      emit(pending);
      done++;
      onProgress?.(done, Math.max(totalTask, done));
    }
  }
}