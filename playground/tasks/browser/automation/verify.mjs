#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TASK_ID = "browser/automation";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(HERE, "..", "..", "..");
const SUB = process.argv[2] ? path.resolve(process.argv[2]) : path.join(WS, "submissions", TASK_ID);
const TASKS = JSON.parse(fs.readFileSync(path.join(HERE, "inputs", "tasks.json"), "utf8")).tasks;
const checks = [];
const metrics = {};

function emit() {
  const total = checks.length;
  const passedCount = checks.filter((c) => c.passed).length;
  const score = total > 0 ? Math.round((passedCount / total) * 10000) / 100 : 0;
  const passed = total === TASKS.length && passedCount === TASKS.length;
  metrics.tasks_passed = `${passedCount}/${total}`;
  process.stdout.write(JSON.stringify({ id: TASK_ID, passed, score, checks, metrics }) + "\n");
  process.exit(0);
}
if (!fs.existsSync(path.join(SUB, "solutions.py"))) {
  for (const t of TASKS) checks.push({ id: t.slug, name: t.subdomain, passed: false, weight: 1, detail: "solutions.py missing" });
  emit();
}
const helper = path.join(HERE, "verifier_data", "verify_browser.py");
const py = process.platform === "win32" ? "python" : "python3";
const proc = spawnSync(py, [helper, SUB, WS], { cwd: WS, encoding: "utf8", timeout: 600000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
let parsed = null;
try { parsed = JSON.parse(String(proc.stdout || "").trim().split(/\r?\n/).pop() || ""); } catch {}
const results = new Map((parsed?.results || []).map((r) => [r.slug, r]));
for (const t of TASKS) {
  const r = results.get(t.slug);
  checks.push({ id: t.slug, name: t.slug, passed: Boolean(r?.passed), weight: 1, detail: String(r?.detail || parsed?.error || `verifier failed: ${String(proc.stderr || proc.error?.message || "").slice(0, 300)}`) });
}
emit();
