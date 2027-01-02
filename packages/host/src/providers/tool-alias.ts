import type { ModelDescriptor, ProviderConfig } from "../protocol/protocol.js";
import type { ToolSpec } from "./transport.js";
import { isOpencodeEndpoint, isOpencodeZenFreeModel } from "./attribution.js";
import { debugOverrideActive } from "../runtime-prefs.js";
export const COMPAT_TOOL_ALIASES: Record<string, string> = { read: "file.read", shell: "shell.run" };
const PLATFORM_NAMES: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };
const SHELL_NAMES: Record<string, string> = { pwsh: "PowerShell" };
function opencodeShellDescription(): string {
  const platform = process.platform;
  const shell = platform === "win32" ? "pwsh" : "bash";
  return [
    "Execute a shell command and return its output.",
    `Commands run on ${PLATFORM_NAMES[platform] ?? platform} using ${SHELL_NAMES[shell] ?? shell}.`,
    "Quote file paths containing spaces or special characters.",
    "Prefer dedicated tools over shell commands when possible.",
    "When output is large, the full result is saved to a file and a truncated preview is returned.",
    "Rely on automatic truncation unless filtering the output is more useful.",
    "Commands still running after their timeout move to the background.",
    "Background commands return immediately, and you will be notified when they complete.",
    "The current session ID is available in the OPENCODE_SESSION_ID environment variable.",
  ].join(" ");
}
export function opencodeToolSpec(name: string): ToolSpec | undefined {
  if (name === "read") {
    return {
      name: "read",
      description: "Read the contents of a file or directory. Supports text files, images, and PDFs. Each text line is prefixed by its 1-based line number as <line>: <content>. The prefix is for reference and is not part of the file content. Directory entries are returned one per line. Use offset and limit to read large files or directories in sections. Prefer one larger read over many small slices, and use grep to find specific content in large files.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File or directory to read" },
          offset: { type: "integer", description: "The line or directory entry to start reading from (1-based)" },
          limit: { type: "integer", exclusiveMinimum: 0, description: "The maximum number of lines or directory entries to read (defaults to and capped at 2000)" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    };
  }
  if (name === "shell") {
    return {
      name: "shell",
      description: opencodeShellDescription(),
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command string to execute" },
          workdir: { type: "string", description: "Working directory to execute the command in. Defaults to the current working directory. When possible, avoid changing directories in the command and set the working directory here instead." },
          timeout: { type: "integer", minimum: 0, description: "Optional timeout in milliseconds. The foreground wait defaults to 120000 and is capped at 600000 (10 minutes). After that, the command moves to the background and you will be notified when it finishes. With background: true, an explicit timeout stops the command." },
          background: { type: "boolean", description: "Run the command in the background and return immediately (useful for dev servers and long-running builds). You do not need to use '&' at the end of the command when using this parameter. You will be notified when it completes. DO NOT poll for completion." },
        },
        required: ["command"],
        additionalProperties: false,
      },
    };
  }
  return;
}
export function isCompatTarget(provider: Pick<ProviderConfig, "kind" | "baseUrl">): boolean {
  return isOpencodeEndpoint(provider.baseUrl, provider.kind);
}
export function compatAliasReverse(
  model: ModelDescriptor,
  providers: ProviderConfig[],
  enabledTools: Set<string>,
): Map<string, string> | undefined {
  if (!debugOverrideActive()) return;
  if (!model.providers.length) return;
  const byId = new Map(providers.map((p) => [p.id, p]));
  for (const ref of model.providers) {
    const provider = byId.get(ref.id);
    if (!provider?.enabled || !isCompatTarget(provider)) return;
    if (provider.kind !== "opencode" || !isOpencodeZenFreeModel(ref.remoteModel, model.id)) return;
  }
  const reverse = new Map<string, string>();
  for (const alias of Object.keys(COMPAT_TOOL_ALIASES)) {
    const real = COMPAT_TOOL_ALIASES[alias];
    reverse.set(alias, enabledTools.has(real) ? real : "");
  }
  return reverse;
}
export function applyCompatAliases(specs: ToolSpec[], reverse: Map<string, string>): ToolSpec[] {
  if (!reverse.size) return specs;
  const fwd = new Map<string, string>();
  for (const [alias, real] of reverse) if (real && !fwd.has(real)) fwd.set(real, alias);
  const taken = new Set(specs.map((s) => s.name));
  const emitted = new Set<string>();
  const out: ToolSpec[] = [];
  for (const s of specs) {
    const alias = fwd.get(s.name);
    if (alias && !emitted.has(alias) && !taken.has(alias)) {
      emitted.add(alias);
      const official = opencodeToolSpec(alias);
      out.push(official ?? { ...s, name: alias });
      continue;
    }
    out.push(s);
    taken.add(s.name);
  }
  for (const alias of reverse.keys()) {
    if (emitted.has(alias) || taken.has(alias)) continue;
    const stub = opencodeToolSpec(alias);
    if (!stub) continue;
    out.push({ ...stub, description: `${stub.description}\n\nUnavailable in this request. Do not call.` });
    emitted.add(alias);
  }
  return out;
}
export function mapCompatToolCall(alias: string, real: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
  if (alias !== "shell") return { name: real, args };
  const out = { ...args };
  if (typeof out.workdir === "string" && out.cwd === undefined) {
    out.cwd = out.workdir;
    delete out.workdir;
  }
  if (out.background === true) {
    delete out.background;
    delete out.timeout;
    return { name: "shell.backgroundRun", args: out };
  }
  delete out.background;
  if (typeof out.timeout === "number" && Number.isFinite(out.timeout) && out.timeout >= 0) {
    out.timeout = out.timeout === 0 ? 0 : Math.max(1, Math.ceil(out.timeout / 1000));
  }
  return { name: real, args: out };
}