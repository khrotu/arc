export function maskKey(key: string): string {
  if (key.length <= 12) return "\u2022\u2022\u2022";
  return `${key.slice(0, 4)}\u2022\u2022\u2022${key.slice(-4)}`;
}
export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
export function ts(v: unknown): number {
  let n = NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n < 1e12 ? n * 1000 : n);
}
export function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const out: string[] = [];
    for (const b of content) {
      const block = b as { type?: unknown; text?: unknown } | null | undefined;
      if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") out.push(block.text);
    }
    return out.join("\n");
  }
  return "";
}
export function tryParse(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== "string") return;
  try { const p = JSON.parse(v); return p && typeof p === "object" && !Array.isArray(p) ? p as Record<string, unknown> : undefined; } catch { return; }
}
export function pickStr(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v) return v;
  }
}
export const MAX_SCAN_ENTRIES = 2000;
export const MAX_EXTRA_BYTES = 256 * 1024;
export function rootIsObj(v: unknown): v is Record<string, unknown> { return !!v && typeof v === "object" && !Array.isArray(v); }