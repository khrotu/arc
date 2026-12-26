import { LruCache } from "./lru.js";
const MAX_EXPANSIONS = 256;
const regexCache = new LruCache<string, RegExp>({ max: 1000 });
function splitTopLevel(inner: string): string[] {
  const alts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === "," && depth === 0) {
      alts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  alts.push(inner.slice(start));
  return alts;
}
function findBraceOpen(pattern: string): number {
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") return i;
  }
  return -1;
}
function findBraceEnd(pattern: string, open: number): number {
  let depth = 0;
  for (let i = open; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
export function expandBraces(pattern: string): string[] {
  const open = findBraceOpen(pattern);
  if (open < 0) return [pattern];
  const close = findBraceEnd(pattern, open);
  if (close < 0) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const parts: string[] = [];
  const alts = splitTopLevel(pattern.slice(open + 1, close));
  for (const alt of alts) {
    for (const expanded of expandBraces(head + alt + tail)) {
      parts.push(expanded);
      if (parts.length >= MAX_EXPANSIONS) return parts;
    }
  }
  return parts;
}
export function globToRegExpSource(pattern: string): string {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) {
      const next = pattern[i + 1];
      re += next === "*" || next === "?" || next === "[" || next === "]" || next === "{" || next === "}" || next === "\\"
        ? `\\${next}`
        : `\\\\${next}`;
      i++;
      continue;
    }
    if (c === "{") {
      const j = findBraceEnd(pattern, i);
      if (j < 0) {
        re += "\\{";
        continue;
      }
      const inner = pattern.slice(i + 1, j);
      const alts = splitTopLevel(inner);
      re += `(?:${alts.map(globToRegExpSource).join("|")})`;
      i = j;
      continue;
    }
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i++;
        }
      } else {
        re += "[^/]*";
      }
      continue;
    }
    if (c === "?") {
      re += "[^/]";
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      let cls = "[";
      if (pattern[j] === "!" || pattern[j] === "^") { cls += "^"; j++; }
      if (pattern[j] === "]") { cls += "\\]"; j++; }
      let closed = false;
      for (; j < pattern.length; j++) {
        const d = pattern[j];
        if (d === "\\" && j + 1 < pattern.length) { cls += `\\${pattern[j + 1]}`; j++; continue; }
        if (d === "]") { closed = true; break; }
        cls += d;
      }
      if (!closed) {
        re += "\\[";
        continue;
      }
      re += `${cls}]`;
      i = j;
      continue;
    }
    if ("^$.|.+(){} ".includes(c)) re += `\\${c}`;
    else re += c;
  }
  return re;
}
export function globToRegExp(pattern: string): RegExp {
  const hit = regexCache.get(pattern);
  if (hit) return hit;
  const re = new RegExp(`^${globToRegExpSource(pattern)}$`);
  regexCache.set(pattern, re);
  return re;
}
export function clearGlobCache(): void {
  regexCache.clear();
}