import { describe, it, expect } from "vitest";
import { McpAggregator } from "../../src/mcp/mcp";
import { buildToolSpecs } from "../../src/agent/tool-specs";
import { tools as builtinTools, type ToolContext } from "../../src/agent/tools";
import { startFakeMcp } from "./fake-server";
describe("MCP tool spec injection + dispatcher routing", () => {
  it("buildToolSpecs emits mcp__<server>__<tool> specs from the aggregator", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      const { specs } = buildToolSpecs(new Set(["mcp.call"]), agg.listTools());
      expect(specs.find((s) => s.name === "mcp__fs__echo")).toBeDefined();
    } finally {
      await agg.dispose();
      await fake.close();
    }
  });
  it("routes mcp.call through the aggregator to the server", async () => {
    const fake = await startFakeMcp();
    const agg = new McpAggregator();
    try {
      agg.setPersistence(async () => {});
      await agg.addServer({ name: "fs", enabled: true, transport: { type: "http", url: fake.url } });
      const ctx = { root: ".", workspacePath: ".", mcp: agg } as unknown as ToolContext;
      const ok = await builtinTools["mcp.call"].fn({ server: "fs", tool: "echo", args: { text: "hi" } }, ctx);
      expect(ok.ok).toBe(true);
      expect(ok.output).toContain("called echo");
      expect(fake.callLog).toEqual([{ name: "echo", args: { text: "hi" } }]);
      const missing = await builtinTools["mcp.call"].fn({ server: "nope", tool: "echo", args: {} }, ctx);
      expect(missing.ok).toBe(false);
      expect(missing.output).toContain("Unknown MCP server");
    } finally {
      await agg.dispose();
      await fake.close();
    }
  });
  it("builtin tools include mcp.create, mcp.remove, mcp.toggle, mcp.resources/*, mcp.prompts/*", () => {
    for (const name of [
      "mcp.create", "mcp.remove", "mcp.toggle",
      "mcp.resources/list", "mcp.resources/read",
      "mcp.prompts/list", "mcp.prompts/get",
    ]) {
      expect(builtinTools[name]).toBeDefined();
    }
  });
}, 30000);