import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CODE_EXTENSIONS, extractFileSymbols, type CodeSymbol } from "./extract.js";
import { loadArcIgnore } from "../util/arcignore.js";
import { walk, DEFAULT_EXCLUDE } from "../search/indexer.js";
import { yieldToEventLoop } from "../util/sched.js";
import { settled } from "../util/error.js";
export interface ScanOptions {
  maxFiles?: number;
  maxBytesPerFile?: number;
}
const CODE_INCLUDE = [...CODE_EXTENSIONS].map((ext) => `**/*.${ext}`);
const CODE_EXCLUDE = [...DEFAULT_EXCLUDE];
interface CachedFileSymbols {
  mtimeMs: number;
  size: number;
  symbols: CodeSymbol[];
  weight: number;
}
const fileSymbolCache = new Map<string, CachedFileSymbols>();
const FILE_SYMBOL_CACHE_MAX = 2000;
const SYMBOL_CACHE_MAX_ENTRIES = 20_000;
const SYMBOL_CACHE_MAX_BYTES = 16 * 1024 * 1024;
let cachedSymbolCount = 0;
let cachedSymbolBytes = 0;
function symbolsWeight(symbols: CodeSymbol[]): number {
  let bytes = 0;
  for (const s of symbols) bytes += 256 + s.signature.length + s.calls.length * 24 + s.searchTerms.length * 16;
  return bytes;
}
export function clearScanSymbolCache(): void {
  fileSymbolCache.clear();
  cachedSymbolCount = 0;
  cachedSymbolBytes = 0;
}
function cacheFileSymbols(abs: string, entry: CachedFileSymbols): void {
  const prev = fileSymbolCache.get(abs);
  if (prev) {
    cachedSymbolCount -= prev.symbols.length;
    cachedSymbolBytes -= prev.weight;
  }
  fileSymbolCache.delete(abs);
  fileSymbolCache.set(abs, entry);
  cachedSymbolCount += entry.symbols.length;
  cachedSymbolBytes += entry.weight;
  while (fileSymbolCache.size > FILE_SYMBOL_CACHE_MAX || cachedSymbolCount > SYMBOL_CACHE_MAX_ENTRIES || cachedSymbolBytes > SYMBOL_CACHE_MAX_BYTES) {
    const oldest = fileSymbolCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const dropped = fileSymbolCache.get(oldest);
    fileSymbolCache.delete(oldest);
    if (dropped) {
      cachedSymbolCount -= dropped.symbols.length;
      cachedSymbolBytes -= dropped.weight;
    }
  }
}
export async function scanWorkspaceSymbols(root: string, opts: ScanOptions = {}): Promise<{ symbols: CodeSymbol[]; filesScanned: number }> {
  const maxFiles = opts.maxFiles ?? 500;
  const maxBytes = opts.maxBytesPerFile ?? 512 * 1024;
  let ignore: { isIgnored: (f: string) => boolean };
  try {
    ignore = await loadArcIgnore(root);
  } catch {
    ignore = { isIgnored: () => false };
  }
  const listed = await walk(root, CODE_INCLUDE, CODE_EXCLUDE, { ignore, maxFiles: 50_000 });
  const files = listed.sort(priorityCompare).slice(0, maxFiles);
  const symbols: CodeSymbol[] = [];
  let filesScanned = 0;
  let sinceYield = 0;
  for (const rel of files) {
    try {
      const abs = path.join(root, rel);
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > maxBytes || stat.size === 0) continue;
      const cached = fileSymbolCache.get(abs);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        for (const s of cached.symbols) symbols.push(s);
        filesScanned++;
      } else {
        const head = await readHead(abs);
        if (head.includes("\0")) continue;
        const text = await fs.readFile(abs, "utf-8");
        if (text.includes("\0")) continue;
        const fresh: CodeSymbol[] = [];
        for (const s of extractFileSymbols(rel, text)) {
          symbols.push(s);
          fresh.push(s);
        }
        cacheFileSymbols(abs, { mtimeMs: stat.mtimeMs, size: stat.size, symbols: fresh, weight: symbolsWeight(fresh) });
        filesScanned++;
      }
    } catch {
      continue;
    }
    if (symbols.length > 20_000) break;
    if (++sinceYield % 25 === 0) await yieldToEventLoop();
  }
  return { symbols, filesScanned };
}
function rankOf(f: string): number {
  if (/(^|\/)(src|app|lib)\//.test(f)) return 0;
  if (/(^|\/)test/.test(f) || /\.test\.|\.spec\./.test(f)) return 2;
  return 1;
}
function priorityCompare(a: string, b: string): number {
  return rankOf(a) - rankOf(b) || a.split("/").length - b.split("/").length || (a < b ? -1 : a > b ? 1 : 0);
}
async function readHead(full: string, bytes = 8192): Promise<string> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(full, "r");
    const buf = Buffer.alloc(Math.min(bytes, (await fh.stat()).size));
    await fh.read(buf, 0, buf.length, 0);
    return buf.toString("utf-8");
  } catch {
    return "";
  } finally {
    await settled(fh?.close());
  }
}