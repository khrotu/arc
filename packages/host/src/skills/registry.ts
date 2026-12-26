import * as path from "node:path";
import * as fsp from "node:fs/promises";
import { createHash } from "node:crypto";
import { getArcDir, getLocalWorkspaceArcDir, getWorkspaceArcDir } from "../arc-dir.js";
import { parseSkillMd, readSkillBody } from "./parser.js";
import { loadSkillsLock } from "./lock.js";
import { getLogger, warnOnce } from "../log/logger.js";
import { scanInjection } from "../security/injection.js";
const LOG = getLogger("arc.host.skill");
import type { SkillMetadata, SkillsLock } from "./types.js";
export { type SkillMetadata } from "./types.js";
export class SkillRegistry {
  private skills = new Map<string, SkillMetadata>();
  private workspaceRoot: string;
  constructor(workspaceRoot?: string, private includeRepositoryFiles = true) {
    this.workspaceRoot = workspaceRoot ?? "";
  }
  async load(): Promise<void> {
    this.skills.clear();
    await this.loadFromDir(path.join(getArcDir(), "skills"), "global");
    if (this.workspaceRoot) {
      const lock = await loadSkillsLock(this.workspaceRoot).catch(() => ({} as SkillsLock));
      await this.loadFromDir(path.join(getWorkspaceArcDir(this.workspaceRoot), "skills"), "workspace", lock);
      if (this.includeRepositoryFiles) await this.loadFromDir(path.join(getLocalWorkspaceArcDir(this.workspaceRoot), "skills"), "workspace", lock);
    }
  }
  private async loadFromDir(baseDir: string, scope: "workspace" | "global", lock?: SkillsLock): Promise<void> {
    let entries: string[];
    try {
      entries = await fsp.readdir(baseDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const skillDir = path.join(baseDir, entry);
      const skillMd = path.join(skillDir, "SKILL.md");
      try {
        const stat = await statSafe(skillDir);
        const skillPath = stat?.isDirectory() ? skillMd : entry.endsWith(".md") ? skillDir : undefined;
        if (!skillPath) continue;
        const meta = await parseSkillMd(skillPath, scope);
        if (!meta) continue;
        if (lock?.[meta.name]?.hash) {
          try {
            const raw = await fsp.readFile(skillPath, "utf-8");
            if (createHash("sha256").update(raw).digest("hex") !== lock[meta.name].hash) {
              warnOnce(LOG, `skill-pin-${meta.name}`, "Skill pin mismatch: %s", meta.name);
              continue;
            }
          } catch { }
        }
        this.skills.set(meta.name, meta);
      } catch {
      }
    }
  }
  get(name: string): SkillMetadata | undefined {
    return this.skills.get(name);
  }
  list(): SkillMetadata[] {
    return [...this.skills.values()];
  }
  async readBody(name: string): Promise<string | undefined> {
    const meta = this.skills.get(name);
    if (!meta) return;
    return readSkillBody(meta.path);
  }
  titlesForSystemPrompt(): string {
    const skills = this.list();
    const lines = skills.map((s) => {
      const desc = s.shortDescription ?? s.description;
      const localRoot = this.workspaceRoot ? getLocalWorkspaceArcDir(this.workspaceRoot) : "";
      const repositoryProvided = !!localRoot && (s.path === localRoot || s.path.startsWith(localRoot + path.sep));
      const scan = scanInjection(desc ?? "");
      if (scan.verdict === "deny") return `- **${s.name}**: [withheld: description blocked by injection policy]`;
      const shown = scan.verdict === "flag" ? `[untrusted] ${desc}` : desc;
      return `- **${s.name}**: ${repositoryProvided ? "[untrusted repository metadata] " : ""}${JSON.stringify(shown)}`;
    });
    if (!lines.length) lines.push("(No custom skills loaded. Create a SKILL.md in ~/.arc/skills/<name>/ or an existing workspace .arc/skills/<name>/ directory.)");
    return `\n\n## Available Skills\n\n${lines.join("\n")}\n`;
  }
}
function statSafe(p: string): Promise<{ isDirectory(): boolean } | null> {
  return fsp.stat(p).catch(() => null);
}