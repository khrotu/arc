import { describe, expect, it } from "vitest";
import * as http from "node:http";
import * as net from "node:net";
import { makeProxyDispatcher } from "../src/util/proxy.js";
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
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
  });
}
function startConnectProxy(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer((client) => {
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
    try {
      const res = await fetch(`http://127.0.0.1:${origin.port}/`, { dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello-proxy");
    } finally {
      origin.close();
      proxy.close();
    }
  });
  it("tunnels chunked responses through CONNECT", async () => {
    const origin = await startOrigin("chunked-body-123", true);
    const proxy = await startConnectProxy();
    try {
      const res = await fetch(`http://127.0.0.1:${origin.port}/`, { dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
      expect(await res.text()).toBe("chunked-body-123");
    } finally {
      origin.close();
      proxy.close();
    }
  });
  it("posts bodies through the tunnel", async () => {
    const origin = await startOrigin("ok");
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
      server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${echo.port}/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }), dispatcher: makeProxyDispatcher(`http://127.0.0.1:${proxy.port}`) as never });
      expect(res.status).toBe(200);
      expect(seen).toBe(JSON.stringify({ a: 1 }));
    } finally {
      origin.close();
      proxy.close();
      echo.close();
    }
  });
  it("fails cleanly on a dead proxy", async () => {
    await expect(fetch("http://127.0.0.1:9/", { dispatcher: makeProxyDispatcher("http://127.0.0.1:9") as never, signal: AbortSignal.timeout(10_000) })).rejects.toThrow();
  });
});