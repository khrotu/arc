import { describe, it, expect, afterEach, vi } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { FileLockManager } from "../src/edit/lock";
import { createTempDirs } from "./util/helpers";
const temp = createTempDirs();
afterEach(async () => {
  vi.useRealTimers();
  await temp.cleanup();
});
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
    await Promise.resolve();
    expect(order).toEqual([]);
    locks.release("a.txt");
    await second;
    expect(order).toEqual(["second"]);
  });
  it("times out with a clear error instead of hanging when the lock is held", async () => {
    vi.useFakeTimers();
    const locks = new FileLockManager();
    await locks.acquire("stuck.txt");
    const rejected = expect(locks.acquire("stuck.txt", 20)).rejects.toThrow(/Timed out waiting for file lock/);
    await vi.advanceTimersByTimeAsync(25);
    await rejected;
    locks.release("stuck.txt");
    await locks.acquire("stuck.txt", 20);
    locks.release("stuck.txt");
  });
  it("treats different spellings of the same path as one lock", async () => {
    vi.useFakeTimers();
    const locks = new FileLockManager();
    const tmp = await temp.dir("arc-lock-");
    const a = path.join(tmp, "a.txt");
    const b = path.join(tmp, "sub", "..", "a.txt");
    await locks.acquire(a);
    const rejected = expect(locks.acquire(b, 20)).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(25);
    await rejected;
    locks.release(a);
    await locks.acquire(b, 200);
    locks.release(b);
  });
});