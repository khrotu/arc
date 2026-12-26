import * as fs from "node:fs/promises";
import * as path from "node:path";
import { loadArcIgnore } from "../util/arcignore.js";
import { walk } from "../search/indexer.js";
export const CHECKPOINT_EXCLUDE = [
  "**/node_modules/**",
  "**/.git/**",
  "**/.hg/**",
  "**/.svn/**",
  "**/.arc/**",
];
export const CHECKPOINT_MAX_FILES = 10_000;
export const CHECKPOINT_MAX_BYTES_PER_FILE = 1_000_000;
export async function listCheckpointFiles(
  root: string,
  opts: { maxFiles?: number } = {},
): Promise<string[]> {
  const stats = await statCheckpointFiles(root, opts);
  return [...stats.keys()];
}
export async function statCheckpointFiles(
  root: string,
  opts: { maxFiles?: number } = {},
): Promise<Map<string, { mtimeMs: number; size: number }>> {
  const maxFiles = opts.maxFiles ?? CHECKPOINT_MAX_FILES;
  let ignore: { isIgnored: (f: string) => boolean };
  try {
    ignore = await loadArcIgnore(root);
  } catch {
    ignore = { isIgnored: () => false };
  }
  const files = await walk(root, ["**/*"], CHECKPOINT_EXCLUDE, { ignore, maxFiles });
  const out = new Map<string, { mtimeMs: number; size: number }>();
  for (const rel of files) {
    if (out.size >= maxFiles) break;
    try {
      const full = path.join(root, rel);
      const lst = await fs.lstat(full);
      if (lst.isSymbolicLink()) continue;
      if (!lst.isFile() && !lst.isDirectory()) continue;
      if (lst.isDirectory()) continue;
      if (lst.size > CHECKPOINT_MAX_BYTES_PER_FILE) continue;
      out.set(rel, { mtimeMs: lst.mtimeMs, size: lst.size });
    } catch {
      continue;
    }
  }
  return out;
}
export function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, "/").replace(/^\/+/, "");
}