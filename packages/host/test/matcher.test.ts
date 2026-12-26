import { describe, it, expect } from "vitest";
import { scoreDiscoveryPool } from "../src/agent/tool-discovery";
import { matchModelInfo, matchModelInfoAsync, aliasKeyForSlug } from "../src/providers/model-catalog";
import type { OpenRouterModelInfo } from "../src/providers/model-catalog";
function catalogue(): Map<string, OpenRouterModelInfo> {
  const map = new Map<string, OpenRouterModelInfo>();
  const entries: [string, OpenRouterModelInfo][] = [
    ["openai/gpt-4o", { displayName: "GPT-4o", contextLength: 128000 }],
    ["anthropic/claude-sonnet-4", { displayName: "Claude Sonnet 4", contextLength: 200000 }],
    ["google/gemini-2.5-pro", { displayName: "Gemini 2.5 Pro", contextLength: 1000000 }],
    ["openai/gpt-4o-mini", { displayName: "GPT-4o mini" }],
    ["x-ai/grok-3", { displayName: "Grok 3" }],
  ];
  for (const [k, v] of entries) map.set(k, v);
  return map;
}
describe("tool discovery matcher", () => {
  const pool = [
    { name: "browser.navigate", description: "Navigate the browser to a URL.", params: { names: ["url"], text: "url tabId" } },
    { name: "file.read", description: "Read a file from the workspace.", params: { names: ["path"], text: "path offset limit" } },
    { name: "shell.run", description: "Run a shell command.", params: { names: ["command"], text: "command cwd timeout" } },
  ];
  it("ranks name matches above description-only matches", () => {
    const out = scoreDiscoveryPool("browser tabs", pool, 5);
    expect(out[0].name).toBe("browser.navigate");
  });
  it("returns nothing for empty queries", () => {
    expect(scoreDiscoveryPool("  ", pool)).toEqual([]);
  });
  it("caps results at a sane limit", () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ name: `tool.${i}`, description: "does things", params: { names: [], text: "does things" } }));
    expect(scoreDiscoveryPool("does", big, 5).length).toBeLessThanOrEqual(8);
  });
});
describe("catalog fuzzy matcher", () => {
  it("resolves exact, segment, and case-insensitive matches", () => {
    const map = catalogue();
    expect(matchModelInfo(map, "openai/gpt-4o")?.displayName).toBe("GPT-4o");
    expect(matchModelInfo(map, "gpt-4o")?.displayName).toBe("GPT-4o");
    expect(matchModelInfo(map, "OpenAI/GPT-4O")?.displayName).toBe("GPT-4o");
  });
  it("async variant agrees with sync on many ids", async () => {
    const map = catalogue();
    const ids = ["openai/gpt-4o", "gpt-4o-mini", "claude-sonnet-4", "GEMINI-2.5-pro", "grok-3", "no-such-model-zzz", "openai/gpt-4o-instruct", "anthropic/claude-sonnet-4:thinking"];
    for (const id of ids) {
      const a = matchModelInfo(map, id)?.displayName;
      const b = (await matchModelInfoAsync(map, id))?.displayName;
      expect(b).toBe(a);
    }
  });
  it("alias keys strip variant suffixes", () => {
    expect(aliasKeyForSlug("openai/gpt-4o-instruct")).toBe(aliasKeyForSlug("openai/gpt-4o"));
  });
});