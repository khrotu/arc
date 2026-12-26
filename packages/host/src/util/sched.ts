export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      setImmediate(resolve);
    } catch {
      setTimeout(resolve, 0);
    }
  });
}
export interface BudgetCounter {
  n: number;
}
export function createBudget(): BudgetCounter {
  return { n: 0 };
}
export async function yieldEvery(counter: BudgetCounter, every = 1000): Promise<void> {
  counter.n++;
  if (counter.n % every === 0) await yieldToEventLoop();
}
export async function forEachBudgeted<T>(
  items: readonly T[],
  batch: number,
  fn: (item: T, index: number) => void | Promise<void>,
): Promise<void> {
  const step = Math.max(1, Math.floor(batch));
  for (let i = 0; i < items.length; i++) {
    await fn(items[i], i);
    if ((i + 1) % step === 0 && i + 1 < items.length) await yieldToEventLoop();
  }
}
type SharedSlot = {
  timer: ReturnType<typeof setInterval> | undefined;
  fns: Set<() => void>;
  ms: number;
};
const sharedSlots = new Map<number, SharedSlot>();
export function sharedInterval(ms: number, fn: () => void): () => void {
  const key = Math.max(1000, Math.floor(ms));
  let slot = sharedSlots.get(key);
  if (!slot) {
    slot = { timer: undefined, fns: new Set(), ms: key };
    sharedSlots.set(key, slot);
  }
  slot.fns.add(fn);
  if (!slot.timer) {
    slot.timer = setInterval(() => {
      const s = sharedSlots.get(key);
      if (!s) return;
      if (s.fns.size === 0) {
        if (s.timer) clearInterval(s.timer);
        s.timer = undefined;
        sharedSlots.delete(key);
        return;
      }
      for (const f of [...s.fns]) {
        try {
          f();
        } catch { }
      }
    }, key);
    try {
      slot.timer.unref?.();
    } catch { }
  }
  return () => {
    const s = sharedSlots.get(key);
    if (!s) return;
    s.fns.delete(fn);
    if (s.fns.size === 0 && s.timer) {
      clearInterval(s.timer);
      s.timer = undefined;
      sharedSlots.delete(key);
    }
  };
}
export function jitterBackoff(attempt: number, baseMs: number, maxMs: number): number {
  const attemptIdx = Math.max(0, Math.min(6, Math.floor(attempt)));
  const exp = Math.min(maxMs, baseMs * 2 ** attemptIdx);
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.min(maxMs, Math.round(exp * jitter));
}
export function clampTimeout(ms: number | undefined, capMs: number, fallbackMs: number): number {
  const cap = Math.max(1, Math.floor(capMs));
  if (ms === undefined) return Math.min(fallbackMs, cap);
  if (!Number.isFinite(ms) || ms <= 0) return Math.min(fallbackMs, cap);
  return Math.min(Math.floor(ms), cap);
}