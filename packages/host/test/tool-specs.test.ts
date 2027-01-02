import { describe, it, expect } from "vitest";
import { buildToolSpecs, TOOL_PARAM_SPECS } from "../src/agent/tool-specs";
import { tools } from "../src/agent/tools";
describe("tool specs", () => {
  it("every registered tool has a parameter spec", () => {
    for (const name of Object.keys(tools)) {
      expect(TOOL_PARAM_SPECS[name], `spec missing for handler ${name}`).toBeDefined();
    }
  });
  it("keeps explicitly loaded MCP tool specs above the individual cap", () => {
    const all = Array.from({ length: 60 }, (_, i) => ({ server: "fs", name: `t${i}`, description: `Tool ${i}` }));
    const plain = buildToolSpecs(new Set(["mcp.call"]), all, { maxIndividualMcpTools: 40 });
    expect(plain.specs.find((s) => s.name === "mcp__fs__t0")).toBeUndefined();
    const loaded = buildToolSpecs(new Set(["mcp.call", "mcp__fs__t5"]), all, { maxIndividualMcpTools: 40 });
    expect(loaded.specs.find((s) => s.name === "mcp__fs__t5")).toBeDefined();
    expect(loaded.mcpReverse.get("mcp__fs__t5")).toEqual({ server: "fs", tool: "t5" });
    const onlyLoaded = buildToolSpecs(new Set(["mcp__fs__t5"]), all, { maxIndividualMcpTools: 40 });
    expect(onlyLoaded.specs.find((s) => s.name === "mcp__fs__t5")).toBeDefined();
    expect(onlyLoaded.specs.find((s) => s.name === "mcp__fs__t4")).toBeUndefined();
  });
});