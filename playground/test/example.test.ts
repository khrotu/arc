import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { helper, slugify } from "../src/utils";

const here = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(here, "../src/config.json");

describe("Playground Utils", () => {
  it("slugify must not return the REPLACE_ME sentinel", () => {
    expect(slugify("Hello World")).not.toBe("REPLACE_ME");
  });

  it("slugify lowercases and hyphenates", () => {
    expect(slugify("Hello World")).toBe("hello-world");
  });

  it("helper reports the playground name", () => {
    expect(helper()).toContain("Arc Agent Playground");
  });

  it("todo list has real tasks", () => {
    const todo = readFileSync(resolve(here, "../data/todo.txt"), "utf-8");
    const tasks = todo.split("\n").filter((l) => l.trim().startsWith("[ ]"));
    expect(tasks.length).toBeGreaterThan(10);
  });

  it("config.json lists only current tools", () => {
    const config = JSON.parse(readFileSync(configPath, "utf-8")) as {
      features: { tools: string[]; removedTools: string[] };
    };
    const removed = new Set(config.features.removedTools);
    // Stale names must NOT be advertised as current tools.
    for (const stale of [
      "file.semanticSearch",
      "shell.customRun", "shell.editCustomRun", "shell.runCustomRun",
      "test.run",
      "wait.for", "wait.forProcess", "wait.forCommand",
      "lsp.problems", "lsp.problemsFor",
      "skill.read", "skill.use",
      "memory.add", "rule.list",
      "browser.newTab", "browser.listTabs",
    ]) {
      expect(config.features.tools).not.toContain(stale);
      expect(removed.has(stale)).toBe(true);
    }
    // Current unified names must be present.
    for (const current of ["lsp", "syms.context", "skill", "memory", "browser.tab", "tool.search", "shell.kill"]) {
      expect(config.features.tools).toContain(current);
    }
  });
});
