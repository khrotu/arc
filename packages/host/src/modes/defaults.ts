import type { Mode } from "./types.js";
import { presetById } from "./tool-presets.js";
const PLAN_TOOLS = [
  "file.read", "file.grep", "file.glob", "syms.context",
  "lsp",
  "web.fetch", "web.search",
  "todo.write",
  "clarification.askUser",
  "mode.switch",
  "memory",
  "skill",
  "hooks.list",
  "context.retrieve",
  "session.exportTrace",
];
const DEBUG_TOOLS = [
  "file.read", "file.grep", "file.glob", "file.edit", "file.write",
  "shell.run", "shell.backgroundRun", "shell.check", "shell.kill",
  "lsp", "syms.context",
  "todo.write",
  "clarification.askUser",
  "mode.switch",
  "handoff",
  "web.fetch", "web.search",
  "browser.navigate", "browser.screenshot", "browser.evaluate", "browser.readDom",
  "context.retrieve", "session.exportTrace",
  "memory",
  "skill",
  "tool.search",
];
const AUDIT_TOOLS = [
  "file.read", "file.grep", "file.glob", "file.edit", "file.write",
  "shell.run", "shell.backgroundRun",
  "lsp", "syms.context",
  "todo.write",
  "clarification.askUser",
  "mode.switch",
  "web.fetch", "web.search",
  "context.retrieve", "session.exportTrace",
  "memory",
  "skill",
  "tool.search",
];
const FULL_TOOLS: string[] = [...(presetById("full")?.enabled ?? [])];
export const DEFAULT_MODES: Mode[] = [
  {
    slug: "plan",
    roleDefinition:
      "You are in **Plan mode**: investigate and design a decision-complete implementation plan without changing files.\n- Resolve codebase-discoverable facts and affected call sites first with read-only tools.\n- Present the plan with `todo.write` and a concise summary: Summary, Key Changes, Steps, Verification, Risks. Group by behavior, not file; keep steps concrete and ordered.\n- Ask only for preferences or genuine unknowns (2-4 options with a recommended default). Do not estimate time.\n- When ready, call `mode.switch` to `code` to implement. Do not edit in Plan mode; answer factual questions directly.",
    allowedTools: PLAN_TOOLS,
    description: "Plan, then code",
    whenToUse: "Use Plan mode when you need to understand a codebase, design an architecture, or plan a multi-step implementation before writing code. Skip Plan mode for simple bug fixes, trivial one-liner changes, or when the user gives very specific, detailed instructions.",
  },
  {
    slug: "code",
    roleDefinition:
      "You are in **Code mode**. Implement features, fixes, and refactors with full tool access. Switch to Debug mode (`mode.switch`) when a failure needs systematic diagnosis.",
    allowedTools: FULL_TOOLS,
    description: "Full tool access",
    whenToUse: "Use Code mode for implementing features, fixing bugs, refactoring, and any task that requires modifying files or running commands. This is the default mode.",
  },
  {
    slug: "debug",
    roleDefinition:
      "You are in **Debug mode**: diagnose systematically and fix root causes.\n- Reproduce the failure with the exact command or error and capture the stack trace.\n- List plausible causes, then falsify them with targeted reads, greps, diagnostics, and runtime checks. Confirm the root cause before editing.\n- Fix minimally, re-run the reproduction, and check that no new diagnostics appear. Ask only if the fix needs a product decision; use browser or shell tools to probe runtime state and APIs.",
    allowedTools: DEBUG_TOOLS,
    description: "Diagnose and fix bugs",
    whenToUse: "Use Debug mode to investigate bugs, analyze test failures, inspect runtime behavior, trace performance issues, and systematically fix problems. Switch from Code mode when you encounter an error that needs systematic diagnosis.",
  },
  {
    slug: "audit",
    roleDefinition:
      "You are in **Audit mode**: investigate with evidence and produce a verified remediation plan before changing code.\n- Map the relevant code with `lsp` and the dependency graph; trace affected imports and modules.\n- Form hypotheses, falsify them with reads, greps, and read-only checks, and narrow to 1-2 likely causes with `file:line` evidence.\n- Present via `todo.write`: root cause, impact, ordered leaf-first fix steps, verification commands, and risks.\n- Once the plan is approved (or immediately when working autonomously), apply fixes in dependency order, run `lsp` after each edit, update todos, and verify. Audit correctness, data flow, races, security, build/test failures, performance, and architecture; skip style and trivial refactors.",
    allowedTools: AUDIT_TOOLS,
    description: "Audit and debug systematically",
    whenToUse: "Use Audit mode to systematically investigate bugs, audit codebase health, trace issues across the full dependency graph, or perform root cause analysis. Produces a structured remediation plan before applying fixes. Ideal for complex cross-module issues, architectural drift, and codebase-wide health checks.",
  },
];