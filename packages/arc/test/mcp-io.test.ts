import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { McpAggregator } from "@arc/host/mcp/mcp";
import type { McpTransport } from "@arc/host/mcp/client";
const tmpState = vi.hoisted(() => ({ dir: "" }));
const vscodeMock = vi.hoisted(() => ({
  env: {
    asExternalUri: vi.fn(async (uri: unknown) => uri),
    openExternal: vi.fn(async () => true),
  },
  Uri: {
    parse: vi.fn((url: string) => ({ path: url, toString: () => url })),
  },
}));
const oauthMocks = vi.hoisted(() => ({
  refreshTokens: vi.fn(),
  runAuthorizationFlow: vi.fn(),
}));
vi.mock("vscode", () => vscodeMock);
vi.mock("@arc/host/mcp/oauth", () => oauthMocks);
vi.mock("@arc/host/arc-dir", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const p = await import("node:path");
  return { ...actual, getWorkspaceArcDir: () => p.join(tmpState.dir, "ws") };
});
import { hydrateMcp, initMcpIo, mcpOAuthDelegate, persistMcpConfig } from "../src/extension/mcp-io.ts";
import { mcpOAuthSecretKey, mcpSecretKey } from "../src/extension/ext-utils.ts";
function makeSecrets() {
  const map = new Map<string, string>();
  return {
    map,
    get: vi.fn(async (key: string) => map.get(key)),
    store: vi.fn(async (key: string, value: string) => {
      map.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      map.delete(key);
    }),
  };
}
type StoredServer = { name: string; enabled: boolean; transport: McpTransport };
function fakeAggregator(servers: StoredServer[] = []) {
  const added: StoredServer[] = [];
  const list = servers.map((s) => ({ ...s, tools: [], toolCount: 0, resources: [], prompts: [], status: "idle" }));
  const mcp = {
    addServer: vi.fn(async (cfg: StoredServer) => {
      added.push(cfg);
    }),
    listServers: vi.fn(() => list),
  } as unknown as McpAggregator;
  return { mcp, added };
}
const configPath = () => path.join(tmpState.dir, "ws", "mcp.json");
async function writeConfig(mcpServers: Record<string, unknown>) {
  await fs.mkdir(path.dirname(configPath()), { recursive: true });
  await fs.writeFile(configPath(), JSON.stringify({ mcpServers }), "utf8");
}
async function readConfig() {
  return JSON.parse(await fs.readFile(configPath(), "utf8")) as {
    mcpServers: Record<string, { enabled: boolean; transport: McpTransport }>;
  };
}
describe("mcp-io", () => {
  let secrets: ReturnType<typeof makeSecrets>;
  beforeAll(async () => {
    tmpState.dir = await fs.mkdtemp(path.join(os.tmpdir(), "arc-mcp-io-"));
  });
  afterAll(async () => {
    await fs.rm(tmpState.dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await fs.rm(path.join(tmpState.dir, "ws"), { recursive: true, force: true });
    secrets = makeSecrets();
    initMcpIo({ log: {} as never, secrets: secrets as never });
    oauthMocks.refreshTokens.mockReset();
    oauthMocks.runAuthorizationFlow.mockReset();
    vscodeMock.env.openExternal.mockClear();
    vscodeMock.env.asExternalUri.mockClear();
    vscodeMock.Uri.parse.mockClear();
  });
  describe("hydrateMcp", () => {
    it("migrates legacy HTTP headers into SecretStorage and keeps them on the loaded transport", async () => {
      await writeConfig({
        github: {
          transport: { type: "http", url: "https://mcp.example", headers: { Authorization: "Bearer file-secret" } },
        },
      });
      const { mcp, added } = fakeAggregator();
      await hydrateMcp(mcp, "root");
      expect(added).toEqual([
        {
          name: "github",
          enabled: true,
          transport: { type: "http", url: "https://mcp.example", headers: { Authorization: "Bearer file-secret" } },
        },
      ]);
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "github")) ?? "null")).toEqual({
        headers: { Authorization: "Bearer file-secret" },
      });
    });
    it("prefers stored secrets over missing legacy fields and preserves OAuth metadata", async () => {
      secrets.map.set(mcpSecretKey("root", "stored"), JSON.stringify({ headers: { Authorization: "Bearer stored" } }));
      secrets.map.set(mcpOAuthSecretKey("root", "oauth"), JSON.stringify({ tokens: { accessToken: "keep" } }));
      await writeConfig({
        stored: { transport: { type: "sse", url: "https://sse.example" } },
        oauth: { transport: { type: "http", url: "https://oauth.example", auth: "oauth" } },
      });
      const { mcp, added } = fakeAggregator();
      await hydrateMcp(mcp, "root");
      expect(added[0].transport).toEqual({
        type: "sse",
        url: "https://sse.example",
        headers: { Authorization: "Bearer stored" },
      });
      expect(JSON.parse(secrets.map.get(mcpOAuthSecretKey("root", "oauth")) ?? "null")).toEqual({
        tokens: { accessToken: "keep" },
        serverUrl: "https://oauth.example",
      });
    });
    it("migrates legacy stdio env, args, and cwd into SecretStorage", async () => {
      await writeConfig({
        local: {
          enabled: false,
          transport: { type: "stdio", command: "npx", args: ["-y", "pkg"], env: { API_KEY: "secret" }, cwd: "/work" },
        },
      });
      const { mcp, added } = fakeAggregator();
      await hydrateMcp(mcp, "root");
      expect(added).toEqual([
        {
          name: "local",
          enabled: false,
          transport: { type: "stdio", command: "npx", args: ["-y", "pkg"], env: { API_KEY: "secret" }, cwd: "/work" },
        },
      ]);
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "local")) ?? "null")).toEqual({
        env: { API_KEY: "secret" },
        args: ["-y", "pkg"],
        cwd: "/work",
      });
    });
    it("keeps stored HTTP headers when legacy file headers also exist", async () => {
      const stored = { headers: { Authorization: "Bearer stored" } };
      secrets.map.set(mcpSecretKey("root", "both"), JSON.stringify(stored));
      await writeConfig({
        both: {
          transport: { type: "http", url: "https://both.example", headers: { Authorization: "Bearer legacy" } },
        },
      });
      const { mcp, added } = fakeAggregator();
      await hydrateMcp(mcp, "root");
      expect(added).toEqual([
        {
          name: "both",
          enabled: true,
          transport: { type: "http", url: "https://both.example", headers: { Authorization: "Bearer stored" } },
        },
      ]);
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "both")) ?? "null")).toEqual(stored);
    });
    it("keeps stored stdio env, args, and cwd when legacy file fields also exist", async () => {
      const stored = { env: { STORED: "1" }, args: ["stored-arg"], cwd: "/stored" };
      secrets.map.set(mcpSecretKey("root", "both-stdio"), JSON.stringify(stored));
      await writeConfig({
        "both-stdio": {
          transport: {
            type: "stdio",
            command: "npx",
            args: ["legacy-arg"],
            env: { LEGACY: "1" },
            cwd: "/legacy",
          },
        },
      });
      const { mcp, added } = fakeAggregator();
      await hydrateMcp(mcp, "root");
      expect(added).toEqual([
        {
          name: "both-stdio",
          enabled: true,
          transport: { type: "stdio", command: "npx", args: ["stored-arg"], env: { STORED: "1" }, cwd: "/stored" },
        },
      ]);
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "both-stdio")) ?? "null")).toEqual(stored);
    });
    it("treats a missing config file as empty", async () => {
      const { mcp, added } = fakeAggregator();
      await expect(hydrateMcp(mcp, "root")).resolves.toBeUndefined();
      expect(added).toEqual([]);
    });
  });
  describe("persistMcpConfig", () => {
    it("strips secrets from mcp.json, deletes stale secret entries, and round-trips through hydrate", async () => {
      secrets.map.set(mcpOAuthSecretKey("root", "http-secret"), JSON.stringify({ tokens: { accessToken: "keep" } }));
      secrets.map.set(mcpSecretKey("root", "http-plain"), JSON.stringify({ headers: { Old: "stale" } }));
      secrets.map.set(mcpOAuthSecretKey("root", "http-plain"), JSON.stringify({ serverUrl: "https://old" }));
      secrets.map.set(mcpSecretKey("root", "stdio-plain"), JSON.stringify({ env: { OLD: "stale" } }));
      const { mcp } = fakeAggregator([
        {
          name: "http-secret",
          enabled: true,
          transport: { type: "http", url: "https://h1.example", headers: { Authorization: "Bearer h1-secret" }, auth: "oauth" },
        },
        { name: "http-plain", enabled: true, transport: { type: "http", url: "https://h2.example" } },
        {
          name: "stdio-secret",
          enabled: true,
          transport: { type: "stdio", command: "npx", args: ["-y", "pkg"], env: { TOKEN: "stdio-token-value" }, cwd: "/work" },
        },
        { name: "stdio-plain", enabled: false, transport: { type: "stdio", command: "node" } },
      ]);
      await persistMcpConfig(mcp, "root");
      const raw = await fs.readFile(configPath(), "utf8");
      expect(raw).not.toContain("h1-secret");
      expect(raw).not.toContain("stdio-token-value");
      expect(raw).not.toContain("Authorization");
      expect(raw).not.toContain("/work");
      const config = await readConfig();
      expect(config.mcpServers).toEqual({
        "http-secret": {
          enabled: true,
          transport: { type: "http", url: "https://h1.example", auth: "oauth" },
        },
        "http-plain": {
          enabled: true,
          transport: { type: "http", url: "https://h2.example" },
        },
        "stdio-secret": {
          enabled: true,
          transport: { type: "stdio", command: "npx" },
        },
        "stdio-plain": {
          enabled: false,
          transport: { type: "stdio", command: "node" },
        },
      });
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "http-secret")) ?? "null")).toEqual({
        headers: { Authorization: "Bearer h1-secret" },
      });
      expect(JSON.parse(secrets.map.get(mcpOAuthSecretKey("root", "http-secret")) ?? "null")).toEqual({
        tokens: { accessToken: "keep" },
        serverUrl: "https://h1.example",
      });
      expect(secrets.map.get(mcpSecretKey("root", "http-plain"))).toBeUndefined();
      expect(secrets.map.get(mcpOAuthSecretKey("root", "http-plain"))).toBeUndefined();
      expect(JSON.parse(secrets.map.get(mcpSecretKey("root", "stdio-secret")) ?? "null")).toEqual({
        env: { TOKEN: "stdio-token-value" },
        args: ["-y", "pkg"],
        cwd: "/work",
      });
      expect(secrets.map.get(mcpSecretKey("root", "stdio-plain"))).toBeUndefined();
      const reloaded = fakeAggregator();
      await hydrateMcp(reloaded.mcp, "root");
      expect(reloaded.added.map((s) => [s.name, s.transport])).toEqual([
        [
          "http-secret",
          { type: "http", url: "https://h1.example", headers: { Authorization: "Bearer h1-secret" }, auth: "oauth" },
        ],
        ["http-plain", { type: "http", url: "https://h2.example", headers: undefined }],
        [
          "stdio-secret",
          { type: "stdio", command: "npx", args: ["-y", "pkg"], env: { TOKEN: "stdio-token-value" }, cwd: "/work" },
        ],
        ["stdio-plain", { type: "stdio", command: "node", args: undefined, env: undefined }],
      ]);
    });
  });
  describe("mcpOAuthDelegate", () => {
    it("returns a valid stored token without refreshing", async () => {
      const key = mcpOAuthSecretKey("root", "srv");
      secrets.map.set(
        key,
        JSON.stringify({
          tokens: { accessToken: "valid", refreshToken: "rt", expiresAt: Date.now() + 120_000 },
          tokenEndpoint: "https://token",
          client: { clientId: "cid" },
        }),
      );
      const delegate = mcpOAuthDelegate({ secrets } as never, "root", "srv");
      await expect(delegate.tokenProvider()).resolves.toBe("valid");
      expect(oauthMocks.refreshTokens).not.toHaveBeenCalled();
    });
    it("refreshes expiring tokens and persists the refreshed tokens while preserving state", async () => {
      const key = mcpOAuthSecretKey("root", "srv");
      secrets.map.set(
        key,
        JSON.stringify({
          tokens: { accessToken: "old", refreshToken: "rt", expiresAt: Date.now() + 30_000 },
          tokenEndpoint: "https://token",
          client: { clientId: "cid", clientSecret: "sec" },
          serverUrl: "https://srv",
        }),
      );
      oauthMocks.refreshTokens.mockResolvedValue({ accessToken: "new", refreshToken: "rt2", expiresAt: Date.now() + 3_600_000 });
      const delegate = mcpOAuthDelegate({ secrets } as never, "root", "srv");
      await expect(delegate.tokenProvider()).resolves.toBe("new");
      expect(oauthMocks.refreshTokens).toHaveBeenCalledWith({
        tokenEndpoint: "https://token",
        refreshToken: "rt",
        client: { clientId: "cid", clientSecret: "sec" },
      });
      expect(JSON.parse(secrets.map.get(key) ?? "null")).toMatchObject({
        serverUrl: "https://srv",
        tokenEndpoint: "https://token",
        client: { clientId: "cid", clientSecret: "sec" },
        tokens: { accessToken: "new", refreshToken: "rt2" },
      });
    });
    it("returns the existing access token when expired without refresh metadata and undefined on refresh failure", async () => {
      const key = mcpOAuthSecretKey("root", "srv");
      secrets.map.set(key, JSON.stringify({ tokens: { accessToken: "stale", expiresAt: Date.now() - 1_000 } }));
      const delegate = mcpOAuthDelegate({ secrets } as never, "root", "srv");
      await expect(delegate.tokenProvider()).resolves.toBe("stale");
      expect(oauthMocks.refreshTokens).not.toHaveBeenCalled();
      secrets.map.set(
        key,
        JSON.stringify({
          tokens: { accessToken: "old", refreshToken: "rt", expiresAt: Date.now() + 1_000 },
          tokenEndpoint: "https://token",
          client: { clientId: "cid" },
        }),
      );
      oauthMocks.refreshTokens.mockRejectedValue(new Error("refresh failed"));
      await expect(delegate.tokenProvider()).resolves.toBeUndefined();
    });
    it("returns undefined without starting a flow when no server URL is known", async () => {
      const delegate = mcpOAuthDelegate({ secrets } as never, "root", "srv");
      await expect(delegate.onAuthRequired("Bearer resource_metadata=x")).resolves.toBeUndefined();
      expect(oauthMocks.runAuthorizationFlow).not.toHaveBeenCalled();
    });
    it("runs an OAuth flow, opens the external URL, persists the result, and resolves via resolveServerUrl", async () => {
      oauthMocks.runAuthorizationFlow.mockImplementation(async (opts: { openExternal: (url: string) => Promise<void> }) => {
        await opts.openExternal("https://auth.example/start");
        return { tokens: { accessToken: "at", refreshToken: "rt" }, client: { clientId: "cid" }, tokenEndpoint: "https://token" };
      });
      const onFlowComplete = vi.fn();
      const delegate = mcpOAuthDelegate({ secrets } as never, "root", "srv", {
        resolveServerUrl: () => "https://resolved.example",
        onFlowComplete,
      });
      await expect(delegate.onAuthRequired("Bearer resource_metadata=https://meta")).resolves.toEqual({
        accessToken: "at",
        refreshToken: "rt",
      });
      expect(oauthMocks.runAuthorizationFlow).toHaveBeenCalledTimes(1);
      const flowArgs = oauthMocks.runAuthorizationFlow.mock.calls[0][0] as {
        serverUrl: string;
        wwwAuthenticate?: string;
        openExternal: (url: string) => Promise<void>;
      };
      expect(flowArgs.serverUrl).toBe("https://resolved.example");
      expect(flowArgs.wwwAuthenticate).toBe("Bearer resource_metadata=https://meta");
      expect(vscodeMock.env.openExternal).toHaveBeenCalledWith(expect.objectContaining({ path: "https://auth.example/start" }));
      expect(onFlowComplete).toHaveBeenCalledTimes(1);
      expect(JSON.parse(secrets.map.get(mcpOAuthSecretKey("root", "srv")) ?? "null")).toMatchObject({
        serverUrl: "https://resolved.example",
        tokens: { accessToken: "at", refreshToken: "rt" },
        client: { clientId: "cid" },
        tokenEndpoint: "https://token",
      });
    });
  });
});