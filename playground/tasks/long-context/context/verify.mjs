#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TASK_ID = "long-context/context";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(HERE, "..", "..", "..");
const SUB = process.argv[2] ? path.resolve(process.argv[2]) : path.join(WS, "submissions", TASK_ID);
const META = JSON.parse(fs.readFileSync(path.join(HERE, "verifier_data", "cases.json"), "utf8"));
const checks = [];
const metrics = {};

const py = process.platform === "win32" ? "python" : "python3";
const helper = path.join(HERE, "verifier_data", "verify_loca.py");
const proc = spawnSync(py, [helper, SUB, WS], { cwd: WS, encoding: "utf8", timeout: 300000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
let parsed = null;
try { parsed = JSON.parse(String(proc.stdout || "").trim().split(/\r?\n/).pop() || ""); } catch {}
const map = new Map((parsed?.results || []).map((r) => [r.slug, r]));
let passedCases = 0;
for (const c of META.cases) {
  const r = map.get(c.slug);
  const ok = Boolean(r?.passed);
  if (ok) passedCases++;
  checks.push({ id: c.slug, name: c.slug, passed: ok, weight: 1, detail: String(r?.detail || parsed?.error || `verifier failed: ${String(proc.stderr || proc.error?.message || "").slice(0, 300)}`) });
}
const score = META.cases.length ? Math.round((passedCases / META.cases.length) * 10000) / 100 : 0;
metrics.cases_passed = `${passedCases}/${META.cases.length}`;
process.stdout.write(JSON.stringify({ id: TASK_ID, passed: passedCases === META.cases.length, score, checks, metrics }, null, 2) + "\n");
