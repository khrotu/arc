import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parseOpencodeVer, refreshOpencodeVer, VERSIONS_FILE } from "../src/providers/versions";
import { OPENCODE_UA, OPENCODE_VER_DEFAULT, setOpencodeVer } from "../src/providers/attribution";
let dir = "";
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "arc-ver-"));
});
afterEach(async () => {
  setOpencodeVer(OPENCODE_VER_DEFAULT);
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});
describe("versions cache", () => {
  it("parses release tag names", () => {
    expect(parseOpencodeVer({ tag_name: "v1.18.31" })).toBe("1.18.31");
    expect(parseOpencodeVer({ tag_name: "1.2.3" })).toBe("1.2.3");
    expect(parseOpencodeVer({ tag_name: "v2.0.0-rc.1" })).toBe("2.0.0-rc.1");
    expect(parseOpencodeVer({ name: "v2.0.0" })).toBe("2.0.0");
    expect(parseOpencodeVer({})).toBeUndefined();
    expect(parseOpencodeVer({ tag_name: "not-a-version" })).toBeUndefined();
  });
  it("fetches releases and caches to the versions file", async () => {
    const cachePath = path.join(dir, VERSIONS_FILE);
    const fetchImpl = (async () => new Response(JSON.stringify({ tag_name: "v9.9.9" }), { status: 200 })) as typeof fetch;
    const ver = await refreshOpencodeVer({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(ver).toBe("9.9.9");
    expect(OPENCODE_UA).toBe("opencode/latest/9.9.9/cli");
    const cached = await refreshOpencodeVer({
      fetchImpl: (async () => { throw new Error("no network"); }) as typeof fetch,
      cachePath,
      ttlMs: 60_000,
    });
    expect(cached).toBe("9.9.9");
    const raw = JSON.parse(await fs.readFile(cachePath, "utf8")) as { data?: unknown[] };
    expect(raw.data).toEqual(["9.9.9"]);
  });
  it("ignores invalid releases and leaves the active UA unchanged", async () => {
    const cachePath = path.join(dir, VERSIONS_FILE);
    const fetchImpl = (async () => new Response(JSON.stringify({ tag_name: "nightly" }), { status: 200 })) as typeof fetch;
    const ver = await refreshOpencodeVer({ fetchImpl, cachePath, ttlMs: 60_000 });
    expect(ver).toBeUndefined();
    expect(OPENCODE_UA).toBe(`opencode/latest/${OPENCODE_VER_DEFAULT}/cli`);
    await expect(fs.stat(cachePath)).rejects.toThrow();
  });
});