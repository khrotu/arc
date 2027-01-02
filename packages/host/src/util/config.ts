import * as fs from "node:fs/promises";
import * as path from "node:path";
import { splitFrontmatter } from "./frontmatter.js";
export type ConfigScope = "global" | "workspace" | "session";
export interface TomlSubsetOptions {
  strings?: "raw" | "unescape";
}
const UNESCAPES: Record<string, string> = {
  "\\": "\\",
  '"': '"',
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
};
function unescapeBasic(s: string): string {
  return s.replace(/\\(\\|"|n|t|r|b|f)/g, (m, c: string) => UNESCAPES[c] ?? m);
}
export function parseTomlScalar(raw: string, opts: TomlSubsetOptions = {}): unknown {
  const decommented = stripInlineComment(raw).trim();
  if (decommented.startsWith('"') && decommented.endsWith('"') && decommented.length >= 2) {
    const inner = decommented.slice(1, -1);
    return opts.strings === "unescape" ? unescapeBasic(inner) : inner;
  }
  if (decommented.startsWith("'") && decommented.endsWith("'") && decommented.length >= 2) {
    return decommented.slice(1, -1);
  }
  if (decommented === "true") return true;
  if (decommented === "false") return false;
  if (/^-?\d+$/.test(decommented)) return Number(decommented);
  if (/^-?\d+\.\d+$/.test(decommented)) return Number(decommented);
  if (decommented.startsWith("[") && decommented.endsWith("]")) {
    return parseTomlArray(decommented.slice(1, -1), opts);
  }
  return decommented;
}
function parseTomlArray(inner: string, opts: TomlSubsetOptions): string[] {
  const trimmed = inner.trim();
  if (!trimmed) return [];
  const items: string[] = [];
  let cur = "";
  let quote = "";
  const flush = (): void => {
    const t = cur.trim();
    if (t) items.push(String(stripQuotesValue(t, opts)));
    cur = "";
  };
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) cur += inner[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      flush();
      continue;
    }
    if (ch === "#") break;
    cur += ch;
  }
  flush();
  return items;
}
function stripQuotesValue(s: string, opts: TomlSubsetOptions): unknown {
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    const inner = s.slice(1, -1);
    return opts.strings === "unescape" ? unescapeBasic(inner) : inner;
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1);
  return s;
}
function stripInlineComment(raw: string): string {
  let inStr: string | undefined;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (c === "\\" && inStr === '"') {
        i++;
        continue;
      }
      if (c === inStr) inStr = undefined;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = c;
      continue;
    }
    if (c === "#") return raw.slice(0, i);
  }
  return raw;
}
function setOwnValue(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}
function ownValue(obj: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}
export function parseTomlSubset(raw: string, opts: TomlSubsetOptions = {}): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  const pushSection = (header: string): void => {
    const arrayMatch = /^\[\[([^\]]+)\]\]$/.exec(header);
    if (arrayMatch) {
      const key = arrayMatch[1].trim();
      const arr = ownValue(root, key);
      const list = Array.isArray(arr) ? (arr as Record<string, unknown>[]) : [];
      if (!Array.isArray(arr)) setOwnValue(root, key, list);
      const entry: Record<string, unknown> = {};
      list.push(entry);
      current = entry;
      return;
    }
    const tableMatch = /^\[([^\]]+)\]$/.exec(header);
    if (tableMatch) {
      const key = tableMatch[1].trim();
      if (!key) return;
      const existing = ownValue(root, key);
      const table = existing && typeof existing === "object" && !Array.isArray(existing)
        ? (existing as Record<string, unknown>)
        : {};
      setOwnValue(root, key, table);
      current = table;
      return;
    }
  };
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      pushSection(line);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    setOwnValue(current, key, parseTomlScalar(line.slice(eq + 1).trim(), opts));
  }
  return root;
}
export function parseFrontmatterData(raw: string): { data: Record<string, string>; body: string; found: boolean } {
  const block = splitFrontmatter(raw);
  if (!block.found) return { data: {}, body: raw, found: false };
  const data: Record<string, string> = {};
  for (const line of block.front) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    let value = line.slice(idx + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1).trim();
    }
    setOwnValue(data, key, value);
  }
  return { data, body: block.body, found: true };
}
export type ShapeField = "string" | "number" | "boolean" | "string[]" | "unknown" | ((v: unknown) => boolean);
export interface ShapeResult {
  ok: boolean;
  errors: string[];
}
export function assertShape(value: unknown, spec: Record<string, ShapeField>, opts: { allowExtra?: boolean } = {}): ShapeResult {
  const errors: string[] = [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, errors: ["expected an object"] };
  }
  const obj = value as Record<string, unknown>;
  for (const [key, field] of Object.entries(spec)) {
    const v = Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
    if (typeof field === "function") {
      if (!field(v)) errors.push(`invalid '${key}'`);
      continue;
    }
    switch (field) {
      case "string":
        if (typeof v !== "string") errors.push(`expected string '${key}'`);
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`expected number '${key}'`);
        break;
      case "boolean":
        if (typeof v !== "boolean") errors.push(`expected boolean '${key}'`);
        break;
      case "string[]":
        if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) errors.push(`expected string[] '${key}'`);
        break;
      case "unknown":
        break;
    }
  }
  if (!opts.allowExtra) {
    for (const key of Object.keys(obj)) {
      if (!Object.prototype.hasOwnProperty.call(spec, key)) errors.push(`unexpected key '${key}'`);
    }
  }
  return { ok: errors.length === 0, errors };
}
export interface ResolvedConfig {
  data: Record<string, unknown>;
  files: string[];
}
export async function getConfig(scope: ConfigScope, opts: { workspaceRoot?: string; fileName?: string } = {}): Promise<ResolvedConfig> {
  const fileName = opts.fileName ?? "arc.toml";
  const files: string[] = [];
  const merged: Record<string, unknown> = {};
  const readOne = async (dir: string): Promise<void> => {
    const p = path.join(dir, fileName);
    try {
      const raw = await fs.readFile(p, "utf-8");
      const parsed = parseTomlSubset(raw, { strings: "unescape" });
      for (const key of Object.keys(parsed)) setOwnValue(merged, key, parsed[key]);
      files.push(p);
    } catch { }
  };
  if (scope === "global" || scope === "workspace" || scope === "session") {
    const { getArcDir, getWorkspaceArcDir } = await import("../arc-dir.js");
    await readOne(getArcDir());
    if ((scope === "workspace" || scope === "session") && opts.workspaceRoot) {
      await readOne(getWorkspaceArcDir(opts.workspaceRoot));
    }
    if (scope === "session" && opts.workspaceRoot) {
      await readOne(path.join(opts.workspaceRoot, ".arc"));
    }
  }
  return { data: merged, files };
}