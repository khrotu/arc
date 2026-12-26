import { LruCache } from "../util/lru.js";
const DAMP = 0.25;
const ALPHA = 0.20;
const BASE_SCORE = 90;
const N_TRIALS_WEIGHT = 3;
const MAX_LATENCY_PENALTY = 30;
const LATENCY_DIVISOR = 500;
interface Entry {
  trials: number;
  failRate: number;
  stallRate: number;
  latencyMs: number;
  score: number;
  consecutiveFailures: number;
  cbOpenUntil: number;
}
const entries = new LruCache<string, Entry>({ max: 1000 });
function key(pid: string, mid: string): string {
  return pid + "\0" + mid;
}
function get(pid: string, mid: string): Entry {
  const k = key(pid, mid);
  let e = entries.get(k);
  if (!e) {
    e = { trials: 0, failRate: 0, stallRate: 0, latencyMs: 0, score: BASE_SCORE, consecutiveFailures: 0, cbOpenUntil: 0 };
    entries.set(k, e);
  }
  return e;
}
function ttlFor(failures: number): number {
  return Math.min(120_000, 15_000 * Math.pow(2, failures - 1));
}
function recalc(e: Entry): void {
  if (e.trials === 0) { e.score = BASE_SCORE; return; }
  const nPen = Math.max(0, (N_TRIALS_WEIGHT - e.trials) * 4);
  const lPen = Math.min(MAX_LATENCY_PENALTY, e.latencyMs / LATENCY_DIVISOR);
  const fPen = e.failRate * 80;
  const sPen = e.stallRate * 50;
  e.score = Math.max(0, Math.round(100 - nPen - lPen - fPen - sPen));
}
export class ProviderPerformanceTracker {
  recordSuccess(pid: string, mid: string, latencyMs?: number): void {
    const e = get(pid, mid);
    e.trials = Math.min(10, e.trials + 1);
    e.consecutiveFailures = 0;
    e.cbOpenUntil = 0;
    e.failRate = e.failRate * (1 - ALPHA);
    e.stallRate = e.stallRate * (1 - ALPHA);
    if (latencyMs !== undefined) {
      e.latencyMs = e.latencyMs ? e.latencyMs * (1 - DAMP) + latencyMs * DAMP : latencyMs;
    }
    recalc(e);
  }
  recordFailure(pid: string, mid: string): void {
    const e = get(pid, mid);
    e.trials = Math.min(10, e.trials + 1);
    e.consecutiveFailures++;
    e.cbOpenUntil = Date.now() + ttlFor(e.consecutiveFailures);
    e.failRate = e.failRate * (1 - ALPHA) + ALPHA;
    recalc(e);
  }
  recordStall(pid: string, mid: string): void {
    const e = get(pid, mid);
    e.trials = Math.min(10, e.trials + 1);
    e.stallRate = e.stallRate * (1 - ALPHA) + ALPHA;
    recalc(e);
  }
  isOpen(pid: string, mid: string): boolean {
    const e = entries.get(key(pid, mid));
    if (!e || e.cbOpenUntil === 0) return false;
    if (Date.now() < e.cbOpenUntil) return true;
    e.cbOpenUntil = 0;
    return false;
  }
  ttl(pid: string, mid: string): number {
    const e = entries.get(key(pid, mid));
    if (!e || e.consecutiveFailures === 0) return 0;
    return ttlFor(e.consecutiveFailures);
  }
  score(pid: string, mid: string): number {
    return entries.get(key(pid, mid))?.score ?? BASE_SCORE;
  }
  latency(pid: string, mid: string): number {
    return entries.get(key(pid, mid))?.latencyMs ?? 0;
  }
  clearCircuitBreakers(): void {
    for (const e of entries.values()) {
      e.cbOpenUntil = 0;
      e.consecutiveFailures = 0;
    }
  }
  reset(pid: string, mid: string): void { entries.delete(key(pid, mid)); }
  resetProvider(pid: string): void {
    const prefix = pid + "\0";
    for (const k of entries.keys()) {
      if (k.startsWith(prefix)) entries.delete(k);
    }
  }
  resetAll(): void { entries.clear(); }
}
export const perf = new ProviderPerformanceTracker();