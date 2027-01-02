import { afterEach, describe, expect, it } from "vitest";
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import { makeProxyDispatcher } from "../src/util/proxy";
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
interface ProxyHandler {
  onConnect(abort: () => void): void;
  onResponseStarted(): void;
  onHeaders(statusCode: number, headers: Buffer[], resume: () => void, statusText: string): boolean;
  onData(chunk: Buffer): boolean;
  onComplete(trailers: Buffer[]): void;
  onError(err: Error): void;
}
interface RawServer {
  port: number;
  close: () => Promise<void>;
}
function rawServer(handler: (socket: net.Socket) => void, host = "127.0.0.1"): Promise<RawServer | null> {
  return new Promise((resolve) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      handler(socket);
    });
    server.on("error", () => resolve(null));
    server.listen(0, host, () => resolve({
      port: (server.address() as AddressInfo).port,
      close: async () => {
        for (const s of sockets) s.destroy();
        await new Promise<void>((r) => server.close(() => r()));
      },
    }));
  });
}
async function rawOrigin(handler: (socket: net.Socket) => void): Promise<RawServer> {
  const server = await rawServer((socket) => {
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
      if (text.includes("\r\n\r\n")) {
        socket.removeAllListeners("data");
        handler(socket);
      }
    });
  });
  if (!server) throw new Error("failed to start raw origin");
  cleanup.push(server.close);
  return server;
}
function dispatchProxy(
  origin: string,
  proxyUrl: string | undefined,
  opts: { bodyTimeout?: number; signal?: AbortSignal; onData?: (chunk: Buffer, resume: () => void) => boolean } = {},
): Promise<{ data: Buffer; events: string[]; error?: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const events: string[] = [];
    let resume: (() => void) | undefined;
    let settled = false;
    const done = (error?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ data: Buffer.concat(chunks), events, error });
    };
    const timer = setTimeout(() => done("test timed out"), 6000);
    let dispatcher: { dispatch(o: Record<string, unknown>, h: ProxyHandler): boolean };
    try {
      dispatcher = makeProxyDispatcher(proxyUrl) as unknown as { dispatch(o: Record<string, unknown>, h: ProxyHandler): boolean };
    } catch (e) {
      done((e as Error).message);
      return;
    }
    dispatcher.dispatch(
      { origin, path: "/", method: "GET", headers: {}, bodyTimeout: opts.bodyTimeout ?? 4000, signal: opts.signal },
      {
        onConnect() {},
        onResponseStarted() { events.push("started"); },
        onHeaders(_status, _headers, resumeCb) { resume = resumeCb; events.push("headers"); return true; },
        onData(chunk) {
          chunks.push(chunk);
          events.push("data");
          if (opts.onData) return opts.onData(chunk, resume!);
          return true;
        },
        onComplete() { events.push("complete"); done(); },
        onError(err) { events.push("error"); done(err.message); },
      },
    );
  });
}
function startOrigin(body: string, chunked = false): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      if (chunked) {
        res.writeHead(200, { "content-type": "text/plain", "transfer-encoding": "chunked" });
        res.write(body.slice(0, 5));
        res.end(body.slice(5));
      } else {
        res.writeHead(200, { "content-type": "text/plain", "content-length": Buffer.byteLength(body) });
        res.end(body);
      }
    });
    cleanup.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    });
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
  });
}
function startConnectProxy(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((client) => {
      sockets.add(client);
      client.on("close", () => sockets.delete(client));
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) return;
        const line = buf.subarray(0, end).toString("latin1").split("\r\n")[0];
        const m = /^CONNECT (\S+) HTTP/.exec(line);
        const rest = buf.subarray(end + 4);
        client.removeListener("data", onData);
        if (!m) {
          client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
          return;
        }
        const [host, port] = m[1].split(":");
        const upstream = net.connect({ host, port: Number(port) }, () => {
          client.write("HTTP/1.1 200 Established\r\n\r\n");
          if (rest.length) upstream.write(rest);
          client.pipe(upstream).pipe(client);
        });
        upstream.on("error", () => client.destroy());
      };
      client.on("data", onData);
    });
    cleanup.push(async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    });
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
  });
}
describe("proxy dispatcher", () => {
  it("rejects unsupported schemes", () => {
    expect(makeProxyDispatcher("ftp://example.com")).toBeUndefined();
    expect(makeProxyDispatcher("not a url")).toBeUndefined();
  });
  it("tunnels content-length responses through CONNECT", async () => {
    const origin = await startOrigin("hello-proxy");
    const proxy = await startConnectProxy();
    const res = await fetch(`http://127.0.0.1:${origin.port}/`, { dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello-proxy");
  });
  it("tunnels chunked responses through CONNECT", async () => {
    const origin = await startOrigin("chunked-body-123", true);
    const proxy = await startConnectProxy();
    const res = await fetch(`http://127.0.0.1:${origin.port}/`, { dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
    expect(await res.text()).toBe("chunked-body-123");
  });
  it("posts bodies through the tunnel", async () => {
    const proxy = await startConnectProxy();
    let seen = "";
    const echo = await new Promise<{ port: number; close: () => void }>((resolve) => {
      const server = http.createServer((req, res) => {
        req.on("data", (c: Buffer) => { seen += c.toString(); });
        req.on("end", () => {
          res.writeHead(200, { "content-type": "text/plain", "content-length": 2 });
          res.end("ok");
        });
      });
      cleanup.push(async () => {
        server.closeAllConnections?.();
        await new Promise<void>((r) => server.close(() => r()));
      });
      server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
    });
    const res = await fetch(`http://127.0.0.1:${echo.port}/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }), dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
    expect(res.status).toBe(200);
    expect(seen).toBe(JSON.stringify({ a: 1 }));
  });
  it("fails cleanly on a dead proxy", async () => {
    await expect(fetch("http://127.0.0.1:9/", { dispatcher: makeProxyDispatcher("http://127.0.0.1:9") as never, signal: AbortSignal.timeout(10_000) })).rejects.toThrow();
  });
});
describe("proxy response framing", () => {
  it("rejects invalid Content-Length instead of looping", async () => {
    const origin = await rawOrigin((socket) => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: nope\r\n\r\nhello");
    });
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, { bodyTimeout: 2000 });
    expect(r.events).toContain("error");
    expect(r.error).toMatch(/Content-Length/i);
  });
  it("times out a stalled response", async () => {
    const origin = await rawOrigin(() => {});
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, { bodyTimeout: 150 });
    expect(r.error).toMatch(/timed out/i);
  });
  it("fails on a response truncated before Content-Length", async () => {
    const origin = await rawOrigin((socket) => {
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\nshort");
    });
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, { bodyTimeout: 2000 });
    expect(r.error).toMatch(/ended before completion/i);
  });
  it("aborts an active response when the signal fires", async () => {
    const origin = await rawOrigin((socket) => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial");
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, { bodyTimeout: 3000, signal: controller.signal });
    expect(r.error).toMatch(/abort/i);
  });
  it("pauses the socket when onData returns false and resumes remaining data", async () => {
    const body = "b".repeat(200_000);
    const origin = await rawServer((socket) => {
      socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    });
    if (!origin) throw new Error("failed to start origin");
    cleanup.push(origin.close);
    let calls = 0;
    let pausedCalls = -1;
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, {
      onData(_chunk, resume) {
        calls++;
        if (calls === 1) {
          setTimeout(() => {
            pausedCalls = calls;
            resume();
          }, 150);
          return false;
        }
        return true;
      },
    });
    expect(r.error).toBeUndefined();
    expect(pausedCalls).toBe(1);
    expect(calls).toBeGreaterThan(1);
    expect(r.data.toString()).toBe(body);
  });
  it("does not time out while paused by consumer backpressure", async () => {
    const body = "p".repeat(150_000);
    const origin = await rawServer((socket) => {
      socket.once("data", () => socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`));
    });
    if (!origin) throw new Error("failed to start origin");
    cleanup.push(origin.close);
    let calls = 0;
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, {
      bodyTimeout: 80,
      onData(_chunk, resume) {
        calls++;
        if (calls === 1) {
          setTimeout(() => resume(), 220);
          return false;
        }
        return true;
      },
    });
    expect(r.error).toBeUndefined();
    expect(r.data.toString()).toBe(body);
  });
  it("rejects oversized proxy response headers", async () => {
    const origin = await rawOrigin((socket) => {
      socket.write(`HTTP/1.1 200 OK\r\nX-Big: ${"a".repeat(70_000)}\r\n\r\n`);
    });
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, undefined, { bodyTimeout: 2000 });
    expect(r.error).toMatch(/headers exceed size limit/i);
  });
});
describe("proxy tunnels", () => {
  it("connects through an IPv6 proxy URL with a bracketed host", async () => {
    const origin = await rawServer((socket) => {
      socket.once("data", () => socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
    });
    if (!origin) throw new Error("failed to start origin");
    cleanup.push(origin.close);
    const proxy = await rawServer((client) => {
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) return;
        client.removeListener("data", onData);
        const line = buf.subarray(0, end).toString("latin1").split("\r\n")[0];
        const m = /^CONNECT (\S+) HTTP/.exec(line);
        const rest = buf.subarray(end + 4);
        if (!m) {
          client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
          return;
        }
        const [host, port] = m[1].split(":");
        const upstream = net.connect({ host, port: Number(port) }, () => {
          client.write("HTTP/1.1 200 OK\r\n\r\n");
          if (rest.length) upstream.write(rest);
          client.pipe(upstream).pipe(client);
        });
        upstream.on("error", () => client.destroy());
      };
      client.on("data", onData);
    }, "::1");
    if (!proxy) return;
    cleanup.push(proxy.close);
    const r = await dispatchProxy(`http://127.0.0.1:${origin.port}`, `http://[::1]:${proxy.port}`, { bodyTimeout: 2000 });
    expect(r.error).toBeUndefined();
    expect(r.data.toString()).toBe("ok");
  });
  it("processes response bytes coalesced with the proxy CONNECT reply", async () => {
    const origin = await rawServer((socket) => {
      socket.once("data", () => {});
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello");
    });
    if (!origin) throw new Error("failed to start origin");
    cleanup.push(origin.close);
    const proxy = await rawServer((socket) => {
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) return;
        socket.removeListener("data", onData);
        socket.write("HTTP/1.1 200 Established\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello");
      };
      socket.on("data", onData);
    });
    if (!proxy) throw new Error("failed to start proxy");
    cleanup.push(proxy.close);
    const r = await dispatchProxy("http://127.0.0.1:9/", `http://127.0.0.1:${proxy.port}`, { bodyTimeout: 2000 });
    expect(r.error).toBeUndefined();
    expect(r.data.toString()).toBe("hello");
  });
});