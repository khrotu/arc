import type { ImportMcpServer } from "./types.js";
import { pickStr, rootIsObj } from "./common.js";
import { readJson } from "./paths.js";
function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!rootIsObj(v)) return undefined;
  const entries = Object.entries(v)
    .filter(([, vv]) => typeof vv === "string" || typeof vv === "number" || typeof vv === "boolean")
    .map(([kk, vv]) => [kk, String(vv)] as [string, string]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function mcpServerFromRecord(name: string, o: Record<string, unknown>, source: string): ImportMcpServer | undefined {
  if (!name.trim() || !o || typeof o !== "object") return;
  const enabled = o.disabled !== true && o.enabled !== false;
  const nested = rootIsObj(o.transport) ? o.transport : undefined;
  const transportType = typeof o.type === "string" ? o.type.toLowerCase() : typeof o.transportType === "string" ? String(o.transportType).toLowerCase() : nested && typeof nested.type === "string" ? nested.type.toLowerCase() : undefined;
  const getStr = (k: string): string | undefined => pickStr(o, k) ?? (nested ? pickStr(nested, k) : undefined);
  const cmdRec = rootIsObj(o.command) ? o.command : undefined;
  const getCmd = (): { command: string; args?: string[] } | undefined => {
    if (cmdRec && typeof cmdRec.command === "string") {
      const arr = Array.isArray(cmdRec.args) ? cmdRec.args.map(String) : undefined;
      return { command: cmdRec.command, ...(arr?.length ? { args: arr } : {}) };
    }
    const direct = o.command ?? nested?.command;
    if (typeof direct === "string" && direct) return { command: direct };
    if (Array.isArray(direct) && direct.length) return { command: String(direct[0]), args: direct.slice(1).map(String) };
    return;
  };
  const cmd = getCmd();
  const url = getStr("url");
  if (cmd?.command) {
    const rawArgs = (o.args ?? nested?.args ?? cmdRec?.args) as unknown;
    const args = cmd.args ?? (Array.isArray(rawArgs) ? rawArgs.map(String) : typeof rawArgs === "string" && rawArgs ? [rawArgs] : undefined);
    const env = stringRecord(o.env ?? o.environment ?? o.environmentVariables ?? nested?.env ?? nested?.environment ?? cmdRec?.env ?? cmdRec?.environment);
    const cwd = getStr("cwd") ?? (typeof cmdRec?.cwd === "string" ? cmdRec.cwd : undefined);
    return { name, transport: { type: "stdio", command: cmd.command, ...(args?.length ? { args } : {}), ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) }, enabled, source };
  }
  if (url) {
    const req = rootIsObj(o.requestOptions) ? o.requestOptions : undefined;
    const rawHeaders = (o.headers ?? nested?.headers ?? req?.headers ?? cmdRec?.headers) as unknown;
    const headers = stringRecord(rawHeaders);
    const t = transportType === "sse" ? "sse" as const : "http" as const;
    return { name, transport: { type: t, url, ...(headers ? { headers } : {}) }, enabled, source };
  }
  return undefined;
}
export function normalizeMcpServers(root: unknown, source: string): ImportMcpServer[] {
  const out: ImportMcpServer[] = [];
  const rec = rootIsObj(root) ? root : undefined;
  if (!rec) return out;
  const mcpObj = rootIsObj(rec.mcp) ? rec.mcp : undefined;
  const bareMcp = mcpObj && Object.keys(mcpObj).length > 0 && Object.values(mcpObj).every((v) => rootIsObj(v)) && !("servers" in mcpObj) ? mcpObj : undefined;
  const servers = rootIsObj(rec.mcpServers) ? rec.mcpServers : rootIsObj(mcpObj?.servers) ? mcpObj!.servers as Record<string, unknown> : bareMcp ?? (rootIsObj(rec.servers) ? rec.servers : undefined);
  if (!servers) return out;
  for (const [name, v] of Object.entries(servers)) {
    if (!rootIsObj(v)) continue;
    const server = mcpServerFromRecord(name, v, source);
    if (server) out.push(server);
  }
  return out;
}
export function appendMcpDedup(out: ImportMcpServer[], servers: ImportMcpServer[]) {
  for (const s of servers) {
    if (!out.some((e) => e.name === s.name)) out.push(s);
  }
}
export function collectMcpFile(out: ImportMcpServer[], filePath: string) {
  const root = readJson(filePath);
  if (!root) return;
  appendMcpDedup(out, normalizeMcpServers(root, filePath));
}
export function convertContinueMcpValue(value: unknown, source: string, fallbackName?: string): ImportMcpServer[] {
  const out: ImportMcpServer[] = [];
  const add = (s: ImportMcpServer | undefined) => { if (s && !out.some((e) => e.name === s.name)) out.push(s); };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!rootIsObj(item)) continue;
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : fallbackName ?? "";
      if (!name) continue;
      add(mcpServerFromRecord(name, item, source));
    }
    return out;
  }
  if (!rootIsObj(value)) return out;
  const direct = normalizeMcpServers(value, source);
  if (direct.length) return direct;
  if (typeof value.command === "string" || Array.isArray(value.command) || typeof value.url === "string") {
    const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : fallbackName ?? "";
    if (name) add(mcpServerFromRecord(name, value, source));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    if (!rootIsObj(v)) continue;
    if (typeof v.command === "string" || Array.isArray(v.command) || typeof v.url === "string") add(mcpServerFromRecord(k, v, source));
  }
  return out;
}