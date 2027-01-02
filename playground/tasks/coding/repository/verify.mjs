#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TASK_ID = 'coding/repository';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv[3] ? path.resolve(process.argv[3]) : path.resolve(HERE, '..', '..', '..');
const SUB = process.argv[2] ? path.resolve(process.argv[2]) : path.join(WS, 'submissions', TASK_ID);
const META = JSON.parse(fs.readFileSync(path.join(HERE, 'verifier_data', 'tasks.json'), 'utf8'));
const SLUGS = Object.keys(META);
const checks = [];
const metrics = {};

function runWithEnv(cmd, args, cwd, timeout, env) {
  return spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: { ...env, PYTHONDONTWRITEBYTECODE: '1', GIT_TERMINAL_PROMPT: '0' } });
}
function run(cmd, args, cwd, timeout) {
  return runWithEnv(cmd, args, cwd, timeout, process.env);
}
function copyTree(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(s, d); }
  }
}
function hasFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && fs.statSync(p).size > 0) return true;
    if (ent.isDirectory() && hasFiles(p)) return true;
  }
  return false;
}
function emit(score) {
  process.stdout.write(JSON.stringify({ id: TASK_ID, passed: score >= 100, score, checks, metrics }, null, 2) + '\n');
  process.exit(0);
}
if (!hasFiles(SUB)) {
  for (const slug of SLUGS) checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: 'repository submission missing or empty' });
  emit(0);
}

let passedCount = 0;
for (const slug of SLUGS) {
  const task = META[slug];
  const repoSub = path.join(SUB, slug, 'repo');
  if (!hasFiles(repoSub)) {
    checks.push({ id: slug, name: slug, passed: false, weight: 1, detail: 'submitted repository missing or empty' });
    continue;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `repo-${slug}-`));
  const repo = path.join(tmp, 'repo');
  try {
    copyTree(repoSub, repo);
    // discard solver edits to files touched by hidden test patch so tests apply cleanly
    const patchText = fs.readFileSync(path.join(HERE, 'verifier_data', slug, 'test.patch'), 'utf8');
    const patchedPaths = new Set();
    for (const line of patchText.split(/\r?\n/)) {
      const m = /^(?:\+\+\+|---) (?:[ab]\/)?(.+?)(?:\t.*)?$/.exec(line);
      if (m && m[1] && m[1] !== '/dev/null') patchedPaths.add(m[1]);
    }
    const baseRepo = path.join(HERE, 'inputs', slug, 'repo');
    for (const rel of patchedPaths) {
      const relNorm = rel.replace(/\\/g, '/');
      const target = path.join(repo, relNorm);
      const baseFile = path.join(baseRepo, relNorm);
      if (fs.existsSync(baseFile) && fs.statSync(baseFile).isFile()) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        let contents = fs.readFileSync(baseFile);
        if (patchText.includes('\r\n')) {
          contents = Buffer.from(contents.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
        } else {
          contents = Buffer.from(contents.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        }
        fs.writeFileSync(target, contents);
      } else {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
    // drop solver-supplied git metadata before initialising the test history
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
    run('git', ['init', '-q'], repo, 60000);
    run('git', ['config', 'user.email', 'verifier@example.com'], repo, 30000);
    run('git', ['config', 'user.name', 'verifier'], repo, 30000);
    run('git', ['add', '-A'], repo, 120000);
    run('git', ['commit', '-qm', 'submission'], repo, 120000);
    const patch = path.join(HERE, 'verifier_data', slug, 'test.patch');
    const ap = run('git', ['apply', '--whitespace=nowarn', patch], repo, 120000);
    let passed = false;
    let detail = '';
    if (ap.status !== 0) {
      detail = `test patch did not apply: ${String(ap.stderr || ap.stdout || '').slice(0, 500)}`;
    } else {
      const pathSep = process.platform === 'win32' ? ';' : ':';
      const pyPath = [path.join(repo, 'src'), repo, process.env.PYTHONPATH || ''].filter(Boolean).join(pathSep);
      const testEnv = { ...process.env, PYTHONPATH: pyPath };
      if (slug === 'dateutil-rfc5545-tz') {
        const zi = path.join(repo, 'src', 'dateutil', 'zoneinfo', 'dateutil-zoneinfo.tar.gz');
        const bundledZi = path.join(HERE, 'verifier_data', 'dateutil-zoneinfo.tar.gz');
        if (!fs.existsSync(zi) && fs.existsSync(bundledZi)) {
          fs.mkdirSync(path.dirname(zi), { recursive: true });
          fs.copyFileSync(bundledZi, zi);
        }
      }
      if (task.type === 'script') {
        const testSh = path.join(repo, 'test.sh');
        if (!fs.existsSync(testSh)) {
          detail = 'test.sh missing after test patch';
        } else {
          const bashBin = process.platform === 'win32' && fs.existsSync('C:/Program Files/Git/bin/bash.exe') ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
          const base = runWithEnv(bashBin, ['test.sh', 'base'], repo, 900000, testEnv);
          if (base.error) detail = `bash unavailable/error: ${base.error.message}`;
          else if (base.status !== 0) detail = `base tests failed: ${String(base.stderr || base.stdout || '').slice(-700)}`;
          else {
            const nw = runWithEnv(bashBin, ['test.sh', 'new'], repo, 900000, testEnv);
            if (nw.error) detail = `bash unavailable/error: ${nw.error.message}`;
            else if (nw.status !== 0) detail = `new tests failed: ${String(nw.stderr || nw.stdout || '').slice(-700)}`;
            else { passed = true; detail = 'base and new tests passed'; }
          }
        }
      } else if (task.type === 'command') {
        const cmd = Array.isArray(task.test_cmd) ? task.test_cmd : [];
        if (cmd.length === 0) detail = 'missing test command metadata';
        else {
          const py = process.platform === 'win32' ? 'python' : 'python3';
          const pyArgs = cmd[0] === 'python' ? cmd.slice(1) : cmd;
          const res = runWithEnv(py, pyArgs, repo, 900000, testEnv);
          if (res.error) detail = `python unavailable/error: ${res.error.message}`;
          else if (res.status !== 0) detail = `tests failed: ${String(`${res.stderr || ''}\n${res.stdout || ''}`).slice(-900)}`;
          else { passed = true; detail = 'tests passed'; }
        }
      } else {
        detail = `unknown task type: ${task.type}`;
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
metrics.repositories_passed = `${passedCount}/${SLUGS.length}`;
emit(Math.round((passedCount / SLUGS.length) * 10000) / 100);
