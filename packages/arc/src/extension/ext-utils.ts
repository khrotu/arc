import * as vscode from "vscode";
import { createHash } from "node:crypto";
import {
  type Agent, type ChatMessage, type HostMsg, type LiveChat, type McpAggregator, type ProcessStep, type TurnStatRecord,
} from "@arc/host";
interface McpScoreInput {
  server?: unknown;
  name?: unknown;
  id?: unknown;
  title?: unknown;
  description?: unknown;
  packages?: readonly unknown[];
  remotes?: readonly unknown[];
  _meta?: Record<string, { status?: unknown } | undefined>;
}
export type Session = {
  id: string;
  panel?: vscode.WebviewPanel;
  view?: vscode.WebviewView;
  agent: Agent;
  agentReady?: Promise<Agent | undefined>;
  steps: ProcessStep[];
  messages: ChatMessage[];
  gen?: number;
  panelReady?: boolean;
  pendingUi?: Extract<HostMsg, { type: "ui/showSettings" | "ui/showSearch" }>;
  live: LiveChat;
  reviewing: Set<string>;
  liveTurn?: { userMsgId: string | null; startTs: number; turnStarted: boolean; firstTokenTs?: number; endTs?: number; prompt: number; completion: number; thinking: number; cost: number; costIn: number; costOut: number };
};
export function releaseNotesUrl(version: string): string {
  return `http://khrotu.org/arc/changelog#v${version.replace(/\./g, "-")}`;
}
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}
export { stripHiddenMessages } from "@arc/host/chat/chat";
export const MCP_HEADERS_PREFIX = "arc.mcpHeaders.";
export function mcpSecretKey(root: string, name: string): string {
  return `${MCP_HEADERS_PREFIX}${createHash("sha256").update(root + "\0" + name).digest("hex")}`;
}
export function mcpOAuthSecretKey(root: string, name: string): string {
  return `${mcpSecretKey(root, name)}.oauth`;
}
export function scoreMcpServer(item: unknown, ql: string): number {
  const s = ((item as McpScoreInput | undefined)?.server ?? item) as McpScoreInput;
  const id = String(s?.name ?? s?.id ?? "");
  const name = String(s?.name ?? "");
  const title = String(s?.title ?? name);
  const desc = String(s?.description ?? "");
  const serverPart = id.split("/").slice(1).join("/");
  const ns = id.split("/")[0] ?? "";
  const official = (item as McpScoreInput)?._meta?.["io.modelcontextprotocol.registry/official"]?.status === "active";
  const hasPkg = (s?.packages?.length ?? 0) > 0;
  const hasRemote = (s?.remotes?.length ?? 0) > 0;
  if (!ql) {
    return (official ? 100 : 0) + (hasPkg ? 20 : 0) + (hasRemote ? 10 : 0);
  }
  const idL = id.toLowerCase();
  const nameL = name.toLowerCase();
  const titleL = title.toLowerCase();
  const descL = desc.toLowerCase();
  const serverL = serverPart.toLowerCase();
  let score = 0;
  if (idL === ql) score += 1000;
  if (serverL === ql) score += 950;
  if (nameL === ql || titleL === ql) score += 900;
  const nameTokens = nameL.split(/[^a-z0-9]+/).filter(Boolean);
  if (nameTokens.includes(ql)) score += 700;
  if (titleL.startsWith(ql)) score += 500;
  if (nameL.startsWith(ql)) score += 450;
  if (serverL.startsWith(ql)) score += 400;
  if (serverL.includes(ql)) score += 300;
  if (titleL.includes(ql)) score += 250;
  if (nameL.includes(ql)) score += 200;
  if (descL.includes(ql)) score += 60;
  const nsL = ns.toLowerCase();
  if (nsL.includes(ql) && !(ns.startsWith("io.github.") && ns !== "io.github.github")) score += 350;
  const matchedByText = serverL.includes(ql) || titleL.includes(ql) || nameL.includes(ql) || descL.includes(ql);
  if (!matchedByText && ns.startsWith("io.github.") && ns !== "io.github.github") score -= 120;
  if (official) score += 120;
  if (hasPkg) score += 15;
  if (hasRemote) score += 8;
  return score;
}
export function registerCommand<T extends unknown[]>(context: vscode.ExtensionContext, command: string, cb: (...args: T) => unknown): void {
  context.subscriptions.push(vscode.commands.registerCommand(command, cb));
}
function concatHunks(hunks: { added: boolean; removed: boolean; value: string }[], keep: (h: { added: boolean; removed: boolean }) => boolean): string {
  let out = "";
  for (const h of hunks) {
    if (keep(h)) out += h.value ?? "";
  }
  return out;
}
export function buildBeforeContentFromHunks(hunks: { added: boolean; removed: boolean; value: string }[]): string {
  return concatHunks(hunks, (h) => !(h.added && !h.removed));
}
export function buildAfterContentFromHunks(hunks: { added: boolean; removed: boolean; value: string }[]): string {
  return concatHunks(hunks, (h) => !(h.removed && !h.added));
}
export function findDiffTab(beforeUri: vscode.Uri, afterUri: vscode.Uri): vscode.Tab | undefined {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (input instanceof vscode.TabInputTextDiff
        && input.original.toString() === beforeUri.toString()
        && input.modified.toString() === afterUri.toString()) {
        return tab;
      }
    }
  }
  return;
}
export function classifyError(message: string): "timeout" | "rate_limit" | "auth" | "provider" | "malformed" | "network" | "aborted" | undefined {
  const m = message.toLowerCase();
  if (m.includes("timeout") || m.includes("timed out") || m.includes("etimedout") || m.includes("esockettimedout")) return "timeout";
  if (m.includes("429") || m.includes("rate limit") || m.includes("too many requests")) return "rate_limit";
  if (m.includes("401") || m.includes("403") || m.includes("unauthorized") || m.includes("forbidden") || m.includes("authentication")) return "auth";
  if (m.includes("abort") || m.includes("cancel")) return "aborted";
  if (m.includes("fetch failed") || m.includes("econnrefused") || m.includes("enotfound") || m.includes("network")) return "network";
  if (m.includes("parse") || m.includes("malformed") || m.includes("unexpected token") || m.includes("json")) return "malformed";
  if (m.includes("500") || m.includes("502") || m.includes("503")) return "provider";
  return;
}
export function secureSetting<T>(key: string, fallback: T): T {
  const inspected = vscode.workspace.getConfiguration().inspect<T>(key);
  return inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue ?? inspected?.defaultValue ?? fallback;
}
export function resolveProxy(kind: "url" | "providerUrl" | "webUrl" | "shellUrl"): string | undefined {
  const fallback = secureSetting<string>("arc.proxy.url", "") || undefined;
  if (kind === "url") return fallback;
  const specific = secureSetting<string>(`arc.proxy.${kind}`, "") || undefined;
  return specific || fallback;
}
export function softFail(agent: Agent, beforeSteps: number, currentSteps: number): boolean {
  if (currentSteps > beforeSteps) return false;
  const msgs = agent.getMessages() as ChatMessage[];
  const last = [...msgs].reverse().find((m) => m.role === "assistant");
  const content = typeof last?.content === "string" ? last.content.trim() : "";
  return content.length === 0;
}
export function toolCategory(name: string): string {
  const prefix = name.split(".")[0];
  if (prefix === "lsp" || prefix === "syms") return "Code intelligence";
  if (name === "todo.write" || prefix === "checkpoint" || name === "session.exportTrace" || name === "context.retrieve") return "Session";
  if (name === "handoff" || name === "clarification.askUser") return "Communication";
  if (name === "subagent.spawn" || name === "mode.switch") return "Orchestration";
  if (prefix === "hooks") return "Hooks";
  switch (prefix) {
    case "file": return "File";
    case "shell": return "Shell";
    case "browser": return "Browser";
    case "web": return "Web";
    case "mcp": return "MCP";
    case "memory": return "Memory";
    case "skill": return "Skills";
    case "notebook": return "Notebook";
    default: return "Other";
  }
}
export function agentContextFromTranscript(msgs: ChatMessage[]): ChatMessage[] {
  let start = 0;
  while (start < msgs.length && msgs[start].role === "system") start++;
  let lastSummary = -1;
  for (let i = start; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "system" && typeof m.content === "string" && m.content.startsWith("## Compaction summary of")) {
      lastSummary = i;
    }
  }
  if (lastSummary < 0) return msgs.slice(start);
  const preserved = msgs.slice(start, lastSummary).filter((m) => m.noCompact);
  return [...preserved, ...msgs.slice(lastSummary)];
}
export function providerIdentityKey(p: { kind: string; baseUrl?: string }): string | undefined {
  const base = (p.baseUrl || "").trim().replace(/\/$/, "").toLowerCase();
  if (!base) return;
  return `${p.kind}|${base}`;
}
export function sessionSnapshot(session: Session, turnStats: Record<string, TurnStatRecord>): HostMsg {
  const { id, messages, steps, live, liveTurn } = session;
  if (live.turnId && liveTurn?.userMsgId) {
    const { userMsgId, turnStarted, ...stats } = liveTurn;
    if (turnStarted) turnStats = { ...turnStats, [userMsgId]: stats };
  }
  return { type: "session/replaceState", sessionId: id, messages, steps, turnStats, live };
}
export function broadcast(session: Session, msg: HostMsg) {
  const { live, view, panel } = session;
  switch (msg.type) {
    case "session/preparing": live.preparing = msg.text; break;
    case "session/turnStart":
      live.preparing = undefined;
      live.turnId = msg.turnId;
      live.partial = undefined;
      live.stopped = false;
      live.error = undefined;
      break;
    case "session/turnEnd":
      live.preparing = undefined;
      live.turnId = undefined;
      live.partial = undefined;
      live.stopped = msg.stopped;
      if (msg.stopped) live.question = undefined;
      break;
    case "session/message":
      if (msg.message.role === "user") live.preparing = undefined;
      if (msg.message.id === live.partial?.id) live.partial = undefined;
      break;
    case "session/queue": live.queued = msg.queued; break;
    case "todo/update": live.todos = msg.items; break;
    case "session/clarification": live.question = msg; break;
    case "session/answered": live.question = undefined; break;
    case "approval/request": live.approvals.push(msg); break;
    case "approval/resolved": live.approvals = live.approvals.filter((a) => a.id !== msg.id); break;
    case "error": live.error = msg; break;
  }
  const alert = msg.type === "approval/request" || msg.type === "session/turnEnd" || msg.type === "error";
  const panelFirst = panel?.active || !view?.visible;
  view?.webview.postMessage(alert && panel && panelFirst ? { ...msg, silent: true } : msg);
  panel?.webview.postMessage(alert && view && !panelFirst ? { ...msg, silent: true } : msg);
}
export function sendMcpList(mcp: McpAggregator, webview: vscode.Webview): void {
  const list = mcp.listServers().map((s) => ({ name: s.name, enabled: s.enabled, transport: s.transport.type, toolCount: s.tools.length, status: s.status, oauth: s.transport.type !== "stdio" && s.transport.auth === "oauth" }));
  webview.postMessage({ type: "mcp/list", servers: list });
}
export function roughMessageSize(v: unknown): number {
  const seen = new WeakSet<object>();
  const size = (value: unknown): number => {
    if (typeof value === "string") return value.length;
    if (typeof value === "number" || typeof value === "boolean") return 8;
    if (value && typeof value === "object") {
      if (seen.has(value)) return 0;
      seen.add(value);
      if (Array.isArray(value)) {
        let n = 0;
        for (const x of value) n += size(x);
        return n;
      }
      let n = 0;
      for (const k in value as Record<string, unknown>) n += k.length + size((value as Record<string, unknown>)[k]);
      return n;
    }
    return 0;
  };
  return size(v);
}
export function safeTransportSummary(t: import("@arc/host").McpTransport): Record<string, unknown> {
  if (t.type === "http" || t.type === "sse") {
    return { type: t.type, url: t.url, hasHeaders: !!t.headers && Object.keys(t.headers).length > 0, auth: t.auth === "oauth" ? "oauth" : undefined };
  }
  return { type: "stdio", command: t.command, hasArgs: !!t.args?.length, hasEnv: !!t.env && Object.keys(t.env).length > 0 };
}
export function interpolateMcpEnv(t: import("@arc/host").McpTransport): import("@arc/host").McpTransport {
  const sub = (v: string) => v.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => process.env[name] ?? "");
  if (t.type === "http" || t.type === "sse") {
    const headers = t.headers ? Object.fromEntries(Object.entries(t.headers).map(([k, v]) => [k, sub(v)])) : undefined;
    return { ...t, url: sub(t.url), headers };
  }
  return {
    ...t,
    command: sub(t.command),
    args: t.args?.map(sub),
    env: t.env ? Object.fromEntries(Object.entries(t.env).map(([k, v]) => [k, sub(v)])) : undefined,
    ...(t.cwd ? { cwd: sub(t.cwd) } : {}),
  };
}
export function parseDirectProcessCommand(command: string): { executable: string; args: string[] } | undefined {
  const tokens: string[] = [];
  let index = 0;
  while (index < command.length) {
    while (/\s/.test(command[index] ?? "")) index++;
    if (index >= command.length) break;
    let quote = "";
    let token = "";
    let quoted = false;
    while (index < command.length) {
      const character = command[index++];
      if (quote) {
        if (character === quote) { quote = ""; continue; }
        if (character === "\\" && quote === "\"" && index < command.length && (command[index] === "\\" || command[index] === "\"")) token += command[index++];
        else token += character;
        continue;
      }
      if (character === "\"" || character === "'") { quote = character; quoted = true; continue; }
      if (/\s/.test(character)) break;
      if ("|&;<>()`$".includes(character)) return;
      token += character;
    }
    if (quote || (!token && !quoted)) return;
    tokens.push(token);
  }
  return tokens.length ? { executable: tokens[0], args: tokens.slice(1) } : undefined;
}
export function extractTitle(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const boldLine = text.match(/^(?:\*\*|__)([^\n]+?)(?:\*\*|__)\s*$/m);
  if (boldLine) {
    const t = boldLine[1].trim();
    if (t && !/^here are/i.test(t)) return t;
  }
  const boldMatch = text.match(/\*[ \t]+\*?\*?([^*\n]+)\*?\*?/);
  if (boldMatch) return boldMatch[1].replace(/\*+$/, "").trim() || null;
  const lineMatch = text.match(/^([^\n*]+)/m);
  if (lineMatch && !/^here are/i.test(lineMatch[1])) {
    return lineMatch[1].replace(/^#+\s*/, "").trim() || null;
  }
  return null;
}