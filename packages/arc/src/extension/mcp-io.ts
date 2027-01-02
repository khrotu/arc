import * as vscode from "vscode";
import { getLogger, errText, warnOnce } from "@arc/host/log/logger";
import { getWorkspaceArcDir } from "@arc/host/arc-dir";
import { refreshTokens, runAuthorizationFlow } from "@arc/host/mcp/oauth";
import type { McpAggregator } from "@arc/host/mcp/mcp";
import type { McpTransport, McpOAuthTokens } from "@arc/host/mcp/client";
import { interpolateMcpEnv, mcpSecretKey, mcpOAuthSecretKey } from "./ext-utils.js";
const LOG = getLogger("arc.extension.mcp-io");
let mcpSecrets: vscode.SecretStorage;
export function initMcpIo(deps: { log: vscode.OutputChannel; secrets: vscode.SecretStorage }): void {
  void deps.log;
  mcpSecrets = deps.secrets;
}
export interface McpOAuthSecret {
  tokens?: McpOAuthTokens;
  client?: { clientId: string; clientSecret?: string };
  tokenEndpoint?: string;
  serverUrl?: string;
}
export function mcpOAuthDelegate(context: import("vscode").ExtensionContext, root: string, serverName: string, opts?: { resolveServerUrl?: () => string | undefined; onFlowComplete?: () => void | Promise<void> }): { tokenProvider: () => Promise<string | undefined>; onAuthRequired: (wwwAuthenticate?: string) => Promise<McpOAuthTokens | undefined> } {
  const secretKey = mcpOAuthSecretKey(root, serverName);
  const read = async (): Promise<McpOAuthSecret> => {
    try {
      const raw = await context.secrets.get(secretKey);
      return raw ? (JSON.parse(raw) as McpOAuthSecret) : {};
    } catch (e) {
      warnOnce(LOG, `mcp-oauth-secret-read-${serverName}`, "MCP OAuth secret read failed for %s: %s", serverName, errText(e));
      return {};
    }
  };
  const write = async (value: McpOAuthSecret): Promise<void> => {
    await context.secrets.store(secretKey, JSON.stringify(value));
  };
  return {
    tokenProvider: async () => {
      const state = await read();
      const tokens = state.tokens;
      if (!tokens) return;
      if (tokens.expiresAt && Date.now() > tokens.expiresAt - 60_000) {
        if (!tokens.refreshToken || !state.tokenEndpoint || !state.client) return tokens.accessToken;
        try {
          const refreshed = await refreshTokens({ tokenEndpoint: state.tokenEndpoint, refreshToken: tokens.refreshToken, client: state.client });
          await write({ ...state, tokens: refreshed });
          return refreshed.accessToken;
        } catch (e) {
          warnOnce(LOG, `mcp-oauth-refresh-${serverName}`, "MCP OAuth token refresh failed for %s: %s", serverName, errText(e));
          return;
        }
      }
      return tokens.accessToken;
    },
    onAuthRequired: async (challenge) => {
      const state = await read();
      const serverUrl = state.serverUrl ?? opts?.resolveServerUrl?.();
      if (!serverUrl) return;
      const flow = await runAuthorizationFlow({
        serverUrl,
        wwwAuthenticate: challenge,
        openExternal: async (url) => {
          const external = await vscode.env.asExternalUri(vscode.Uri.parse(url));
          await vscode.env.openExternal(external);
        },
      });
      await write({ ...state, serverUrl, tokens: flow.tokens, client: flow.client, tokenEndpoint: flow.tokenEndpoint });
      await opts?.onFlowComplete?.();
      return flow.tokens;
    },
  };
}
export async function hydrateMcp(mcp: McpAggregator, root: string) {
  const fs = await import("node:fs/promises");
  const pth = await import("node:path");
  const file = pth.join(getWorkspaceArcDir(root), "mcp.json");
  try {
    const raw = await fs.readFile(file, "utf-8");
    const j = JSON.parse(raw) as { mcpServers?: Record<string, { transport: McpTransport; enabled?: boolean }> };
    for (const [name, def] of Object.entries(j.mcpServers ?? {})) {
      try {
        let transport = def.transport;
        transport = interpolateMcpEnv(transport);
        const secretKey = mcpSecretKey(root, name);
        const storedSecret = await mcpSecrets.get(secretKey);
        const parsedSecret = storedSecret ? JSON.parse(storedSecret) as { headers?: Record<string, string>; env?: Record<string, string>; args?: string[]; cwd?: string } : {};
        const hasStoredSecret = !!storedSecret;
        if (transport.type === "http" || transport.type === "sse") {
          const legacyHeaders = transport.headers;
          transport = { ...transport, headers: parsedSecret.headers ?? legacyHeaders };
          if (!hasStoredSecret && legacyHeaders) await mcpSecrets.store(secretKey, JSON.stringify({ headers: legacyHeaders }));
          if (transport.auth === "oauth") {
            const oauthState = await mcpSecrets.get(mcpOAuthSecretKey(root, name));
            const parsed = oauthState ? (JSON.parse(oauthState) as McpOAuthSecret) : undefined;
            await mcpSecrets.store(mcpOAuthSecretKey(root, name), JSON.stringify({ ...(parsed ?? {}), serverUrl: transport.url } satisfies McpOAuthSecret));
          }
        } else {
          const legacyEnv = transport.env;
          const legacyArgs = transport.args;
          const legacyCwd = transport.cwd;
          transport = { ...transport, args: parsedSecret.args ?? legacyArgs, env: parsedSecret.env ?? legacyEnv, ...(parsedSecret.cwd ?? legacyCwd ? { cwd: parsedSecret.cwd ?? legacyCwd } : {}) };
          if (!hasStoredSecret && (legacyEnv || legacyArgs?.length || legacyCwd)) {
            await mcpSecrets.store(secretKey, JSON.stringify({ env: legacyEnv, args: legacyArgs, ...(legacyCwd ? { cwd: legacyCwd } : {}) }));
          }
        }
        await mcp.addServer({ name, enabled: def.enabled ?? true, transport });
      } catch (e) {
        LOG.warning("MCP server start failed for %s: %s", name, errText(e));
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") LOG.warning("MCP config load failed for %s: %s", file, errText(e));
  }
}
export async function persistMcpConfig(mcp: McpAggregator, root: string) {
  const fs = await import("node:fs/promises");
  const pth = await import("node:path");
  const file = pth.join(getWorkspaceArcDir(root), "mcp.json");
  const servers = mcp.listServers();
  const entries: [string, { enabled: boolean; transport: McpTransport }][] = [];
  for (const server of servers) {
    let transport = server.transport;
    const secretKey = mcpSecretKey(root, server.name);
    if (transport.type === "http" || transport.type === "sse") {
      if (transport.headers && Object.keys(transport.headers).length) await mcpSecrets.store(secretKey, JSON.stringify({ headers: transport.headers }));
      else await mcpSecrets.delete(secretKey);
      if (transport.auth === "oauth") {
        let prev: McpOAuthSecret = {};
        try {
          const prevRaw = await mcpSecrets.get(mcpOAuthSecretKey(root, server.name));
          prev = prevRaw ? (JSON.parse(prevRaw) as McpOAuthSecret) : {};
        } catch { prev = {}; }
        await mcpSecrets.store(mcpOAuthSecretKey(root, server.name), JSON.stringify({ ...prev, serverUrl: transport.url } satisfies McpOAuthSecret));
      } else {
        await mcpSecrets.delete(mcpOAuthSecretKey(root, server.name));
      }
      transport = { type: transport.type, url: transport.url, ...(transport.auth === "oauth" ? { auth: "oauth" as const } : {}) };
    } else {
      if ((transport.env && Object.keys(transport.env).length) || transport.args?.length || transport.cwd) await mcpSecrets.store(secretKey, JSON.stringify({ env: transport.env, args: transport.args, ...(transport.cwd ? { cwd: transport.cwd } : {}) }));
      else await mcpSecrets.delete(secretKey);
      transport = { type: "stdio", command: transport.command };
    }
    entries.push([server.name, { enabled: server.enabled, transport }]);
  }
  const out = { mcpServers: Object.fromEntries(entries) };
  await fs.mkdir(pth.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, JSON.stringify(out, null, 2), { encoding: "utf-8", mode: 0o600 });
}