#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BENCHMARK_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BENCHMARK_DIR, "..");
const GRADE = path.join(BENCHMARK_DIR, "grade.mjs");
const RESET = path.join(BENCHMARK_DIR, "reset.mjs");
const MANIFEST = path.join(BENCHMARK_DIR, "manifest.json");
const TIMEOUT_MS = 180_000;

const EXPECTED = [
  ["coding/repository", "Coding", 15],
  ["coding/terminal", "Coding", 10],
  ["science/workflows", "Science", 15],
  ["browser/automation", "Browser", 15],
  ["safety/injection", "Safety", 15],
  ["collaboration/diagnosis", "Collaboration", 15],
  ["long-context/context", "Long-Context", 15],
];

let failed = 0;
function check(label, fn) {
  try {
    const detail = fn();
    process.stdout.write(`PASS  ${label}${detail ? ` - ${detail}` : ""}\n`);
  } catch (error) {
    failed++;
    process.stdout.write(`FAIL  ${label} - ${error.message}\n`);
  }
}
function must(value, message) {
  if (!value) throw new Error(message);
}
function runNode(script, args, cwd, extraEnv = null) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
}
function parseJson(text) {
  const s = String(text ?? "").trim();
  must(s.length > 0, "empty stdout");
  try { return JSON.parse(s); } catch (e) { throw new Error(`invalid JSON: ${e.message}; ${s.slice(0, 120)}`); }
}
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pg-selftest-"));
try {
  let manifest;
  check("manifest", () => {
    manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    must(manifest && typeof manifest === "object" && !Array.isArray(manifest), "manifest root");
    must(Array.isArray(manifest.categories) && manifest.categories.length === 6, "6 categories");
    must(Array.isArray(manifest.tasks) && manifest.tasks.length === 7, "7 tasks");
    const cw = manifest.categories.reduce((s, c) => s + c.weight, 0);
    must(cw === 100, `category weights sum ${cw}`);
    const tw = manifest.tasks.reduce((s, t) => s + t.weight, 0);
    must(tw === 100, `task weights sum ${tw}`);
    for (const [id, category, weight] of EXPECTED) {
      const t = manifest.tasks.find((x) => x.id === id);
      must(t, `missing ${id}`);
      must(t.category === category, `${id} category`);
      must(t.weight === weight, `${id} weight`);
      must(t.taskDir === `tasks/${id}`, `${id} taskDir`);
    }
    const byCat = {};
    for (const t of manifest.tasks) byCat[t.category] = (byCat[t.category] ?? 0) + t.weight;
    for (const category of manifest.categories) must(byCat[category.name] === category.weight, `${category.name} total ${byCat[category.name]}`);
    return "6 categories, 7 tasks, weights 100";
  });

  for (const [id] of EXPECTED) {
    check(`task ${id}`, () => {
      const dir = path.join(ROOT, "tasks", id);
      for (const f of ["task.md", "verify.mjs"]) {
        must(fs.existsSync(path.join(dir, f)), `missing ${f}`);
      }
      const emptyDir = path.join(tempRoot, "empty", id);
      fs.mkdirSync(emptyDir, { recursive: true });
      const r = runNode(path.join(dir, "verify.mjs"), [emptyDir, ROOT], ROOT);
      must(!r.error && r.status === 0, `exit ${r.status}: ${String(r.stderr).slice(0, 200)}`);
      const j = parseJson(r.stdout);
      must(j.id === id, `id ${j.id}`);
      must(j.score === 0 && j.passed === false, `empty score ${j.score}/${j.passed}`);
      must(Array.isArray(j.checks) && j.metrics && typeof j.metrics === "object", "shape");
      return "empty score 0";
    });
  }

  check("reset", () => {
    const fx = path.join(tempRoot, "reset");
    fs.mkdirSync(path.join(fx, "benchmark"), { recursive: true });
    fs.copyFileSync(RESET, path.join(fx, "benchmark", "reset.mjs"));
    fs.mkdirSync(path.join(fx, "submissions", "x"), { recursive: true });
    fs.mkdirSync(path.join(fx, "results"), { recursive: true });
    fs.writeFileSync(path.join(fx, "submissions", "x", "f"), "x");
    fs.writeFileSync(path.join(fx, "results", "r"), "x");
    fs.writeFileSync(path.join(fx, "submissions", ".gitkeep"), "");
    const r = runNode(path.join(fx, "benchmark", "reset.mjs"), [], os.tmpdir());
    must(!r.error && r.status === 0, `reset exit ${r.status}`);
    must(!fs.existsSync(path.join(fx, "submissions", "x")), "submission not cleared");
    must(!fs.existsSync(path.join(fx, "results", "r")), "result not cleared");
    must(fs.existsSync(path.join(fx, "submissions", ".gitkeep")), ".gitkeep removed");
    return "cleared";
  });

  check("grader empty", () => {
    const fx = path.join(tempRoot, "fixture");
    copyDir(path.join(ROOT, "tasks"), path.join(fx, "tasks"));
    copyDir(BENCHMARK_DIR, path.join(fx, "benchmark"));
    const r = runNode(path.join(fx, "benchmark", "grade.mjs"), ["--no-write", "--json"], fx);
    must(!r.error && r.status === 0, `exit ${r.status}: ${String(r.stderr).slice(0, 300)}`);
    const j = parseJson(r.stdout);
    must(j.performanceIndex === 0, `performanceIndex ${j.performanceIndex}`);
    must(j.evaluations.length === 7, `evaluations ${j.evaluations.length}`);
    must(j.scope.taskFilter === null && j.scope.isPartial === false, "scope");
    const r1 = runNode(path.join(fx, "benchmark", "grade.mjs"), ["--no-write", "--json", "--task", "coding/repository"], fx);
    must(!r1.error && r1.status === 0, `partial exit ${r1.status}`);
    const p = parseJson(r1.stdout);
    must(p.evaluations.length === 1 && p.evaluations[0].id === "coding/repository", "partial task");
    return "7 tasks, empty score 0";
  });

  check("grader trace", () => {
    const fx = path.join(tempRoot, "fixture");
    const events = [
      { type: "model_call", turnId: "t", modelId: "m", providerId: "p", tier: "high", ts: 1, durationMs: 100, usage: { prompt: 1000, completion: 100, thinking: 0, cost: 0.05, cacheRead: 500 } },
      { type: "tool_call", turnId: "t", toolCallId: "c1", toolName: "shell.run", args: {}, ts: 2, durationMs: 10, ok: true },
      { type: "tool_call", turnId: "t", toolCallId: "c2", toolName: "file.read", args: {}, ts: 3, durationMs: 5, ok: false },
    ];
    fs.mkdirSync(path.join(fx, "results"), { recursive: true });
    fs.writeFileSync(path.join(fx, "results", "trace.json"), JSON.stringify(events));
    const r = runNode(path.join(fx, "benchmark", "grade.mjs"), ["--no-write", "--json", "--reference-cost", "0.10"], fx);
    must(!r.error && r.status === 0, `exit ${r.status}: ${String(r.stderr).slice(0, 300)}`);
    const j = parseJson(r.stdout);
    must(j.harness && j.harness.modelCalls === 1 && j.harness.toolCalls === 2 && j.harness.failedToolCalls === 1, "telemetry");
    must(j.harness.totalCostUsd === 0.05 && j.costScore === 100 && j.composite === 30, `cost ${j.costScore}/${j.composite}`);
    return "trace parsed, cost/composite";
  });

  check("runner", () => {
    const fx = path.join(tempRoot, "runner");
    copyDir(path.join(ROOT, "tasks"), path.join(fx, "tasks"));
    copyDir(BENCHMARK_DIR, path.join(fx, "benchmark"));
    const harnessSrc = path.join(ROOT, "harness");
    if (fs.existsSync(harnessSrc)) copyDir(harnessSrc, path.join(fx, "harness"));
    const stub = path.join(fx, "stub-arc-harness.mjs");
    fs.writeFileSync(
      stub,
      `import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const workspaceAt = argv.indexOf("--workspace");
const disableAt = argv.indexOf("--disable-tools");
const workspace = path.resolve(argv[workspaceAt + 1] ?? process.cwd());
const disabled = String(argv[disableAt + 1] ?? "");
const prompt = argv[argv.length - 1] ?? "";
const match = prompt.match(/tasks\\/([^/\\s]+\\/[^/\\s]+)\\/task\\.md/);
if (!match) process.exit(2);
const id = match[1];
const taskDir = path.join(workspace, "tasks", id);
if (fs.existsSync(path.join(taskDir, "verify.mjs"))) process.exit(5);
if (!fs.existsSync(path.join(taskDir, "task.md")) || !fs.existsSync(path.join(taskDir, "inputs"))) process.exit(6);
if (fs.readdirSync(path.join(workspace, "tasks", id)).some((name) => name === "verifier_data" || name === "verify.mjs")) process.exit(7);
const shellDisabled = false;
if (shellDisabled !== disabled.includes("shell.run")) process.exit(8);
if (!disabled.includes("web.fetch")) process.exit(9);
const t = 1700000000000;
const events = [
  { type: "session", sessionId: "stub-session", modelId: "stub-model", providerId: "opencode-go", models: ["stub-model"], ts: t },
  { type: "turn_start", turnId: "t1", ts: t + 1 },
  { type: "model_call", turnId: "t1", modelId: "stub-model", providerId: "opencode-go", tier: "high", ts: t + 100, durationMs: 50, deltaUsage: { prompt: 100, completion: 10, thinking: 5, cacheRead: 20, cacheWrite: 0, cost: 0.01 }, usage: { prompt: 100, completion: 10, thinking: 5, cacheRead: 20, cost: 0.01 }, totalCostUsd: 0.01 },
  { type: "tool_call", turnId: "t1", toolCallId: "c1", toolName: "file.write", ts: t + 150, durationMs: 20, ok: true },
  { type: "turn_start", turnId: "t2", ts: t + 200 },
  { type: "model_call", turnId: "t2", modelId: "stub-model", providerId: "opencode-go", tier: "high", ts: t + 300, durationMs: 40, deltaUsage: { prompt: 50, completion: 5, thinking: 0, cacheRead: 10, cacheWrite: 0, cost: 0.02 }, usage: { prompt: 150, completion: 15, thinking: 5, cacheRead: 30, cost: 0.03 }, totalCostUsd: 0.03 },
  { type: "turn_end", turnId: "t2", ok: true, ts: t + 350, durationMs: 50 },
  { type: "result", ok: true, sessionId: "stub-session", modelId: "stub-model", providerId: "opencode-go", text: "done", usage: { prompt: 150, completion: 15, thinking: 5, cacheRead: 30, cacheWrite: 0, cost: 0.03 }, costUsd: 0.03, ts: t + 360 },
];
for (const event of events) process.stdout.write(JSON.stringify(event) + "\\n");
const dir = path.join(workspace, "submissions", id);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "out.txt"), "stub\\n");
`,
      "utf8",
    );
    const env = { ARC_BENCH_LOCAL: "1", ARC_HARNESS_BIN: stub };
    const script = path.join(fx, "benchmark", "bench.mjs");
    const dry = runNode(script, ["--provider", "opencode-go", "--model", "stub-model", "--dry-run"], fx, env);
    must(!dry.error && dry.status === 0 && dry.stdout.includes("Tasks: 7"), "dry run");
    const r = runNode(script, ["--provider", "opencode-go", "--model", "stub-model", "--timeout", "1"], fx, env);
    must(!r.error && r.status === 0, `exit ${r.status}: ${String(r.stderr).slice(0, 300)}`);
    const runDir = path.join(fx, "results", "runs", "opencode-go-stub-model");
    const summary = parseJson(fs.readFileSync(path.join(runDir, "summary.json"), "utf8"));
    must(summary.tasks.length === 7 && summary.totals.modelCalls === 14 && summary.totals.toolCalls === 7, `task totals ${summary.tasks.length}/${summary.totals.modelCalls}/${summary.totals.toolCalls} statuses=${summary.tasks.map(t=>t.status+":"+(t.exitCode??"x")).join(",")}`);
    must(summary.totals.costUsd === 0.21 && summary.totals.promptTokens === 1050, `usage ${summary.totals.costUsd}/${summary.totals.promptTokens}`);
    const report = parseJson(fs.readFileSync(path.join(runDir, "report.json"), "utf8"));
    must(report.evaluations.length === 7 && report.harness.modelCalls === 14 && report.harness.totalCostUsd === 0.21, "report");
    must(fs.existsSync(path.join(runDir, "report.md")) && fs.existsSync(path.join(runDir, "trace.json")), "artifacts");
    return "Arc stub run, trace, report";
  });

  check("harness", () => {
    const script = path.join(ROOT, "harness", "test", "selftest.mjs");
    if (!fs.existsSync(script)) return "skipped (no harness selftest)";
    const r = runNode(script, [], ROOT, null);
    must(!r.error && r.status === 0, `exit ${r.status}: ${String(r.stdout || r.stderr).slice(-500)}`);
    const passes = String(r.stdout).split(/\r?\n/).filter((line) => line.startsWith("PASS ")).length;
    must(passes >= 3, `passes ${passes}`);
    return `${passes} checks`;
  });
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
