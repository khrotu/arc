import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import {
  discoverAuthorizationServer,
  exchangeCode,
  pkce,
  refreshTokens,
  registerClient,
  runAuthorizationFlow,
} from "../../src/mcp/oauth";
const netMocks = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  assertSafeUrl: vi.fn(),
}));
vi.mock("../../src/security/network", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/security/network")>();
  return { ...actual, safeFetch: netMocks.safeFetch, assertSafeUrl: netMocks.assertSafeUrl };
});
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  netMocks.safeFetch.mockImplementation(async (input: string | URL, init?: RequestInit) => handler(String(input), init));
}
beforeEach(() => {
  netMocks.safeFetch.mockReset();
  netMocks.assertSafeUrl.mockReset();
  netMocks.assertSafeUrl.mockImplementation(async (raw: string | URL) => new URL(String(raw)));
});
describe("OAuth discovery", () => {
  it("uses protected-resource metadata, path-aware well-known endpoints, and resource scopes", async () => {
    const urls: string[] = [];
    mockFetch((url) => {
      urls.push(url);
      if (url === "https://mcp.example.com/.well-known/oauth-protected-resource") {
        return json({ authorization_servers: ["https://auth.example.com/tenant"], scopes_supported: ["read", "write"] });
      }
      if (url === "https://auth.example.com/.well-known/oauth-authorization-server/tenant") {
        return json({
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
          registration_endpoint: "https://auth.example.com/register",
        });
      }
      return json({ error: "not found" }, 404);
    });
    const challenge = 'Bearer error="invalid_token", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"';
    const found = await discoverAuthorizationServer("https://mcp.example.com/mcp", challenge);
    expect(found?.issuer).toBe("https://auth.example.com/tenant");
    expect(found?.metadata.token_endpoint).toBe("https://auth.example.com/token");
    expect(found?.resourceScopes).toEqual(["read", "write"]);
    expect(urls[0]).toBe("https://mcp.example.com/.well-known/oauth-protected-resource");
    expect(urls).toContain("https://auth.example.com/.well-known/oauth-authorization-server/tenant");
  });
  it("falls back to origin metadata and rejects non-https auth/token endpoints", async () => {
    const urls: string[] = [];
    mockFetch((url) => {
      urls.push(url);
      if (url === "https://auth.example.com/.well-known/oauth-authorization-server") {
        return json({ authorization_endpoint: "http://auth.example.com/authorize", token_endpoint: "https://auth.example.com/token" });
      }
      if (url === "https://auth.example.com/.well-known/openid-configuration") {
        return json({ authorization_endpoint: "https://auth.example.com/authorize", token_endpoint: "https://auth.example.com/token" });
      }
      return json({}, 500);
    });
    const found = await discoverAuthorizationServer("https://auth.example.com/mcp");
    expect(found?.metadata.authorization_endpoint).toBe("https://auth.example.com/authorize");
    expect(urls).toContain("https://auth.example.com/.well-known/openid-configuration");
  });
  it("returns undefined for invalid or non-https server URLs and failed metadata fetches", async () => {
    expect(await discoverAuthorizationServer("not a url")).toBeUndefined();
    expect(await discoverAuthorizationServer("http://example.com/mcp")).toBeUndefined();
    mockFetch(() => { throw new Error("network down"); });
    expect(await discoverAuthorizationServer("https://mcp.example.com/mcp")).toBeUndefined();
  });
});
describe("OAuth PKCE and client registration", () => {
  it("generates a URL-safe verifier and matching S256 challenge", () => {
    const { verifier, challenge } = pkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    const expected = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
    expect(pkce().verifier).not.toBe(verifier);
  });
  it("registers a public client and surfaces HTTP/client-id failures", async () => {
    let body = "";
    mockFetch((_url, init) => {
      body = String(init?.body ?? "");
      return json({ client_id: "cid", client_secret: "sec" });
    });
    const client = await registerClient("https://auth.example.com/register", "http://127.0.0.1:1234/callback");
    expect(client).toEqual({ clientId: "cid", clientSecret: "sec" });
    const parsed = JSON.parse(body) as { redirect_uris: string[]; token_endpoint_auth_method: string };
    expect(parsed.redirect_uris).toEqual(["http://127.0.0.1:1234/callback"]);
    expect(parsed.token_endpoint_auth_method).toBe("none");
    mockFetch(() => json({ error: "bad" }, 400));
    await expect(registerClient("https://auth.example.com/register", "http://127.0.0.1:1234/callback"))
      .rejects.toThrow(/Dynamic client registration failed \(HTTP 400\)/);
    mockFetch(() => json({ client_secret: "only-secret" }));
    await expect(registerClient("https://auth.example.com/register", "http://127.0.0.1:1234/callback"))
      .rejects.toThrow(/no client_id/);
  });
});
describe("OAuth token exchange and refresh", () => {
  it("exchanges an authorization code and refreshes tokens with the expected form fields", async () => {
    const bodies: URLSearchParams[] = [];
    mockFetch((_url, init) => {
      bodies.push(new URLSearchParams(String(init?.body ?? "")));
      return json({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
    });
    const before = Date.now();
    const exchanged = await exchangeCode({
      tokenEndpoint: "https://auth.example.com/token",
      code: "code123",
      redirectUri: "http://127.0.0.1:1234/callback",
      client: { clientId: "cid", clientSecret: "sec" },
      verifier: "verifier-value",
      resource: "https://mcp.example.com",
    });
    expect(exchanged.accessToken).toBe("at");
    expect(exchanged.refreshToken).toBe("rt");
    expect(exchanged.expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
    expect(bodies[0].get("grant_type")).toBe("authorization_code");
    expect(bodies[0].get("code")).toBe("code123");
    expect(bodies[0].get("client_secret")).toBe("sec");
    expect(bodies[0].get("code_verifier")).toBe("verifier-value");
    expect(bodies[0].get("resource")).toBe("https://mcp.example.com");
    const refreshed = await refreshTokens({
      tokenEndpoint: "https://auth.example.com/token",
      refreshToken: "rt",
      client: { clientId: "cid" },
      resource: "https://mcp.example.com",
    });
    expect(refreshed.accessToken).toBe("at");
    expect(bodies[1].get("grant_type")).toBe("refresh_token");
    expect(bodies[1].get("refresh_token")).toBe("rt");
    expect(bodies[1].get("client_secret")).toBeNull();
  });
  it("reports token endpoint failures with JSON or text error details", async () => {
    mockFetch(() => json({ error: "invalid_grant" }, 400));
    await expect(exchangeCode({
      tokenEndpoint: "https://auth.example.com/token",
      code: "c",
      redirectUri: "http://127.0.0.1:1/cb",
      client: { clientId: "cid" },
      verifier: "v",
    })).rejects.toThrow(/Token request failed \(HTTP 400\): invalid_grant/);
    mockFetch(() => new Response("server exploded", { status: 500 }));
    await expect(refreshTokens({
      tokenEndpoint: "https://auth.example.com/token",
      refreshToken: "r",
      client: { clientId: "cid" },
    })).rejects.toThrow(/HTTP 500.*server exploded/);
  });
});
describe("OAuth authorization flow", () => {
  function setupFlow(opts: { registrationEndpoint?: boolean } = {}) {
    const seen: { authUrl?: string; registrationBody?: string; tokenBody?: string } = {};
    mockFetch((url, init) => {
      if (url === "https://mcp.example.com/.well-known/oauth-protected-resource") {
        return json({ authorization_servers: ["https://auth.example.com"], scopes_supported: ["resource:read"] });
      }
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return json({
          authorization_endpoint: "https://auth.example.com/auth",
          token_endpoint: "https://auth.example.com/token",
          ...(opts.registrationEndpoint === false ? {} : { registration_endpoint: "https://auth.example.com/register" }),
        });
      }
      if (url === "https://auth.example.com/register") {
        seen.registrationBody = String(init?.body ?? "");
        return json({ client_id: "cid", client_secret: "sec" });
      }
      if (url === "https://auth.example.com/token") {
        seen.tokenBody = String(init?.body ?? "");
        return json({ access_token: "at", refresh_token: "rt", expires_in: 60 });
      }
      return json({}, 404);
    });
    return seen;
  }
  it("runs PKCE authorization, validates callback state, and exchanges the code", async () => {
    const seen = setupFlow();
    let redirectUri = "";
    let verifier = "";
    let challenge = "";
    const result = await runAuthorizationFlow({
      serverUrl: "https://mcp.example.com/mcp",
      wwwAuthenticate: 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
      scopes: ["explicit:scope"],
      openExternal: async (url) => {
        seen.authUrl = url;
        const auth = new URL(url);
        expect(auth.searchParams.get("response_type")).toBe("code");
        expect(auth.searchParams.get("client_id")).toBe("cid");
        expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
        expect(auth.searchParams.get("scope")).toBe("explicit:scope");
        expect(auth.searchParams.get("resource")).toBe("https://mcp.example.com");
        redirectUri = auth.searchParams.get("redirect_uri")!;
        challenge = auth.searchParams.get("code_challenge")!;
        const state = auth.searchParams.get("state")!;
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", "code-xyz");
        callback.searchParams.set("state", state);
        const res = await fetch(callback);
        expect(res.status).toBe(200);
        expect(await res.text()).toContain("Authorization complete");
      },
      timeoutMs: 2000,
    });
    expect(result.tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: expect.any(Number) });
    expect(result.client).toEqual({ clientId: "cid", clientSecret: "sec" });
    expect(result.tokenEndpoint).toBe("https://auth.example.com/token");
    expect(result.scopes).toBe("explicit:scope");
    const tokenBody = new URLSearchParams(seen.tokenBody ?? "");
    verifier = tokenBody.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
    expect(tokenBody.get("code")).toBe("code-xyz");
    expect(tokenBody.get("redirect_uri")).toBe(redirectUri);
    const registration = JSON.parse(seen.registrationBody ?? "{}") as { redirect_uris?: string[] };
    expect(registration.redirect_uris).toEqual([redirectUri]);
  });
  it("rejects a callback with a mismatched state", async () => {
    setupFlow();
    await expect(runAuthorizationFlow({
      serverUrl: "https://mcp.example.com/mcp",
      openExternal: async (url) => {
        const auth = new URL(url);
        const callback = new URL(auth.searchParams.get("redirect_uri")!);
        callback.searchParams.set("code", "code-xyz");
        callback.searchParams.set("state", "wrong-state");
        const res = await fetch(callback);
        expect(await res.text()).toContain("state mismatch");
      },
      timeoutMs: 2000,
    })).rejects.toThrow(/state mismatch/i);
  });
  it("rejects a callback containing an OAuth error", async () => {
    setupFlow();
    await expect(runAuthorizationFlow({
      serverUrl: "https://mcp.example.com/mcp",
      openExternal: async (url) => {
        const auth = new URL(url);
        const callback = new URL(auth.searchParams.get("redirect_uri")!);
        callback.searchParams.set("error", "access_denied");
        callback.searchParams.set("error_description", "User denied");
        const res = await fetch(callback);
        expect(await res.text()).toContain("Authorization failed: access_denied (User denied)");
      },
      timeoutMs: 2000,
    })).rejects.toThrow(/Authorization failed: access_denied \(User denied\)/);
  });
  it("times out waiting for the authorization callback", async () => {
    setupFlow();
    await expect(runAuthorizationFlow({
      serverUrl: "https://mcp.example.com/mcp",
      openExternal: async () => {},
      timeoutMs: 30,
    })).rejects.toThrow(/Timed out waiting for OAuth authorization/);
  });
  it("fails when the authorization server has no dynamic client registration", async () => {
    setupFlow({ registrationEndpoint: false });
    await expect(runAuthorizationFlow({
      serverUrl: "https://mcp.example.com/mcp",
      openExternal: async () => {},
      timeoutMs: 100,
    })).rejects.toThrow(/requires dynamic client registration/);
  });
});