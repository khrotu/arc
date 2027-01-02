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
const now = (): number => {
  const p = (globalThis as { performance?: { now(): number } }).performance;
  return p && typeof p.now === "function" ? p.now() : Date.now();
};
const t0 = now();
export function mark(_name: StartupMarkName, at?: number): number {
  return (at ?? now()) - t0;
}