import { PROVIDERS } from "../providers/catalog.js";
import type { ProviderKind } from "../protocol/protocol.js";
import { slug } from "./common.js";
const KIND_ALIASES: Record<string, string> = {
  moonshotai: "kimi", "moonshotai-cn": "kimi-cn", "moonshot": "kimi",
  "z.ai": "z-ai", "zai": "z-ai", "zai-cn": "z-ai-cn", "zai-coding-plan": "zai-coding-plan",
  "z.ai - coding plan": "zai-coding-plan", "zhipu": "z-ai",
  "openai-native": "openai", "openainative": "openai", "openai compatible": "openai-compatible", "openricompatible": "openai-compatible", "openaicompatible": "openai-compatible",
  "qwen": "dashscope", "qwen-code": "dashscope", "nousresearch": "openai-compatible", "litellm": "litellm-proxy",
  "claude-code": "anthropic", "vscode-lm": "openai-compatible", "lmstudio": "openai-compatible",
  "huggingface": "openai-compatible", "sapaicore": "openai-compatible", "amazon-bedrock": "openai-compatible",
  "google-vertex": "openai-compatible", "gemini": "google", "claude": "anthropic", "claudemin": "anthropic",
};
const READ = "file.read", WRITE = "file.write", EDIT = "file.edit", GREP = "file.grep", GLOB = "file.glob";
const SHELL = "shell.run", FETCH = "web.fetch", SEARCH = "web.search", NAV = "browser.navigate", SPAWN = "subagent.spawn";
const TOOL_KIND_MAP: Record<string, string> = {
  read: READ, readfile: READ, view: READ, openfile: READ,
  write: WRITE, writefile: WRITE, writetofile: WRITE, createnewfile: WRITE, writecontent: WRITE,
  edit: EDIT, editfile: EDIT, replaceinfile: EDIT, applydiff: EDIT, applypatch: EDIT, insertcontent: EDIT, searchandreplace: EDIT, multiedit: EDIT, strreplace: EDIT, editnotebook: EDIT,
  grep: GREP, grepsearch: GREP, searchfiles: GREP, searchfilecontent: GREP, ripgrepsearch: GREP, contentsearch: GREP,
  glob: GLOB, globfilesearch: GLOB, fileglobsearch: GLOB, globsearch: GLOB, findfiles: GLOB,
  ls: GLOB, list: GLOB, listfiles: GLOB, listdir: GLOB, listdirtoplevel: GLOB, listrecursivebymatchtype: GLOB,
  bash: SHELL, command: SHELL, executecommand: SHELL, runterminalcommand: SHELL, runterminalcmd: SHELL, terminalcommand: SHELL,
  webfetch: FETCH, fetchwebpage: FETCH, readurlcontent: FETCH, fetch: FETCH,
  websearch: SEARCH, searchweb: SEARCH, searchwebfromquery: SEARCH,
  browseraction: NAV, inspectsite: NAV, browsernavigate: NAV,
  usemcptool: "mcp.call",
  newtask: SPAWN, subtask: SPAWN, task: SPAWN, spawnagent: SPAWN,
  todowrite: "todo.write",
};
function ownValue(obj: Record<string, string>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}
export function mapTool(name: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const arc = ownValue(TOOL_KIND_MAP, key);
  if (!arc) return { name, args };
  const p = (...ks: string[]): string | undefined => {
    for (const k of ks) {
      const v = args[k];
      if (typeof v === "string" && v) return v;
    }
    return;
  };
  const pathArg = () => p("path", "filepath", "file_path", "filePath", "filename", "target_file");
  let conv: Record<string, unknown> | undefined;
  if (arc === READ) {
    const path = pathArg();
    if (path) conv = { path };
  } else if (arc === WRITE) {
    const path = pathArg();
    const content = typeof args.content === "string" ? args.content : undefined;
    if (path || content !== undefined) conv = { ...(path ? { path } : {}), ...(content !== undefined ? { content } : {}) };
  } else if (arc === EDIT) {
    const path = pathArg();
    const search = p("search", "old_string", "oldstring", "oldString", "find_text", "diff");
    const replace = p("replace", "new_string", "newstring", "newString", "replacement");
    if (path || search || replace) conv = { ...(path ? { path } : {}), ...(search ? { search } : {}), ...(replace ? { replace } : {}) };
  } else if (arc === GREP) {
    const pattern = p("pattern", "query", "regex", "search_query", "query_to_search");
    const include = p("include", "file_pattern", "filePattern");
    if (pattern || include) conv = { ...(pattern ? { pattern } : {}), ...(include ? { include } : {}) };
  } else if (arc === GLOB) {
    const pattern = p("pattern", "glob", "dirPath", "dirpath", "directory", "path");
    if (pattern) conv = { pattern };
  } else if (arc === SHELL) {
    const command = p("command", "cmd");
    const cwd = p("cwd", "working_dir", "workingDir");
    if (command || cwd) conv = { ...(command ? { command } : {}), ...(cwd ? { cwd } : {}) };
  } else if (arc === FETCH) {
    const url = p("url", "uri", "baseUrl");
    if (url) conv = { url };
  } else if (arc === SEARCH) {
    const query = p("query", "q", "search_query");
    if (query) conv = { query };
  }
  return { name: arc, args: conv ?? args };
}
export function catalogKind(provider: string): { kind: ProviderKind; label?: string; baseUrl?: string } {
  const lower = provider.toLowerCase();
  const s = slug(lower);
  const target = (ownValue(KIND_ALIASES, lower) ?? ownValue(KIND_ALIASES, s) ?? s).replace(/[^a-z0-9.-]/g, "");
  const spec = PROVIDERS.find((p) => p.kind === target);
  if (spec) return { kind: spec.kind, label: spec.label, baseUrl: spec.defaultBaseUrl };
  return { kind: "openai-compatible" };
}
export function labelFor(provider: string, kind: ProviderKind): string {
  const spec = PROVIDERS.find((p) => p.kind === kind);
  return spec?.label ?? provider.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}