export type StartupMarkName =
  | "requireStart"
  | "activateEntry"
  | "activateExit"
  | "viewsRegistered"
  | "registryLoaded"
  | "chatsLoaded"
  | "initReady"
  | "webviewResolved"
  | "firstReadyHandled";
export const bundleHash: string = (typeof process !== "undefined" && process.env && process.env.ARC_VERSION) || "dev";
const now = (): number => {
  const p = (globalThis as { performance?: { now(): number } }).performance;
  return p && typeof p.now === "function" ? p.now() : Date.now();
};
const t0 = now();
const marks = new Map<StartupMarkName, number>([["requireStart", t0]]);
export function mark(name: StartupMarkName, at?: number): number {
  const t = at ?? now();
  marks.set(name, t);
  return t - t0;
}
export function elapsed(from: StartupMarkName, to?: StartupMarkName): number {
  const a = marks.get(from);
  if (a === undefined) return -1;
  const b = to ? marks.get(to) : now();
  if (b === undefined) return -1;
  return b - a;
}
export function dump(channel?: { appendLine(line: string): void }): string {
  const lines = [...marks.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([k, v]) => `${k}:+${(v - t0).toFixed(1)}ms`);
  const out = `startup marks [${bundleHash}] ${lines.join(" ")}`;
  try { channel?.appendLine(out); } catch { }
  return out;
}