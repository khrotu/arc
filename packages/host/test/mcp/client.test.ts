import { describe, it, expect, afterEach } from "vitest";
import * as http from "node:http";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { McpClient } from "../../src/mcp/client";
import { startFakeMcp } from "./fake-server";
import { createTempDirs, delay, waitFor } from "../util/helpers";
const temp = createTempDirs();
afterEach(async () => {
  await temp.cleanup();
});
function startRawHttp(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({
      port: (server.address() as AddressInfo).port,
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      },
    }));
  });
}
describe("McpClient robustness", () => {
  it("keeps reconnecting after a failed start when the process exits", async () => {
    const tmp = await temp.dir("arc-mcp-reconnect-");
    const counter = path.join(tmp, "starts.txt");
    const client = new McpClient(
      {
        name: "retry",
        enabled: true,
        transport: {
          type: "stdio",
          command: process.execPath,
          args: ["-e", 'require("node:fs").appendFileSync(process.env.ARC_RECONNECT_FILE, "x");process.exit(1);'],
          env: { ARC_RECONNECT_FILE: counter },
        },
      },
      { reconnectInitialMs: 20, reconnectMaxMs: 40, healthIntervalMs: 0 },
    );
    try {
      await expect(client.start()).rejects.toThrow();
      let count = 0;
      for (let i = 0; i < 80 && count < 2; i++) {
        await delay(25);
        count = (await fs.readFile(counter, "utf8").catch(() => "")).length;
      }
      expect(count).toBeGreaterThanOrEqual(2);
    } finally {
      await client.stop();
    }
  }, 10_000);
  it("rejects a stdio start when stdout exceeds the 1 MiB message cap", async () => {
    const client = new McpClient(
      {
        name: "huge",
        enabled: true,
        transport: {
          type: "stdio",
          command: process.execPath,
          args: ["-e", "process.stdout.write('x'.repeat(1024 * 1024 + 1));"],
        },
      },
      { healthIntervalMs: 0 },
    );
    try {
      await expect(client.start()).rejects.toThrow(/exceeded 1 MiB/);
    } finally {
      await client.stop();
    }
  }, 10_000);
  it("isolates throwing notification listeners", async () => {
    const fake = await startFakeMcp();
    const client = new McpClient({ name: "notify", enabled: true, transport: { type: "http", url: fake.url } }, { healthIntervalMs: 0 });
    try {
      let attempts = 0;
      client.on("notification", () => {
        attempts++;
        throw new Error("listener boom");
      });
      await client.start();
      fake.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
      await waitFor(() => attempts > 0);
      expect(await client.ping()).toBe(true);
    } finally {
      await client.stop();
      await fake.close();
    }
  }, 10_000);
  it("rejects a request when an SSE response stream ends without a response", async () => {
    const server = await startRawHttp((req, res) => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        const j = JSON.parse(body) as { id?: number | string; method?: string };
        if (j.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }
        if (j.method === "tools/list") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: j.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: {} } : {} }));
      });
    });
    const client = new McpClient({ name: "sse-end", enabled: true, transport: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } }, { healthIntervalMs: 0 });
    try {
      await client.start();
      await expect(client.listTools()).rejects.toThrow(/ended without a response/);
    } finally {
      await client.stop();
      await server.close();
    }
  }, 10_000);
  it("rejects pending requests when stopped", async () => {
    let toolsRequestArrived = false;
    const server = await startRawHttp((req, res) => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        const j = JSON.parse(body) as { id?: number | string; method?: string };
        if (j.method === "tools/list") {
          toolsRequestArrived = true;
          return;
        }
        if (j.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
      });
    });
    const client = new McpClient({ name: "pending", enabled: true, transport: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } }, { healthIntervalMs: 0 });
    try {
      await client.start();
      const pending = client.listTools();
      await waitFor(() => toolsRequestArrived);
      await client.stop();
      await expect(pending).rejects.toThrow(/client stopped/);
    } finally {
      await client.stop();
      await server.close();
    }
  }, 10_000);
  it("ignores cross-origin and non-http(s) endpoint events and accepts a same-origin endpoint", async () => {
    let port = 0;
    let initializeSeen = false;
    const server = await startRawHttp((req, res) => {
      if (req.method === "GET" && req.headers.accept?.includes("text/event-stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("event: endpoint\ndata: file:///tmp/evil\n\n");
        res.write(`event: endpoint\ndata: http://127.0.0.1:${port + 1}/other\n\n`);
        setTimeout(() => res.write(`event: endpoint\ndata: http://127.0.0.1:${port}/msg\n\n`), 20);
        return;
      }
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        const j = JSON.parse(body) as { id?: number | string; method?: string };
        if (j.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }
        if (j.method === "initialize") initializeSeen = true;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
      });
    });
    port = server.port;
    const client = new McpClient({ name: "endpoint", enabled: true, transport: { type: "http", url: `http://127.0.0.1:${port}/sse` } }, { healthIntervalMs: 0 });
    try {
      await client.start();
      expect(client.getStatus()).toBe("ready");
      expect(initializeSeen).toBe(true);
    } finally {
      await client.stop();
      await server.close();
    }
  }, 10_000);
  it("rejects SSE responses larger than 1 MiB", async () => {
    const server = await startRawHttp((req, res) => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        const j = JSON.parse(body) as { id?: number | string; method?: string };
        if (j.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }
        if (j.method === "tools/list") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { tools: [], pad: "x".repeat(1024 * 1024) } })}\n\n`);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
      });
    });
    const client = new McpClient({ name: "big-sse", enabled: true, transport: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } }, { healthIntervalMs: 0 });
    try {
      await client.start();
      await expect(client.listTools()).rejects.toThrow(/exceeded 1 MiB/);
    } finally {
      await client.stop();
      await server.close();
    }
  }, 10_000);
});