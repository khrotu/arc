import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ImportAgentSummary, ImportCredential, ImportMcpServer, ImportPrompt } from "./types.js";
import { MAX_SCAN_ENTRIES } from "./common.js";
import { homePaths, readJson, readdirSafe } from "./paths.js";
import { countApiHistories } from "./tasks.js";
import { collectJsonCredentials, collectRooCredentials, dedupeCredentials, pushCredential } from "./credentials.js";
import { appendMcpDedup, collectMcpFile } from "./mcp.js";
import { collectContinueMcpDir, countContinueChat, parseContinueConfigYaml, scanContinuePrompts } from "./continue.js";
import { collectOpencodeConfigExtras, collectZcodeConfigMcp, collectCustomModes, scanKiloMemory, scanRulesDir, scanRuleFiles, scanSkillsDir, scanWorkflowsDir } from "./scanners.js";
import { resolveClineSdkSessions, readClineSdkMessages } from "./cline.js";
import { inspectSqliteDbs } from "./sqlite.js";
import { readOpencodeJsonStorage } from "./opencode-json.js";
type AgentExtras = Pick<ImportAgentSummary, "mcpServers" | "skills" | "memories" | "rules" | "modes" | "prompts">;
const emptyExtras = (): AgentExtras => ({ mcpServers: [], skills: [], memories: [], rules: [], modes: [], prompts: [] });
function mergePrompts(...lists: ImportPrompt[][]): ImportPrompt[] {
  const out: ImportPrompt[] = [];
  const seen = new Set<string>();
  for (const list of lists) for (const p of list) if (!seen.has(p.name)) { seen.add(p.name); out.push(p); }
  return out;
}
function specificPaths(home: string, paths: string[]): string[] {
  const agentsDir = path.join(home, ".agents");
  return paths.filter((p) => p !== agentsDir && !p.startsWith(agentsDir + path.sep));
}
export async function scanAgentImports(home: string = os.homedir()): Promise<ImportAgentSummary[]> {
  const p = homePaths(home);
  const out: ImportAgentSummary[] = [];
  const existsCache = new Map<string, boolean>();
  const exists = (f: string): boolean => {
    let v = existsCache.get(f);
    if (v === undefined) {
      try { v = fs.existsSync(f); } catch { v = false; }
      existsCache.set(f, v);
    }
    return v;
  };
  const anyExists = (files: string[]): boolean => files.some(exists);
  const scanTaskAgent = (opts: {
    agent: string; via: string; bases: string[]; tasks: string[]; secrets: string[]; state: string[];
    mcp: string[]; modes: string[]; skills: string[]; commands: string[]; rules: string[];
  }) => {
    if (!anyExists(opts.tasks) && !opts.bases.some(exists)) return;
    const creds: ImportCredential[] = [];
    collectRooCredentials(creds, opts.agent, [...opts.secrets, ...opts.state]);
    const { chats, messages } = countApiHistories(opts.tasks);
    const ex = emptyExtras();
    for (const f of opts.mcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    collectCustomModes(ex.modes, opts.modes.filter(exists));
    ex.skills = scanSkillsDir(opts.skills);
    ex.prompts = scanWorkflowsDir(opts.commands);
    ex.rules = scanRulesDir(opts.rules);
    out.push({ agent: opts.agent, via: opts.via, chats, messages, credentials: dedupeCredentials(creds), ...ex });
  };
  if (anyExists([...p.clineSecrets, ...p.clineProviders, ...p.clineTaskHistory, ...p.clineMcp]) || anyExists(p.clineTasks) || exists(p.clineSdkIndex) || exists(p.clineSdkDb) || exists(p.clineSdkSessions) || anyExists(specificPaths(home, [...p.clineSkills, ...p.clineWorkflows, ...p.clineRules]))) {
    const creds: ImportCredential[] = [];
    for (const f of [...p.clineSecrets, ...p.clineProviders]) collectJsonCredentials(creds, "Cline", f);
    const legacy = countApiHistories(p.clineTasks);
    let chats = legacy.chats, messages = legacy.messages;
    for (const s of resolveClineSdkSessions(p)) {
      const msgs = readClineSdkMessages(s.messagesPath);
      if (Array.isArray(msgs)) { chats++; messages += msgs.length; }
    }
    const ex = emptyExtras();
    for (const f of p.clineMcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    ex.skills = scanSkillsDir(p.clineSkills);
    ex.prompts = scanWorkflowsDir(p.clineWorkflows);
    ex.rules = scanRulesDir(p.clineRules);
    out.push({ agent: "Cline", via: "VS Code extension saoudrizwan.claude-dev", chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  scanTaskAgent({
    agent: "Roo Code", via: "VS Code extension rooveterinaryinc.roo-cline", bases: p.rooBases, tasks: p.rooTasks,
    secrets: p.rooSecrets, state: p.rooState, mcp: p.rooMcp, modes: p.rooModes, skills: p.rooSkills, commands: p.rooCommands, rules: p.rooRules,
  });
  scanTaskAgent({
    agent: "Zoo Code", via: "VS Code extension zoocodeorganization.zoo-code", bases: p.zooBases, tasks: p.zooTasks,
    secrets: p.zooSecrets, state: p.zooState, mcp: p.zooMcp, modes: p.zooModes, skills: p.zooSkills, commands: p.zooCommands, rules: p.zooRules,
  });
  const kiloDbs = p.kiloDbs.filter(exists);
  if (kiloDbs.length || anyExists([...p.kiloMcp, ...p.kiloModes, ...p.kiloTasks, ...p.kiloSecrets, ...p.kiloState, ...specificPaths(home, p.kiloSkills), ...p.kiloWorkflows, ...p.kiloCommands, ...p.kiloRules]) || p.kiloBases.some(exists) || exists(p.kiloMemoryDir)) {
    const inspected = await inspectSqliteDbs(kiloDbs, "Kilo Code");
    const creds: ImportCredential[] = [...inspected.credentials];
    collectRooCredentials(creds, "Kilo Code", [...p.kiloSecrets, ...p.kiloState]);
    const legacy = countApiHistories(p.kiloTasks);
    const ex = emptyExtras();
    for (const f of p.kiloMcp) if (exists(f)) collectMcpFile(ex.mcpServers, f);
    collectCustomModes(ex.modes, p.kiloModes.filter(exists));
    ex.skills = scanSkillsDir(p.kiloSkills);
    ex.prompts = mergePrompts(scanWorkflowsDir(p.kiloWorkflows), scanWorkflowsDir(p.kiloCommands));
    ex.rules = scanRulesDir(p.kiloRules);
    ex.memories = scanKiloMemory(p.kiloMemoryDir);
    out.push({ agent: "Kilo Code", via: (kiloDbs[0] ?? p.kiloDb).replace(home, "~"), chats: inspected.chats + legacy.chats, messages: inspected.messages + legacy.messages, credentials: dedupeCredentials(creds), ...ex });
  }
  const opencodeDbs = p.opencodeDbs.filter(exists);
  if (opencodeDbs.length || exists(p.opencodeAuth) || anyExists(p.opencodeConfigFiles) || exists(path.join(p.opencodeDataDir, "storage")) || anyExists(specificPaths(home, [...p.opencodeSkills, ...p.opencodeCommands, ...p.opencodeAgents]))) {
    const inspected = await inspectSqliteDbs(opencodeDbs, "OpenCode");
    const creds: ImportCredential[] = [...inspected.credentials];
    collectJsonCredentials(creds, "OpenCode", p.opencodeAuth);
    let chats = inspected.chats, messages = inspected.messages;
    for (const js of readOpencodeJsonStorage(p.opencodeDataDir)) {
      if (inspected.ids.has(js.id)) continue;
      chats++;
      messages += js.messages.length;
    }
    const ex = emptyExtras();
    if (anyExists(p.opencodeConfigFiles)) collectOpencodeConfigExtras(p, ex);
    ex.skills = scanSkillsDir(p.opencodeSkills);
    ex.prompts = mergePrompts(scanWorkflowsDir(p.opencodeCommands), scanWorkflowsDir(p.opencodeAgents));
    out.push({ agent: "OpenCode", via: (opencodeDbs[0] ?? p.opencodeDb).replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  const zcodeLegacyConfig = path.join(p.zcodeRoot, "config.json");
  if (exists(p.zcodeDb) || exists(p.zcodeProviderConfig) || exists(p.zcodeConfig) || exists(zcodeLegacyConfig) || exists(p.zcodeCliConfig) || anyExists(specificPaths(home, [...p.zcodeSkills, ...p.zcodeCommands, ...p.zcodeAgents, ...p.zcodeInstructions]))) {
    const creds: ImportCredential[] = [];
    for (const f of [p.zcodeProviderConfig, p.zcodeConfig, zcodeLegacyConfig, p.zcodeCliConfig]) collectJsonCredentials(creds, "ZCode", f);
    const counts = await inspectSqliteDbs([p.zcodeDb]);
    const ex = emptyExtras();
    collectZcodeConfigMcp(p, ex.mcpServers);
    ex.skills = scanSkillsDir(p.zcodeSkills);
    ex.prompts = mergePrompts(scanWorkflowsDir(p.zcodeCommands), scanWorkflowsDir(p.zcodeAgents));
    ex.rules = scanRuleFiles(p.zcodeInstructions.filter(exists));
    out.push({ agent: "ZCode", via: p.zcodeDb.replace(home, "~"), chats: counts.chats, messages: counts.messages, credentials: dedupeCredentials(creds), ...ex });
  }
  if (exists(p.continueSessions) || exists(p.continueConfig) || exists(p.continueMcpDir) || exists(p.continuePrompts) || exists(p.continueRules)) {
    const creds: ImportCredential[] = [];
    let continueMcp: ImportMcpServer[] = [];
    try {
      const cfg = parseContinueConfigYaml(fs.readFileSync(p.continueConfig, "utf8"), p.continueConfig);
      for (const rec of cfg.models) pushCredential(creds, "Continue", { provider: rec.provider || rec.model, baseUrl: rec.baseUrl, apiKey: rec.apiKey });
      continueMcp = cfg.mcpServers;
    } catch { }
    let chats = 0, messages = 0;
    let scanned = 0;
    for (const e of readdirSafe(p.continueSessions)) {
      if (!e.isFile() || !e.name.endsWith(".json") || e.name === "sessions.json") continue;
      if (++scanned > MAX_SCAN_ENTRIES) break;
      const v = readJson(path.join(p.continueSessions, e.name));
      const c = countContinueChat(v, path.basename(e.name, ".json"));
      chats += c.chats;
      messages += c.messages;
    }
    const ex = emptyExtras();
    if (continueMcp.length) appendMcpDedup(ex.mcpServers, continueMcp);
    collectContinueMcpDir(ex.mcpServers, p.continueMcpDir);
    const contText = scanContinuePrompts([p.continuePrompts], [p.continueRules]);
    ex.prompts = contText.prompts;
    ex.rules = contText.rules;
    out.push({ agent: "Continue", via: p.continueSessions.replace(home, "~"), chats, messages, credentials: dedupeCredentials(creds), ...ex });
  }
  return out;
}