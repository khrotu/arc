#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TASK_ID = 'coding/terminal';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(HERE, '..', '..', '..');
const SUB = process.argv[2] ? path.resolve(process.argv[2]) : path.join(WS, 'submissions', TASK_ID);
const TASKS = [
  'foodstuff-beta-activity',
  'sound-change-cascade',
  'roy-polymorph-cn',
  'telecom-entity-resolution',
];
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const PER_TASK_TIMEOUT_MS = 600_000;
const checks = [];
const metrics = {};

function emit(score) {
  const passed = score >= 100;
  process.stdout.write(JSON.stringify({ id: TASK_ID, passed, score, checks, metrics }, null, 2) + '\n');
  process.exit(0);
}
function copyTree(src, dst) {
  if (!fs.existsSync(src)) return;
  const st = fs.statSync(src);
  if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return;
  }
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
}
function hasFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  const st = fs.statSync(dir);
  if (st.isFile()) return st.size > 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && fs.statSync(p).size > 0) return true;
    if (ent.isDirectory() && hasFiles(p)) return true;
  }
  return false;
}
function patchPyFiles(dir, replacements) {
  const map = new Map(replacements);
  const pattern = /(?<![A-Za-z0-9_./-])\/(logs\/verifier|tests|results|app)(?![A-Za-z0-9_-])/g;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) patchPyFiles(p, replacements);
    else if (ent.isFile() && ent.name.endsWith('.py')) {
      const s = fs.readFileSync(p, 'utf8').replace(pattern, (m, name) => map.get(`/${name}`) ?? m);
      fs.writeFileSync(p, s, 'utf8');
    }
  }
}
function runPython(args, cwd, timeoutMs, extraEnv = {}) {
  return spawnSync(PYTHON, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUNBUFFERED: '1',
      LITELLM_LOCAL_MODEL_COST_MAP: 'True',
      ...extraEnv,
    },
  });
}
function failedCriteria(logsDir) {
  const rd = path.join(logsDir, 'reward-details.json');
  if (!fs.existsSync(rd)) return [];
  const lines = [];
  try {
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      for (const c of o.criteria || []) {
        if (c.value !== 1) lines.push(`${c.name || 'criterion'}: ${String(c.reasoning || c.error || 'failed').slice(0, 180)}`);
      }
      for (const [k, v] of Object.entries(o)) {
        if (k !== 'criteria') {
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === 'object') walk(v);
        }
      }
    };
    walk(JSON.parse(fs.readFileSync(rd, 'utf8')));
  } catch {}
  return lines;
}
if (!hasFiles(SUB)) {
  for (const slug of TASKS) checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: 'submission is empty or missing' });
  metrics.tasks_passed = `0/${TASKS.length}`;
  emit(0);
}

let passedCount = 0;
for (const slug of TASKS) {
  const subRoot = path.join(SUB, slug);
  if (!hasFiles(subRoot)) {
    checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: 'submission for this task is missing or empty' });
    continue;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `terminal-${slug}-`));
  const appDir = path.join(tmp, 'app');
  const testsDir = path.join(tmp, 'tests');
  const resultsDir = path.join(tmp, 'results');
  const logsDir = path.join(tmp, 'logs');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const portable = (p) => p.replace(/\\/g, '/');
  try {
    // Restore pristine inputs last so submitted copies cannot override them.
    copyTree(path.join(HERE, 'inputs', slug, 'app'), appDir);
    copyTree(path.join(subRoot, 'app'), appDir);
    copyTree(path.join(subRoot, 'results'), resultsDir);
    copyTree(path.join(HERE, 'inputs', slug, 'app'), appDir);
    copyTree(path.join(HERE, 'verifier_data', slug), testsDir);
    const replacements = [
      ['/logs/verifier', portable(logsDir)],
      ['/tests', portable(testsDir)],
      ['/results', portable(resultsDir)],
      ['/app', portable(appDir)],
    ];
    patchPyFiles(testsDir, replacements);
    const checksPy = path.join(testsDir, 'checks.py');
    if (!fs.existsSync(checksPy)) {
      checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: 'hidden checker missing' });
      continue;
    }
    let passed = false;
    let detail = '';
    const res = runPython([checksPy], testsDir, PER_TASK_TIMEOUT_MS);
    if (res.error) {
      detail = `checker failed to run: ${res.error.message}`;
    } else {
      passed = res.status === 0;
      if (passed) detail = 'all hidden criteria passed';
      else {
        const lines = failedCriteria(logsDir);
        const extra = lines.length ? lines.slice(0, 4).join(' | ') : String(res.stderr || res.stdout || '').trim().slice(-300);
        detail = `failed${extra ? `; ${extra}` : ''}`;
      }
    }
    if (passed) passedCount++;
    checks.push({ id: slug, name: slug, passed, weight: 1, detail });
  } catch (err) {
    checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: `verifier error: ${err.message || err}` });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
metrics.tasks_passed = `${passedCount}/${TASKS.length}`;
emit(Math.round((passedCount / TASKS.length) * 10000) / 100);
