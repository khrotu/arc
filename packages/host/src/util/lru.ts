export interface LruOptions {
  max?: number;
  ttlMs?: number;
  maxBytes?: number;
}
interface Slot<V> {
  v: V;
  exp: number;
  bytes: number;
}
function now(): number {
  return Date.now();
}
export class LruCache<K, V> {
  private slots = new Map<K, Slot<V>>();
  private bytes = 0;
  private readonly max: number;
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  constructor(opts: LruOptions = {}, private readonly sizeOf?: (v: V) => number) {
    this.max = Math.max(1, Math.floor(opts.max ?? 1000));
    this.ttlMs = opts.ttlMs !== undefined ? Math.max(0, opts.ttlMs) : Infinity;
    this.maxBytes = opts.maxBytes !== undefined && opts.maxBytes > 0 ? opts.maxBytes : Infinity;
  }
  get size(): number {
    return this.slots.size;
  }
  get bytesUsed(): number {
    return this.bytes;
  }
  has(key: K): boolean {
    const s = this.slots.get(key);
    if (!s) return false;
    if (s.exp <= now()) {
      this.drop(key, s);
      return false;
    }
    return true;
  }
  get(key: K): V | undefined {
    const s = this.slots.get(key);
    if (!s) return;
    if (s.exp <= now()) {
      this.drop(key, s);
      return;
    }
    this.slots.delete(key);
    this.slots.set(key, s);
    return s.v;
  }
  peek(key: K): V | undefined {
    const s = this.slots.get(key);
    if (!s || s.exp <= now()) {
      if (s) this.drop(key, s);
      return;
    }
    return s.v;
  }
  set(key: K, value: V, sizeOverride?: number): void {
    const bytes = sizeOverride !== undefined ? sizeOverride : this.weigh(value);
    const exp = this.ttlMs === Infinity ? Infinity : now() + this.ttlMs;
    const prev = this.slots.get(key);
    if (prev) {
      this.bytes -= prev.bytes;
      this.slots.delete(key);
    }
    this.slots.set(key, { v: value, exp, bytes });
    this.bytes += bytes;
    this.evict();
  }
  delete(key: K): boolean {
    const s = this.slots.get(key);
    if (!s) return false;
    this.drop(key, s);
    return true;
  }
  clear(): void {
    this.slots.clear();
    this.bytes = 0;
  }
  purgeExpired(): number {
    const t = now();
    let n = 0;
    for (const [k, s] of this.slots) {
      if (s.exp <= t) {
        this.drop(k, s);
        n++;
      }
    }
    return n;
  }
  keys(): K[] {
    return [...this.slots.keys()];
  }
  values(): V[] {
    return [...this.slots.values()].map((s) => s.v);
  }
  private weigh(v: V): number {
    if (!this.sizeOf) return 1;
    try {
      const n = this.sizeOf(v);
      return Number.isFinite(n) && n >= 0 ? n : 1;
    } catch {
      return 1;
    }
  }
  private drop(key: K, s: Slot<V>): void {
    this.slots.delete(key);
    this.bytes -= s.bytes;
    if (this.bytes < 0) this.bytes = 0;
  }
  private evict(): void {
    while (this.slots.size > this.max || this.bytes > this.maxBytes) {
      const next = this.slots.keys().next();
      if (next.done) break;
      const oldest = next.value;
      const s = this.slots.get(oldest);
      if (!s) break;
      if (this.slots.size <= 1 && this.bytes <= this.maxBytes) break;
      this.drop(oldest, s);
    }
  }
}