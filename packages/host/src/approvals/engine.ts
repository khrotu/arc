import * as path from "node:path";
import * as fs from "node:fs/promises";
import { getWorkspaceArcDir } from "../arc-dir.js";
import { classifyWorkspacePath } from "../security/path-policy.js";
import type { ApprovalsConfig, ApprovalPreset, SessionApprovals, AutoApproveLevel } from "./types.js";
import { PRESETS } from "./types.js";
export function resolvePreset(preset: ApprovalPreset): ApprovalsConfig {
  return Object.prototype.hasOwnProperty.call(PRESETS, preset) ? PRESETS[preset] : PRESETS.dev;
}
const LEVEL_ORDER: Record<AutoApproveLevel, number> = { safe: 0, allowlist: 1, all: 2 };
const POLICY: Record<string, AutoApproveLevel | null> = {
  "read": "safe",
  "read.external": "allowlist",
  "write.local": "allowlist",
  "write.local-protected": "all",
  "write.external": "allowlist",
  "shell.safe": "safe",
  "shell.other": "allowlist",
  "browser": "safe",
  "mcp": "safe",
  "web.fetch": "safe",
  "code.execute": null,
  "subagent": null,
  "mcp.configure": null,
  "none": null,
};
const TOOL_OVERRIDES: Record<string, AutoApproveLevel | null> = {
  "browser.evaluate|browser": "allowlist",
  "browser.runCode|code.execute": "allowlist",
  "mcp.toggle|mcp.configure": "safe",
  "mcp.create|mcp.configure": "allowlist",
  "mcp.remove|mcp.configure": "allowlist",
  "checkpoint.revert|none": "allowlist",
  "file.edit|write.local-protected": "all",
};
export function policyLevelFor(toolName: string, category: string): AutoApproveLevel | null {
  const key = `${toolName}|${category}`;
  if (Object.prototype.hasOwnProperty.call(TOOL_OVERRIDES, key)) return TOOL_OVERRIDES[key];
  return Object.prototype.hasOwnProperty.call(POLICY, category) ? POLICY[category] : null;
}
export function resolveApproval(
  config: ApprovalsConfig,
  session: SessionApprovals,
  category: string,
  extra?: { toolName?: string; filePath?: string; workspaceRoot?: string; command?: string; mcpServer?: string },
): "auto" | "ask" {
  const effectiveConfig = config.preset ? resolvePreset(config.preset) : config;
  const taskConfig = session.taskOverride ?? effectiveConfig;
  if (session.autoApproveMode === "off") return "ask";
  if (session.autoApproveMode === "all") return "auto";
  const toolName = extra?.toolName ?? "";
  const protectedPath = !!(extra?.filePath && extra?.workspaceRoot && isProtectedPath(extra.workspaceRoot, extra.filePath));
  let policyCategory = category;
  if (category === "read" && extra?.filePath && extra.workspaceRoot && classifyWorkspacePath(extra.workspaceRoot, extra.filePath).external) policyCategory = "read.external";
  if (category === "write.local" || category === "write.external") {
    policyCategory = classifyWrite(extra?.filePath, extra?.workspaceRoot);
    if (protectedPath) policyCategory = "write.local-protected";
  }
  if (category === "shell.safe" || category === "shell.other") {
    policyCategory = extra?.command && isAllowed(session, extra.command) ? "shell.safe" : category;
  }
  if (category === "mcp") {
    const mcpConfig = (taskConfig as Partial<ApprovalsConfig> | undefined)?.mcp as
      | { default?: unknown; perServer?: Record<string, unknown> }
      | undefined;
    if (mcpConfig && typeof mcpConfig === "object") {
      const perServer = mcpConfig.perServer && typeof mcpConfig.perServer === "object" ? mcpConfig.perServer : undefined;
      if (extra?.mcpServer && perServer && Object.prototype.hasOwnProperty.call(perServer, extra.mcpServer)) {
        const configured = perServer[extra.mcpServer];
        if (configured === "auto" || configured === "ask") return configured;
      }
      if (mcpConfig.default === "auto" || mcpConfig.default === "ask") return mcpConfig.default;
    }
  }
  const policy = policyLevelFor(toolName, policyCategory);
  if (policy !== null && LEVEL_ORDER[policy] <= LEVEL_ORDER[session.autoApproveMode]) return "auto";
  if (category === "read") {
    return taskConfig[policyCategory as "read" | "read.external"] ?? "ask";
  }
  if (category === "write.local" || category === "write.external") {
    if (protectedPath) return "ask";
    return taskConfig[policyCategory as "write.local" | "write.external"] ?? "ask";
  }
  if (category === "shell.safe" || category === "shell.other") {
    if (extra?.command && isAllowed(session, extra.command)) return "auto";
    return taskConfig[category] ?? "ask";
  }
  const configured = (taskConfig as unknown as Record<string, unknown>)[category];
  return configured === "auto" ? "auto" : "ask";
}
function classifyWrite(filePath: string | undefined, workspaceRoot: string | undefined): "write.local" | "write.external" {
  if (!filePath || !workspaceRoot) return "write.external";
  return classifyWorkspacePath(workspaceRoot, filePath).external ? "write.external" : "write.local";
}
const CFG_DIRS = [".arc", ".vscode", ".cursor", ".claude"];
const CFG_FILES = [".arcignore", ".arcmodes", ".arcrules", ".arcrules.md", "agents.md", "claude.md"];
function isProtectedPath(workspaceRoot: string, filePath: string): boolean {
  const rel = path.relative(path.resolve(workspaceRoot), path.resolve(workspaceRoot, filePath)).replace(/\\/g, "/");
  if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return false;
  const parts = rel.split("/");
  if (CFG_DIRS.includes(parts[0].toLowerCase())) return true;
  const base = parts[parts.length - 1].toLowerCase();
  return CFG_FILES.includes(base) || base.startsWith(".arcrules.") || base.endsWith(".code-workspace");
}
const CHAINED_COMMAND = /[;&|`\r\n]|\$\(/;
function isAllowed(session: SessionApprovals, command: string): boolean {
  const trimmed = command.trim();
  const allowed = [...session.sessionCommandAllowlist, ...session.commandPrefixMemory.map((m) => m.prefix)];
  const chained = CHAINED_COMMAND.test(trimmed);
  return allowed.some((p) => trimmed === p || (!chained && trimmed.startsWith(p + " ")));
}
export function initSession(): SessionApprovals {
  return {
    autoApproveMode: "off",
    sessionCommandAllowlist: [],
    commandPrefixMemory: [],
  };
}
export async function loadApprovalsMemory(workspaceRoot: string): Promise<{ prefix: string; createdAt: string }[]> {
  try {
    const p = path.join(getWorkspaceArcDir(workspaceRoot), "approvals.json");
    const raw = await fs.readFile(p, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
      .filter((e) => typeof e.prefix === "string" && e.prefix.length > 0 && typeof e.createdAt === "string")
      .map((e) => ({ prefix: e.prefix as string, createdAt: e.createdAt as string }));
  } catch {
    return [];
  }
}
const approvalSaves = new Map<string, Promise<void>>();
export function saveApprovalPrefix(workspaceRoot: string, prefix: string): Promise<void> {
  const prior = approvalSaves.get(workspaceRoot) ?? Promise.resolve();
  const next = prior.then(async () => {
    const existing = await loadApprovalsMemory(workspaceRoot);
    if (existing.some((e) => e.prefix === prefix)) return;
    existing.push({ prefix, createdAt: new Date().toISOString() });
    const dir = getWorkspaceArcDir(workspaceRoot);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "approvals.json"), JSON.stringify(existing, null, 2), "utf-8");
  });
  const tracked = next.then(() => undefined, () => undefined).finally(() => {
    if (approvalSaves.get(workspaceRoot) === tracked) approvalSaves.delete(workspaceRoot);
  });
  approvalSaves.set(workspaceRoot, tracked);
  return next;
}