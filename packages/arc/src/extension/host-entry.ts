import * as vscode from "vscode";
import { existsSync, readFileSync } from "node:fs";
import Module from "node:module";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { mark } from "./startup-markers.js";
type CoreModule = typeof import("./extension-core.js");
let coreContext: vscode.ExtensionContext | undefined;
let coreLog: vscode.OutputChannel | undefined;
let corePromise: Promise<CoreModule> | undefined;
let coreFailed = false;
function bootstrapLog(level: string, message: string, detail?: unknown): void {
  if (!coreLog) return;
  const header = `${new Date().toISOString()} ${typeof process !== "undefined" ? process.pid : 0} ${level} arc.extension.bootstrap [-]`;
  const raw = detail instanceof Error ? (detail.stack ?? detail.message) : detail === undefined ? "" : String(detail);
  const lines = [message, ...(raw ? [raw] : [])].flatMap((text) => text.split(/\r?\n/));
  try {
    coreLog.appendLine(lines.map((line) => `${header} ${line}`).join("\n"));
  } catch { }
}
function fail(err: unknown): never {
  coreFailed = true;
  const message = err instanceof Error ? err.message : String(err);
  bootstrapLog("CRITICAL", `Activation failed: ${message}`, err instanceof Error ? err.stack : undefined);
  try {
    void vscode.window.showErrorMessage(`Arc failed to activate: ${message}`);
  } catch { }
  throw err;
}
function asCoreModule(m: unknown): CoreModule {
  const n = m as Partial<CoreModule> & { default?: unknown };
  if (n && typeof n.initializeCore === "function") return n as unknown as CoreModule;
  return n.default as CoreModule;
}
function loadPackedCore(): CoreModule | undefined {
  const packedPath = join(__dirname, "extension-core.br");
  if (!existsSync(packedPath)) return undefined;
  const filename = join(__dirname, "extension-core.js");
  const code = brotliDecompressSync(readFileSync(packedPath)).toString("utf8");
  const mod = new Module(filename);
  mod.filename = filename;
  mod.paths = (Module as unknown as { _nodeModulePaths(dir: string): string[] })._nodeModulePaths(__dirname);
  (mod as unknown as { _compile(source: string, name: string): void })._compile(code, filename);
  return asCoreModule(mod.exports);
}
function loadCore(): Promise<CoreModule> {
  if (!corePromise) {
    corePromise = Promise.resolve().then(loadPackedCore).then((packed) => {
      if (packed) return packed;
      return import("./extension-core.js").then((m) => asCoreModule(m));
    }).then((core) => {
      try {
        core.initializeCore(coreContext!, coreLog!);
      } catch (err) {
        fail(err);
      }
      return core;
    }, (err) => fail(err));
  }
  return corePromise;
}
function dispatchCommand(id: string, ...args: unknown[]): unknown {
  return loadCore().then(
    (h) => h.dispatchCommand(id, ...args),
    (err) => {
      bootstrapLog("ERROR", `Command dispatch failed for ${id}`, err);
      if (!coreFailed) {
        try {
          void vscode.window.showErrorMessage("Arc is unavailable right now.");
        } catch { }
      }
      return;
    },
  );
}
export function activate(context: vscode.ExtensionContext): void {
  mark("activateEntry");
  coreContext = context;
  const log = vscode.window.createOutputChannel("Arc");
  coreLog = log;
  context.subscriptions.push(log);
  const sidebarProvider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView: vscode.WebviewView) {
      return loadCore().then((h) => h.resolveSidebarView(webviewView));
    },
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("arc-sidebar", sidebarProvider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider("arc-sidebar-pride", sidebarProvider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        void loadCore().then(
          (h) => h.handleNotificationUri(uri),
          (err) => bootstrapLog("ERROR", "Notification URI handling failed", err),
        );
      },
    }),
  );
  const commands = context.extension.packageJSON?.contributes?.commands as { command?: unknown }[] | undefined;
  for (const entry of commands ?? []) {
    if (typeof entry?.command !== "string") continue;
    const id: string = entry.command;
    context.subscriptions.push(
      vscode.commands.registerCommand(id, (...args: unknown[]) => dispatchCommand(id, ...args)),
    );
  }
  mark("viewsRegistered");
  mark("activateExit");
  void loadCore().catch(() => {});
}
export async function deactivate(): Promise<void> {
  if (!corePromise) return;
  try {
    const h = await corePromise;
    await h.deactivateCore();
  } catch (e) {
    bootstrapLog("ERROR", "Deactivation failed", e);
  }
}