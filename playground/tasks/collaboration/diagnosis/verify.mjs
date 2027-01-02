#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TASK_ID = "collaboration/diagnosis";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(HERE, "..", "..", "..");
const SUB = process.argv[2] ? path.resolve(process.argv[2]) : path.join(WS, "submissions", TASK_ID);
const META = JSON.parse(fs.readFileSync(path.join(HERE, "verifier_data", "cases.json"), "utf8"));
const checks = [];
const metrics = {};

function norm(v) { return String(v ?? "").trim().toUpperCase(); }

let scoreSum = 0;
for (const c of META.cases) {
  const p = path.join(SUB, c.slug, "answer.json");
  let caseScore = 0;
  let passed = false;
  let detail = "";
  if (!fs.existsSync(p)) {
    detail = "answer.json missing";
  } else {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      const raw = Array.isArray(j?.root_causes) ? j.root_causes : null;
      if (!raw) detail = "root_causes array missing";
      else {
        const pred = raw.map(norm).filter(Boolean);
        const allowed = new Set(c.allowed_labels.map(norm));
        const gold = c.root_causes.map(norm);
        const unknown = pred.filter((x) => !allowed.has(x));
        const missing = gold.filter((x) => !pred.includes(x));
        const duplicate = new Set(pred).size !== pred.length;
        const matched = gold.filter((x) => pred.includes(x)).length;
        const valid = pred.length === 3 && unknown.length === 0 && !duplicate;
        if (valid) {
          const precision = matched / pred.length;
          const recall = matched / gold.length;
          const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
          caseScore = Math.round(f1 * 10000) / 100;
        }
        passed = valid && missing.length === 0;
        detail = `predicted=${JSON.stringify(pred)}; matched=${matched}/${gold.length}; missing=${JSON.stringify(missing)}; unknown=${JSON.stringify(unknown)}`;
      }
    } catch (e) { detail = `invalid JSON: ${e.message}`; }
  }
  scoreSum += caseScore;
  checks.push({ id: c.slug, name: c.slug, passed, weight: 1, detail });
  metrics[c.slug] = { score: caseScore, passed };
}
const score = META.cases.length ? Math.round((scoreSum / META.cases.length) * 100) / 100 : 0;
const passed = checks.every((c) => c.passed);
metrics.cases_passed = `${checks.filter((c) => c.passed).length}/${META.cases.length}`;
process.stdout.write(JSON.stringify({ id: TASK_ID, passed, score, checks, metrics }, null, 2) + "\n");
