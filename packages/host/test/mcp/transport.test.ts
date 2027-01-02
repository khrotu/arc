import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as http from "node:http";
import { McpClient } from "../../src/mcp/client";
import type { AddressInfo } from "node:net";
import type { McpServerNotification } from "../../src/mcp/client";
import { startFakeMcp, type FakeMcpServer } from "./fake-server";
import { waitFor } from "../util/helpers";
describe("McpClient HTTP/SSE transport", () => {
  let state: FakeMcpServer;
  let client: McpClient;
  beforeEach(async () => {
    state = await startFakeMcp();
    client = new McpClient(
      { name: "fake", enabled: true, transport: { type: "http", url: state.url } },
      { reconnectInitialMs: 100_000, reconnectMaxMs: 100_000, healthIntervalMs: 0 },
    );
  });
  afterEach(async () => {
    await client.stop();
    await state.close();
  });
  it("connects, initializes, and lists tools via SSE", async () => {
    await client.start();
    expect(client.getStatus()).toBe("ready");
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
  });
  it("calls a tool and returns the response", async () => {
    await client.start();
    const result = await client.callTool("echo", { text: "hi" });
    expect(state.callLog).toEqual([{ name: "echo", args: { text: "hi" } }]);
    const arr = Array.isArray(result) ? (result as { type: string; text: string }[]) : ((result as { content?: { type: string; text: string }[] }).content ?? []);
    expect(arr[0].text).toContain("called echo");
    expect(arr[0].text).toContain("hi");
  });
  it("lists resources and reads a resource", async () => {
    await client.start();
    const resources = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(["file://hello.txt"]);
    const result = await client.readResource("file://hello.txt");
    const arr = Array.isArray(result) ? (result as { uri: string; text: string }[]) : ((result as { contents?: { uri: string; text: string }[] }).contents ?? []);
    expect(arr[0].text).toContain("file://hello.txt");
  });
  it("lists prompts and gets a prompt with arguments", async () => {
    await client.start();
    const prompts = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["greet"]);
    const r = await client.getPrompt("greet", { who: "world" });
    const messages = (r as { messages: { role: string; content: { type: string; text: string } }[] }).messages;
    expect(messages[0].content.text).toBe("Hello, world");
  });
  it("emits notification events when the server pushes them", async () => {
    const received: McpServerNotification[] = [];
    client.on("notification", (n) => received.push(n));
    await client.start();
    state.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
    await waitFor(() => received.length > 0);
    expect(received.map((n) => n.method)).toContain("notifications/tools/list_changed");
  });
  it("supports health-check pings", async () => {
    await client.start();
    const ok = await client.ping();
    expect(ok).toBe(true);
  });
});
describe("McpClient HTTP/SSE reconnection", () => {
  it("reconnects and reinitializes when the stream is closed by the server", async () => {
    const state = await startFakeMcp();
    const client = new McpClient(
      { name: "fake", enabled: true, transport: { type: "http", url: state.url } },
      { reconnectInitialMs: 50, reconnectMaxMs: 100, healthIntervalMs: 0 },
    );
    try {
      await client.start();
      expect(client.getStatus()).toBe("ready");
      state.closeStream();
      await waitFor(() => state.initializeCount >= 2 && client.getStatus() === "ready", 4000);
      expect((await client.listTools()).map((t) => t.name)).toEqual(["echo"]);
    } finally {
      await client.stop();
      await state.close();
    }
  });
  it("retries reconnect after a failed SSE reconnect attempt", async () => {
    let getCount = 0;
    let firstStream: http.ServerResponse | undefined;
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.headers.accept?.includes("text/event-stream")) {
        getCount++;
        if (getCount === 2) {
          res.writeHead(500).end();
          return;
        }
        const port = (server.address() as AddressInfo).port;
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`event: endpoint\ndata: http://127.0.0.1:${port}/msg\n\n`);
        if (getCount === 1) firstStream = res;
        return;
      }
      if (req.method === "POST") {
        let body = "";
        req.on("data", (c: Buffer) => { body += c.toString(); });
        req.on("end", () => {
          const j = JSON.parse(body) as { id?: number | string; method?: string };
          if (j.method === "notifications/initialized") {
            res.writeHead(202).end();
            return;
          }
          const result = j.method === "initialize"
            ? { protocolVersion: "2024-11-05", capabilities: {} }
            : j.method === "tools/list"
              ? { tools: [{ name: "echo" }] }
              : {};
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result }));
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    const client = new McpClient(
      { name: "sse-retry", enabled: true, transport: { type: "sse", url: `http://127.0.0.1:${port}/sse` } },
      { reconnectInitialMs: 20, reconnectMaxMs: 40, healthIntervalMs: 0 },
    );
    try {
      await client.start();
      expect(client.getStatus()).toBe("ready");
      expect((await client.listTools()).map((t) => t.name)).toEqual(["echo"]);
      firstStream?.end();
      await waitFor(() => getCount >= 3 && client.getStatus() === "ready", 5000);
      expect((await client.listTools()).map((t) => t.name)).toEqual(["echo"]);
    } finally {
      await client.stop();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
  }, 15_000);
});
describe("McpClient SSE transport type and traffic capture", () => {
  it("connects with an explicit sse transport and emits traffic entries", async () => {
    const state = await startFakeMcp();
    const traffic: { dir: string; info: string }[] = [];
    const client = new McpClient(
      { name: "fake", enabled: true, transport: { type: "sse", url: state.url } },
      { reconnectInitialMs: 100_000, reconnectMaxMs: 100_000, healthIntervalMs: 0, trafficSink: (e) => traffic.push({ dir: e.dir, info: e.info }) },
    );
    try {
      await client.start();
      expect(client.getStatus()).toBe("ready");
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo"]);
      const dirs = traffic.map((t) => t.dir);
      expect(dirs).toContain("out");
      expect(dirs).toContain("in");
      expect(traffic.some((t) => t.info.includes("initialize"))).toBe(true);
      expect(traffic.some((t) => t.info.includes("tools/list"))).toBe(true);
    } finally {
      await client.stop();
      await state.close();
    }
  });
  it("passes bearer tokens from the token provider", async () => {
    let sawAuth = false;
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.headers.accept?.includes("text/event-stream")) {
        if (req.headers.authorization === "Bearer test-token-123") sawAuth = true;
        const port = (server.address() as AddressInfo).port;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`event: endpoint\ndata: http://127.0.0.1:${port}/msg\n\n`);
        req.on("close", () => res.end());
        return;
      }
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => {
        const reqJson = JSON.parse(body);
        if (req.headers.authorization !== "Bearer test-token-123") {
          res.writeHead(401).end(JSON.stringify({ jsonrpc: "2.0", id: reqJson.id, error: { code: -32001, message: "Unauthorized" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: reqJson.id, result: {} }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    const client = new McpClient(
      { name: "authy", enabled: true, transport: { type: "sse", url: `http://127.0.0.1:${port}/sse`, auth: "oauth" } },
      { reconnectInitialMs: 100_000, healthIntervalMs: 0, tokenProvider: async () => "test-token-123" },
    );
    try {
      await client.start();
      expect(client.getStatus()).toBe("ready");
      expect(sawAuth).toBe(true);
    } finally {
      await client.stop();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    }
  });
});