import * as fs from "node:fs";
import * as path from "node:path";
import { MAX_EXTRA_BYTES, rootIsObj } from "./common.js";
export function uniqPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    const key = process.platform === "win32" ? p.toLowerCase() : p;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}
export function readdirSafe(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function listDbCandidates(dir: string, patterns: RegExp[]): string[] {
  return readdirSafe(dir)
    .filter((e) => (e.isFile() || e.isSymbolicLink()) && patterns.some((r) => r.test(e.name)))
    .map((e) => path.join(dir, e.name));
}
export function resolveHomePath(home: string, p: string): string {
  const v = p.trim();
  if (v === "~") return home;
  if (v.startsWith("~/") || v.startsWith("~\\")) return path.join(home, v.slice(2));
  return v;
}
function envTrim(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}
export function homePaths(home: string) {
  const j = (...p: string[]) => path.join(home, ...p);
  const at = (bases: string[], ...p: string[]) => bases.map((b) => path.join(b, ...p));
  const flatAt = (bases: string[], names: string[]) => uniqPaths(bases.flatMap((b) => names.map((n) => path.join(b, n))));
  const env = envTrim;
  const codeBases = [
    j("AppData", "Roaming", "Code"), j("AppData", "Roaming", "Code - Insiders"),
    j("Library", "Application Support", "Code"), j("Library", "Application Support", "Code - Insiders"),
    j(".config", "Code"), j(".config", "Code - Insiders"),
  ];
  const userDataDirs = uniqPaths([...at(codeBases, "User"), j(".vscode-server", "data", "User"), j(".vscode-server-insiders", "data", "User")]);
  const gs = (id: string) => at(userDataDirs, "globalStorage", id);
  const agentsDir = j(".agents");
  const agentsSkills = path.join(agentsDir, "skills");
  const settings = (bases: string[]) => uniqPaths(bases.flatMap((b) => ["mcp_settings.json", "cline_mcp_settings.json"].map((f) => path.join(b, "settings", f))));
  const modes = (bases: string[], legacy = false) => uniqPaths(bases.flatMap((b) => ["custom_modes.yaml", "custom_modes.json", ...(legacy ? ["cline_custom_modes.json"] : [])].map((f) => path.join(b, "settings", f))));
  const clineDir = env("CLINE_DIR") ?? j(".cline");
  const clineDataDir = env("CLINE_DATA_DIR") ?? path.join(clineDir, "data");
  const clineBases = gs("saoudrizwan.claude-dev");
  const clineSessionsDir = env("CLINE_SESSION_DATA_DIR") ?? path.join(clineDataDir, "sessions");
  const clineDbDir = env("CLINE_DB_DATA_DIR") ?? path.join(clineDataDir, "db");
  const clineProviderPath = env("CLINE_PROVIDER_SETTINGS_PATH");
  const clineMcpPath = env("CLINE_MCP_SETTINGS_PATH");
  const clineDocsDirs = uniqPaths([j("Documents", "Cline"), j("OneDrive", "Documents", "Cline"), ...["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].map(env).filter((v): v is string => !!v).map((v) => path.join(v, "Documents", "Cline"))]);
  const rooBases = uniqPaths(["rooveterinaryinc.roo-cline", "rooveterinaryinc.roo-code", "roovscode.roo-cline", "roovscode.roo-code", "rooveterinaryinc.roo-code-nightly", "roovscode.roo-code-nightly", "RooVeterinaryInc.roo-cline"].flatMap(gs));
  const zooBases = uniqPaths(["zoocodeorganization.zoo-code", "zoocodeorganization.zoo-code-nightly", "ZooCodeOrganization.zoo-code"].flatMap(gs));
  const rooDir = j(".roo");
  const rooModeEntries = readdirSafe(rooDir).filter((e) => e.isDirectory() && (e.name.startsWith("rules-") || e.name.startsWith("skills-")));
  const rooSkills = uniqPaths([path.join(rooDir, "skills"), ...rooModeEntries.filter((e) => e.name.startsWith("skills-")).map((e) => path.join(rooDir, e.name)), agentsSkills]);
  const rooRules = uniqPaths([path.join(rooDir, "rules"), ...rooModeEntries.filter((e) => e.name.startsWith("rules-")).map((e) => path.join(rooDir, e.name))]);
  const rooCommands = [path.join(rooDir, "commands")];
  const xdgData = env("XDG_DATA_HOME") ?? j(".local", "share");
  const xdgConfig = env("XDG_CONFIG_HOME") ?? j(".config");
  const kiloDataDir = path.join(xdgData, "kilo");
  const kiloConfigDirs = uniqPaths([env("KILO_CONFIG_DIR") ?? path.join(xdgConfig, "kilo"), j(".kilo"), j(".kilocode")]);
  const kiloDb = path.join(kiloDataDir, "kilo.db");
  const kiloDbs = uniqPaths([kiloDb, ...listDbCandidates(kiloDataDir, [/^kilo(?:-[a-z0-9._-]+)?\.db$/i, /^opencode(?:-[a-z0-9._-]+)?\.db$/i])]);
  const kiloBases = uniqPaths([...gs("kilocode.kilo-code"), ...gs("kilocode.kilo-code-nightly")]);
  const kiloConfigFiles = flatAt(kiloConfigDirs, ["kilo.jsonc", "kilo.json", "opencode.jsonc", "opencode.json", "config.json"]);
  const kiloModeDirs = uniqPaths(kiloConfigDirs.flatMap((d) => readdirSafe(d).filter((e) => e.isDirectory() && e.name.startsWith("rules-")).map((e) => path.join(d, e.name))));
  const opencodeDataDir = path.join(xdgData, "opencode");
  const opencodeConfigDir = env("OPENCODE_CONFIG_DIR") ?? path.join(xdgConfig, "opencode");
  const opencodeEnvDb = env("OPENCODE_DB");
  const opencodeDb = opencodeEnvDb && opencodeEnvDb !== ":memory:" ? (path.isAbsolute(opencodeEnvDb) ? opencodeEnvDb : path.resolve(opencodeDataDir, opencodeEnvDb)) : path.join(opencodeDataDir, "opencode.db");
  const opencodeDbs = uniqPaths([...(opencodeEnvDb && opencodeEnvDb !== ":memory:" ? [opencodeDb] : []), path.join(opencodeDataDir, "opencode.db"), ...listDbCandidates(opencodeDataDir, [/^opencode(?:-[a-z0-9._-]+)?\.db$/i])]);
  const opencodeConfigFiles = flatAt([opencodeConfigDir], ["opencode.json", "opencode.jsonc", "config.json"]);
  const zcodeRoot = j(".zcode");
  const zcodeCliConfig = path.join(zcodeRoot, "cli", "config.json");
  const zcodeConfig = path.join(zcodeRoot, "v2", "config.json");
  const zcodeProviderConfig = path.join(zcodeRoot, "v2", "provider_config.json");
  const zcodeEnvDb = env("ZCODE_SESSION_DB_PATH") ?? env("ZCODE_SESSION_DB");
  let zcodeDb = path.join(zcodeRoot, "cli", "db", "db.sqlite");
  if (zcodeEnvDb) {
    const resolved = resolveHomePath(home, zcodeEnvDb);
    if (path.isAbsolute(resolved)) zcodeDb = resolved;
  } else {
    const cliCfg = readJson(zcodeCliConfig);
    if (rootIsObj(cliCfg) && rootIsObj(cliCfg.storage) && typeof cliCfg.storage.sessionDbPath === "string") {
      const configured = resolveHomePath(home, cliCfg.storage.sessionDbPath);
      if (path.isAbsolute(configured)) zcodeDb = configured;
    }
  }
  const continueDir = env("CONTINUE_GLOBAL_DIR") ?? j(".continue");
  return {
    home, clineDir, clineDataDir, clineBases,
    clineSecrets: [path.join(clineDataDir, "secrets.json")],
    clineProviders: uniqPaths([...(clineProviderPath ? [clineProviderPath] : []), path.join(clineDataDir, "settings", "providers.json")]),
    clineTaskHistory: uniqPaths([path.join(clineDataDir, "state", "taskHistory.json"), ...at(clineBases, "state", "taskHistory.json")]),
    clineTasks: uniqPaths([path.join(clineDataDir, "tasks"), ...at(clineBases, "tasks")]),
    clineSdkSessions: clineSessionsDir, clineSdkIndex: path.join(clineSessionsDir, "sessions.index.json"), clineSdkDb: path.join(clineDbDir, "sessions.db"),
    clineMcp: uniqPaths([...(clineMcpPath ? [clineMcpPath] : []), path.join(clineDataDir, "settings", "cline_mcp_settings.json"), ...at(clineBases, "settings", "cline_mcp_settings.json")]),
    clineSkills: uniqPaths([path.join(clineDir, "skills"), agentsSkills]),
    clineWorkflows: uniqPaths([path.join(clineDir, "workflows"), j("Cline", "Workflows"), ...clineDocsDirs.map((d) => path.join(d, "Workflows"))]),
    clineRules: uniqPaths([path.join(clineDir, "rules"), j("Cline", "Rules"), ...clineDocsDirs.map((d) => path.join(d, "Rules"))]),
    kiloDb, kiloDbs, kiloMemoryDir: path.join(kiloDataDir, "memory"), kiloBases,
    kiloSecrets: at(kiloBases, "secrets.json"), kiloState: at(kiloBases, "global-state.json"), kiloTasks: uniqPaths(at(kiloBases, "tasks")),
    kiloMcp: uniqPaths([...settings(kiloBases), ...kiloConfigFiles]), kiloModes: modes(kiloBases),
    kiloSkills: uniqPaths([...at(kiloConfigDirs, "skills"), agentsSkills]),
    kiloWorkflows: uniqPaths(at(kiloConfigDirs, "workflows")),
    kiloCommands: uniqPaths(kiloConfigDirs.flatMap((d) => [path.join(d, "command"), path.join(d, "commands")])),
    kiloRules: uniqPaths([...at(kiloConfigDirs, "rules"), ...kiloModeDirs]),
    rooTasks: uniqPaths(at(rooBases, "tasks")), rooBases, rooSecrets: at(rooBases, "secrets.json"), rooState: at(rooBases, "global-state.json"),
    rooMcp: settings(rooBases), rooModes: modes(rooBases, true), rooSkills, rooCommands, rooRules,
    zooTasks: uniqPaths(at(zooBases, "tasks")), zooBases, zooSecrets: at(zooBases, "secrets.json"), zooState: at(zooBases, "global-state.json"),
    zooMcp: settings(zooBases), zooModes: modes(zooBases, true), zooSkills: rooSkills, zooCommands: rooCommands, zooRules: rooRules,
    opencodeDataDir, opencodeDb, opencodeDbs, opencodeAuth: path.join(opencodeDataDir, "auth.json"), opencodeConfigFiles,
    opencodeSkills: uniqPaths([path.join(opencodeConfigDir, "skill"), path.join(opencodeConfigDir, "skills"), agentsSkills]),
    opencodeCommands: [path.join(opencodeConfigDir, "command"), path.join(opencodeConfigDir, "commands")],
    opencodeAgents: [path.join(opencodeConfigDir, "agent"), path.join(opencodeConfigDir, "agents")],
    zcodeDb, zcodeRoot, zcodeProviderConfig, zcodeConfig, zcodeCliConfig,
    zcodeSkills: uniqPaths([path.join(zcodeRoot, "skills"), agentsSkills]),
    zcodeCommands: uniqPaths([path.join(zcodeRoot, "commands"), path.join(agentsDir, "commands")]),
    zcodeAgents: uniqPaths([path.join(zcodeRoot, "agents"), path.join(zcodeRoot, "cli", "agents")]),
    zcodeInstructions: [path.join(zcodeRoot, "AGENTS.md")],
    continueDir, continueSessions: path.join(continueDir, "sessions"), continueConfig: path.join(continueDir, "config.yaml"),
    continueMcpDir: path.join(continueDir, "mcpServers"), continuePrompts: path.join(continueDir, "prompts"), continueRules: path.join(continueDir, "rules"),
  };
}
function parseJsonLoose(raw: string): unknown {
  const text = raw.replace(/^\uFEFF/, "");
  try { return JSON.parse(text); } catch { }
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === "\\") { if (i + 1 < text.length) { out += text[++i]; } continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; continue; }
    out += c;
  }
  out = out.replace(/,\s*([}\]])/g, "$1");
  try { return JSON.parse(out); } catch { return undefined; }
}
export function readJson(p: string): unknown {
  try {
    const stat = fs.statSync(p);
    if (stat.size > 64 * 1024 * 1024) return;
    return parseJsonLoose(fs.readFileSync(p, "utf8"));
  } catch { return; }
}
export function readTextCapped(p: string, cap = MAX_EXTRA_BYTES): string | undefined {
  try {
    const stat = fs.statSync(p);
    if (stat.size > cap * 4) return;
    const raw = fs.readFileSync(p, "utf8");
    return raw.length > cap * 4 ? raw.slice(0, cap * 4) : raw;
  } catch { return; }
}
export function walkFilesRecursive(dir: string, suffixes: string[], cap: number, maxDepth = 6, skipTop: string[] = []): string[] {
  const out: string[] = [];
  const walk = (current: string, depth: number): void => {
    if (out.length >= cap || depth > maxDepth) return;
    const entries = readdirSafe(current).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= cap) return;
      if (e.name.startsWith(".") && e.name !== ".continue") continue;
      const full = path.join(current, e.name);
      if (e.isDirectory()) { if (depth > 0 || !skipTop.includes(e.name)) walk(full, depth + 1); }
      else if (e.isFile() && suffixes.some((s) => e.name.endsWith(s))) out.push(full);
    }
  };
  walk(dir, 0);
  return out;
}
export type HomePaths = ReturnType<typeof homePaths>;