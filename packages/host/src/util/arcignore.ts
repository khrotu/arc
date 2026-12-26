import * as fs from "node:fs/promises";
import * as path from "node:path";
import { globToRegExpSource } from "./glob.js";
import { LruCache } from "./lru.js";
export interface ArcIgnore {
  patterns: string[];
  dirPatterns: string[];
  negations: string[];
  raw: string[];
  isIgnored(relPath: string, isDir?: boolean): boolean;
  filter<T>(files: T[], toRel: (f: T) => string): T[];
}
const patternReCache = new LruCache<string, RegExp>({ max: 1000 });
function patternToRegExp(pattern: string): RegExp {
  let p = pattern;
  if (p.startsWith("./")) p = p.slice(2);
  const hit = patternReCache.get(p);
  if (hit) return hit;
  const re = new RegExp(`^(?:${globToRegExpSource(p)})$`);
  patternReCache.set(p, re);
  return re;
}
export function clearArcIgnorePatternCache(): void {
  patternReCache.clear();
}
function matchWithVariants(rel: string, pattern: string): boolean {
  const pats = [pattern];
  if (!pattern.includes("/") && !pattern.startsWith("**")) {
    pats.push(`**/${pattern}`);
    pats.push(`**/${pattern}/**`);
  }
  if (pattern.endsWith("/")) {
    pats.push(pattern.slice(0, -1));
  }
  if (!pattern.includes("*") && !pattern.includes("?") && !pattern.endsWith("/")) {
    pats.push(`${pattern}/**`);
  }
  for (const p of pats) {
    if (patternToRegExp(p).test(rel)) return true;
  }
  return false;
}
function cleanRule(rawLine: string): { neg: boolean; pat: string } | undefined {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return;
  if (line.startsWith("!")) {
    const pat = line.slice(1).trim().replace(/^\/+/, "");
    return pat ? { neg: true, pat } : undefined;
  }
  const pat = line.replace(/^\/+/, "");
  return pat ? { neg: false, pat } : undefined;
}
export function parseArcIgnore(content: string): { patterns: string[]; negations: string[] } {
  const patterns: string[] = [];
  const negations: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const rule = cleanRule(rawLine);
    if (!rule) continue;
    if (rule.neg) negations.push(rule.pat);
    else patterns.push(rule.pat);
  }
  return { patterns, negations };
}
export function createArcIgnore(patterns: string[], negations: string[] = [], raw: string[] = []): ArcIgnore {
  const ordered: { neg: boolean; pat: string }[] = [];
  if (raw.length > 0) {
    for (const rawLine of raw) {
      const rule = cleanRule(rawLine);
      if (rule) ordered.push(rule);
    }
  } else {
    for (const pat of patterns) ordered.push({ neg: false, pat });
    for (const pat of negations) ordered.push({ neg: true, pat });
  }
  const isIgnored = (relPath: string, _isDir = false): boolean => {
    const rel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!rel || rel === ".arcignore") return false;
    let ignored = false;
    for (const rule of ordered) {
      if (matchWithVariants(rel, rule.pat)) ignored = !rule.neg;
    }
    return ignored;
  };
  return {
    patterns,
    dirPatterns: patterns.filter((p) => p.endsWith("/")),
    negations,
    raw,
    isIgnored,
    filter<T>(files: T[], toRel: (f: T) => string): T[] {
      return files.filter((f) => !isIgnored(toRel(f)));
    },
  };
}
export function emptyArcIgnore(): ArcIgnore {
  return createArcIgnore([]);
}
const cache = new LruCache<string, { mtimeMs: number; ctimeMs: number; ino: number; size: number; ignore: ArcIgnore }>({ max: 100 });
export async function loadArcIgnore(root: string): Promise<ArcIgnore> {
  const file = path.join(root, ".arcignore");
  try {
    const stat = await fs.stat(file);
    const cached = cache.get(root);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs && cached.ino === stat.ino && cached.size === stat.size) return cached.ignore;
    const content = await fs.readFile(file, "utf-8");
    const stat2 = await fs.stat(file).catch(() => stat);
    const { patterns, negations } = parseArcIgnore(content);
    const ignore = createArcIgnore(patterns, negations, content.split(/\r?\n/));
    cache.set(root, { mtimeMs: stat2.mtimeMs, ctimeMs: stat2.ctimeMs, ino: stat2.ino, size: stat2.size, ignore });
    return ignore;
  } catch {
    const ignore = emptyArcIgnore();
    cache.set(root, { mtimeMs: 0, ctimeMs: 0, ino: 0, size: 0, ignore });
    return ignore;
  }
}