import { splitFrontmatter, parseFlatFrontmatter } from "../util/frontmatter.js";
function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quote = "";
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"' && i + 1 < input.length) { cur += input[++i]; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "[" || c === "{") { depth++; cur += c; continue; }
    if (c === "]" || c === "}") { depth--; cur += c; continue; }
    if (c === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}
function unquoteYaml(s: string): string {
  const v = s.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v) as string; } catch { return v.slice(1, -1); }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}
function stripYamlComment(s: string): string {
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s;
}
function parseYamlScalar(raw: string): unknown {
  const s = stripYamlComment(raw).trim();
  if (!s) return null;
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const parts = splitTopLevel(inner, ",");
    if (parts.length > 1 && parts[parts.length - 1].trim() === "") parts.pop();
    return parts.map((x) => parseYamlScalar(x)).filter((x) => x !== undefined);
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const obj: Record<string, unknown> = {};
    const inner = s.slice(1, -1).trim();
    if (!inner) return obj;
    for (const part of splitTopLevel(inner, ",")) {
      const idx = unquotedColon(part);
      if (idx < 0) continue;
      const k = unquoteYaml(part.slice(0, idx));
      if (k) obj[k] = parseYamlScalar(part.slice(idx + 1));
    }
    return obj;
  }
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return unquoteYaml(s);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}
function unquotedColon(s: string): number {
  let quote = "";
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "[" || c === "{") { depth++; continue; }
    if (c === "]" || c === "}") { depth--; continue; }
    if (c === ":" && depth === 0) return i;
  }
  return -1;
}
function flowComplete(s: string): boolean {
  let quote = "";
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth <= 0 && !quote;
}
function yamlKey(line: string): { key: string; rest: string } | undefined {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ":" && (i + 1 === line.length || /\s/.test(line[i + 1]))) {
      return { key: unquoteYaml(line.slice(0, i)), rest: line.slice(i + 1).trim() };
    }
  }
  return undefined;
}
export function parseYamlDocument(text: string): unknown {
  const rawLines: string[] = [];
  let hasContent = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const isMarker = /^(?:---|\.\.\.)(?:[ \t]+#.*)?[ \t]*$/.test(raw);
    if (isMarker) {
      if (hasContent) break;
      continue;
    }
    if (raw.trim() && !raw.trim().startsWith("#")) hasContent = true;
    rawLines.push(raw);
  }
  const lines = rawLines.map((raw) => ({ raw, indent: raw.length - raw.trimStart().length, trimmed: raw.trim() }));
  let i = 0;
  const skip = () => {
    while (i < lines.length) {
      const t = lines[i].trimmed;
      if (!t || t.startsWith("#")) { i++; continue; }
      break;
    }
  };
  const readFlow = (initial: string): string => {
    let value = stripYamlComment(initial).trim();
    while (!flowComplete(value) && i < lines.length) {
      const part = stripYamlComment(lines[i].trimmed).trim();
      i++;
      if (part) value += (value.endsWith(" ") ? "" : " ") + part;
    }
    return value;
  };
  const parseBlockScalar = (parentIndent: number, style: string): string => {
    const body: string[] = [];
    let blockIndent = -1;
    while (i < lines.length) {
      const l = lines[i];
      if (l.trimmed && l.indent <= parentIndent) break;
      if (!l.trimmed) { body.push(""); i++; continue; }
      if (blockIndent < 0) blockIndent = l.indent;
      body.push(l.raw.slice(Math.min(blockIndent, l.indent)));
      i++;
    }
    const joined = style.startsWith(">") ? body.join(" ").replace(/ {2,}/g, " ").trim() : body.join("\n").replace(/\n+$/, "");
    return joined;
  };
  const parseEntries = (obj: Record<string, unknown>, indent: number): void => {
    while (true) {
      skip();
      if (i >= lines.length) break;
      const l = lines[i];
      if (l.indent !== indent) break;
      if (l.trimmed.startsWith("- ") || l.trimmed === "-") break;
      const kv = yamlKey(l.trimmed);
      if (!kv) { i++; continue; }
      i++;
      const key = kv.key;
      const rest = kv.rest;
      if (!key) continue;
      if (/^[|>][+-]?$/.test(rest)) { obj[key] = parseBlockScalar(indent, rest); continue; }
      if ((rest.startsWith("[") || rest.startsWith("{")) && !flowComplete(stripYamlComment(rest))) { obj[key] = parseYamlScalar(readFlow(rest)); continue; }
      if (rest && !rest.startsWith("#")) { obj[key] = parseYamlScalar(rest); continue; }
      skip();
      if (i >= lines.length) { obj[key] = null; continue; }
      const next = lines[i];
      if (next.indent > indent) {
        obj[key] = parseNode(next.indent);
      } else if (next.indent === indent && (next.trimmed === "-" || next.trimmed.startsWith("- "))) {
        obj[key] = parseSequence(indent);
      } else {
        obj[key] = null;
      }
    }
  };
  const parseSequence = (indent: number): unknown[] => {
    const arr: unknown[] = [];
    while (true) {
      skip();
      if (i >= lines.length) break;
      const l = lines[i];
      if (l.indent !== indent || !(l.trimmed === "-" || l.trimmed.startsWith("- "))) break;
      const rest = l.trimmed === "-" ? "" : l.trimmed.slice(2).trim();
      i++;
      if (!rest) {
        skip();
        if (i < lines.length && lines[i].indent > indent) arr.push(parseNode(lines[i].indent));
        else arr.push(null);
        continue;
      }
      if (/^[|>][+-]?$/.test(rest)) { arr.push(parseBlockScalar(indent, rest)); continue; }
      if ((rest.startsWith("[") || rest.startsWith("{")) && !flowComplete(stripYamlComment(rest))) { arr.push(parseYamlScalar(readFlow(rest))); continue; }
      const kv = yamlKey(rest);
      if (kv) {
        const obj: Record<string, unknown> = {};
        if (/^[|>][+-]?$/.test(kv.rest)) obj[kv.key] = parseBlockScalar(indent, kv.rest);
        else if ((kv.rest.startsWith("[") || kv.rest.startsWith("{")) && !flowComplete(stripYamlComment(kv.rest))) obj[kv.key] = parseYamlScalar(readFlow(kv.rest));
        else if (kv.rest && !kv.rest.startsWith("#")) obj[kv.key] = parseYamlScalar(kv.rest);
        else {
          skip();
          if (i < lines.length && lines[i].indent > indent + 1) obj[kv.key] = parseNode(lines[i].indent);
          else if (i < lines.length && lines[i].indent === indent && (lines[i].trimmed === "-" || lines[i].trimmed.startsWith("- "))) obj[kv.key] = parseSequence(indent);
          else obj[kv.key] = null;
        }
        skip();
        if (i < lines.length && lines[i].indent > indent && !(lines[i].trimmed === "-" || lines[i].trimmed.startsWith("- "))) {
          const childIndent = lines[i].indent;
          parseEntries(obj, childIndent);
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(rest));
      }
    }
    return arr;
  };
  const parseNode = (indent: number): unknown => {
    skip();
    if (i >= lines.length) return null;
    const l = lines[i];
    if (l.indent < indent) return null;
    if (l.trimmed === "-" || l.trimmed.startsWith("- ")) return parseSequence(l.indent);
    if (l.trimmed.startsWith("[") || l.trimmed.startsWith("{")) {
      i++;
      return parseYamlScalar(readFlow(l.trimmed));
    }
    const obj: Record<string, unknown> = {};
    parseEntries(obj, l.indent);
    return obj;
  };
  skip();
  if (i >= lines.length) return {};
  return parseNode(lines[i].indent);
}
export function parseSimpleFrontmatter(raw: string): { data: Record<string, string>; body: string } {
  const block = splitFrontmatter(raw, ["---", "..."]);
  return { data: parseFlatFrontmatter(block.front, true), body: block.body };
}