import { describe, it, expect } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { FileLockManager } from "../src/edit/lock";
describe("FileLockManager", () => {
  it("serializes concurrent holders of the same file", async () => {
    const locks = new FileLockManager();
    const order: string[] = [];
    await locks.acquire("a.txt");
    const second = (async () => {
      await locks.acquire("a.txt");
      order.push("second");
      locks.release("a.txt");
    })();
    await new Promise((r) => setTimeout(r, 25));
    expect(order).toEqual([]);
    locks.release("a.txt");
    await second;
    expect(order).toEqual(["second"]);
  });
  it("times out with a clear error instead of hanging when the lock is held", async () => {
    const locks = new FileLockManager();
    await locks.acquire("stuck.txt");
    await expect(locks.acquire("stuck.txt", 20)).rejects.toThrow(/Timed out waiting for file lock/);
    locks.release("stuck.txt");
    await locks.acquire("stuck.txt", 20);
    locks.release("stuck.txt");
  });
  it("treats different spellings of the same path as one lock", async () => {
    const locks = new FileLockManager();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "arc-lock-"));
    try {
      const a = path.join(tmp, "a.txt");
      const b = path.join(tmp, "sub", "..", "a.txt");
      await locks.acquire(a);
      await expect(locks.acquire(b, 20)).rejects.toThrow(/Timed out/);
      locks.release(a);
      await locks.acquire(b, 200);
      locks.release(b);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});