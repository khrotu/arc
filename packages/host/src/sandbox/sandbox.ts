import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { windowsSandboxAvailable, wrapWindowsSandbox } from "./win-sandbox.js";
const PLATFORM = os.platform();
export type SandboxProfile = "off" | "read-only" | "workspace" | "system";
export function getSandboxArgs(profile: SandboxProfile, workspaceRoot: string): string[] {
  if (profile === "off") return [];
  switch (PLATFORM) {
    case "darwin":
      return seatbelt(profile, workspaceRoot);
    case "linux":
      return landlock(profile, workspaceRoot);
    default:
      return [];
  }
}
export function sandboxBinaryAvailable(profile: SandboxProfile): boolean {
  if (profile === "off") return true;
  try {
    switch (PLATFORM) {
      case "darwin":
        execSync("which sandbox-exec", { stdio: "ignore" });
        return true;
      case "linux":
        return checkLandlock();
      case "win32":
        return windowsSandboxAvailable();
      default:
        return false;
    }
  } catch {
    return false;
  }
}
function seatbelt(profile: SandboxProfile, root: string): string[] {
  const esc = root.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const tmp = `(allow file-write* (subpath "/private/tmp"))(allow file-write* (subpath "/tmp"))`;
  const ws = profile === "workspace" ? `(allow file-write* (subpath "${esc}"))` : "";
  const sys = profile === "system"
    ? `(allow file-write*)(deny file-write* (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/etc") (subpath "/private/etc") (subpath "/private/var/db"))`
    : `${ws}${tmp}`;
  return ["sandbox-exec", "-p", `(version 1)(deny default)(allow process*)(allow file-read*)(allow network*)${sys}`];
}
function landlock(profile: SandboxProfile, root: string): string[] {
  const args = ["bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
  if (profile === "workspace" || profile === "system") args.push("--bind", root, root);
  if (profile === "system") args.push("--bind", os.homedir(), os.homedir());
  return args;
}
function checkLandlock(): boolean {
  try {
    return fs.existsSync("/usr/bin/bwrap") || fs.existsSync("/usr/local/bin/bwrap");
  } catch {
    return false;
  }
}
export function wrapSandbox(profile: SandboxProfile, workspaceRoot: string, executable: string, args: string[]): { executable: string; args: string[] } {
  if (profile === "off") return { executable, args };
  if (PLATFORM === "win32") return wrapWindowsSandbox(profile, workspaceRoot, executable, args);
  if (!sandboxBinaryAvailable(profile)) throw new Error(`Sandbox profile '${profile}' is unavailable on ${PLATFORM}`);
  const wrapper = getSandboxArgs(profile, workspaceRoot);
  if (!wrapper.length) throw new Error(`Sandbox profile '${profile}' produced no confinement command`);
  const separator = wrapper[0] === "bwrap" ? ["--"] : [];
  return { executable: wrapper[0], args: [...wrapper.slice(1), ...separator, executable, ...args] };
}