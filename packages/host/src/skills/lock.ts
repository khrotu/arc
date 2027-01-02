import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { SkillsLock } from "./types.js";
import { getWorkspaceArcDir } from "../arc-dir.js";
import { getLogger, errText } from "../log/logger.js";
const LOG = getLogger("arc.host.skill.lock");
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
export async function loadSkillsLock(workspaceRoot: string): Promise<SkillsLock> {
  const p = path.join(getWorkspaceArcDir(workspaceRoot), "skills-lock.json");
  try {
    const raw = await fs.readFile(p, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as SkillsLock : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") LOG.warning("Skills lock load failed: %s: %s", p, errText(e));
    return {};
  }
}
const lockWrites = new Map<string, Promise<void>>();
function serializeLockWrite(workspaceRoot: string, fn: () => Promise<void>): Promise<void> {
  const prior = lockWrites.get(workspaceRoot) ?? Promise.resolve();
  const next = prior.then(fn);
  const tracked = next.then(() => undefined, () => undefined).finally(() => {
    if (lockWrites.get(workspaceRoot) === tracked) lockWrites.delete(workspaceRoot);
  });
  lockWrites.set(workspaceRoot, tracked);
  return next;
}
async function writeSkillsLock(workspaceRoot: string, lock: SkillsLock): Promise<void> {
  const dir = getWorkspaceArcDir(workspaceRoot);
  await fs.mkdir(dir, { recursive: true });
  const p = path.join(dir, "skills-lock.json");
  const tmp = `${p}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
  try {
    await fs.writeFile(tmp, JSON.stringify(lock, null, 2), "utf-8");
    await fs.rename(tmp, p);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}
export function saveSkillsLock(workspaceRoot: string, lock: SkillsLock): Promise<void> {
  return serializeLockWrite(workspaceRoot, () => writeSkillsLock(workspaceRoot, lock));
}
export function pinSkill(
  workspaceRoot: string,
  name: string,
  source: string,
  version: string,
  revision: string,
): Promise<void> {
  return serializeLockWrite(workspaceRoot, async () => {
    const lock = await loadSkillsLock(workspaceRoot);
    let hash: string | undefined;
    try {
      const skillMd = path.join(getWorkspaceArcDir(workspaceRoot), "skills", name, "SKILL.md");
      hash = sha256(await fs.readFile(skillMd, "utf-8"));
    } catch (e) {
      LOG.debug("Skill file unavailable while pinning %s: %s", name, errText(e));
    }
    lock[name] = hash ? { source, version, revision, hash } : { source, version, revision };
    await writeSkillsLock(workspaceRoot, lock);
  });
}
export async function verifySkillHash(workspaceRoot: string, name: string, content: string): Promise<boolean> {
  const lock = await loadSkillsLock(workspaceRoot);
  const entry = lock[name];
  if (!entry?.hash) return true;
  return sha256(content) === entry.hash;
}