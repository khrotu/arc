type PurgeHook = (reason: string) => void;
const hooks = new Set<PurgeHook>();
export function registerPurgeHook(fn: PurgeHook): () => void {
  hooks.add(fn);
  return () => {
    hooks.delete(fn);
  };
}
export function purgeSessionState(reason = "session-end"): void {
  for (const fn of [...hooks]) {
    try {
      fn(reason);
    } catch {
    }
  }
}