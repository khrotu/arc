import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getWorkspaceArcDir } from "../arc-dir.js";
import { settled } from "../util/error.js";
const MAX_NOTES = 80;
const MAX_INJECT_CHARS = 1000;
export const NOTES_FILENAME = "NOTES.md";
const noteChains = new Map<string, Promise<unknown>>();
function chain<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const task = (noteChains.get(key) ?? Promise.resolve()).then(fn);
  const tracked = task.catch(() => undefined).finally(() => {
    if (noteChains.get(key) === tracked) noteChains.delete(key);
  });
  noteChains.set(key, tracked);
  return task;
}
function notesPath(workspaceRoot: string): string {
  return path.join(getWorkspaceArcDir(workspaceRoot), NOTES_FILENAME);
}
function formatStamp(ts: Date): string {
  return ts.toISOString().slice(0, 16).replace("T", " ");
}
export async function appendNote(workspaceRoot: string, text: string): Promise<{ index: number; total: number }> {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return { index: -1, total: 0 };
  const p = notesPath(workspaceRoot);
  return chain(p, async () => {
    let lines: string[] = [];
    try {
      const raw = await fs.readFile(p, "utf-8");
      lines = raw.split(/\r?\n/).filter(Boolean);
    } catch { }
    const line = `- [${formatStamp(new Date())}] ${clean}`;
    const tail = lines.length ? lines[lines.length - 1] : "";
    const textOf = (l: string): string => {
      const i = l.indexOf("] ");
      return i === -1 ? l : l.slice(i + 2);
    };
    if (tail && textOf(tail) === clean) return { index: lines.length - 1, total: lines.length };
    lines.push(line);
    if (lines.length > MAX_NOTES) lines = lines.slice(-MAX_NOTES);
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
    try {
      await fs.writeFile(tmp, lines.join("\n") + "\n", "utf-8");
      await fs.rename(tmp, p);
    } finally {
      await settled(fs.unlink(tmp));
    }
    return { index: lines.length - 1, total: lines.length };
  });
}
export async function loadNotes(workspaceRoot: string, maxChars: number = MAX_INJECT_CHARS): Promise<string> {
  const cap = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : MAX_INJECT_CHARS;
  if (cap === 0) return "";
  try {
    const raw = await fs.readFile(notesPath(workspaceRoot), "utf-8");
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.length <= cap) return trimmed;
    return trimmed.slice(-cap);
  } catch {
    return "";
  }
}
export async function clearNotes(workspaceRoot: string): Promise<void> {
  const p = notesPath(workspaceRoot);
  await chain(p, async () => {
    try {
      await fs.unlink(p);
    } catch { }
  });
}