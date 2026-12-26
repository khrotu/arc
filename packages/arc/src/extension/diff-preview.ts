import * as vscode from "vscode";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
export const DIFF_PREVIEW_SCHEME = "arc-diff-preview";
export const diffPreviewContents = new Map<string, string>();
export function createDiffPreviewUri(filePath: string, content: string): vscode.Uri {
  const id = `${Date.now()}-${randomUUID()}`;
  diffPreviewContents.set(id, content);
  while (diffPreviewContents.size > 64) {
    const oldest = diffPreviewContents.keys().next().value as string | undefined;
    if (!oldest) break;
    diffPreviewContents.delete(oldest);
  }
  return vscode.Uri.from({
    scheme: DIFF_PREVIEW_SCHEME,
    path: `/${path.basename(filePath)}`,
    query: `id=${encodeURIComponent(id)}`,
  });
}