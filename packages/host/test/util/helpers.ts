import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
export function createTempDirs() {
  const dirs: string[] = [];
  return {
    async dir(prefix: string): Promise<string> {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    },
    async cleanup(): Promise<void> {
      await Promise.all(dirs.splice(0).map((dir) =>
        fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 }).catch(() => {})));
    },
  };
}
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
export async function rmWithRetry(dir: string, attempts = 40): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i === attempts - 1 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) throw e;
      await delay(100);
    }
  }
}
export async function waitFor(predicate: () => boolean, timeoutMs = 3000, intervalMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await delay(intervalMs);
  }
}