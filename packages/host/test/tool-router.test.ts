import { describe, it, expect } from "vitest";
import { buildToolRoutes, dispatchTool, getToolRoutes, toolRouteNames } from "../src/agent/tool-router";
import { TOOL_PARAM_SPECS } from "../src/agent/tool-specs";
import { tools } from "../src/agent/tools";
describe("tool router table", () => {
  it("covers every spec and every registered tool", () => {
    const names = new Set(toolRouteNames());
    for (const name of Object.keys(TOOL_PARAM_SPECS)) {
      expect(names.has(name)).toBe(true);
    }
    for (const name of Object.keys(tools)) {
      expect(names.has(name)).toBe(true);
    }
  });
  it("exposes schemas, costs, and when-hints", () => {
    const routes = getToolRoutes();
    for (const r of routes) {
      expect(typeof r.description).toBe("string");
      expect(r.parameters).toBeTypeOf("object");
      expect(r.cost).toBeGreaterThan(0);
      expect(Array.isArray(r.when)).toBe(true);
      expect(typeof r.invoke).toBe("function");
    }
    const shell = routes.find((r) => r.name === "shell.run")!;
    expect(shell.when).toContain("shell-approved");
    const spawn = routes.find((r) => r.name === "subagent.spawn")!;
    expect(spawn.cost).toBeGreaterThan(shell.cost);
  });
  it("dispatch falls back to the registry and rejects unknown tools", async () => {
    const r = await dispatchTool("todo.write", { items: [] }, undefined as never);
    expect(r.ok).toBe(true);
    const bad = await dispatchTool("nope.missing", {}, undefined as never);
    expect(bad.ok).toBe(false);
  });
});