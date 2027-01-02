import * as fs from "node:fs";
import * as path from "node:path";
import type { HomePaths } from "./paths.js";
import type { ImportMcpServer, ImportMode, ImportMemory, ImportPrompt, ImportRule, ImportSkill } from "./types.js";
import { MAX_EXTRA_BYTES, rootIsObj } from "./common.js";
import { readJson, readTextCapped, readdirSafe, resolveHomePath, walkFilesRecursive } from "./paths.js";
import { parseSimpleFrontmatter, parseYamlDocument } from "./yaml.js";
import { appendMcpDedup, normalizeMcpServers } from "./mcp.js";
function scanMdFiles<T>(dirs: string[], cap: number, suffixes: string[], map: (file: string, raw: string) => T | undefined, keyOf: (item: T) => string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    const files = walkFilesRecursive(dir, suffixes, cap);
    for (const full of files) {
      const raw = readTextCapped(full);
      if (!raw) continue;
      const item = map(full, raw);
      if (!item) continue;
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= cap) return out;
    }
  }
  return out;
}
export function scanSkillsDir(dirs: string[], cap = 100): ImportSkill[] {
  const out: ImportSkill[] = [];
  for (const dir of dirs) {
    const entries = readdirSafe(dir)
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .slice(0, cap);
    for (const name of entries) {
      const md = path.join(dir, name, "SKILL.md");
      const raw = readTextCapped(md);
      if (!raw) continue;
      const { data, body } = parseSimpleFrontmatter(raw);
      const skillName = (data.name || name).trim();
      if (!/^[a-z0-9-]+$/.test(skillName)) continue;
      const fallbackDesc = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
      const description = (data.description || fallbackDesc).slice(0, 500);
      if (!description) continue;
      if (out.some((s) => s.name === skillName)) continue;
      out.push({ name: skillName, description, content: raw.slice(0, MAX_EXTRA_BYTES), source: md });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
export function scanWorkflowsDir(dirs: string[], cap = 100): ImportPrompt[] {
  return scanMdFiles(dirs, cap, [".md", ".prompt"], (full, raw) => {
    if (!raw.trim()) return;
    const { data } = parseSimpleFrontmatter(raw);
    const name = (data.name || path.basename(full).replace(/\.(md|prompt)$/i, "")).trim();
    if (!name) return;
    return { name, content: raw.slice(0, MAX_EXTRA_BYTES), source: full };
  }, (s) => s.name);
}
export function scanRulesDir(dirs: string[], cap = 100): ImportRule[] {
  return scanMdFiles(dirs, cap, [".md"], (full, raw) => {
    if (!raw.trim()) return;
    const body = parseSimpleFrontmatter(raw).body.trim();
    if (!body) return;
    return { name: path.basename(full, ".md"), body: body.slice(0, MAX_EXTRA_BYTES), source: full };
  }, (s) => s.name);
}
export function scanRuleFiles(files: string[], cap = 100): ImportRule[] {
  const out: ImportRule[] = [];
  for (const full of files) {
    const raw = readTextCapped(full);
    if (!raw || !raw.trim()) continue;
    const body = parseSimpleFrontmatter(raw).body.trim();
    if (!body) continue;
    const name = path.basename(full, path.extname(full));
    if (out.some((r) => r.name === name)) continue;
    out.push({ name, body: body.slice(0, MAX_EXTRA_BYTES), source: full });
    if (out.length >= cap) break;
  }
  return out;
}
function parseCustomModesYaml(text: string): ImportMode[] {
  const out: ImportMode[] = [];
  const collectList = (list: unknown[]) => {
    for (const m of list) {
      if (!m || typeof m !== "object") continue;
      const o = m as Record<string, unknown>;
      const slug = String(o.slug ?? "");
      if (!/^[A-Za-z0-9-]+$/.test(slug) || out.some((e) => e.slug === slug.toLowerCase())) continue;
      const groups = Array.isArray(o.groups) ? o.groups.map((g) => Array.isArray(g) ? String(g[0]) : String(g)) : [];
      out.push({
        slug: slug.toLowerCase(), name: String(o.name ?? slug),
        roleDefinition: String(o.roleDefinition ?? ""),
        description: String(o.description ?? ""),
        whenToUse: String(o.whenToUse ?? ""),
        customInstructions: typeof o.customInstructions === "string" ? o.customInstructions : undefined,
        groups, source: "custom_modes",
      });
    }
  };
  try {
    const asJson = JSON.parse(text);
    const list = Array.isArray(asJson) ? asJson : Array.isArray((asJson as { customModes?: unknown }).customModes) ? (asJson as { customModes: unknown[] }).customModes : [];
    collectList(list);
    if (out.length) return out;
  } catch { }
  const parsed = parseYamlDocument(text);
  collectList(Array.isArray(parsed) ? parsed : rootIsObj(parsed) && Array.isArray(parsed.customModes) ? parsed.customModes : []);
  return out;
}
const KILO_NATIVE_MODES = new Set(["code", "architect", "ask", "debug", "orchestrator", "review"]);
export function collectCustomModes(out: ImportMode[], files: string[]) {
  for (const f of files) {
    const raw = readTextCapped(f, 256 * 1024);
    if (!raw) continue;
    for (const m of parseCustomModesYaml(raw)) {
      if (KILO_NATIVE_MODES.has(m.slug) && !m.roleDefinition) continue;
      if (out.some((e) => e.slug === m.slug)) continue;
      out.push({ ...m, source: f });
    }
  }
}
export function scanKiloMemory(dataDir: string, cap = 50): ImportMemory[] {
  const out: ImportMemory[] = [];
  for (const file of ["project.md", "environment.md", "corrections.md"]) {
    const full = path.join(dataDir, file);
    const raw = readTextCapped(full, 64 * 1024);
    if (!raw || !raw.trim()) continue;
    out.push({ category: `memory/${file.replace(".md", "")}`, content: raw.slice(0, 8000), source: full });
    if (out.length >= cap) return out;
  }
  const entries = readdirSafe(dataDir).filter((e) => e.isDirectory()).map((e) => e.name).slice(0, 200);
  for (const dir of entries) {
    for (const file of ["project.md", "environment.md", "corrections.md"]) {
      const full = path.join(dataDir, dir, file);
      const raw = readTextCapped(full, 64 * 1024);
      if (!raw || !raw.trim()) continue;
      out.push({ category: `${dir}/${file.replace(".md", "")}`, content: raw.slice(0, 8000), source: full });
      if (out.length >= cap) return out;
    }
  }
  return out;
}
export function collectOpencodeConfigExtras(p: HomePaths, out: { mcpServers: ImportMcpServer[]; rules: ImportRule[] }) {
  for (const configPath of p.opencodeConfigFiles) {
    if (!fs.existsSync(configPath)) continue;
    const raw = readJson(configPath);
    if (!rootIsObj(raw)) continue;
    appendMcpDedup(out.mcpServers, normalizeMcpServers(raw, configPath));
    const instructions = raw.instructions;
    const list = Array.isArray(instructions) ? instructions.map(String).filter(Boolean) : typeof instructions === "string" ? [instructions] : [];
    for (const entry of list.slice(0, 20)) {
      const trimmed = entry.trim();
      if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
      let body = trimmed;
      let source = configPath;
      const candidate = resolveHomePath(p.home, trimmed);
      const candidates = path.isAbsolute(candidate) ? [candidate] : [path.resolve(path.dirname(configPath), trimmed), path.resolve(p.home, trimmed)];
      for (const c of candidates) {
        if (!fs.existsSync(c)) continue;
        const text = readTextCapped(c);
        if (text !== undefined) { body = text; source = c; }
        break;
      }
      if (!body.trim() || out.rules.some((r) => r.body === body)) continue;
      out.rules.push({ name: `opencode-instructions-${out.rules.length + 1}`, body: body.slice(0, MAX_EXTRA_BYTES), source });
    }
  }
}
export function collectZcodeConfigMcp(p: HomePaths, out: ImportMcpServer[]) {
  for (const file of [p.zcodeCliConfig, p.zcodeConfig, path.join(p.zcodeRoot, "config.json")]) {
    const root = readJson(file);
    if (rootIsObj(root)) appendMcpDedup(out, normalizeMcpServers(root, file));
  }
}