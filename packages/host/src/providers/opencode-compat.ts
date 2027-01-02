import * as fs from "node:fs";
import * as path from "node:path";
import type { ChatMessage } from "../protocol/protocol.js";
const ENV_RE = /<env>[\s\S]*Working directory:[\s\S]*<\/env>/;
export function withOpencodeEnvBlock(messages: ChatMessage[], workspaceRoot?: string): ChatMessage[] {
  if (messages.some((m) => m.role === "system" && ENV_RE.test(m.content ?? ""))) return messages;
  const dir = workspaceRoot?.trim() || process.cwd();
  let git = "no";
  try {
    if (fs.existsSync(path.join(dir, ".git"))) git = "yes";
  } catch { }
  const block = [
    "<env>",
    `  Working directory: ${dir}`,
    `  Workspace root folder: ${dir}`,
    `  Is directory a git repo: ${git}`,
    `  Platform: ${process.platform}`,
    "</env>",
  ].join("\n");
  const idx = messages.findIndex((m) => m.role === "system");
  if (idx < 0) return [{ id: "opencode-env", role: "system", content: block, ts: Date.now() }, ...messages];
  return messages.map((m, i) => i === idx ? { ...m, content: `${m.content}\n\n${block}` } : m);
}