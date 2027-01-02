import { TOOL_PARAM_SPECS } from "./tool-specs.js";
import { tools, type ToolContext, type ToolFn, type ToolResult } from "./tools.js";
export interface ToolRoute {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  invoke: ToolFn;
  when: string[];
  cost: number;
}
const TOOL_COSTS: Record<string, number> = {
  "file.read": 1,
  "file.grep": 2,
  "file.glob": 1,
  "syms.context": 2,
  lsp: 1,
  "web.fetch": 3,
  "web.search": 3,
  "file.edit": 5,
  "file.write": 5,
  "shell.run": 8,
  "shell.backgroundRun": 8,
  "shell.check": 1,
  "shell.write": 2,
  "shell.kill": 1,
  "browser.navigate": 6,
  "browser.click": 4,
  "browser.type": 4,
  "browser.screenshot": 5,
  "browser.evaluate": 6,
  "browser.readDom": 4,
  "browser.readPage": 4,
  "browser.runCode": 8,
  "browser.drag": 4,
  "browser.dialog": 2,
  "browser.hover": 2,
  "browser.scroll": 2,
  "browser.waitFor": 3,
  "browser.console": 2,
  "browser.network": 2,
  "browser.domSnapshot": 3,
  "browser.tab": 3,
  "browser.intercept": 2,
  "browser.unintercept": 1,
  "browser.close": 1,
  "notebook.read": 2,
  "notebook.editCell": 5,
  "notebook.addCell": 5,
  "notebook.deleteCell": 5,
  "notebook.execute": 10,
  "mcp.call": 6,
  "mcp.create": 4,
  "mcp.remove": 2,
  "mcp.toggle": 2,
  "mcp.resources/list": 2,
  "mcp.resources/read": 3,
  "mcp.prompts/list": 2,
  "mcp.prompts/get": 3,
  "todo.write": 1,
  "hooks.list": 1,
  "hooks.create": 2,
  "hooks.update": 2,
  "hooks.delete": 2,
  "subagent.spawn": 50,
  "subagent.askParent": 1,
  handoff: 5,
  "clarification.askUser": 1,
  "mode.switch": 1,
  skill: 2,
  memory: 2,
  "checkpoint.revert": 5,
  "checkpoint.list": 1,
  "checkpoint.compare": 2,
  "context.retrieve": 2,
  "tool.search": 1,
  "session.exportTrace": 1,
};
function costFor(name: string): number {
  if (name in TOOL_COSTS) return TOOL_COSTS[name];
  if (name.startsWith("browser.")) return 4;
  if (name.startsWith("mcp.")) return 4;
  if (name.startsWith("shell.")) return 5;
  if (name.startsWith("file.")) return 3;
  if (name.startsWith("notebook.")) return 4;
  if (name.startsWith("hooks.")) return 2;
  return 3;
}
function whenFor(name: string): string[] {
  if (name.startsWith("shell.")) return ["shell-approved"];
  if (name === "file.edit" || name === "file.write") return ["code-mode"];
  if (name.startsWith("browser.")) return ["browser-available"];
  if (name.startsWith("mcp.")) return ["mcp-available"];
  if (name === "notebook.execute") return ["notebook-available"];
  if (name === "subagent.spawn") return ["delegation"];
  return [];
}
export function buildToolRoutes(): ToolRoute[] {
  const names = new Set<string>([...Object.keys(TOOL_PARAM_SPECS), ...Object.keys(tools)]);
  const routes: ToolRoute[] = [];
  for (const name of names) {
    const spec = TOOL_PARAM_SPECS[name];
    const entry = tools[name];
    if (!spec && !entry) continue;
    const invoke = entry?.fn ?? coreStub(name);
    routes.push({
      name,
      description: entry?.description ?? spec?.description ?? name,
      parameters: spec?.parameters ?? { type: "object", properties: {}, additionalProperties: true },
      invoke,
      when: entry ? whenFor(name) : ["agent-core"],
      cost: costFor(name),
    });
  }
  routes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return routes;
}
function coreStub(name: string): ToolFn {
  return async () => ({ ok: false, output: `'${name}' is dispatched by the agent core, not the tool table` });
}
let cachedRoutes: ToolRoute[] | undefined;
let cachedRouteMap: Map<string, ToolRoute> | undefined;
export function getToolRoutes(): ToolRoute[] {
  if (!cachedRoutes) {
    cachedRoutes = buildToolRoutes();
    cachedRouteMap = new Map(cachedRoutes.map((r) => [r.name, r]));
  }
  return cachedRoutes;
}
export async function dispatchTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  getToolRoutes();
  const route = cachedRouteMap!.get(name);
  if (route) return route.invoke(args, ctx);
  const fallback = tools[name];
  if (!fallback) return { ok: false, output: `Unknown tool '${name}'` };
  return fallback.fn(args, ctx);
}
export function toolRouteNames(): string[] {
  return getToolRoutes().map((r) => r.name);
}