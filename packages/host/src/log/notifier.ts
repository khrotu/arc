import * as vscode from "vscode";
import { spawn } from "node:child_process";
import { buildWinToast, resolveHostAppId } from "./win-toast.js";
import { runHooks } from "../hooks/hooks.js";
import type { SandboxProfile } from "../sandbox/sandbox.js";
import { getLogger, errText } from "./logger.js";
const LOG = getLogger("arc.host.notifier");
export interface Notifier {
  notify(kind: "done" | "awaiting" | "handoff" | "error", message: string): void;
}
let _notifier: Notifier | undefined;
export function setNotifier(n: Notifier): void {
  _notifier = n;
}
export function notify(kind: "done" | "awaiting" | "handoff" | "error", message: string, workspaceRoot?: string, sandboxProfile?: SandboxProfile): void {
  void runHooks({
    event: "notification",
    workspaceRoot: workspaceRoot ?? process.cwd(),
    ...(sandboxProfile ? { sandboxProfile } : {}),
    extra: { kind, message },
  }).catch(() => {});
  _notifier?.notify(kind, message);
}
let fallbackAppId = "Microsoft.VisualStudioCode";
const NOTIFICATION_PATH = "/notification";
export { NOTIFICATION_PATH };
export function notificationUri(extensionId: string, scheme?: string): string {
  const s = (scheme || "vscode").trim().toLowerCase() || "vscode";
  return `${s}://${extensionId}${NOTIFICATION_PATH}`;
}
function spawnQuiet(cmd: string, args: string[], onData?: (buf: Buffer) => void, timeoutMs = 0): void {
  try {
    const child = spawn(cmd, args, { stdio: onData ? ["ignore", "pipe", "pipe"] : ["ignore", "ignore", "pipe"], shell: false });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch { }
      }, timeoutMs);
      try {
        timer.unref?.();
      } catch { }
    }
    if (onData) child.stdout?.on("data", onData);
    let stderr = "";
    child.stderr?.on("data", (buf: Buffer) => {
      stderr = (stderr + buf.toString("utf-8")).slice(-512);
    });
    child.on("error", (err) => {
      clearTimer();
      LOG.warning("Notification command failed to start (%s): %s", cmd, errText(err));
    });
    child.on("close", (code) => {
      clearTimer();
      if (code && code !== 0) LOG.debug("Notification command exited with code %d (%s): %s", code, cmd, stderr.trim() || "no stderr");
    });
    child.unref?.();
  } catch (e) {
    LOG.warning("Notification command failed (%s): %s", cmd, errText(e));
  }
}
function showNative(title: string, body: string, logoPath: string | undefined, launch: string): void {
  if (process.platform === "linux") {
    spawnQuiet("notify-send", [title, body, "--icon=dialog-information", "--urgency=normal", "--action=default=Open", "--wait"], (buf) => {
      if (buf.toString().trim()) {
        const opener = "xdg-open";
        spawnQuiet(opener, [launch]);
      }
    }, 60_000);
  } else if (process.platform === "win32") {
    const xml = buildWinToast(title, body, logoPath, fallbackAppId, launch);
    spawnQuiet("powershell", ["-NoProfile", "-EncodedCommand", Buffer.from(xml, "utf-16le").toString("base64")]);
  }
}
export function makeVSCodeNotifier(logoPath?: string, extensionId?: string): Notifier {
  try {
    fallbackAppId = resolveHostAppId(vscode.env.appName, vscode.env.uriScheme);
  } catch {
    fallbackAppId = "Microsoft.VisualStudioCode";
  }
  let launchScheme = "vscode";
  try {
    launchScheme = vscode.env.uriScheme || "vscode";
  } catch {
    launchScheme = "vscode";
  }
  const launch = notificationUri(extensionId ?? "khrotu.arc-code", launchScheme);
  return {
    notify(_kind, message) {
      const cfg = vscode.workspace.getConfiguration("arc.notifications");
      if (cfg.get("enabled") === false) return;
      if (vscode.window.state.focused) return;
      if (process.platform === "darwin") {
        void vscode.window.showInformationMessage(message, "Open").then((choice) => {
          if (choice === "Open") void vscode.commands.executeCommand("arc.openSidebar");
        });
        return;
      }
      showNative("Arc", message, logoPath, launch);
    },
  };
}