import * as path from "node:path";
import * as fsp from "node:fs/promises";
import { createHash } from "node:crypto";
import { getArcDir, getLocalWorkspaceArcDir, getWorkspaceArcDir } from "../arc-dir.js";
import { parseSkillMd, readSkillBody } from "./parser.js";
import { loadSkillsLock } from "./lock.js";
import { getLogger, warnOnce, errText } from "../log/logger.js";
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
      const lock = await loadSkillsLock(this.workspaceRoot).catch((e) => {
        LOG.warning("Skills lock load failed for %s: %s", this.workspaceRoot, errText(e));
        return {} as SkillsLock;
      });
      await this.loadFromDir(path.join(getWorkspaceArcDir(this.workspaceRoot), "skills"), "workspace", lock);
      if (this.includeRepositoryFiles) await this.loadFromDir(path.join(getLocalWorkspaceArcDir(this.workspaceRoot), "skills"), "workspace", lock);
    }
  }
  private async loadFromDir(baseDir: string, scope: "workspace" | "global", lock?: SkillsLock): Promise<void> {
    let entries: string[];
    try {
      entries = await fsp.readdir(baseDir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") LOG.warning("Skills directory unreadable: %s: %s", baseDir, errText(e));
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
        if (!meta) {
          LOG.debug("Skill file rejected: %s", skillPath);
          continue;
        }
        const expectedHash = lock?.[meta.name]?.hash;
        if (expectedHash) {
          try {
            const raw = await fsp.readFile(skillPath, "utf-8");
            const actual = createHash("sha256").update(raw).digest("hex");
            const expected = expectedHash;
            if (actual !== expected) {
              warnOnce(LOG, `skill-pin-${skillPath}`, "Skill pin mismatch for %s at %s (expected %s, got %s); update skills-lock.json after verifying the change", meta.name, skillPath, expected.slice(0, 12), actual.slice(0, 12));
              continue;
            }
          } catch (e) {
            LOG.warning("Skill pin verification failed for %s at %s: %s", meta.name, skillPath, errText(e));
            continue;
          }
        }
        this.skills.set(meta.name, meta);
      } catch (e) {
        LOG.warning("Skill file skipped: %s: %s", path.join(baseDir, entry), errText(e));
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
    if (!skills.length) return "";
    const lines = skills.map((s) => {
      const desc = s.shortDescription ?? s.description;
      const localRoot = this.workspaceRoot ? getLocalWorkspaceArcDir(this.workspaceRoot) : "";
      const repositoryProvided = !!localRoot && (s.path === localRoot || s.path.startsWith(localRoot + path.sep));
      const scan = scanInjection(desc ?? "");
      if (scan.verdict === "deny") return `- **${s.name}**: [withheld: description blocked by injection policy]`;
      const shown = scan.verdict === "flag" ? `[untrusted] ${desc}` : desc;
      return `- **${s.name}**: ${repositoryProvided ? "[untrusted repository metadata] " : ""}${shown}`;
    });
    return `\n\n## Available Skills\n\n${lines.join("\n")}\n`;
  }
}
function statSafe(p: string): Promise<{ isDirectory(): boolean } | null> {
  return fsp.stat(p).catch(() => null);
}