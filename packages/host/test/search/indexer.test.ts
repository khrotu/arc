import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { matchesAny, walk } from "../../src/search/indexer";
import { createTempDirs } from "../util/helpers";
const temp = createTempDirs();
afterEach(async () => {
  await temp.cleanup();
});
async function makeTree(root: string, files: string[]): Promise<void> {
  for (const rel of files) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, "content", "utf-8");
  }
}
describe("search indexer walk", () => {
  it("includes matching files and skips excluded directories", async () => {
    const root = await temp.dir("arc-walk-");
    await makeTree(root, [
      "src/a.ts",
      "src/b.js",
      "node_modules/pkg/index.ts",
      "dist/out.ts",
      ".git/config.ts",
      "src/.cache/x.ts",
    ]);
    const files = await walk(root, ["**/*.ts"], ["**/node_modules/**", "**/dist/**", "**/.git/**", "**/.cache/**"]);
    expect(files.sort()).toEqual(["src/a.ts"]);
  });
  it("honors the ignore callback for files and directories", async () => {
    const root = await temp.dir("arc-walk-ignore-");
    await makeTree(root, ["src/keep.ts", "src/skip.ts", "secret/hidden.ts"]);
    const ignored = new Set(["secret/", "src/skip.ts"]);
    const files = await walk(root, ["**/*.ts"], [], { ignore: { isIgnored: (f) => ignored.has(f) } });
    expect(files).toEqual(["src/keep.ts"]);
  });
  it("caps results at maxFiles", async () => {
    const root = await temp.dir("arc-walk-max-");
    await makeTree(root, ["src/a.ts", "src/b.ts", "src/c.ts"]);
    const files = await walk(root, ["**/*.ts"], [], { maxFiles: 2 });
    expect(files).toHaveLength(2);
  });
});
describe("matchesAny", () => {
  it("matches glob patterns against paths", () => {
    expect(matchesAny("src/a.ts", ["**/*.ts", "**/*.js"])).toBe(true);
    expect(matchesAny("src/a.js", ["**/*.ts"])).toBe(false);
    expect(matchesAny("a/b.ts", [])).toBe(false);
  });
});