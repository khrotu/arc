import { describe, it, expect, beforeEach, vi } from "vitest";
import * as path from "node:path";
interface MockDiagnostic {
  range: { start: { line: number; character: number } };
  severity: number;
  message: string;
  source?: string;
  code?: string | number | { value: string | number };
}
const mock = vi.hoisted(() => ({
  entries: [] as { fsPath: string; diags: MockDiagnostic[] }[],
}));
vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: { asRelativePath: (uri: { fsPath: string }) => uri.fsPath },
  languages: {
    getDiagnostics: (uri?: { fsPath: string }) => {
      if (uri) return mock.entries.find((e) => e.fsPath === uri.fsPath)?.diags ?? [];
      return mock.entries.map((e) => [{ fsPath: e.fsPath }, e.diags]);
    },
  },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
}));
import { LspBridge } from "../src/lsp/lsp";
const ROOT = path.join(process.cwd(), "lsp-test-root");
function addDiagnostics(file: string, diags: MockDiagnostic[]): void {
  const fsPath = path.normalize(path.join(ROOT, file));
  const existing = mock.entries.find((e) => e.fsPath === fsPath);
  if (existing) existing.diags.push(...diags);
  else mock.entries.push({ fsPath, diags });
}
function diag(severity: number, message: string, line = 0): MockDiagnostic {
  return { range: { start: { line, character: 1 } }, severity, message };
}
beforeEach(() => {
  mock.entries.length = 0;
});
describe("LspBridge", () => {
  it("sorts allProblems by severity, caps at 500, and returns defensive copies", async () => {
    addDiagnostics("a.ts", Array.from({ length: 600 }, (_, i) => diag(2, `info ${i}`, i)));
    addDiagnostics("b.ts", [diag(0, "real error", 3)]);
    const lsp = new LspBridge(ROOT);
    const list = await lsp.allProblems();
    expect(list).toHaveLength(500);
    expect(list[0]).toMatchObject({ severity: "error", message: "real error", line: 4, column: 2 });
    list.pop();
    expect((await lsp.allProblems())).toHaveLength(500);
    lsp.clearProblemsCache();
    mock.entries.length = 0;
    addDiagnostics("c.ts", [diag(1, "only warning")]);
    expect(await lsp.allProblems()).toEqual([
      expect.objectContaining({ severity: "warning", message: "only warning" }),
    ]);
  });
  it("refuses paths outside the workspace in problemsFor", async () => {
    addDiagnostics("src/a.ts", [diag(1, "inside warning", 2)]);
    const lsp = new LspBridge(ROOT);
    expect(await lsp.problemsFor("../outside.ts")).toEqual([]);
    expect(await lsp.problemsFor(path.join(ROOT, "..", "outside.ts"))).toEqual([]);
    expect(await lsp.problemsFor(path.resolve("/"))).toEqual([]);
    const inside = await lsp.problemsFor("src/a.ts");
    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatchObject({ severity: "warning", message: "inside warning", line: 3 });
  });
  it("summarizes errors and warnings and truncates after 200 lines", async () => {
    const lsp = new LspBridge(ROOT);
    expect(await lsp.summaryForFiles([])).toEqual({ hasErrors: false, hasWarnings: false, text: "" });
    expect(await lsp.summaryForFiles(["missing.ts"])).toEqual({ hasErrors: false, hasWarnings: false, text: "" });
    addDiagnostics("warn.ts", Array.from({ length: 205 }, (_, i) => diag(1, `warning ${i}`, i)));
    const warnings = await lsp.summaryForFiles(["warn.ts"]);
    expect(warnings.hasErrors).toBe(false);
    expect(warnings.hasWarnings).toBe(true);
    expect(warnings.text).toContain("LSP reported 205 warning(s)/info");
    expect(warnings.text).toContain("... and 5 more (truncated)");
    addDiagnostics("err.ts", [diag(0, "broken")]);
    const errors = await lsp.summaryForFiles(["err.ts"]);
    expect(errors.hasErrors).toBe(true);
    expect(errors.text).toContain("Fix the errors before continuing");
  });
});