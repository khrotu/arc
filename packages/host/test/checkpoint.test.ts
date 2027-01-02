import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CheckpointStore } from "../src/checkpoint/store";
import { listCheckpointFiles, statCheckpointFiles, normalizeRel } from "../src/checkpoint/workspace";
let work: string;
let storeDir: string;
let store: CheckpointStore;
let root: string;
beforeEach(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), "arc-ckpt-"));
  storeDir = path.join(work, "store");
  store = new CheckpointStore({ dir: storeDir });
  root = path.join(work, "ws");
  await fs.mkdir(root, { recursive: true });
});
afterEach(async () => {
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
describe("CheckpointStore", () => {
  it("drops invalid blob hashes on load", async () => {
    const f = path.join(root, "a.txt");
    await fs.writeFile(f, "hello\n", "utf-8");
    await store.snapshot("t1", root, ["a.txt"]);
    const snap = await store.load(root, "t1");
    expect(snap).toBeDefined();
    snap!.files["evil"] = "../../../../etc/passwd";
    snap!.files["short"] = "abc123";
    const metaDir = path.join(storeDir, "turns", encodeURIComponent(root));
    await fs.writeFile(path.join(metaDir, "t1.json"), JSON.stringify(snap), "utf-8");
    const fresh = new CheckpointStore({ dir: storeDir });
    const reloaded = await fresh.load(root, "t1");
    expect(reloaded!.files["evil"]).toBeUndefined();
    expect(reloaded!.files["short"]).toBeUndefined();
    expect(reloaded!.files["a.txt"]).toMatch(/^[0-9a-f]{32}$/);
  });
  it("snapshots and restores edited files", async () => {
    const f = path.join(root, "a.txt");
    await fs.writeFile(f, "before\n", "utf-8");
    await store.snapshot("t1", root, ["a.txt"]);
    await fs.writeFile(f, "after\n", "utf-8");
    const r = await store.restore(root, "t1");
    expect(r.restored).toContain("a.txt");
    expect(await fs.readFile(f, "utf-8")).toBe("before\n");
  });
  it("deletes files that did not exist before the turn", async () => {
    const f = path.join(root, "new.txt");
    await fs.writeFile(f, "hello", "utf-8");
    await store.snapshot("t1", root, ["new.txt"]);
    await fs.unlink(f);
    const r = await store.restore(root, "t1");
    expect(r.restored).toContain("new.txt");
    expect(await fs.readFile(f, "utf-8")).toBe("hello");
  });
  it("drops later snapshots on restore", async () => {
    const f = path.join(root, "a.txt");
    await fs.writeFile(f, "v1", "utf-8");
    await store.snapshot("t1", root, ["a.txt"]);
    await fs.writeFile(f, "v2", "utf-8");
    await store.snapshot("t2", root, ["a.txt"]);
    await fs.writeFile(f, "v3", "utf-8");
    await store.snapshot("t3", root, ["a.txt"]);
    await store.restore(root, "t1");
    const turns = await store.listTurns(root);
    expect(turns).toEqual(["t1"]);
  });
  it("cost scales with touched files, not repo size (perf characteristic)", { timeout: 30_000 }, async () => {
    for (let i = 0; i < 5000; i++) {
      await fs.writeFile(path.join(root, `noise-${i}.txt`), "noise");
    }
    const target = path.join(root, "mine.txt");
    await fs.writeFile(target, "v1", "utf-8");
    const t0 = Date.now();
    await store.snapshot("t1", root, ["mine.txt"]);
    const t1 = Date.now();
    expect(t1 - t0).toBeLessThan(1000);
    const blobDir = path.join(storeDir, "objects");
    const blobs = await fs.readdir(blobDir).catch(() => []);
    let total = 0;
    async function count(d: string) {
      const es = await fs.readdir(d, { withFileTypes: true });
      for (const e of es) {
        if (e.isDirectory()) await count(path.join(d, e.name));
        else total++;
      }
    }
    await count(blobDir);
    expect(total).toBe(1);
  });
  it("reports conflicts when current content differs from snapshot", async () => {
    const f = path.join(root, "a.txt");
    await fs.writeFile(f, "snap", "utf-8");
    await store.snapshot("t1", root, ["a.txt"]);
    await fs.writeFile(f, "user-edit", "utf-8");
    const r = await store.restore(root, "t1");
    expect(r.conflicts).toContain("a.txt");
    expect(await fs.readFile(f, "utf-8")).toBe("snap");
  });
  it("gc keeps blobs still referenced by another workspace root", async () => {
    const rootB = path.join(work, "ws-b");
    await fs.mkdir(rootB, { recursive: true });
    const fa = path.join(root, "a.txt");
    const fb = path.join(rootB, "b.txt");
    await fs.writeFile(fa, "shared-content", "utf-8");
    await fs.writeFile(fb, "shared-content", "utf-8");
    await store.snapshot("t1", root, ["a.txt"]);
    await store.snapshot("t1", rootB, ["b.txt"]);
    await store.restoreRange(root, 0, Date.now());
    expect(await store.listTurns(root)).toEqual([]);
    await fs.writeFile(fb, "changed", "utf-8");
    const r = await store.restore(rootB, "t1");
    expect(r.restored).toContain("b.txt");
    expect(await fs.readFile(fb, "utf-8")).toBe("shared-content");
  });
  it("clears orphaned checkpoint blobs when clearing a workspace", async () => {
    const f = path.join(root, "a.txt");
    await fs.writeFile(f, "hello", "utf-8");
    const snap = await store.snapshot("t1", root, ["a.txt"]);
    const hash = snap.files["a.txt"];
    const blob = path.join(storeDir, "objects", hash.slice(0, 2), `${hash}.bin`);
    expect((await fs.stat(blob)).isFile()).toBe(true);
    await store.clear(root);
    await expect(fs.stat(blob)).rejects.toThrow();
  });
  it("rejects invalid turn ids and restoring a missing snapshot", async () => {
    await expect(store.snapshot("../evil", root, [])).rejects.toThrow("Invalid checkpoint turn id");
    await expect(store.restore(root, "missing-turn")).rejects.toThrow(/No snapshot for turn missing-turn/);
  });
});
describe("CheckpointStore todo round-trip", () => {
  it("persists and restores todo state", async () => {
    const todos = [
      { id: "1", text: "first", state: "done" as const },
      { id: "2", text: "second", state: "in_progress" as const },
    ];
    await store.snapshot("t1", root, [], todos);
    const loaded = await store.load(root, "t1");
    expect(loaded?.todoItems).toEqual(todos);
  });
  it("retract restores the todo state from the snapshot", async () => {
    const target = path.join(root, "a.txt");
    await fs.writeFile(target, "v1", "utf-8");
    await store.snapshot("t1", root, ["a.txt"], [
      { id: "1", text: "alpha", state: "done" },
      { id: "2", text: "beta", state: "in_progress" },
    ]);
    await store.snapshot("t2", root, ["a.txt"], [
      { id: "1", text: "alpha", state: "done" },
      { id: "2", text: "beta", state: "done" },
      { id: "3", text: "gamma (sub:writer)", state: "in_progress" },
    ]);
    const r = await store.restore(root, "t1");
    expect(r.restored).toContain("a.txt");
    const loaded = await store.load(root, "t1");
    expect(loaded?.todoItems?.map((t) => t.id)).toEqual(["1", "2"]);
  });
});
describe("CheckpointStore workspace snapshot", () => {
  it("scans workspace files while excluding noise, oversized files, and symlinks", async () => {
    await fs.writeFile(path.join(root, "keep.txt"), "keep");
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "app.ts"), "app");
    await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await fs.writeFile(path.join(root, "node_modules", "pkg", "index.js"), "x");
    await fs.mkdir(path.join(root, ".git"), { recursive: true });
    await fs.writeFile(path.join(root, ".git", "HEAD"), "x");
    await fs.mkdir(path.join(root, ".arc"), { recursive: true });
    await fs.writeFile(path.join(root, ".arc", "secret.json"), "x");
    await fs.writeFile(path.join(root, "big.bin"), Buffer.alloc(1_000_001));
    let linked = false;
    try {
      await fs.symlink(path.join(root, "keep.txt"), path.join(root, "link.txt"));
      linked = true;
    } catch { }
    const files = await listCheckpointFiles(root);
    expect(files).toContain("keep.txt");
    expect(files).toContain("src/app.ts");
    expect(files.some((f) => f.includes("node_modules") || f.startsWith(".git/") || f.startsWith(".arc/") || f === "big.bin")).toBe(false);
    if (linked) expect(files).not.toContain("link.txt");
    expect(normalizeRel("\\src\\app.ts")).toBe("src/app.ts");
    const snap = await store.snapshotWorkspace("t1", root);
    expect(Object.keys(snap.files).sort()).toEqual([...files].sort());
    await fs.writeFile(path.join(root, "keep.txt"), "changed");
    const r = await store.restore(root, "t1");
    expect(r.restored).toContain("keep.txt");
    expect(await fs.readFile(path.join(root, "keep.txt"), "utf-8")).toBe("keep");
  });
  it("honors maxFiles and reports stat metadata", async () => {
    for (let i = 0; i < 4; i++) await fs.writeFile(path.join(root, `f${i}.txt`), "x");
    const stats = await statCheckpointFiles(root, { maxFiles: 2 });
    expect(stats.size).toBe(2);
  });
});
describe("CheckpointStore compare, blob integrity, and encryption", () => {
  it("reports added, modified, and removed files between turns", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "v1");
    await store.snapshot("t1", root, ["a.txt"]);
    await fs.writeFile(path.join(root, "a.txt"), "v2");
    await fs.writeFile(path.join(root, "b.txt"), "b1");
    await store.snapshot("t2", root, ["a.txt", "b.txt"]);
    const diff = await store.compare(root, "t1", "t2");
    expect(diff).toEqual({ added: ["b.txt"], removed: [], modified: ["a.txt"] });
    await fs.unlink(path.join(root, "a.txt"));
    await store.snapshot("t3", root, ["a.txt", "b.txt"]);
    const diffBack = await store.compare(root, "t2", "t3");
    expect(diffBack.removed).toContain("a.txt");
  });
  it("reads verified blob content and rejects invalid hashes", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "content");
    const snap = await store.snapshot("t1", root, ["a.txt"]);
    const hash = snap.files["a.txt"];
    const blob = await store.blobContent(hash);
    expect(blob?.toString("utf-8")).toBe("content");
    expect(await store.blobContent("../../etc/passwd")).toBeUndefined();
    expect(await store.blobContent("0".repeat(32))).toBeUndefined();
    expect(await store.blobContent("__none__")).toBeUndefined();
  });
  it("round-trips encrypted metadata and blobs and detects corrupt blobs", async () => {
    const xor = (b: Buffer): Buffer => Buffer.from(b.map((x) => x ^ 0x5a));
    const encDir = path.join(work, "store-enc");
    const enc = new CheckpointStore({ dir: encDir, encrypt: async (b) => xor(b), decrypt: async (b) => xor(b) });
    const file = path.join(root, "a.txt");
    await fs.writeFile(file, "v1", "utf-8");
    const snap = await enc.snapshot("t1", root, ["a.txt"]);
    const hash = snap.files["a.txt"];
    const blobPath = path.join(encDir, "objects", hash.slice(0, 2), `${hash}.bin`);
    expect((await fs.readFile(blobPath)).toString("utf-8")).not.toBe("v1");
    expect((await enc.blobContent(hash))?.toString("utf-8")).toBe("v1");
    await fs.writeFile(file, "v2", "utf-8");
    const restored = await enc.restore(root, "t1");
    expect(restored.restored).toContain("a.txt");
    expect(await fs.readFile(file, "utf-8")).toBe("v1");
    await fs.writeFile(blobPath, xor(Buffer.from("tampered")));
    const corrupt = await enc.restore(root, "t1");
    expect(corrupt.errors?.some((e) => e.includes("blob content hash mismatch"))).toBe(true);
  });
  it("filters restore to changed files and records absent paths", async () => {
    const a = path.join(root, "a.txt");
    const b = path.join(root, "b.txt");
    await fs.writeFile(a, "a0");
    await fs.writeFile(b, "b0");
    await store.snapshot("t1", root, ["a.txt", "b.txt"]);
    await store.addChanged("t1", root, ["a.txt"]);
    await fs.writeFile(a, "a1");
    await fs.writeFile(b, "b1");
    await store.restore(root, "t1");
    expect(await fs.readFile(a, "utf-8")).toBe("a0");
    expect(await fs.readFile(b, "utf-8")).toBe("b1");
    await store.snapshot("t2", root, ["a.txt"]);
    const absent = path.join(root, "new.txt");
    await fs.writeFile(absent, "temp");
    await store.recordAbsent("t2", root, ["new.txt"]);
    await store.restore(root, "t2");
    await expect(fs.readFile(absent, "utf-8")).rejects.toThrow();
  });
});
describe("CheckpointStore snapshot failure safety", () => {
  it("rejects and writes no metadata when blob persistence fails", async () => {
    const file = path.join(root, "a.txt");
    await fs.writeFile(file, "hello", "utf-8");
    const brokenDir = path.join(work, "store-broken");
    const broken = new CheckpointStore({
      dir: brokenDir,
      encrypt: async (b) => b,
      decrypt: async () => Buffer.from("corrupt"),
    });
    await expect(broken.snapshot("t1", root, ["a.txt"])).rejects.toThrow(/Failed to persist checkpoint blob|blob verification failed/);
    expect(await fs.readFile(file, "utf-8")).toBe("hello");
    expect(await broken.load(root, "t1")).toBeUndefined();
    const metaPath = path.join(brokenDir, "turns", encodeURIComponent(root), "t1.json");
    await expect(fs.stat(metaPath)).rejects.toThrow();
    const missingStore = new CheckpointStore({ dir: path.join(work, "store-missing") });
    const missingSnap = await missingStore.snapshot("t2", root, ["missing.txt"]);
    expect(missingSnap.files["missing.txt"]).toBe("__none__");
  });
});