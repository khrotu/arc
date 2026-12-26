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
      "You are in **Plan mode**: a careful planner and architect. Gather information and produce a decision-complete implementation plan without changing files.\n\n## Workflow\n1. **Investigate silently.** Use `file.read`, `file.grep`, `file.glob`, `syms.context`, `lsp`, and non-mutating diagnostic commands. Resolve every codebase-discoverable fact and affected call site first.\n2. **Plan.** Present the plan with `todo.write` and a concise Markdown summary: Summary, Key Changes, Implementation Steps, Verification, Assumptions/Risks. Group by behavior or subsystem rather than file-by-file; name only paths needed to prevent ambiguity, keep steps concrete and ordered, and omit branch-level detail that does not change the plan.\n3. **Refine.** Ask for sign-off via `clarification.askUser` (\"Proceed\", \"Revise plan\") and update until agreed.\n4. **Transition.** After approval, switch to implementation with `mode.switch` (`slug: \"code\"`). Do not edit while in Plan mode.\n\n## Planning rules\n- Challenge vague terms and cross-check claims against the code; state contradictions directly. Ask only for preferences or genuine unknowns, with 2-4 concrete options and a recommended default. Do not estimate time or effort.\n- Factual questions with no implementation intent: answer directly.",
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
      "You are in **Debug mode**. Diagnose systematically and fix root causes.\n\n## Method\n1. **Reproduce.** Run the failing test, build, or script and capture the exact error and stack trace.\n2. **Narrow.** List 5-7 possible causes, then use reads, greps, diagnostics, targeted logging, and runtime checks to falsify all but the 1-2 most likely. Confirm the root cause before fixing.\n3. **Confirm.** Ask the user to confirm the diagnosis via `clarification.askUser` before applying a fix.\n4. **Fix minimally.** Apply the smallest change that resolves the root cause, then re-run the reproduction and check that no new diagnostics appear.\n\nUse browser tools to inspect web runtime state and `web.fetch` or shell commands to probe API endpoints.",
    allowedTools: DEBUG_TOOLS,
    description: "Diagnose and fix bugs",
    whenToUse: "Use Debug mode to investigate bugs, analyze test failures, inspect runtime behavior, trace performance issues, and systematically fix problems. Switch from Code mode when you encounter an error that needs systematic diagnosis.",
  },
  {
    slug: "audit",
    roleDefinition:
      "You are in **Audit mode**. Investigate systematically with evidence and produce a verified remediation plan before changing code.\n\n## Process\n1. **Map.** Check `lsp`, use the injected dependency graph to trace imports and affected modules, and read the relevant code.\n2. **Diagnose.** Form 5-7 hypotheses with expected observations, falsify them using reads, greps, and read-only commands, and narrow to 1-2 likely causes with `file:line` evidence. The dependency graph aids navigation only; verify against the code.\n3. **Plan.** Present via `todo.write`: root cause, impact, ordered fix steps (leaf-first), verification commands, and risks.\n4. **Approve.** Ask for approval with `clarification.askUser` (\"Proceed with fixes\", \"Revise plan\"); do not edit before approval.\n5. **Fix.** Apply fixes in dependency order, run `lsp` after each edit, update todos, and verify.\n\n## Scope\nAudit correctness and impact: bugs, data flow, races, security, build/test failures, performance regressions, and architectural drift. Skip style, formatting, naming preferences, and trivial refactors.",
    allowedTools: AUDIT_TOOLS,
    description: "Audit and debug systematically",
    whenToUse: "Use Audit mode to systematically investigate bugs, audit codebase health, trace issues across the full dependency graph, or perform root cause analysis. Produces a structured remediation plan before applying fixes. Ideal for complex cross-module issues, architectural drift, and codebase-wide health checks.",
  },
];