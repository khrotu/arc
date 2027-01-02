import { describe, it, expect } from "vitest";
import { McpAggregator } from "../../src/mcp/mcp";
import { startFakeMcp } from "./fake-server";
import { waitFor } from "../util/helpers";
describe("McpAggregator lifecycle", () => {
  it("finishes startup quickly when optional listing methods return -32601", async () => {
    const fake = await startFakeMcp();
    fake.unsupportedResources = true;
    fake.unsupportedPrompts = true;
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      const t0 = Date.now();
      await agg.addServer({ name: "minimal", enabled: true, transport: { type: "http", url: fake.url } });
      expect(Date.now() - t0).toBeLessThan(2000);
      const info = agg.listServers().find((s) => s.name === "minimal");
      expect(info?.tools.map((t) => t.name)).toEqual(["echo"]);
      expect(info?.resources).toEqual([]);
      expect(info?.prompts).toEqual([]);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
  it("resets enabled state when enabling a server fails to start", async () => {
    const agg = new McpAggregator();
    try {
      await agg.addServer({
        name: "broken-start",
        enabled: false,
        transport: { type: "stdio", command: "definitely-not-a-real-arc-binary-xyz" },
      });
      await expect(agg.enableServer("broken-start", true)).rejects.toThrow();
      const info = agg.listServers().find((s) => s.name === "broken-start");
      expect(info?.enabled).toBe(false);
      expect(info?.status).toBe("idle");
    } finally {
      await agg.dispose();
    }
  }, 15_000);
  it("preserves cached lists on transient refresh errors and returns defensive copies", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({
        name: "copy-test",
        enabled: true,
        transport: { type: "http", url: fake.url, headers: { "x-test": "1" } },
      });
      const info = agg.listServers()[0];
      expect(info?.tools.map((t) => t.name)).toEqual(["echo"]);
      expect(info?.prompts.map((p) => p.name)).toEqual(["greet"]);
      info!.tools[0].name = "mutated";
      info!.tools.push({ server: "x", name: "fake" });
      (info!.tools[0].inputSchema as { properties: { text: { type: string } } }).properties.text.type = "number";
      info!.prompts[0].arguments![0].name = "mutated";
      if (info!.transport.type === "http") {
        info!.transport.url = "https://mutated.example/";
        info!.transport.headers!["x-test"] = "mutated";
      }
      const listedTools = agg.listTools();
      expect(listedTools.map((t) => t.name)).toEqual(["echo"]);
      listedTools[0].name = "mutated";
      expect(agg.listTools()[0].name).toBe("echo");
      const listedPrompts = agg.listPrompts();
      listedPrompts[0].arguments![0].name = "mutated";
      expect(agg.listPrompts()[0].arguments?.[0].name).toBe("who");
      const info2 = agg.listServers()[0];
      expect(info2?.transport).toEqual({ type: "http", url: fake.url, headers: { "x-test": "1" } });
      expect(info2?.tools).toHaveLength(1);
      expect((info2?.tools[0].inputSchema as { properties: { text: { type: string } } }).properties.text.type).toBe("string");
      expect(info2?.prompts[0].arguments?.[0].name).toBe("who");
      fake.failTools = true;
      fake.unsupportedResources = true;
      fake.unsupportedPrompts = true;
      fake.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
      await waitFor(() => agg.listServers()[0]?.prompts.length === 0);
      expect(agg.listTools().map((t) => t.name)).toEqual(["echo"]);
      expect(agg.listServers()[0]?.resources).toEqual([]);
      fake.failTools = false;
      fake.unsupportedResources = false;
      fake.unsupportedPrompts = false;
      fake.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
      await waitFor(() => agg.listServers()[0]?.prompts.length === 1);
      expect(agg.listTools().map((t) => t.name)).toEqual(["echo"]);
      expect(agg.listPrompts().map((p) => p.name)).toEqual(["greet"]);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
  it("isolates throwing change listeners and ignores stale refresh results", async () => {
    const agg = new McpAggregator();
    try {
      let persisted = 0;
      agg.setPersistence(() => { persisted++; });
      agg.onChange(() => { throw new Error("change boom"); });
      await expect(agg.addServer({ name: "quiet", enabled: false, transport: { type: "stdio", command: "node" } })).resolves.toBeUndefined();
      expect(persisted).toBe(1);
      let resolveTools: ((v: unknown[]) => void) | undefined;
      const staleClient = {
        listTools: () => new Promise<unknown[]>((resolve) => { resolveTools = resolve; }),
        listResources: async () => [],
        listPrompts: async () => [],
      };
      const entry = {
        config: { name: "stale", enabled: true, transport: { type: "http", url: "https://example.test/mcp" } },
        tools: [{ server: "stale", name: "old" }],
        resources: [],
        prompts: [],
        client: staleClient,
      };
      const internals = agg as unknown as { refreshEntry(entry: unknown): Promise<boolean> };
      const pending = internals.refreshEntry(entry);
      entry.client = { listTools: async () => [{ name: "new" }], listResources: async () => [], listPrompts: async () => [] } as never;
      resolveTools?.([{ name: "stale-tool" }]);
      await pending;
      expect(entry.tools.map((t) => t.name)).toEqual(["old"]);
    } finally {
      await agg.dispose();
    }
  });
  it("resolves server names case-insensitively for add, remove, and enable", async () => {
    const agg = new McpAggregator();
    try {
      const removed: string[] = [];
      agg.setRemoveHandler((name) => { removed.push(name); });
      await agg.addServer({ name: "Alpha", enabled: false, transport: { type: "stdio", command: "node" } });
      await agg.addServer({ name: "alpha", enabled: false, transport: { type: "stdio", command: "node" } });
      expect(agg.listServers().map((s) => s.name)).toEqual(["alpha"]);
      await agg.removeServer("ALPHA");
      expect(agg.listServers()).toEqual([]);
      expect(removed).toEqual(["alpha"]);
      await agg.addServer({ name: "Beta", enabled: false, transport: { type: "stdio", command: "definitely-not-a-real-arc-binary-xyz" } });
      await expect(agg.enableServer("BETA", true)).rejects.toThrow();
      const beta = agg.listServers().find((s) => s.name === "Beta");
      expect(beta?.enabled).toBe(false);
      expect(beta?.status).toBe("idle");
    } finally {
      await agg.dispose();
    }
  }, 15_000);
  it("authenticates through the delegate and disables a server when re-auth reconnect fails", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      let refreshed = 0;
      agg.setAuthDelegate(() => ({
        tokenProvider: async () => undefined,
        onAuthRequired: async () => ({ accessToken: "token" }),
        onTokenRefreshed: () => { refreshed++; },
      }));
      await agg.addServer({ name: "authy", enabled: true, transport: { type: "http", url: fake.url } });
      expect(await agg.authenticate("authy")).toBe(true);
      expect(refreshed).toBe(1);
      expect(fake.initializeCount).toBeGreaterThanOrEqual(2);
      expect(await agg.authenticate("missing")).toBe(false);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
  it("disables a server and notifies when authenticated reconnect fails", async () => {
    const agg = new McpAggregator();
    try {
      await agg.addServer({
        name: "authfail",
        enabled: false,
        transport: { type: "stdio", command: "definitely-not-a-real-arc-binary-xyz" },
      });
      let changed = 0;
      agg.onChange(() => { changed++; });
      agg.setAuthDelegate(() => ({
        tokenProvider: async () => undefined,
        onAuthRequired: async () => ({ accessToken: "t" }),
      }));
      const internals = agg as unknown as { servers: Map<string, { config: Record<string, unknown>; client?: unknown }> };
      const entry = [...internals.servers.values()][0];
      entry.config = { ...entry.config, enabled: true };
      entry.client = { getLastAuthChallenge: () => undefined, stop: async () => {}, getStatus: () => "ready" };
      await expect(agg.authenticate("AUTHFAIL")).rejects.toThrow();
      const info = agg.listServers().find((s) => s.name === "authfail");
      expect(info?.enabled).toBe(false);
      expect(info?.status).toBe("idle");
      expect(changed).toBeGreaterThan(0);
    } finally {
      await agg.dispose();
    }
  }, 10_000);
  it("calls tools, reads resources, gets prompts, and reports disabled or unknown servers", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      await agg.addServer({ name: "off", enabled: false, transport: { type: "http", url: fake.url } });
      const call = await agg.call("fs", "echo", { text: "hi" });
      expect(call.ok).toBe(true);
      expect(JSON.stringify(call.output)).toContain("called echo");
      const resource = await agg.readResource("fs", "file://hello.txt");
      expect(resource.ok).toBe(true);
      expect(JSON.stringify(resource.output)).toContain("content of file://hello.txt");
      const prompt = await agg.getPrompt("fs", "greet", { who: "Ada" });
      expect(prompt.ok).toBe(true);
      expect(JSON.stringify(prompt.output)).toContain("Hello, Ada");
      const disabled = await agg.call("off", "echo", {});
      expect(disabled).toEqual({ ok: false, output: "MCP server 'off' is disabled." });
      expect((await agg.readResource("missing", "file://x")).ok).toBe(false);
      expect((await agg.getPrompt("missing", "x")).ok).toBe(false);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  });
  it("disable clears cached lists and re-enable restarts and refreshes them", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      expect(agg.listTools()).toHaveLength(1);
      await agg.enableServer("fs", false);
      const off = agg.listServers()[0];
      expect(off.enabled).toBe(false);
      expect(off.status).toBe("idle");
      expect(off.tools).toEqual([]);
      expect(off.resources).toEqual([]);
      expect(off.prompts).toEqual([]);
      expect(agg.listTools()).toEqual([]);
      await agg.enableServer("fs", true);
      const on = agg.listServers()[0];
      expect(on.enabled).toBe(true);
      expect(on.status).toBe("ready");
      expect(on.tools.map((t) => t.name)).toEqual(["echo"]);
      expect(on.resources.map((r) => r.uri)).toEqual(["file://hello.txt"]);
      expect(on.prompts.map((p) => p.name)).toEqual(["greet"]);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
  it("forwards traffic entries with server names and stops after unsubscribe", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      const seen: { server: string; info: string }[] = [];
      const off = agg.onTraffic((e) => seen.push({ server: e.server, info: e.info }));
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      await waitFor(() => seen.some((e) => e.server === "fs" && e.info.includes("initialize")));
      off();
      const count = seen.length;
      await agg.call("fs", "echo", { text: "after" });
      expect(seen).toHaveLength(count);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
  it("forwards notifications to subscribers, refreshes on list_changed, and unsubscribes", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      const notes: string[] = [];
      const off = agg.onNotification((n) => notes.push(n.method));
      fake.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
      await waitFor(() => notes.includes("notifications/tools/list_changed"));
      off();
      const before = fake.requestLog.filter((m) => m === "tools/list").length;
      fake.push("message", JSON.stringify({ jsonrpc: "2.0", method: "notifications/resources/list_changed" }));
      await waitFor(() => fake.requestLog.filter((m) => m === "tools/list").length > before);
      expect(notes).toHaveLength(1);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  }, 15_000);
});