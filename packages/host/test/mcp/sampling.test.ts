import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpAggregator } from "../../src/mcp/mcp";
import { startFakeMcp, type FakeMcpServer } from "./fake-server";
import { waitFor } from "../util/helpers";
describe("MCP roots + sampling (server -> client requests)", () => {
  let fake: FakeMcpServer;
  let agg: McpAggregator;
  beforeEach(async () => {
    fake = await startFakeMcp();
    agg = new McpAggregator();
    agg.setPersistence(async () => {});
  });
  afterEach(async () => {
    await agg.dispose();
    await fake.close();
  });
  it("answers roots/list requests from the server with configured roots", async () => {
    agg.setRoots([{ uri: "file:///workspace", name: "workspace" }]);
    await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
    fake.push("message", JSON.stringify({ jsonrpc: "2.0", id: 501, method: "roots/list" }));
    await waitFor(() => fake.responseLog.some((r) => r.id === 501));
    const entry = fake.responseLog.find((r) => r.id === 501);
    expect(entry?.result).toEqual({ roots: [{ uri: "file:///workspace", name: "workspace" }] });
  });
  it("routes sampling/createMessage requests through the sampling handler with a permission gate", async () => {
    const seen: { server: string; params: unknown }[] = [];
    agg.setSamplingHandler(async (server, params) => {
      seen.push({ server, params });
      return { role: "assistant", content: { type: "text", text: "hi from handler" }, model: "test-model" };
    });
    await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
    fake.push("message", JSON.stringify({ jsonrpc: "2.0", id: 502, method: "sampling/createMessage", params: { messages: [{ role: "user", content: { type: "text", text: "hello" } }] } }));
    await waitFor(() => fake.responseLog.some((r) => r.id === 502));
    expect(seen).toHaveLength(1);
    expect(seen[0].server).toBe("fs");
    const entry = fake.responseLog.find((r) => r.id === 502);
    expect(entry?.result).toEqual({ role: "assistant", content: { type: "text", text: "hi from handler" }, model: "test-model" });
  });
  it("responds with an error for unsupported methods and when no sampling handler is set", async () => {
    await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
    fake.push("message", JSON.stringify({ jsonrpc: "2.0", id: 503, method: "sampling/createMessage", params: {} }));
    await waitFor(() => fake.responseLog.some((r) => r.id === 503));
    const entry = fake.responseLog.find((r) => r.id === 503);
    expect(entry?.error).toBeDefined();
    fake.push("message", JSON.stringify({ jsonrpc: "2.0", id: 504, method: "logging/setLevel", params: {} }));
    await waitFor(() => fake.responseLog.some((r) => r.id === 504));
    const entry2 = fake.responseLog.find((r) => r.id === 504);
    expect(entry2?.error?.code).toBe(-32000);
  });
}, 30000);