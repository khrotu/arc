import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { resolveAuthorizedPath } from "../security/path-policy.js";
import { loadArcIgnore } from "../util/arcignore.js";
import { LruCache } from "../util/lru.js";
import type { TodoState } from "../todo/state.js";
import { settled } from "../util/error.js";
export interface TurnSnapshot {
  turnId: string;
  ts: number;
  files: Record<string, string>;
  root: string;
  todoItems?: { id: string; text: string; state: TodoState }[];
  label?: string;
  sessionId?: string;
  changed?: string[];
}
export interface RestoreResult {
  restored: string[];
  conflicts: string[];
  errors?: string[];
  skipped?: string[];
}
export interface CheckpointStoreOptions {
  dir: string;
  encrypt?: (content: Buffer) => Promise<Buffer>;
  decrypt?: (content: Buffer) => Promise<Buffer>;
}
export class CheckpointStore {
  private metaCache = new LruCache<string, Map<string, TurnSnapshot>>({ max: 50 });
  private hashCache = new LruCache<string, { mtimeMs: number; size: number; hash: string }>({ max: 5000 });
  constructor(private opts: CheckpointStoreOptions) {}
  private async writeMetaFile(metaPath: string, snap: TurnSnapshot): Promise<void> {
    const plain = Buffer.from(JSON.stringify(snap), "utf-8");
    const payload = this.opts.encrypt ? await this.opts.encrypt(plain) : plain;
    const tmpMeta = `${metaPath}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
    try {
      await fs.writeFile(tmpMeta, payload, { mode: 0o600 });
      await fs.rename(tmpMeta, metaPath);
    } finally {
      await settled(fs.unlink(tmpMeta));
    }
  }
  private async readMetaFile(metaPath: string): Promise<TurnSnapshot> {
    const raw = await fs.readFile(metaPath);
    if (!this.opts.decrypt) return JSON.parse(raw.toString("utf-8")) as TurnSnapshot;
    try {
      const plain = await this.opts.decrypt(raw);
      return JSON.parse(plain.toString("utf-8")) as TurnSnapshot;
    } catch {
      const snap = JSON.parse(raw.toString("utf-8")) as TurnSnapshot;
      if (!snap || typeof snap !== "object" || !snap.files) throw new Error("Unable to decrypt checkpoint meta");
      try {
        await this.writeMetaFile(metaPath, snap);
      } catch { }
      return snap;
    }
  }
  static hash(content: string | Buffer): string {
    return crypto.createHash("sha256").update(content).digest("hex").slice(0, 32);
  }
  static isBlobHash(hash: string): boolean {
    return /^[0-9a-f]{32}$/.test(hash) || hash === "__none__";
  }
  private async eachLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        out[at] = await fn(items[at]);
      }
    });
    await Promise.all(workers);
    return out;
  }
  async snapshot(turnId: string, root: string, files: string[], todoItems?: TurnSnapshot["todoItems"], label?: string, sessionId?: string): Promise<TurnSnapshot> {
    const prev = await this.load(root, turnId);
    const map: Record<string, string> = { ...(prev?.files ?? {}) };
    let effectiveFiles = files;
    try {
      const ignore = await loadArcIgnore(root);
      if (ignore.patterns.length || ignore.negations.length) {
        effectiveFiles = files.filter((f) => !ignore.isIgnored(f.replace(/\\/g, "/")));
      }
    } catch { }
    await this.eachLimit(effectiveFiles, 32, async (rel) => {
      let abs: string;
      try {
        abs = resolveAuthorizedPath(root, rel);
      } catch {
        return;
      }
      try {
        const lst = await fs.lstat(abs).catch(() => undefined);
        if (lst?.isSymbolicLink()) return;
      } catch { }
      let st: Awaited<ReturnType<typeof fs.stat>>;
      try {
        st = await fs.stat(abs);
      } catch (e) {
        const code = (e as { code?: string })?.code;
        if (code === "ENOENT" || code === "ENOTDIR") map[rel] = "__none__";
        return;
      }
      if (!st.isFile()) {
        if (!(rel in map)) map[rel] = "__none__";
        return;
      }
      const cached = this.hashCache.get(abs);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        try {
          await settled(fs.stat(this.blobPath(cached.hash)));
          map[rel] = cached.hash;
          return;
        } catch { }
      }
      let content: Buffer;
      try {
        content = await fs.readFile(abs);
      } catch (e) {
        if ((e as { code?: string })?.code === "ENOENT") map[rel] = "__none__";
        return;
      }
      const h = CheckpointStore.hash(content);
      this.hashCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, hash: h });
      try {
        await fs.mkdir(path.dirname(this.blobPath(h)), { recursive: true, mode: 0o700 });
        await this.writeBlob(h, content);
      } catch (e) {
        throw new Error(`Failed to persist checkpoint blob for ${rel}: ${(e as Error)?.message ?? String(e)}`);
      }
      map[rel] = h;
    });
    const snap: TurnSnapshot = { turnId, ts: Date.now(), files: map, root };
    const fresh = new Set(effectiveFiles);
    for (const [rel, hash] of Object.entries(prev?.files ?? {})) {
      if (fresh.has(rel) || !CheckpointStore.isBlobHash(hash) || hash === "__none__") continue;
      try {
        await fs.stat(resolveAuthorizedPath(root, rel));
      } catch {
        map[rel] = "__none__";
        snap.files[rel] = "__none__";
      }
    }
    if (todoItems !== undefined) snap.todoItems = todoItems;
    else if (prev?.todoItems) snap.todoItems = prev.todoItems;
    if (label || prev?.label) snap.label = label ?? prev?.label;
    if (sessionId !== undefined) snap.sessionId = sessionId;
    else if (prev?.sessionId) snap.sessionId = prev.sessionId;
    if (prev?.changed?.length) snap.changed = [...prev.changed];
    const metaPath = this.metaPath(root, turnId);
    await fs.mkdir(path.dirname(metaPath), { recursive: true, mode: 0o700 });
    await this.writeMetaFile(metaPath, snap);
    this.cacheFor(root).set(turnId, snap);
    return snap;
  }
  async listTurns(root: string): Promise<string[]> {
    const dir = this.turnsDir(root);
    let ids: string[] = [];
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      ids = entries.filter((e) => e.isFile() && e.name.endsWith(".json")).map((e) => e.name.replace(/\.json$/, ""));
    } catch {
      return [];
    }
    const cache = this.cacheFor(root);
    const seen = new Set(ids);
    for (const id of [...cache.keys()]) {
      if (!seen.has(id)) cache.delete(id);
    }
    const loaded = await Promise.all(ids.map(async (id) => ({ id, snap: await this.load(root, id).catch(() => undefined) })));
    loaded.sort((a, b) => (b.snap?.ts ?? 0) - (a.snap?.ts ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return loaded.map((t) => t.id);
  }
  async load(root: string, turnId: string): Promise<TurnSnapshot | undefined> {
    const cached = this.cacheFor(root).get(turnId);
    if (cached) return structuredClone(cached);
    try {
      const snap = await this.readMetaFile(this.metaPath(root, turnId));
      if (!snap || typeof snap !== "object" || !snap.files || typeof snap.files !== "object") return;
      for (const [rel, hash] of Object.entries(snap.files)) {
        if (typeof rel !== "string" || typeof hash !== "string" || !CheckpointStore.isBlobHash(hash)) {
          delete snap.files[rel];
        }
      }
      this.cacheFor(root).set(turnId, snap);
      return structuredClone(snap);
    } catch {
      return;
    }
  }
  async restoreSingleFile(root: string, rel: string, hash: string): Promise<RestoreResult> {
    if (!CheckpointStore.isBlobHash(hash)) {
      return { restored: [], conflicts: [], errors: [`${rel}: invalid blob hash`] };
    }
    const snap: TurnSnapshot = { turnId: "(single)", ts: Date.now(), root, files: { [rel]: hash } };
    return this.restoreFiles(root, [snap]);
  }
  async restore(root: string, turnId: string): Promise<RestoreResult> {
    const snap = await this.load(root, turnId);
    if (!snap) throw new Error(`No snapshot for turn ${turnId}`);
    const toRestore = this.filterToChanged(snap);
    const result = await this.restoreFiles(root, [{ ...snap, files: toRestore }]);
    if (!result.errors?.length) {
      await this.deleteNewerThan(root, turnId);
    }
    return result;
  }
  private filterToChanged(snap: TurnSnapshot): Record<string, string> {
    if (!snap.changed?.length) return snap.files;
    const set = new Set(snap.changed.map((c) => c.replace(/\\/g, "/")));
    const out: Record<string, string> = {};
    for (const [rel, h] of Object.entries(snap.files)) {
      const norm = rel.replace(/\\/g, "/");
      if (set.has(rel) || set.has(norm)) out[rel] = h;
    }
    return out;
  }
  async restoreRange(root: string, afterTs: number, beforeTs: number): Promise<RestoreResult> {
    const all = await this.listTurns(root);
    const targets: TurnSnapshot[] = [];
    for (const id of all) {
      const snap = await this.load(root, id);
      if (snap && snap.ts > afterTs && snap.ts <= beforeTs) targets.push(snap);
    }
    if (!targets.length) return { restored: [], conflicts: [] };
    targets.sort((a, b) => a.ts - b.ts);
    const chosen = new Map<string, string>();
    for (const s of targets) {
      for (const [rel, h] of Object.entries(s.files)) {
        if (!chosen.has(rel)) chosen.set(rel, h);
      }
    }
    const changedUnion = new Set<string>();
    let hasChangedInfo = false;
    let hasLegacy = false;
    for (const s of targets) {
      if (Array.isArray(s.changed)) {
        hasChangedInfo = true;
        for (const c of s.changed) changedUnion.add(c.replace(/\\/g, "/"));
      } else {
        hasLegacy = true;
      }
    }
    let files = Object.fromEntries(chosen);
    if (hasChangedInfo && !hasLegacy) {
      const filtered: Record<string, string> = {};
      for (const [rel, h] of Object.entries(files)) {
        const norm = rel.replace(/\\/g, "/");
        if (changedUnion.has(rel) || changedUnion.has(norm)) filtered[rel] = h;
      }
      files = filtered;
    } else if (hasChangedInfo && hasLegacy) {
      const legacyFiles = new Set<string>();
      for (const s of targets) {
        if (!Array.isArray(s.changed)) {
          for (const rel of Object.keys(s.files)) legacyFiles.add(rel.replace(/\\/g, "/"));
        }
      }
      const filtered: Record<string, string> = {};
      for (const [rel, h] of Object.entries(files)) {
        const norm = rel.replace(/\\/g, "/");
        if (changedUnion.has(rel) || changedUnion.has(norm) || legacyFiles.has(rel) || legacyFiles.has(norm)) filtered[rel] = h;
      }
      files = filtered;
    }
    const ordered: TurnSnapshot[] = [{ turnId: "(range)", ts: targets[0].ts, root, files }];
    const result = await this.restoreFiles(root, ordered);
    if (!result.errors?.length) {
      await Promise.all(targets.map(async (t) => {
        await settled(fs.unlink(this.metaPath(root, t.turnId)));
        this.cacheFor(root).delete(t.turnId);
      }));
      await this.gcBlobs(root);
    }
    return result;
  }
  async snapshotWorkspace(turnId: string, root: string, opts: { sessionId?: string; todoItems?: TurnSnapshot["todoItems"]; label?: string } = {}): Promise<TurnSnapshot> {
    const prev = await this.load(root, turnId);
    const already = new Set(Object.keys(prev?.files ?? {}));
    let discovered: string[] = [];
    try {
      const { listCheckpointFiles } = await import("./workspace.js");
      discovered = await listCheckpointFiles(root);
    } catch {
      discovered = [];
    }
    const fresh = discovered.filter((rel) => !already.has(rel) && !already.has(rel.replace(/\\/g, "/")));
    if (!fresh.length) {
      if (!prev) {
        return this.snapshot(turnId, root, [], opts.todoItems, opts.label, opts.sessionId);
      }
      return structuredClone(prev);
    }
    return this.snapshot(turnId, root, fresh, opts.todoItems ?? prev?.todoItems, opts.label ?? prev?.label, opts.sessionId ?? prev?.sessionId);
  }
  async recordAbsent(turnId: string, root: string, rels: string[], sessionId?: string): Promise<TurnSnapshot | undefined> {
    const prev = await this.load(root, turnId);
    if (!prev) return;
    let changed = false;
    for (const raw of rels) {
      const rel = raw.replace(/\\/g, "/");
      if (!(rel in prev.files)) {
        prev.files[rel] = "__none__";
        changed = true;
      }
    }
    if (!changed) return structuredClone(prev);
    if (sessionId !== undefined) prev.sessionId = sessionId;
    prev.ts = Date.now();
    const metaPath = this.metaPath(root, turnId);
    await fs.mkdir(path.dirname(metaPath), { recursive: true, mode: 0o700 });
    await this.writeMetaFile(metaPath, prev);
    this.cacheFor(root).set(turnId, prev);
    return structuredClone(prev);
  }
  async addChanged(turnId: string, root: string, rels: string[]): Promise<void> {
    const prev = await this.load(root, turnId);
    if (!prev) return;
    if (!Array.isArray(prev.changed)) {
      prev.changed = [];
      const metaPathInit = this.metaPath(root, turnId);
      await fs.mkdir(path.dirname(metaPathInit), { recursive: true, mode: 0o700 });
      await this.writeMetaFile(metaPathInit, prev);
      this.cacheFor(root).set(turnId, prev);
      if (!rels.length) return;
    }
    if (!rels.length) return;
    const set = new Set(prev.changed ?? []);
    let dirty = false;
    for (const raw of rels) {
      const rel = raw.replace(/\\/g, "/");
      if (!set.has(rel)) {
        set.add(rel);
        dirty = true;
      }
    }
    if (!dirty) return;
    prev.changed = [...set];
    const metaPath = this.metaPath(root, turnId);
    await fs.mkdir(path.dirname(metaPath), { recursive: true, mode: 0o700 });
    await this.writeMetaFile(metaPath, prev);
    this.cacheFor(root).set(turnId, prev);
  }
  async restoreFileMap(root: string, files: Record<string, string>): Promise<RestoreResult> {
    const snap: TurnSnapshot = { turnId: "(filtered)", ts: Date.now(), root, files };
    return this.restoreFiles(root, [snap]);
  }
  private async restoreFiles(root: string, snaps: TurnSnapshot[]): Promise<RestoreResult> {
    const restored: string[] = [];
    const conflicts: string[] = [];
    const errors: string[] = [];
    const skipped: string[] = [];
    for (const snap of snaps) {
      const entries = Object.entries(snap.files);
      const outcomes = await this.eachLimit(entries, 32, async ([rel, hash]) => {
        if (!CheckpointStore.isBlobHash(hash)) {
          return { rel, ok: false, conflict: false, skipped: false, noop: false, error: "invalid blob hash" };
        }
        let abs: string;
        try {
          abs = resolveAuthorizedPath(root, rel);
        } catch (e) {
          return { rel, ok: false, conflict: false, skipped: false, noop: false, error: (e as Error)?.message ?? String(e) };
        }
        try {
          try {
            const lst = await fs.lstat(abs).catch(() => undefined);
            if (lst?.isSymbolicLink()) {
              return { rel, ok: false, conflict: false, skipped: true, noop: false };
            }
          } catch { }
          if (hash === "__none__") {
            try {
              const lst = await fs.lstat(abs).catch(() => undefined);
              if (lst?.isSymbolicLink()) {
                return { rel, ok: false, conflict: false, skipped: true, noop: false };
              }
              if (!lst) {
                return { rel, ok: true, conflict: false, skipped: false, noop: true };
              }
            } catch { }
            await settled(fs.unlink(abs));
            return { rel, ok: true, conflict: false, skipped: false, noop: false };
          }
          let current: Buffer | undefined;
          try {
            current = await fs.readFile(abs);
          } catch { }
          const conflict = !!(current && CheckpointStore.hash(current) !== hash);
          const stored = await fs.readFile(this.blobPath(hash));
          const raw = this.opts.decrypt ? await this.opts.decrypt(stored) : stored;
          if (CheckpointStore.hash(raw) !== hash) {
            return { rel, ok: false, conflict: false, skipped: false, noop: false, error: "blob content hash mismatch (corrupt)" };
          }
          await fs.mkdir(path.dirname(abs), { recursive: true });
          let existingMode: number | undefined;
          try {
            existingMode = (await fs.stat(abs)).mode;
          } catch { }
          await fs.writeFile(abs, raw);
          if (existingMode !== undefined) {
            try {
              await fs.chmod(abs, existingMode);
            } catch { }
          }
          return { rel, ok: true, conflict, skipped: false, noop: false };
        } catch (e) {
          return { rel, ok: false, conflict: false, skipped: false, noop: false, error: (e as Error)?.message ?? String(e) };
        }
      });
      for (const o of outcomes) {
        if (o.skipped) {
          if (!skipped.includes(o.rel)) skipped.push(o.rel);
          continue;
        }
        if (!o.ok && o.error) errors.push(`${o.rel}: ${o.error}`);
        else if (!o.noop) {
          if (!restored.includes(o.rel)) restored.push(o.rel);
          if (o.conflict && !conflicts.includes(o.rel)) conflicts.push(o.rel);
        }
      }
    }
    const out: RestoreResult = { restored, conflicts };
    if (errors.length) out.errors = errors;
    if (skipped.length) out.skipped = skipped;
    return out;
  }
  async deleteNewerThan(root: string, keepTurnId: string): Promise<void> {
    const all = await this.listTurns(root);
    const idx = all.indexOf(keepTurnId);
    if (idx <= 0) return;
    const newer = all.slice(0, idx);
    await Promise.all(newer.map(async (id) => {
      await settled(fs.unlink(this.metaPath(root, id)));
      this.cacheFor(root).delete(id);
    }));
    await this.gcBlobs(root);
  }
  async deleteTurns(root: string, turnIds: string[]): Promise<void> {
    if (!turnIds.length) return;
    await Promise.all(turnIds.map(async (id) => {
      await settled(fs.unlink(this.metaPath(root, id)));
      this.cacheFor(root).delete(id);
    }));
    await this.gcBlobs(root);
  }
  private async gcBlobs(_root: string): Promise<void> {
    try {
      const referenced = new Set<string>();
      const turnsBase = path.join(this.opts.dir, "turns");
      let rootDirs: string[] = [];
      try {
        rootDirs = (await fs.readdir(turnsBase)).map((name) => path.join(turnsBase, name));
      } catch {
        rootDirs = [this.turnsDir(_root)];
      }
      await Promise.all(rootDirs.map(async (dir) => {
        let entries: string[] = [];
        try {
          entries = (await fs.readdir(dir)).filter((e) => e.endsWith(".json"));
        } catch { return; }
        await Promise.all(entries.map(async (e) => {
          try {
            const raw = await fs.readFile(path.join(dir, e));
            let plain: Buffer;
            if (!this.opts.decrypt) plain = raw;
            else {
              try {
                plain = await this.opts.decrypt(raw);
              } catch {
                plain = raw;
              }
            }
            const snap = JSON.parse(plain.toString("utf-8")) as TurnSnapshot;
            if (snap && snap.files && typeof snap.files === "object") {
              for (const hash of Object.values(snap.files)) {
                if (typeof hash === "string" && CheckpointStore.isBlobHash(hash) && hash !== "__none__") referenced.add(hash);
              }
            }
          } catch { }
        }));
      }));
      const blobsDir = path.join(this.opts.dir, "objects");
      const blobDirs = await fs.readdir(blobsDir, { withFileTypes: true });
      await Promise.all(blobDirs.map(async (dirEnt) => {
        if (!dirEnt.isDirectory()) return;
        const subDir = path.join(blobsDir, dirEnt.name);
        const files = await fs.readdir(subDir);
        await Promise.all(files.map(async (f) => {
          if (f.includes(".tmp.")) return;
          const hash = f.endsWith(".bin") ? f.slice(0, -4) : f;
          if (!referenced.has(hash)) await fs.unlink(path.join(subDir, f)).catch(() => {});
        }));
      }));
    } catch { }
  }
  async blobContent(hash: string): Promise<Buffer | undefined> {
    if (!CheckpointStore.isBlobHash(hash) || hash === "__none__") return;
    try {
      const stored = await fs.readFile(this.blobPath(hash));
      const raw = this.opts.decrypt ? await this.opts.decrypt(stored) : stored;
      if (CheckpointStore.hash(raw) !== hash) return;
      return raw;
    } catch {
      return;
    }
  }
  async clear(root: string) {
    const dir = this.turnsDir(root);
    try {
      const entries = await fs.readdir(dir);
      await Promise.all(entries.map((e) => fs.unlink(path.join(dir, e))));
    } catch { }
    this.metaCache.delete(root);
    await this.gcBlobs(root);
  }
  async compare(root: string, turnA: string, turnB: string): Promise<{ added: string[]; removed: string[]; modified: string[] }> {
    const snapA = await this.load(root, turnA);
    const snapB = await this.load(root, turnB);
    if (!snapA || !snapB) throw new Error("One or both snapshots not found");
    const added: string[] = [];
    const removed: string[] = [];
    const modified: string[] = [];
    const allFiles = new Set([...Object.keys(snapA.files), ...Object.keys(snapB.files)]);
    const norm = (h: string | undefined): string | undefined => (!h || h === "__none__" ? undefined : h);
    for (const file of allFiles) {
      const hashA = norm(snapA.files[file]);
      const hashB = norm(snapB.files[file]);
      if (!hashA && hashB) added.push(file);
      else if (hashA && !hashB) removed.push(file);
      else if (hashA !== hashB) modified.push(file);
    }
    return { added, removed, modified };
  }
  private cacheFor(root: string): Map<string, TurnSnapshot> {
    let m = this.metaCache.get(root);
    if (!m) {
      m = new Map();
      this.metaCache.set(root, m);
    }
    while (m.size > 200) {
      const oldest = m.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      m.delete(oldest);
    }
    return m;
  }  private blobPath(hash: string): string {
    return path.join(this.opts.dir, "objects", hash.slice(0, 2), `${hash}.bin`);
  }
  private async writeBlob(hash: string, content: string | Buffer): Promise<void> {
    const blobPath = this.blobPath(hash);
    try {
      const existing = await fs.readFile(blobPath);
      const raw = this.opts.decrypt ? await this.opts.decrypt(existing) : existing;
      if (CheckpointStore.hash(raw) === hash) return;
    } catch { }
    const payload = this.opts.encrypt
      ? await this.opts.encrypt(Buffer.isBuffer(content) ? content : Buffer.from(content))
      : content;
    const tmp = `${blobPath}.tmp.${process.pid}.${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
    try {
      await fs.writeFile(tmp, payload, { mode: 0o600 });
      await fs.rename(tmp, blobPath);
    } finally {
      await settled(fs.unlink(tmp));
    }
    const check = await fs.readFile(blobPath);
    const checkRaw = this.opts.decrypt ? await this.opts.decrypt(check) : check;
    if (CheckpointStore.hash(checkRaw) !== hash) {
      await settled(fs.unlink(blobPath));
      throw new Error(`blob verification failed for ${hash}`);
    }
  }
  private turnsDir(root: string): string {
    const id = encodeURIComponent(root);
    return path.join(this.opts.dir, "turns", id);
  }
  private metaPath(root: string, turnId: string): string {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(turnId)) throw new Error("Invalid checkpoint turn id");
    return path.join(this.turnsDir(root), `${turnId}.json`);
  }
}