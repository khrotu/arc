import { describe, it, expect } from "vitest";
import { McpAggregator } from "../../src/mcp/mcp";
import { buildToolSpecs, parseMcpToolSpec, isMcpToolSpec, mcpToolSpecName } from "../../src/agent/tool-specs";
import { startFakeMcp } from "./fake-server";
describe("buildToolSpecs MCP injection", () => {
  it("emits mcp__<server>__<tool> entries when tool count is below cap", () => {
    const { specs } = buildToolSpecs(
      new Set(["mcp.call"]),
      [{ server: "fs", name: "read", description: "Read a file", inputSchema: { type: "object", properties: {} } }],
    );
    const mcpSpec = specs.find((s) => s.name === "mcp__fs__read");
    expect(mcpSpec?.description).toContain("[MCP fs]");
    expect(mcpSpec?.description).toContain("Read a file");
  });
  it("falls back to proxy when tool count exceeds the cap", () => {
    const tools = Array.from({ length: 60 }, (_, i) => ({ server: "fs", name: `t${i}`, description: `Tool ${i}` }));
    const { specs } = buildToolSpecs(new Set(["mcp.call"]), tools, { maxIndividualMcpTools: 40 });
    expect(specs.find((s) => s.name === "mcp__fs__t0")).toBeUndefined();
    expect(specs.find((s) => s.name === "mcp.call")).toBeDefined();
  });
  it("preserves JSON schema for each MCP tool", () => {
    const schema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
    const { specs } = buildToolSpecs(new Set(["mcp.call"]), [{ server: "fs", name: "read", inputSchema: schema }]);
    const mcpSpec = specs.find((s) => s.name === "mcp__fs__read");
    expect(mcpSpec?.parameters).toEqual(schema);
  });
  it("parseMcpToolSpec / isMcpToolSpec / mcpToolSpecName round-trip", () => {
    expect(isMcpToolSpec("mcp__fs__read")).toBe(true);
    expect(isMcpToolSpec("mcp.call")).toBe(false);
    expect(isMcpToolSpec("mcp__nope")).toBe(false);
    expect(parseMcpToolSpec("mcp__fs__read")).toEqual({ server: "fs", tool: "read" });
    expect(mcpToolSpecName("fs", "read")).toBe("mcp__fs__read");
  });
  it("includes mcp.create, mcp.remove, mcp.toggle specs when enabled", () => {
    const { specs } = buildToolSpecs(new Set(["mcp.create", "mcp.remove", "mcp.toggle"]), []);
    expect(specs.find((s) => s.name === "mcp.create")).toBeDefined();
    expect(specs.find((s) => s.name === "mcp.remove")).toBeDefined();
    expect(specs.find((s) => s.name === "mcp.toggle")).toBeDefined();
  });
});
describe("McpAggregator integration", () => {
  it("exposes tools, resources, and prompts from a live server on listServers/listResources/listPrompts", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      const info = agg.listServers();
      expect(info).toHaveLength(1);
      expect(info[0].toolCount).toBe(1);
      expect(info[0].tools.map((t) => t.name)).toEqual(["echo"]);
      expect(info[0].resources.map((r) => r.uri)).toEqual(["file://hello.txt"]);
      expect(info[0].prompts.map((p) => p.name)).toEqual(["greet"]);
      expect(info[0].status).toBe("ready");
      expect(agg.listResources().map((r) => r.server)).toEqual(["fs"]);
      expect(agg.listPrompts().map((p) => p.name)).toEqual(["greet"]);
    } finally {
      await agg.dispose();
      await fake.close();
    }
  });
  it("setPersistence persists on add, toggle, and remove", async () => {
    const agg = new McpAggregator();
    const calls: string[] = [];
    agg.setPersistence(() => {
      calls.push("persist");
    });
    await agg.addServer({
      name: "broken",
      enabled: false,
      transport: { type: "stdio", command: "node", args: ["-e", "process.exit(1)"] },
    });
    expect(calls).toHaveLength(1);
    await agg.enableServer("broken", false);
    expect(calls).toHaveLength(2);
    await agg.removeServer("broken");
    expect(calls).toHaveLength(3);
  });
});