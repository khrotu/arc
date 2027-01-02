import { createHash } from "node:crypto";
import type { ToolSpec } from "../providers/transport.js";
type JsonSchema = Record<string, unknown>;
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const str = (description: string): JsonSchema => ({ type: "string", description });
const num = (description: string): JsonSchema => ({ type: "number", description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const enumStr = (values: string[], description: string): JsonSchema => ({ type: "string", enum: values, description });
const TAB_ID = "Tab id (default active).";
const NB_PATH = "Workspace-relative .ipynb path.";
export const TOOL_PARAM_SPECS: Record<string, { description: string; parameters: JsonSchema }> = {
  "file.read": {
    description: "Read a workspace file. Text returns content (4MB cap, use offset/limit); images return vision (8MB); PDFs return text (8MB, truncated).",
    parameters: obj({
      path: str("Workspace-relative path."),
      offset: num("Start line (1-based)."),
      limit: num("Max lines."),
    }, ["path"]),
  },
  "file.edit": {
    description: "Edit files by exact text replacement. Single: path+search+replace. Batch: `edits` (atomic, max 20 edits across 10 files). `search` is the exact text to find; keep it to the smallest snippet that matches exactly once. Whitespace drift (indent, CRLF, trailing spaces) is tolerated; ambiguous matches fail unless replaceAll is true. An empty `replace` deletes the match. The result returns the changed lines.",
    parameters: obj({
      path: str("Workspace-relative path (single mode; omit with `edits`)."),
      search: str("Exact text to find (smallest unique snippet). Ambiguous matches fail: add context or set replaceAll."),
      replace: str("Replacement text (empty string deletes the match)."),
      replaceAll: bool("Replace every match instead of requiring a unique match (single mode)."),
      edits: {
        type: "array",
        description: "Atomic batch: all edits succeed or no file changes.",
        items: obj({
          file: str("Workspace-relative path."),
          search: str("Exact unique text to find."),
          replace: str("Replacement text (empty string deletes the match)."),
          replaceAll: bool("Replace every match of this edit."),
        }, ["file", "search", "replace"]),
      },
      runAfter: str("Optional shell command after the edit (e.g. 'pnpm build')."),
    }, []),
  },
  "file.write": {
    description: "Create or overwrite a file.",
    parameters: obj({
      path: str("Workspace-relative path."),
      content: str("Full file contents."),
      runAfter: str("Optional shell command after writing (e.g. 'pnpm test')."),
    }, ["path", "content"]),
  },
  "file.grep": {
    description: "Search workspace files with a regex pattern.",
    parameters: obj({
      pattern: str("Regex pattern."),
      include: str("Optional file filter (e.g. '*.ts')."),
    }, ["pattern"]),
  },
  "file.glob": {
    description: "Find files by glob pattern.",
    parameters: obj({
      pattern: str("Glob pattern (e.g. '**/*.ts')."),
    }, ["pattern"]),
  },
  "shell.run": {
    description: "Run a shell command in the workspace (subject to approval). Default timeout 300s; on timeout the process moves to the background and returns an id. Long output keeps start and end.",
    parameters: obj({
      command: str("Command line to run."),
      cwd: str("Working directory (default workspace root)."),
      timeout: num("Seconds before timeout (default 300; -1 = no limit). On timeout the process keeps running in the background."),
      untilSuccess: bool("Repeat until exit 0 (condition wait; uses interval/timeout)."),
      interval: num("Seconds between polls for untilSuccess (default 1)."),
    }, ["command"]),
  },
  "shell.backgroundRun": {
    description: "Start a long-running command in the background.",
    parameters: obj({
      command: str("Command line to run."),
      cwd: str("Working directory (default workspace root)."),
    }, ["command"]),
  },
  "shell.check": {
    description: "Poll output/status of a background process; prefer one waitForExit over repeated polls.",
    parameters: obj({
      id: str("Id returned by a background command."),
      waitForExit: bool("Block until exit."),
      timeout: num("Max seconds to wait (default 3600)."),
    }, ["id"]),
  },
  "shell.write": {
    description: "Send stdin to a background process. Use shell.kill to stop servers.",
    parameters: obj({
      id: str("Background process id."),
      input: str("Text sent verbatim (no control characters)."),
      inputEscaped: str("Escaped input (\\n, \\t, \\\\, \\x03, \\u0003); takes precedence over input."),
    }, ["id"]),
  },
  "shell.kill": {
    description: "Terminate a background process by id.",
    parameters: obj({
      id: str("Background process id."),
    }, ["id"]),
  },
  "lsp": {
    description: "Get LSP diagnostics for the workspace or one file.",
    parameters: obj({
      path: str("Workspace-relative file path."),
    }),
  },
  "todo.write": {
    description: "Replace the live to-do plan. Keep one item in_progress; mark done only after verifying.",
    parameters: obj({
      items: {
        type: "array",
        description: "Full to-do list (replaces previous).",
        items: obj({
          id: str("Stable item id."),
          text: str("Step description."),
          state: enumStr(["pending", "in_progress", "done", "skipped", "blocked", "failed"], "Item state."),
        }, ["id", "text", "state"]),
      },
    }, ["items"]),
  },
  "browser.navigate": {
    description: "Navigate the browser to a URL.",
    parameters: obj({ url: str("Absolute URL."), tabId: str(TAB_ID) }, ["url"]),
  },
  "browser.click": {
    description: "Click an element by selector.",
    parameters: obj({ selector: str("CSS selector."), tabId: str(TAB_ID) }, ["selector"]),
  },
  "browser.type": {
    description: "Type text into an element.",
    parameters: obj({ selector: str("CSS selector."), text: str("Text to type."), tabId: str(TAB_ID) }, ["selector", "text"]),
  },
  "browser.screenshot": {
    description: "Capture a screenshot of the current page.",
    parameters: obj({ path: str("Optional output path."), tabId: str(TAB_ID) }),
  },
  "browser.evaluate": {
    description: "Evaluate JavaScript in the page.",
    parameters: obj({ script: str("JavaScript source to run."), tabId: str(TAB_ID) }, ["script"]),
  },
  "browser.readDom": {
    description: "Read the page's accessibility tree.",
    parameters: obj({ tabId: str(TAB_ID) }),
  },
  "browser.close": {
    description: "Close the browser.",
    parameters: obj({}),
  },
  "browser.tab": {
    description: "Manage browser tabs: list them, open one, switch the active tab, or close one.",
    parameters: obj({
      action: enumStr(["list", "new", "switch", "close"], "Tab action (default list)."),
      tabId: str("Tab id for switch/close (see list)."),
      url: str("Optional URL for a new tab to navigate to."),
    }),
  },
  "browser.intercept": {
    description: "Intercept network requests matching a URL glob pattern (e.g. '**/api/**'), to mock a response or block the request entirely. Applies to all tabs.",
    parameters: obj({
      pattern: str("URL glob pattern to match, e.g. '**/api/users' or '**/*.png'."),
      status: num("HTTP status code to respond with when mocking (default 200)."),
      body: str("Response body to return when mocking."),
      contentType: str("Content-Type header for the mocked response (default application/json)."),
      block: bool("If true, aborts matching requests instead of returning a mocked response."),
    }, ["pattern"]),
  },
  "browser.unintercept": {
    description: "Stop intercepting requests matching a previously registered pattern.",
    parameters: obj({ pattern: str("The exact pattern previously passed to browser.intercept.") }, ["pattern"]),
  },
  "web.fetch": {
    description: "Fetch raw text from a URL.",
    parameters: obj({
      url: str("Absolute URL."),
    }, ["url"]),
  },
  "web.search": {
    description: "Search the web for top results.",
    parameters: obj({
      query: str("Search query."),
      count: num("Max results (default 10, max 20)."),
    }, ["query"]),
  },
  "syms.context": {
    description: "One-call code context: whole-token symbol search (case-insensitive, OR) with entry points, callers/callees and code blocks. Use instead of many grep/read calls when exploring unfamiliar code.",
    parameters: obj({
      query: str("Symbol name or keywords ('validateToken'); whole tokens only."),
      maxNodes: num("Max entry symbols, 1-60 (default 20); callers/callees may add nodes."),
      includeCode: bool("Include code blocks (default true)."),
      maxCodeBlocks: num("Max code blocks (default 5)."),
      maxCodeLines: num("Max lines per code block (default 120)."),
    }, ["query"]),
  },
  "mcp.call": {
    description: "Call a tool exposed by a connected MCP server.",
    parameters: obj({
      server: str("MCP server name."),
      tool: str("Tool name on that server."),
      args: { type: "object", description: "Arguments for the tool.", additionalProperties: true },
    }, ["server", "tool"]),
  },
  "mcp.create": {
    description: "Define and register a new MCP server during the session. For stdio servers, provide command + args. For HTTP/SSE servers, provide url.",
    parameters: obj({
      name: str("Unique name for the new server."),
      enabled: bool("Start the server immediately (default true)."),
      transport: {
        type: "object",
        description: "Transport definition.",
        properties: {
          type: enumStr(["stdio", "http"], "Transport type."),
          command: str("stdio: command to spawn."),
          args: { type: "array", items: { type: "string" }, description: "stdio: command arguments." },
          env: { type: "object", additionalProperties: { type: "string" }, description: "stdio: extra env vars." },
          url: str("http: SSE endpoint URL."),
          headers: { type: "object", additionalProperties: { type: "string" }, description: "http: extra headers." },
        },
        required: ["type"],
      },
    }, ["name", "transport"]),
  },
  "mcp.remove": {
    description: "Remove a previously registered MCP server and stop its process.",
    parameters: obj({
      name: str("Name of the server to remove."),
    }, ["name"]),
  },
  "mcp.toggle": {
    description: "Enable or disable a registered MCP server without removing it.",
    parameters: obj({
      name: str("Name of the server."),
      enabled: bool("True to enable, false to disable."),
    }, ["name", "enabled"]),
  },
  "mcp.resources/list": {
    description: "List resources exposed by a connected MCP server.",
    parameters: obj({
      server: str("MCP server name."),
    }, ["server"]),
  },
  "mcp.resources/read": {
    description: "Read a resource URI from a connected MCP server.",
    parameters: obj({
      server: str("MCP server name."),
      uri: str("Resource URI."),
    }, ["server", "uri"]),
  },
  "mcp.prompts/list": {
    description: "List prompt templates exposed by a connected MCP server.",
    parameters: obj({
      server: str("MCP server name."),
    }, ["server"]),
  },
  "mcp.prompts/get": {
    description: "Fetch a prompt template from a connected MCP server, optionally with arguments.",
    parameters: obj({
      server: str("MCP server name."),
      name: str("Prompt template name."),
      args: { type: "object", description: "Optional template arguments.", additionalProperties: true },
    }, ["server", "name"]),
  },
  "session.exportTrace": {
    description: "Export the session execution timeline (model calls, tool invocations, handoffs, compactions, approvals, subagent spawns, timing, usage). The full trace is archived for context.retrieve; pass path to also write it to a file.",
    parameters: obj({
      path: str("Workspace-relative file path to also write the trace to (e.g. 'trace.md'). Subject to file-write approval."),
    }),
  },
  "checkpoint.revert": {
    description: "Revert files modified during a turn. Use checkpoint.list first to find available turns.",
    parameters: obj({
      index: num("1-based index of the checkpoint to revert to (1 is most recent). Use this OR turnId - not both."),
      turnId: str("Exact turn UUID from checkpoint.list. Use this OR index - not both."),
    }),
  },
  "checkpoint.list": {
    description: "List checkpoint snapshots, most recent first. Index 1 is the newest turn (matches revert/compare indices). Pass limit to widen or since (ISO date) to filter by time.",
    parameters: obj({
      limit: num("Max checkpoints to return (default 25, max 200)."),
      since: str("Only include checkpoints at or after this ISO timestamp (e.g. 2026-08-31 or 2026-08-31T12:00:00Z)."),
    }),
  },
  "checkpoint.compare": {
    description: "Compare two checkpoints and show which files changed between them.",
    parameters: obj({
      indexA: num("1-based index of the first checkpoint."),
      indexB: num("1-based index of the second checkpoint."),
      turnIdA: str("Exact turn UUID of the first checkpoint."),
      turnIdB: str("Exact turn UUID of the second checkpoint."),
    }),
  },
  "subagent.spawn": {
    description: "Spawn subagents for delegated work. Tiers: low < medium < high < max (capability only; pricing separate). Use `batch` for parallel subagents. Tell each what to return (status, summary, files, findings).",
    parameters: obj({
      name: str("Short name (ignored with batch)."),
      instructions: str("What to do (ignored with batch)."),
      tier: enumStr(["low", "medium", "high", "max"], "Tier (default: one below parent)."),
      maxCostPer1mIn: num("Max input USD per 1M tokens."),
      maxCostPer1mOut: num("Max output USD per 1M tokens."),
      modelId: str("Explicit model id."),
      rules: obj({
        blockedCommands: { type: "array", items: { type: "string" }, description: "Commands requiring parent approval." },
        requireApproval: bool("Require parent approval for all shell commands."),
      }),
      batch: {
        type: "array",
        description: "Parallel subagents (max 5); inherit top-level price caps, modelId and rules.",
        items: obj({
          name: str("Short name."),
          instructions: str("What to do."),
          tier: enumStr(["low", "medium", "high", "max"], "Tier override."),
        }, ["name", "instructions"]),
      },
    }, []),
  },
  "subagent.askParent": {
    description: "Ask the parent agent a question (subagents only).",
    parameters: obj({
      question: str("Question."),
      options: { type: "array", items: { type: "string" }, description: "Answer choices." },
    }, ["question"]),
  },
  "handoff": {
    description: "Hand the conversation to another model. Tiers: low < medium < high < max (capability only; pricing separate). Escalate when beyond you; de-escalate for mechanical follow-ups. Conversation, todos, and file context carry over.",
    parameters: obj({
      reason: str("What you tried, what failed, and what the next model should do."),
      direction: enumStr(["escalate", "de-escalate"], "Step tier when `tier` is not set."),
      tier: enumStr(["low", "medium", "high", "max"], "Explicit target tier."),
      maxCostPer1mIn: num("Max input USD per 1M tokens."),
      maxCostPer1mOut: num("Max output USD per 1M tokens."),
    }, ["reason"]),
  },
  "clarification.askUser": {
    description: "Ask the human a question with 2-4 options.",
    parameters: obj({
      question: str("Question."),
      options: { type: "array", items: { type: "string" }, description: "2-4 choices." },
    }, ["question"]),
  },
  "mode.switch": {
    description: "Switch the active agent mode.",
    parameters: obj({
      slug: str("Target mode slug (plan, code, debug, audit, or custom)."),
    }, ["slug"]),
  },
  "skill": {
    description: "Load a skill's instructions and list its scripts, references, and assets.",
    parameters: obj({
      name: str("Skill name from Available Skills."),
    }, ["name"]),
  },
  "memory": {
    description: "Workspace memory: list, add, edit or delete facts, or append a handoff note.",
    parameters: obj({
      action: enumStr(["list", "add", "edit", "delete", "note"], "Action (default list)."),
      index: num("Entry index for edit/delete."),
      content: str("Content or note text."),
      category: str("add category: preferences, architecture, or gotchas."),
      limit: num("Max entries for list (default 20)."),
    }),
  },
  "hooks.list": {
    description: "List the workspace lifecycle hooks.",
    parameters: obj({}),
  },
  "hooks.create": {
    description: "Create a lifecycle hook that runs a shell command when the event fires. Persists to the workspace hooks file; applies to new sessions.",
    parameters: obj({
      event: enumStr(["session.start", "user.submit", "pre.tool", "post.tool", "pre.compact", "post.compact", "pre.handoff", "notification", "stop", "subagent.spawn", "instructions.loaded"], "Event when the hook fires."),
      command: str("Shell command to run."),
      command_windows: str("Windows-only command variant."),
      tool: str("Matcher: only fire for this tool name (pre.tool/post.tool)."),
      mode: str("Matcher: only fire in this mode."),
      tier: enumStr(["low", "medium", "high", "max"], "Matcher: only fire for this model tier."),
      timeout: num("Timeout in seconds (default 10)."),
    }, ["event", "command"]),
  },
  "hooks.update": {
    description: "Update a lifecycle hook by index. Omitted fields keep their current values.",
    parameters: obj({
      index: num("Index from hooks.list."),
      event: enumStr(["session.start", "user.submit", "pre.tool", "post.tool", "pre.compact", "post.compact", "pre.handoff", "notification", "stop", "subagent.spawn", "instructions.loaded"], "Event when the hook fires."),
      command: str("Shell command to run."),
      command_windows: str("Windows-only command variant."),
      tool: str("Matcher: only fire for this tool name."),
      mode: str("Matcher: only fire in this mode."),
      tier: enumStr(["low", "medium", "high", "max"], "Matcher: only fire for this model tier."),
      timeout: num("Timeout in seconds."),
    }, ["index"]),
  },
  "hooks.delete": {
    description: "Delete a lifecycle hook by index.",
    parameters: obj({ index: num("Index from hooks.list.") }, ["index"]),
  },
  "browser.hover": {
    description: "Hover over an element matching a CSS selector.",
    parameters: obj({ selector: str("CSS selector of the element to hover.") }, ["selector"]),
  },
  "browser.scroll": {
    description: "Scroll the page by pixel offset or to an element matching a CSS selector.",
    parameters: obj({
      pixels: num("Pixel offset to scroll (positive = down, negative = up; default 300)."),
      selector: str("Optional CSS selector to scroll into view."),
      tabId: str(TAB_ID),
    }),
  },
  "browser.waitFor": {
    description: "Wait for a selector to appear, a URL to match, or a load state before proceeding.",
    parameters: obj({
      selector: str("CSS selector to wait for."),
      url: str("URL pattern to wait for."),
      state: str("Load state: networkidle, load, or domcontentloaded (default networkidle)."),
      tabId: str(TAB_ID),
    }),
  },
  "browser.console": {
    description: "Read the browser's console log (last 50 entries, log/warn/error).",
    parameters: obj({ tabId: str(TAB_ID) }),
  },
  "browser.network": {
    description: "Read the browser's network request log (last 50 entries with method, status, URL, timing).",
    parameters: obj({ tabId: str(TAB_ID) }),
  },
  "browser.domSnapshot": {
    description: "Get a combined snapshot of the browser's current state including console messages and network requests.",
    parameters: obj({ tabId: str(TAB_ID) }),
  },
  "browser.drag": {
    description: "Drag an element onto another element.",
    parameters: obj({
      from: str("CSS selector of the element to drag."),
      to: str("CSS selector of the drop target."),
      tabId: str(TAB_ID),
    }, ["from", "to"]),
  },
  "browser.dialog": {
    description: "Set how the next browser dialog (alert/confirm/prompt) is handled.",
    parameters: obj({
      accept: bool("Accept the dialog instead of dismissing it (default true)."),
      promptText: str("Text to enter when the dialog is a prompt."),
    }),
  },
  "browser.runCode": {
    description: "Run a Playwright code snippet against the page. The code receives the `page` object.",
    parameters: obj({
      code: str("JavaScript/Playwright snippet to run."),
      tabId: str(TAB_ID),
    }, ["code"]),
  },
  "browser.readPage": {
    description: "Read the plain text content of the current page.",
    parameters: obj({ tabId: str(TAB_ID) }),
  },
  "notebook.read": {
    description: "Read a Jupyter notebook (.ipynb). Without cellIndex, lists every cell (index, type, source preview, whether it has output). With cellIndex, returns that cell's full source and (for code cells) its text/image output.",
    parameters: obj({
      path: str(NB_PATH),
      cellIndex: num("Optional 0-based cell index to read in full."),
    }, ["path"]),
  },
  "notebook.editCell": {
    description: "Replace the source of a cell in a Jupyter notebook by index.",
    parameters: obj({
      path: str(NB_PATH),
      cellIndex: num("0-based index of the cell to edit."),
      source: str("New source text for the cell."),
    }, ["path", "cellIndex", "source"]),
  },
  "notebook.addCell": {
    description: "Insert a new cell into a Jupyter notebook at the given index. Existing cells shift down.",
    parameters: obj({
      path: str(NB_PATH),
      index: num("0-based index to insert the new cell at."),
      cellType: enumStr(["code", "markdown", "raw"], "Type of the new cell."),
      source: str("Source text for the new cell."),
    }, ["path", "index", "cellType", "source"]),
  },
  "notebook.deleteCell": {
    description: "Delete a cell from a Jupyter notebook by index.",
    parameters: obj({
      path: str(NB_PATH),
      cellIndex: num("0-based index of the cell to delete."),
    }, ["path", "cellIndex"]),
  },
  "notebook.execute": {
    description: "Execute a code cell using the workspace's active Jupyter kernel and return its text/image output.",
    parameters: obj({
      path: str(NB_PATH),
      cellIndex: num("0-based index of the code cell to execute."),
    }, ["path", "cellIndex"]),
  },
  "context.retrieve": {
    description: "Restore full original content of a compressed tool output by id.",
    parameters: obj({
      id: str("Id from the compressed output marker."),
    }, ["id"]),
  },
  "tool.search": {
    description: "Search tools by keyword; matching tools are returned with schemas and loaded for later calls.",
    parameters: obj({
      query: str("Capability keywords (e.g. 'browser tabs')."),
    }, ["query"]),
  },
};
export function buildToolSpecs(
  enabled: Iterable<string>,
  mcpTools?: { server: string; name: string; description?: string; inputSchema?: Record<string, unknown> }[],
  opts?: { maxIndividualMcpTools?: number },
): { specs: ToolSpec[]; mcpReverse: Map<string, { server: string; tool: string }> } {
  const specs: ToolSpec[] = [];
  const mcpReverse: Map<string, { server: string; tool: string }> = new Map();
  const names = [...enabled];
  for (const name of names) {
    const def = TOOL_PARAM_SPECS[name];
    if (!def) continue;
    specs.push({ name, description: def.description, parameters: def.parameters });
  }
  const mcpEnabled = new Set(names);
  const tools = [...(mcpTools ?? [])].sort((a, b) => a.server.localeCompare(b.server) || a.name.localeCompare(b.name));
  const maxIndividual = opts?.maxIndividualMcpTools ?? 40;
  const allIndividual = tools.length > 0 && tools.length <= maxIndividual;
  if (tools.length > 0) {
    const seen = new Set<string>();
    for (const t of tools) {
      let specName = mcpToolSpecName(t.server, t.name);
      if (!VALID_SPEC_NAME.test(specName)) continue;
      if (seen.has(specName)) {
        const suffix = createHash("sha256").update(`${t.server}\0${t.name}`).digest("hex").slice(0, 6);
        specName = `${specName}_${suffix}`;
        if (seen.has(specName)) continue;
      }
      seen.add(specName);
      if (mcpEnabled.has(specName) || (allIndividual && mcpEnabled.has("mcp.call"))) {
        mcpReverse.set(specName, { server: t.server, tool: t.name });
        specs.push({
          name: specName,
          description: `[MCP ${t.server}] ${t.description ?? t.name}`,
          parameters: t.inputSchema ?? { type: "object", properties: {}, additionalProperties: true },
        });
      }
    }
  }
  return { specs, mcpReverse };
}
const MCP_TOOL_SEP = "__";
const MCP_PREFIX = `mcp${MCP_TOOL_SEP}`;
const VALID_SPEC_NAME = /^[a-zA-Z0-9_-]+$/;
function safeSpecPart(part: string): string {
  const clean = part.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  return clean || "unnamed";
}
export function mcpToolSpecName(server: string, tool: string): string {
  return `${MCP_PREFIX}${safeSpecPart(server)}${MCP_TOOL_SEP}${safeSpecPart(tool)}`;
}
export function parseMcpToolSpec(name: string): { server: string; tool: string } | undefined {
  if (!name.startsWith(MCP_PREFIX)) return;
  const rest = name.slice(MCP_PREFIX.length);
  const idx = rest.indexOf(MCP_TOOL_SEP);
  if (idx <= 0) return;
  return { server: rest.slice(0, idx), tool: rest.slice(idx + MCP_TOOL_SEP.length) };
}
export function isMcpToolSpec(name: string): boolean {
  return parseMcpToolSpec(name) !== undefined;
}