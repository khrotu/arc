import { TOOL_PARAM_SPECS } from "./tool-specs.js";
type Args = Record<string, unknown>;
function isRecord(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function alias(args: Args, map: Record<string, string>): Args {
  const out: Args = { ...args };
  for (const [from, to] of Object.entries(map)) {
    if (from in out && !(to in out)) out[to] = out[from];
    if (from in out) delete out[from];
  }
  return out;
}
const PATH_ALIASES: Record<string, string> = {
  file_path: "path",
  filePath: "path",
  filename: "path",
  file: "path",
  absolute_path: "path",
};
const EDIT_SEARCH_ALIASES: Record<string, string> = {
  old_string: "search",
  oldString: "search",
  old_str: "search",
  oldText: "search",
  search_text: "search",
  find: "search",
};
const EDIT_REPLACE_ALIASES: Record<string, string> = {
  new_string: "replace",
  newString: "replace",
  new_str: "replace",
  newText: "replace",
  replacement: "replace",
};
const SHELL_TIMEOUT_ALIASES: Record<string, string> = {
  timeoutSeconds: "timeout",
  timeout_seconds: "timeout",
  timeoutSec: "timeout",
  timeout_sec: "timeout",
  timeout_secs: "timeout",
};
const SHELL_ID_ALIASES: Record<string, string> = {
  process_id: "id",
  processId: "id",
  background_id: "id",
  backgroundId: "id",
  job_id: "id",
};
const SHELL_COMMAND_ALIASES: Record<string, string> = {
  cmd: "command",
  script: "command",
  command_line: "command",
};
export function normalizeToolArgs(name: string, raw: unknown): Args {
  let out: Args = isRecord(raw) ? { ...raw } : {};
  if (name === "file.read" || name === "file.edit" || name === "file.write" || name.startsWith("notebook.")) {
    out = alias(out, PATH_ALIASES);
  }
  if (name === "file.read") {
    out = alias(out, { start_line: "offset", line: "offset", lines: "limit", max_lines: "limit" });
  }
  if (name === "file.edit") {
    out = alias(out, EDIT_SEARCH_ALIASES);
    out = alias(out, EDIT_REPLACE_ALIASES);
    if (Array.isArray(out.edits)) {
      out.edits = out.edits.map((item) => {
        if (!isRecord(item)) return item;
        let entry = alias(item, { file_path: "file", filePath: "file", path: "file", filename: "file" });
        entry = alias(entry, EDIT_SEARCH_ALIASES);
        entry = alias(entry, EDIT_REPLACE_ALIASES);
        if ("replace" in entry && entry.replace === null) delete entry.replace;
        return entry;
      });
    }
    if (out.replace === null) delete out.replace;
  }
  if (name === "file.write") {
    out = alias(out, { contents: "content", text: "content", data: "content" });
  }
  if (name === "file.grep") {
    out = alias(out, { regex: "pattern", file_pattern: "include", filePattern: "include", glob: "include" });
  }
  if (name === "shell.run" || name === "shell.backgroundRun") {
    out = alias(out, SHELL_COMMAND_ALIASES);
    out = alias(out, SHELL_TIMEOUT_ALIASES);
    out = alias(out, { workdir: "cwd", working_directory: "cwd" });
  }
  if (name.startsWith("shell.")) {
    out = alias(out, SHELL_ID_ALIASES);
  }
  if (name === "shell.write") {
    out = alias(out, { input_escaped: "inputEscaped", text: "input" });
  }
  if (name === "web.search") {
    out = alias(out, { max_results: "count", maxResults: "count", limit: "count" });
  }
  if (name === "todo.write") {
    out = alias(out, { todos: "items" });
  }
  if (name === "subagent.spawn") {
    out = alias(out, { task: "instructions", prompt: "instructions" });
  }
  return out;
}
function paramList(name: string): string {
  const params = TOOL_PARAM_SPECS[name]?.parameters as { properties?: Record<string, unknown> } | undefined;
  return Object.keys(params?.properties ?? {}).join(", ");
}
function missing(name: string, arg: string, type = "string"): string {
  const params = paramList(name);
  return `${name} requires a ${type} \`${arg}\` argument.${params ? ` Parameters: ${params}.` : ""}`;
}
export function validateToolArgs(name: string, args: Args): string | undefined {
  switch (name) {
    case "file.read": {
      if (typeof args.path !== "string" || !args.path) return missing(name, "path");
      if (args.offset !== undefined) {
        const offset = Number(args.offset);
        if (!Number.isInteger(offset) || offset < 1) return `file.read \`offset\` must be a positive integer (got ${JSON.stringify(args.offset)}).`;
      }
      if (args.limit !== undefined) {
        const limit = Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1) return `file.read \`limit\` must be a positive integer (got ${JSON.stringify(args.limit)}).`;
      }
      return;
    }
    case "file.write": {
      if (typeof args.path !== "string" || !args.path) return missing(name, "path");
      if (typeof args.content !== "string") return missing(name, "content");
      return;
    }
    case "file.edit": {
      if (args.edits !== undefined) {
        if (!Array.isArray(args.edits)) return `file.edit requires \`edits\` to be an array of {file, search, replace}. Parameters: ${paramList(name)}.`;
        return;
      }
      if (typeof args.path !== "string" || !args.path) return `file.edit requires a string \`path\` argument (or an \`edits\` array for batch mode). Parameters: ${paramList(name)}.`;
      if (typeof args.search !== "string") return missing(name, "search");
      if (args.replace !== undefined && typeof args.replace !== "string") return `file.edit \`replace\` must be a string (got ${args.replace === null ? "null" : typeof args.replace}).`;
      return;
    }
    case "file.grep":
      if (typeof args.pattern !== "string" || !args.pattern) return missing(name, "pattern");
      return;
    case "file.glob":
      if (typeof args.pattern !== "string" || !args.pattern) return missing(name, "pattern");
      return;
    case "shell.run":
    case "shell.backgroundRun":
      if (typeof args.command !== "string" || !args.command.trim()) return missing(name, "command");
      return;
    case "shell.check":
    case "shell.kill":
      if (typeof args.id !== "string" || !args.id) return missing(name, "id");
      return;
    case "shell.write": {
      if (typeof args.id !== "string" || !args.id) return missing(name, "id");
      if (typeof args.input !== "string" && typeof args.inputEscaped !== "string") return missing(name, "input");
      return;
    }
    case "web.fetch":
      if (typeof args.url !== "string" || !args.url.trim()) return missing(name, "url");
      return;
    case "web.search":
      if (typeof args.query !== "string" || !args.query.trim()) return missing(name, "query");
      return;
    case "syms.context":
      if (typeof args.query !== "string" || !args.query.trim()) return missing(name, "query");
      return;
    case "todo.write":
      if (!Array.isArray(args.items)) return missing(name, "items", "array");
      return;
    case "context.retrieve":
      if (typeof args.id !== "string" || !args.id.trim()) return missing(name, "id");
      return;
    case "skill":
      if (typeof args.name !== "string" || !args.name.trim()) return missing(name, "name");
      return;
    case "notebook.read":
    case "notebook.execute":
    case "notebook.deleteCell": {
      if (typeof args.path !== "string" || !args.path) return missing(name, "path");
      if (name !== "notebook.read" || args.cellIndex !== undefined) {
        const index = Number(args.cellIndex);
        if (!Number.isInteger(index) || index < 0) return `${name} requires a non-negative integer \`cellIndex\` argument.`;
      }
      return;
    }
    case "notebook.editCell": {
      if (typeof args.path !== "string" || !args.path) return missing(name, "path");
      const index = Number(args.cellIndex);
      if (!Number.isInteger(index) || index < 0) return `${name} requires a non-negative integer \`cellIndex\` argument.`;
      if (typeof args.source !== "string") return missing(name, "source");
      return;
    }
    case "notebook.addCell": {
      if (typeof args.path !== "string" || !args.path) return missing(name, "path");
      const index = Number(args.index);
      if (!Number.isInteger(index) || index < 0) return `${name} requires a non-negative integer \`index\` argument.`;
      if (typeof args.cellType !== "string" || !["code", "markdown", "raw"].includes(args.cellType)) {
        return `${name} \`cellType\` must be one of: code, markdown, raw.`;
      }
      if (typeof args.source !== "string") return missing(name, "source");
      return;
    }
    default:
      return;
  }
}