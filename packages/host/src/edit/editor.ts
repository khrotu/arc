import * as fs from "node:fs/promises";
import * as path from "node:path";
import { applyEdit, type ApplyEditResult } from "./apply.js";
import { diffLines, splitLines, type LineChange } from "./line-diff.js";
import { fileLock } from "./lock.js";
import { resolveAuthorizedPath } from "../security/path-policy.js";
import { settled } from "../util/error.js";
export interface BatchEditInput {
  file: string;
  search: string;
  replace: string;
  replaceAll?: boolean;
}
export interface BatchFileResult {
  file: string;
  before: string;
  after: string;
  matches: number;
  strategies: ApplyEditResult["strategy"][];
  diff: LineChange[];
}
export interface BatchApplyResult {
  ok: boolean;
  perFile: BatchFileResult[];
  error?: string;
  failedIndex?: number;
  failedFile?: string;
}
export const MAX_BATCH_EDITS = 20;
export const MAX_BATCH_FILES = 10;
export class FileEditor {
  constructor(private root: string, private allowExternal = false) {}
  async read(file: string, opts?: { offset?: number; limit?: number }): Promise<string> {
    const full = this.resolve(file);
    const stat = await fs.stat(full);
    if (stat.size > 4 * 1024 * 1024) throw new Error("File exceeds the 4 MiB read limit; read a smaller generated artifact instead");
    const raw = await fs.readFile(full, "utf-8");
    const rawOffset = opts?.offset ?? 1;
    const rawLimit = opts?.limit;
    if (!Number.isInteger(rawOffset) || rawOffset < 1) throw new Error(`Invalid read offset: ${String(opts?.offset)} (want a positive integer)`);
    if (rawLimit !== undefined && (!Number.isInteger(rawLimit) || rawLimit < 1)) throw new Error(`Invalid read limit: ${String(opts?.limit)} (want a positive integer)`);
    if (rawOffset === 1 && rawLimit === undefined) return raw;
    const lines = raw.split("\n");
    const end = rawLimit !== undefined ? Math.min(lines.length, rawOffset + rawLimit - 1) : lines.length;
    return lines.slice(rawOffset - 1, end).join("\n");
  }
  async exists(file: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(file));
      return true;
    } catch {
      return false;
    }
  }
  async apply(file: string, search: string, replace: string, opts?: { replaceAll?: boolean; validate?: (content: string) => Promise<void> }): Promise<ApplyEditResult & { file: string }> {
    const full = this.resolve(file);
    await fileLock.acquire(full);
    try {
      let before = "";
      let created = false;
      try {
        const st = await fs.stat(full);
        if (!st.isFile()) {
          return { ok: false, after: "", matches: 0, strategy: "exact", diff: [], error: `Not a file: ${file}`, file };
        }
        if (st.size > 4 * 1024 * 1024) {
          return { ok: false, after: "", matches: 0, strategy: "exact", diff: [], error: `File too large to edit safely (>4MB): ${file}`, file };
        }
        before = await fs.readFile(full, "utf-8");
      } catch (e) {
        if ((e as { code?: string })?.code !== "ENOENT") throw e;
        created = true;
      }
      const result = applyEdit({ before, search, replace, replaceAll: opts?.replaceAll });
      if (created) {
        if (search !== "") {
          return { ok: false, after: before, matches: 0, strategy: "exact", diff: [], error: `File does not exist: ${file}`, file };
        }
        await opts?.validate?.(replace);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, replace, { encoding: "utf-8", mode: 0o600 });
        return {
          ok: true,
          after: replace,
          matches: 1,
          strategy: "write",
          diff: [{ value: "", count: 0, added: false, removed: false }, { value: replace, count: splitLines(replace).length, added: true, removed: false }],
          file,
        };
      }
      if (!result.ok) {
        return { ...result, file };
      }
      await opts?.validate?.(result.after);
      await this.writeAtomic(full, result.after);
      return { ...result, file };
    } finally {
      fileLock.release(full);
    }
  }
  async applyBatch(
    edits: BatchEditInput[],
    opts?: { validate?: (file: string, content: string) => Promise<void> },
  ): Promise<BatchApplyResult> {
    const fail = (error: string, failedIndex?: number, failedFile?: string): BatchApplyResult =>
      ({ ok: false, perFile: [], error, failedIndex, failedFile });
    if (!Array.isArray(edits) || edits.length === 0) {
      return fail("edits must be a non-empty array");
    }
    if (edits.length > MAX_BATCH_EDITS) {
      return fail(`Too many edits: got ${edits.length}, max is ${MAX_BATCH_EDITS}. Split into multiple file.edit calls.`);
    }
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      if (!e || typeof e !== "object") {
        return fail(`Edit #${i + 1} must be an object`, i);
      }
      if (typeof e.file !== "string" || !e.file || e.file.includes("\0")) {
        return fail(`Edit #${i + 1} requires a non-empty string 'file'`, i, typeof e.file === "string" ? e.file : undefined);
      }
      if (typeof e.search !== "string" || !e.search) {
        return fail(`Edit #${i + 1} (${e.file}) requires a non-empty string 'search'`, i, e.file);
      }
      if (typeof e.replace !== "string") {
        return fail(`Edit #${i + 1} (${e.file}) requires a string 'replace' (use "" to delete the matched text)`, i, e.file);
      }
      if (e.search.length > 100_000 || e.replace.length > 100_000) {
        return fail(`Edit #${i + 1} (${e.file}) exceeds the 100KB per-edit limit`, i, e.file);
      }
    }
    const order: string[] = [];
    const seen = new Set<string>();
    for (const e of edits) {
      if (!seen.has(e.file)) {
        seen.add(e.file);
        order.push(e.file);
      }
    }
    if (order.length > MAX_BATCH_FILES) {
      return { ok: false, perFile: [], error: `Too many files: got ${order.length}, max is ${MAX_BATCH_FILES}. Split into multiple file.edit calls.` };
    }
    const fullByFile = new Map<string, string>();
    try {
      for (const f of order) {
        fullByFile.set(f, this.resolve(f));
      }
    } catch (e) {
      return fail((e as Error)?.message ?? String(e));
    }
    const displayByFull = new Map<string, string>();
    const editIndexByFull = new Map<string, number>();
    for (let i = 0; i < edits.length; i++) {
      const full = fullByFile.get(edits[i].file)!;
      if (!editIndexByFull.has(full)) editIndexByFull.set(full, i);
    }
    for (const f of order) {
      const full = fullByFile.get(f)!;
      if (!displayByFull.has(full)) displayByFull.set(full, f);
    }
    const fileOfFull = (full: string): string => displayByFull.get(full) ?? full;
    const orderedFulls = [...displayByFull.keys()];
    const sortedFulls = [...orderedFulls].sort();
    const acquired: string[] = [];
    try {
      for (const full of sortedFulls) {
        await fileLock.acquire(full);
        acquired.push(full);
      }
    } catch (e) {
      for (let i = acquired.length - 1; i >= 0; i--) {
        fileLock.release(acquired[i]);
      }
      return fail((e as Error)?.message ?? String(e));
    }
    try {
      const beforeByFull = new Map<string, string>();
      for (const full of orderedFulls) {
        const f = fileOfFull(full);
        let st: { isFile(): boolean; size: number };
        try {
          st = await fs.stat(full);
        } catch (e) {
          if ((e as { code?: string })?.code === "ENOENT") {
            return fail(`File does not exist: ${f}`, editIndexByFull.get(full), f);
          }
          throw e;
        }
        if (!st.isFile()) {
          return fail(`Not a file: ${f}`, editIndexByFull.get(full), f);
        }
        if (st.size > 4 * 1024 * 1024) {
          return fail(`File too large to edit safely (>4MB): ${f}`, editIndexByFull.get(full), f);
        }
        beforeByFull.set(full, await fs.readFile(full, "utf-8"));
      }
      const afterByFull = new Map<string, string>(beforeByFull);
      const matchesByFull = new Map<string, number>();
      const strategiesByFull = new Map<string, ApplyEditResult["strategy"][]>();
      for (const full of orderedFulls) {
        matchesByFull.set(full, 0);
        strategiesByFull.set(full, []);
      }
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        const full = fullByFile.get(e.file)!;
        const cur = afterByFull.get(full)!;
        const r = applyEdit({ before: cur, search: e.search, replace: e.replace, replaceAll: !!e.replaceAll });
        if (!r.ok) {
          return fail(r.error ?? "search text not found", i, e.file);
        }
        afterByFull.set(full, r.after);
        matchesByFull.set(full, (matchesByFull.get(full) ?? 0) + r.matches);
        strategiesByFull.get(full)!.push(r.strategy);
      }
      for (const full of orderedFulls) {
        const f = fileOfFull(full);
        const after = afterByFull.get(full)!;
        if (Buffer.byteLength(after, "utf-8") > 4 * 1024 * 1024) {
          return fail(`Result too large to write safely (>4MB): ${f}`, editIndexByFull.get(full), f);
        }
        if (opts?.validate) {
          try {
            await opts.validate(f, after);
          } catch (e) {
            return fail((e as Error)?.message ?? String(e), editIndexByFull.get(full), f);
          }
        }
      }
      const perFile: BatchFileResult[] = [];
      const written: string[] = [];
      let currentFull: string | undefined;
      try {
        for (const full of orderedFulls) {
          currentFull = full;
          const before = beforeByFull.get(full)!;
          const after = afterByFull.get(full)!;
          if (after !== before) {
            await this.writeAtomic(full, after);
            written.push(full);
          }
          perFile.push({
            file: fileOfFull(full),
            before,
            after,
            matches: matchesByFull.get(full) ?? 0,
            strategies: strategiesByFull.get(full) ?? [],
            diff: diffLines(before, after),
          });
        }
      } catch (e) {
        let restored = 0;
        for (const full of written) {
          try {
            await this.writeAtomic(full, beforeByFull.get(full)!);
            restored++;
          } catch { }
        }
        const f = currentFull ? fileOfFull(currentFull) : undefined;
        return fail(`Write failed: ${(e as Error)?.message ?? String(e)} (rolled back ${restored} of ${written.length} file(s))`, currentFull ? editIndexByFull.get(currentFull) : undefined, f);
      }
      return { ok: true, perFile };
    } finally {
      for (let i = acquired.length - 1; i >= 0; i--) {
        fileLock.release(acquired[i]);
      }
    }
  }
  private async writeAtomic(full: string, content: string): Promise<void> {
    let mode = 0o600;
    try {
      const st = await fs.stat(full);
      mode = st.mode & 0o777;
    } catch { }
    const tmp = `${full}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
    try {
      await fs.writeFile(tmp, content, { encoding: "utf-8", mode });
      try {
        await fs.chmod(tmp, mode);
      } catch { }
      await fs.rename(tmp, full);
    } finally {
      await settled(fs.unlink(tmp));
    }
  }
  resolve(file: string): string {
    return resolveAuthorizedPath(this.root, file, this.allowExternal);
  }
  applyInline(before: string, after: string): { ok: boolean; diff: { value: string; added?: boolean; removed?: boolean; count: number }[] } {
    const result = applyEdit({ before, search: "", replace: after });
    return { ok: true, diff: result.diff };
  }
}