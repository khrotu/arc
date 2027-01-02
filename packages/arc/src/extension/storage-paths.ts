import * as vscode from "vscode";
import * as path from "node:path";
import { workspaceHash } from "@arc/host/arc-dir";
import { CHATS_FILE_NAME } from "./chats-codec.js";
export function currentWorkspaceRoot(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}
function scopedPath(context: vscode.ExtensionContext, dir: string, file: string): string {
  const ws = context.storageUri?.fsPath;
  if (ws) return path.join(ws, file);
  return path.join(context.globalStorageUri.fsPath, dir, file);
}
export function chatsFilePathFor(context: vscode.ExtensionContext, root: string): string {
  return scopedPath(context, "chats", `${workspaceHash(root)}-${CHATS_FILE_NAME}`);
}
export function agentStateFileFor(context: vscode.ExtensionContext, root: string): string {
  return scopedPath(context, "agentState", `${workspaceHash(root)}.json`);
}