import { afterEach, describe, it, expect } from "vitest";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { safeFetch, readBodyLimited, normalizeProviderBaseUrl, isPrivateAddress, assertSafeUrl } from "../src/security/network";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn().catch(() => {});
});
function startPlaintext(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pong");
    });
    server.listen(0, () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: async () => { await new Promise<void>((r) => server.close(() => r())); },
      });
    });
  });
}
async function startServer(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
describe("isPrivateAddress", () => {
  it("blocks private, loopback, link-local, CGNAT, documentation, multicast, and malformed IPv4", () => {
    for (const addr of [
      "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255",
      "192.0.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
      "not-an-ip", "999.1.1.1", "1.2.3",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
  });
  it("allows public IPv4 addresses", () => {
    for (const addr of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "100.63.255.255", "172.32.0.1", "192.169.1.1"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
  it("blocks private and IPv4-mapped private IPv6 addresses", () => {
    for (const addr of [
      "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "2001:db8::1",
      "::ffff:127.0.0.1", "::ffff:10.0.0.1", "[::1]",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
  });
  it("allows public IPv6 and mapped public IPv4", () => {
    for (const addr of ["2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});
describe("assertSafeUrl", () => {
  it("rejects plain HTTP to non-loopback, userinfo, and unsupported schemes", async () => {
    await expect(assertSafeUrl("http://93.184.216.34/")).rejects.toThrow(/Plain HTTP/);
    await expect(assertSafeUrl("https://user:pass@8.8.8.8/")).rejects.toThrow(/userinfo/);
    await expect(assertSafeUrl("file:///etc/passwd")).rejects.toThrow(/scheme/);
  });
  it("enforces sameOrigin and private-address policy on literal IPs without DNS", async () => {
    await expect(assertSafeUrl("https://8.8.8.8/", { sameOrigin: "https://1.1.1.1" })).rejects.toThrow(/Cross-origin/);
    await expect(assertSafeUrl("https://8.8.8.8/v1", { sameOrigin: "https://8.8.8.8/base" })).resolves.toBeInstanceOf(URL);
    await expect(assertSafeUrl("https://10.0.0.1/")).rejects.toThrow(/Private or reserved/);
    await expect(assertSafeUrl("https://10.0.0.1/", { allowPrivate: true })).resolves.toBeInstanceOf(URL);
  });
});
describe("safeFetch pinned lookup", () => {
  it("fetches a hostname over plaintext loopback (custom lookup array mode)", async () => {
    const srv = await startPlaintext();
    cleanup.push(srv.close);
    const res = await safeFetch(`http://localhost:${srv.port}/ping`, { signal: AbortSignal.timeout(10_000) }, { allowPrivate: true, allowHttpLoopback: true });
    expect(res.status).toBe(200);
    expect(await readBodyLimited(res)).toBe("pong");
  });
  it("still blocks private destinations by default", async () => {
    await expect(
      safeFetch("http://127.0.0.1:9/", { signal: AbortSignal.timeout(10_000) }),
    ).rejects.toThrow(/private|reserved/i);
  });
  it("rejects a redirect to an unsupported scheme and detects redirect loops", async () => {
    const scheme = await startServer((_req, res) => {
      res.writeHead(302, { location: "file:///etc/passwd" });
      res.end();
    });
    cleanup.push(scheme.close);
    await expect(safeFetch(`http://127.0.0.1:${scheme.port}/`, {}, { allowPrivate: true, allowHttpLoopback: true })).rejects.toThrow(/scheme/);
    const loop = await startServer((_req, res) => {
      res.writeHead(302, { location: "/again" });
      res.end();
    });
    cleanup.push(loop.close);
    await expect(safeFetch(`http://127.0.0.1:${loop.port}/`, {}, { allowPrivate: true, allowHttpLoopback: true })).rejects.toThrow(/Too many redirects/);
  });
  it("strips credentials on cross-origin redirect and converts 303 POST to GET", async () => {
    let seenAuth: string | undefined = "unset";
    let seenCookie: string | undefined = "unset";
    let seenCustom: string | undefined = "unset";
    let seenMethod = "";
    let seenBody = "";
    const target = await startServer((req, res) => {
      seenAuth = req.headers.authorization;
      seenCookie = req.headers.cookie;
      seenCustom = req.headers["x-test"];
      seenMethod = req.method ?? "";
      req.on("data", (c: Buffer) => { seenBody += c.toString(); });
      req.on("end", () => { res.writeHead(200, { "content-type": "text/plain" }); res.end("ok"); });
    });
    const redirector = await startServer((_req, res) => {
      res.writeHead(303, { location: `http://127.0.0.1:${target.port}/final` });
      res.end();
    });
    cleanup.push(target.close, redirector.close);
    const res = await safeFetch(
      `http://127.0.0.1:${redirector.port}/start`,
      {
        method: "POST",
        headers: { authorization: "Bearer secret-token", cookie: "sid=1", "x-test": "kept", "content-type": "text/plain" },
        body: "payload",
      },
      { allowPrivate: true, allowHttpLoopback: true },
    );
    expect(res.status).toBe(200);
    expect(await readBodyLimited(res)).toBe("ok");
    expect(seenAuth).toBeUndefined();
    expect(seenCookie).toBeUndefined();
    expect(seenCustom).toBe("kept");
    expect(seenMethod).toBe("GET");
    expect(seenBody).toBe("");
  });
  it("uses POST for direct requests that carry a body without an explicit method", async () => {
    let seenMethod = "";
    const server = await startServer((req, res) => {
      seenMethod = req.method ?? "";
      req.resume();
      req.on("end", () => { res.writeHead(200); res.end("ok"); });
    });
    cleanup.push(server.close);
    const res = await safeFetch(`http://127.0.0.1:${server.port}/`, { body: "x" }, { allowPrivate: true, allowHttpLoopback: true });
    expect(res.status).toBe(200);
    expect(seenMethod).toBe("POST");
  });
});
describe("readBodyLimited", () => {
  it("throws when the response exceeds the byte cap and handles empty bodies", async () => {
    await expect(readBodyLimited(new Response("x".repeat(64)), 32)).rejects.toThrow(/exceeded 32 bytes/);
    expect(await readBodyLimited(new Response(null))).toBe("");
    const bytes = new TextEncoder().encode("héllo");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2));
        controller.close();
      },
    });
    expect(await readBodyLimited(new Response(stream))).toBe("héllo");
  });
});
describe("normalizeProviderBaseUrl", () => {
  it("accepts https hosts and preserves loopback http", () => {
    expect(normalizeProviderBaseUrl("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
    expect(normalizeProviderBaseUrl("http://127.0.0.1:11434")).toBe("http://127.0.0.1:11434");
    expect(normalizeProviderBaseUrl("api.openai.com/v1")).toBe("https://api.openai.com/v1");
  });
  it("rejects empty, non-http schemes, userinfo, and control characters", () => {
    expect(() => normalizeProviderBaseUrl("")).toThrow(/empty/);
    expect(() => normalizeProviderBaseUrl("file:///etc/passwd")).toThrow(/scheme/);
    expect(() => normalizeProviderBaseUrl("https://user:pass@example.com/v1")).toThrow(/userinfo/);
    expect(() => normalizeProviderBaseUrl("https://example.com/a\nb")).toThrow(/invalid characters/);
    expect(() => normalizeProviderBaseUrl("https://[::1")).toThrow(/not a valid URL/);
  });
});