import type { ImportExtraKind, ImportAgentSummary, ImportMcpServer, ImportSkill, ImportMemory, ImportRule, ImportMode, ImportPrompt } from "./types.js";
const GROUP_TO_ARC_TOOLS: Record<string, string[]> = {
  read: ["file.read", "file.glob", "file.grep"],
  edit: ["file.read", "file.write", "file.edit"],
  command: ["shell.run"], browser: ["browser.navigate", "web.fetch", "web.search"],
  mcp: ["mcp.call"], modes: ["subagent.spawn"], memories: ["todo.write"],
};
export function groupsToAllowedTools(groups: string[]): string[] {
  const out = new Set<string>();
  for (const g of groups) {
    const mapped = Object.prototype.hasOwnProperty.call(GROUP_TO_ARC_TOOLS, g)
      ? GROUP_TO_ARC_TOOLS[g]
      : Object.prototype.hasOwnProperty.call(GROUP_TO_ARC_TOOLS, g.toLowerCase())
        ? GROUP_TO_ARC_TOOLS[g.toLowerCase()]
        : undefined;
    if (mapped) for (const t of mapped) out.add(t);
  }
  if (!out.size) for (const t of ["file.read", "file.glob", "file.grep"]) out.add(t);
  return [...out];
}
export function listAgentExtras(summary: ImportAgentSummary, kind: ImportExtraKind): { key: string; label: string; preview: string }[] {
  switch (kind) {
    case "mcp": return summary.mcpServers.map((s) => ({ key: `mcp:${s.name}`, label: `MCP ${s.name}`, preview: s.transport.type === "stdio" ? (s.transport as { command: string }).command : (s.transport as { url: string }).url }));
    case "skill": return summary.skills.map((s) => ({ key: `skill:${s.name}`, label: `Skill ${s.name}`, preview: s.description.slice(0, 80) }));
    case "memory": return summary.memories.map((m, i) => ({ key: `memory:${i}:${m.category}`, label: `Memory ${m.category}`, preview: m.content.slice(0, 80) }));
    case "rule": return summary.rules.map((r) => ({ key: `rule:${r.name}`, label: `Rule ${r.name}`, preview: r.body.slice(0, 80).replace(/\n/g, " ") }));
    case "mode": return summary.modes.map((m) => ({ key: `mode:${m.slug}`, label: `Mode ${m.slug}`, preview: m.name }));
    case "prompt": return summary.prompts.map((s) => ({ key: `prompt:${s.name}`, label: `Prompt ${s.name}`, preview: s.content.slice(0, 80).replace(/\n/g, " ") }));
  }
}
export async function importAgentExtras(summaries: ImportAgentSummary[], agent: string, kind: ImportExtraKind, keys: string[]): Promise<{ mcp: ImportMcpServer[]; skills: ImportSkill[]; memories: ImportMemory[]; rules: ImportRule[]; modes: ImportMode[]; prompts: ImportPrompt[] }> {
  const summary = summaries.find((s) => s.agent === agent);
  const empty = { mcp: [] as ImportMcpServer[], skills: [] as ImportSkill[], memories: [] as ImportMemory[], rules: [] as ImportRule[], modes: [] as ImportMode[], prompts: [] as ImportPrompt[] };
  if (!summary) return empty;
  const wanted = new Set(keys);
  if (kind === "mcp") empty.mcp = summary.mcpServers.filter((s) => wanted.has(`mcp:${s.name}`) || wanted.has(s.name));
  else if (kind === "skill") empty.skills = summary.skills.filter((s) => wanted.has(`skill:${s.name}`) || wanted.has(s.name));
  else if (kind === "memory") empty.memories = summary.memories.filter((m, i) => wanted.has(`memory:${i}:${m.category}`) || wanted.has(`memory:${m.category}`) || wanted.has(m.category) || wanted.has(String(i)));
  else if (kind === "rule") empty.rules = summary.rules.filter((r) => wanted.has(`rule:${r.name}`) || wanted.has(r.name));
  else if (kind === "mode") empty.modes = summary.modes.filter((m) => wanted.has(`mode:${m.slug}`) || wanted.has(m.slug));
  else if (kind === "prompt") empty.prompts = summary.prompts.filter((s) => wanted.has(`prompt:${s.name}`) || wanted.has(s.name));
  return empty;
}