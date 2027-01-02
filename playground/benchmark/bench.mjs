#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  EFFORT_LEVELS,
  HARNESSES,
  createLineCostInspector,
  normalizeHarnessEvents,
  parseJsonLinesFile,
  prepareHarnessTask,
  resolveEffectivePricing,
} from "./harnesses.mjs";

const BENCHMARK_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BENCHMARK_DIR, "..");
const MANIFEST_PATH = path.join(BENCHMARK_DIR, "manifest.json");
const GRADE_PATH = path.join(BENCHMARK_DIR, "grade.mjs");
const MODAL_LAUNCHER = path.join(BENCHMARK_DIR, "modal_launcher.py");
const RESULTS_DIR = path.join(ROOT, "results");
const SUBMISSIONS_DIR = path.join(ROOT, "submissions");
const HARNESS_BIN = path.join(ROOT, "harness", "bin", "arc-harness.mjs");

const DEFAULT_TIMEOUT_MINUTES = 45;
const DEFAULT_MAX_STEPS = 200;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_HARNESS = "arc";
const DEFAULT_EFFORT = "max";
const DEFAULT_CONTEXT_WINDOW = 1048576;
const DEFAULT_MAX_OUTPUT_TOKENS = 270000;
const MAX_STDERR_TAIL = 600;

const USAGE = `Usage: node benchmark/bench.mjs --provider <id> --model <id> [options]

Runs through Modal by default. Harnesses: arc, oppi, opencode, kilo.
Set ARC_BENCH_LOCAL=1 only for local harness development/selftests.

Required:
  --provider <id>       Provider id/kind (for example opencode-go)
  --model <id>          Model id (for example muse-ember-1.1)

Options:
  --harness <name>      Harness to run: ${HARNESSES.join(", ")} (default ${DEFAULT_HARNESS})
  --effort <level>      Reasoning effort: ${EFFORT_LEVELS.join(", ")} (default ${DEFAULT_EFFORT})
  --context-window <n>  Model context window in tokens (default ${DEFAULT_CONTEXT_WINDOW})
  --max-output-tokens <n> Model output limit in tokens (default ${DEFAULT_MAX_OUTPUT_TOKENS})
  --task <id>           Run one task from manifest.json
  --timeout <minutes>   Per-task timeout in minutes (default ${DEFAULT_TIMEOUT_MINUTES})
  --max-steps <n>       Maximum model rounds per task (default ${DEFAULT_MAX_STEPS})
  --concurrency <n>     Maximum concurrent tasks, 1-5 (default ${DEFAULT_CONCURRENCY})
  --max-cost <usd>      Stop starting tasks after accumulated cost reaches this amount
  --provider-kind <kind> Provider kind when it differs from --provider
  --base-url <url>      Override provider API base URL
  --api-key <key>       Provider API key (otherwise resolved from env)
  --model-label <label> Display label for the model
  --input-price <usd>   Price per million uncached input tokens
  --output-price <usd>  Price per million output tokens
  --cache-read-price <usd>  Price per million cache-read input tokens (default: input price)
  --dry-run             Print the run plan without executing
  --keep-temp           Keep temporary task workspaces after the run
  -h, --help            Show this help`;

class UsageError extends Error {}

function parseArgs(argv) {
  const args = {
    harness: DEFAULT_HARNESS,
    effort: DEFAULT_EFFORT,
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    provider: null,
    providerKind: null,
    baseUrl: null,
    apiKeys: [],
    model: null,
    modelLabel: null,
    task: null,
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
    maxSteps: DEFAULT_MAX_STEPS,
    concurrency: DEFAULT_CONCURRENCY,
    maxCostUsd: null,
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    dryRun: false,
    keepTemp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      args.help = true;
      continue;
    }
    if (!arg.startsWith("-")) throw new UsageError(`Unexpected positional argument: ${arg}`);

    let value = null;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (arg === "--api-key") {
      const keyValue = value ?? (i + 1 < argv.length ? argv[++i] : null);
      if (keyValue === null || keyValue === "") throw new UsageError("Missing value for --api-key");
      args.apiKeys.push(keyValue);
      continue;
    }
    if (arg === "--dry-run" || arg === "--keep-temp") {
      if (value !== null) throw new UsageError(`${arg} does not take a value`);
      if (arg === "--dry-run") args.dryRun = true;
      else args.keepTemp = true;
      continue;
    }

    if (!["--harness", "--effort", "--context-window", "--max-output-tokens", "--provider", "--provider-kind", "--base-url", "--model", "--model-label", "--task", "--timeout", "--max-steps", "--concurrency", "--max-cost", "--input-price", "--output-price", "--cache-read-price"].includes(arg)) {
      throw new UsageError(`Unknown option: ${arg}`);
    }
    if (value === null) {
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}`);
      value = argv[++i];
    }
    if (value === "") throw new UsageError(`Empty value for ${arg}`);

    if (arg === "--harness") args.harness = value;
    else if (arg === "--effort") args.effort = value;
    else if (arg === "--context-window") {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new UsageError("--context-window must be a positive number");
      args.contextWindow = Math.floor(parsed);
    } else if (arg === "--max-output-tokens") {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new UsageError("--max-output-tokens must be a positive number");
      args.maxOutputTokens = Math.floor(parsed);
    } else if (arg === "--provider") args.provider = value;
    else if (arg === "--provider-kind") args.providerKind = value;
    else if (arg === "--base-url") args.baseUrl = value;
    else if (arg === "--model") args.model = value;
    else if (arg === "--model-label") args.modelLabel = value;
    else if (arg === "--task") args.task = value;
    else if (arg === "--timeout") {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new UsageError("--timeout must be a positive number");
      args.timeoutMinutes = parsed;
    } else if (arg === "--max-steps") {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) throw new UsageError("--max-steps must be a positive integer");
      args.maxSteps = parsed;
    } else if (arg === "--concurrency") {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) throw new UsageError("--concurrency must be an integer between 1 and 5");
      args.concurrency = parsed;
    } else if (arg === "--max-cost") {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) throw new UsageError("--max-cost must be a positive number");
      args.maxCostUsd = parsed;
    } else if (arg === "--input-price" || arg === "--output-price" || arg === "--cache-read-price") {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) throw new UsageError(`${arg} must be a non-negative number`);
      if (arg === "--input-price") args.inputPrice = parsed;
      else if (arg === "--output-price") args.outputPrice = parsed;
      else args.cacheReadPrice = parsed;
    }
  }

  if (!args.help) {
    if (!HARNESSES.includes(args.harness)) throw new UsageError(`--harness must be one of: ${HARNESSES.join(", ")}`);
    if (!EFFORT_LEVELS.includes(args.effort)) throw new UsageError(`--effort must be one of: ${EFFORT_LEVELS.join(", ")}`);
    if (!args.provider) throw new UsageError("--provider is required");
    if (!args.model) throw new UsageError("--model is required");
    if (/\s/.test(args.provider) || /\s/.test(args.model)) throw new UsageError("provider and model must not contain whitespace");
    if ((args.inputPrice === null) !== (args.outputPrice === null)) {
      throw new UsageError("--input-price and --output-price must be provided together");
    }
  }
  return args;
}

function loadManifest() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  if (!manifest || !Array.isArray(manifest.tasks) || manifest.tasks.length === 0) {
    throw new Error("manifest.json has no tasks");
  }
  return manifest;
}

function sanitizeName(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clearDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(dir)) {
    if (entry === ".gitkeep") continue;
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

function resolveHarness() {
  const override = process.env.ARC_HARNESS_BIN;
  const target = override || HARNESS_BIN;
  const ext = path.extname(target).toLowerCase();
  if ([".js", ".mjs", ".cjs"].includes(ext)) {
    return { command: process.execPath, prefixArgs: [path.resolve(target)] };
  }
  return { command: path.resolve(target), prefixArgs: [] };
}

function chownTree(target, uid, gid) {
  if (!fs.existsSync(target)) return;
  const stat = fs.lstatSync(target);
  fs.chownSync(target, uid, gid);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target)) chownTree(path.join(target, entry), uid, gid);
  }
}

function hardenRemotePlayground() {
  const rawUid = process.env.ARC_BENCH_AGENT_UID;
  if (!rawUid || process.platform !== "linux" || typeof process.getuid !== "function" || process.getuid() !== 0) return;
  const arcRoot = path.resolve(ROOT, "..");
  spawnSync("chmod", ["-R", "a+rX", arcRoot], { windowsHide: true });
  for (const dirName of ["tasks", "benchmark", "results", "submissions"]) {
    const target = path.join(ROOT, dirName);
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    spawnSync("chmod", ["-R", "go-rwx", target], { windowsHide: true });
  }
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // process already exited
    }
  }
}

function runProcess({ command, args, cwd, env, stdoutPath, stderrPath, timeoutMs, costLimitUsd = null, lineInspector = null, uid = null, gid = null }) {
  return new Promise((resolve) => {
    const outStream = fs.createWriteStream(stdoutPath);
    const errStream = fs.createWriteStream(stderrPath);
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
        ...(uid !== null && gid !== null ? { uid, gid } : {}),
      });
    } catch (error) {
      outStream.end();
      errStream.end();
      resolve({ exitCode: null, signal: null, timedOut: false, costLimited: false, spawnError: String(error.message ?? error) });
      return;
    }

    let settled = false;
    let timedOut = false;
    let costLimited = false;
    let spawnError = null;
    let timer = null;
    let hardTimer = null;
    let lineBuffer = "";

    const settle = async (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      outStream.end();
      errStream.end();
      await Promise.allSettled([finished(outStream), finished(errStream)]);
      resolve({ exitCode, signal, timedOut, costLimited, spawnError });
    };

    const inspectLine = (line) => {
      if (!lineInspector || costLimitUsd === null || costLimited || !line.trim()) return;
      let reached = false;
      try {
        reached = lineInspector(line);
      } catch {
        return;
      }
      if (reached) {
        costLimited = true;
        killTree(child);
        hardTimer = setTimeout(() => settle(null, "SIGKILL"), 5000);
      }
    };

    child.stdout.on("data", (chunk) => {
      outStream.write(chunk);
      if (costLimitUsd === null || !lineInspector) return;
      lineBuffer += chunk.toString("utf8");
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) inspectLine(line);
    });
    child.stderr.on("data", (chunk) => errStream.write(chunk));
    child.on("error", (error) => {
      spawnError = String(error.message ?? error);
      settle(null, null);
    });
    child.on("close", (code, signal) => settle(code, signal));

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      hardTimer = setTimeout(() => settle(null, "SIGKILL"), 5000);
    }, timeoutMs);
  });
}

function convertArcEvents(events, { provider, modelRef }, cumulative) {
  const traceEvents = [];
  const before = { ...cumulative };
  let modelCalls = 0;
  let toolCalls = 0;
  let failedToolCalls = 0;
  let toolDurationMs = 0;
  let modelDurationMs = 0;
  let minTs = Infinity;
  let maxTs = -Infinity;

  const noteTs = (ts, duration = 0) => {
    if (!Number.isFinite(ts)) return;
    minTs = Math.min(minTs, ts - Math.max(0, duration));
    maxTs = Math.max(maxTs, ts);
  };
  const addUsageDelta = (delta) => {
    cumulative.prompt += num(delta?.prompt);
    cumulative.completion += num(delta?.completion);
    cumulative.thinking += num(delta?.thinking);
    cumulative.cacheRead += num(delta?.cacheRead);
    cumulative.cacheWrite += num(delta?.cacheWrite);
    cumulative.cost += num(delta?.cost);
  };

  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const type = typeof event.type === "string" ? event.type : "";
    const ts = num(event.ts) || null;
    if (type === "model_call") {
      const delta = event.deltaUsage ?? event.usage ?? {};
      addUsageDelta(delta);
      modelCalls++;
      const durationMs = num(event.durationMs);
      modelDurationMs += durationMs;
      noteTs(ts ?? 0, durationMs);
      traceEvents.push({
        type: "model_call",
        turnId: event.turnId ?? null,
        modelId: modelRef,
        providerId: provider,
        tier: event.tier ?? "high",
        ts: ts ?? 0,
        durationMs,
        usage: {
          prompt: round6(cumulative.prompt),
          completion: round6(cumulative.completion),
          thinking: round6(cumulative.thinking),
          cacheRead: round6(cumulative.cacheRead),
          cacheWrite: round6(cumulative.cacheWrite),
          cost: round6(cumulative.cost),
        },
      });
      continue;
    }
    if (type === "tool_call") {
      const ok = event.ok !== false;
      const durationMs = num(event.durationMs);
      toolCalls++;
      if (!ok) failedToolCalls++;
      toolDurationMs += durationMs;
      noteTs(ts ?? 0, durationMs);
      traceEvents.push({
        type: "tool_call",
        turnId: event.turnId ?? null,
        toolCallId: event.toolCallId ?? null,
        toolName: event.toolName ?? "unknown",
        args: event.args ?? {},
        ts: ts ?? 0,
        durationMs,
        ok,
      });
      continue;
    }
    if (type === "approval") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({
        type: "approval",
        turnId: event.turnId ?? null,
        toolName: event.toolName ?? "approval",
        category: event.kind ?? "approval",
        allowed: event.allowed === true,
        ts: ts ?? 0,
      });
      continue;
    }
    if (type === "handoff") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({
        type: "handoff",
        turnId: event.turnId ?? null,
        fromModel: event.fromModel ?? "",
        toModel: event.toModel ?? "",
        direction: event.direction ?? "escalate",
        reason: event.reason ?? "",
        ts: ts ?? 0,
      });
      continue;
    }
    if (type === "subagent_spawn") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({
        type: "subagent_spawn",
        turnId: event.turnId ?? null,
        name: event.name ?? "subagent",
        tier: event.tier ?? "lower",
        ts: ts ?? 0,
      });
      continue;
    }
    if (type === "retry") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({ type: "retry", ts: ts ?? 0 });
      continue;
    }
    if (type === "compaction") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({ type: "compaction", ts: ts ?? 0 });
      continue;
    }
    if (type === "context_compressed") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({ type: "context_compressed", ts: ts ?? 0 });
      continue;
    }
    if (type === "error") {
      noteTs(ts ?? 0, 0);
      traceEvents.push({ type: "error", ts: ts ?? 0, message: String(event.message ?? "error") });
    }
  }

  return {
    traceEvents,
    stats: {
      modelCalls,
      toolCalls,
      failedToolCalls,
      toolDurationMs,
      modelDurationMs,
      promptTokens: round6(cumulative.prompt - before.prompt),
      completionTokens: round6(cumulative.completion - before.completion),
      thinkingTokens: round6(cumulative.thinking - before.thinking),
      cacheReadTokens: round6(cumulative.cacheRead - before.cacheRead),
      cacheWriteTokens: round6(cumulative.cacheWrite - before.cacheWrite),
      costUsd: round6(cumulative.cost - before.cost),
      eventDurationMs: minTs !== Infinity && maxTs >= minTs ? Math.round(maxTs - minTs) : 0,
    },
  };
}

function readStderrTail(filePath) {
  try {
    const text = fs.readFileSync(filePath, "utf8").trim();
    if (!text) return null;
    return text.length > MAX_STDERR_TAIL ? text.slice(-MAX_STDERR_TAIL) : text;
  } catch {
    return null;
  }
}

async function runOneTask({ task, harness, bin, modelRef, provider, providerKind, baseUrl, apiKeys, model, modelLabel, effort, contextWindow, maxOutputTokens, timeoutMs, maxSteps, eventsDir, keepTemp, costLimitUsd = null, pricing = null, isCostLimitReached = null, onCostDelta = null }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bench-task-"));
  const workspace = path.join(base, "playground");
  const profileDir = path.join(base, "profile");
  const homeDir = path.join(base, "home");
  const tmpDir = path.join(base, "tmp");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const sourceTaskDir = path.join(ROOT, "tasks", task.id);
  const targetTaskDir = path.join(workspace, "tasks", task.id);
  fs.mkdirSync(targetTaskDir, { recursive: true });
  fs.copyFileSync(path.join(sourceTaskDir, "task.md"), path.join(targetTaskDir, "task.md"));
  fs.cpSync(path.join(sourceTaskDir, "inputs"), path.join(targetTaskDir, "inputs"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "submissions", task.id), { recursive: true });

  const fileSlug = sanitizeName(task.id);
  const stdoutPath = path.join(eventsDir, `${fileSlug}.${harness}.jsonl`);
  const stderrPath = path.join(eventsDir, `${fileSlug}.${harness}.stderr.log`);
  const prompt = `Read tasks/${task.id}/task.md and complete the task. Follow all instructions in that file. Your workspace root is the current directory.`;

  const prepared = prepareHarnessTask({
    harness,
    arcBin: bin,
    prompt,
    task,
    provider,
    providerKind,
    baseUrl,
    apiKeys,
    model,
    modelLabel,
    effort,
    contextWindow,
    maxOutputTokens,
    pricing,
    maxSteps,
    costLimitUsd,
    workspace,
    profileDir,
    homeDir,
    tmpDir,
    env: process.env,
  });

  const rawUid = process.env.ARC_BENCH_AGENT_UID;
  const sandboxed = Boolean(rawUid) && process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0;
  const uid = sandboxed ? Number(rawUid) : null;
  const gid = sandboxed ? Number(process.env.ARC_BENCH_AGENT_GID ?? rawUid) : null;
  if (sandboxed) {
    fs.chmodSync(base, 0o755);
    for (const dir of [workspace, profileDir, homeDir, tmpDir]) chownTree(dir, uid, gid);
  }
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    ARC_MAX_MODEL_ROUNDS: String(maxSteps),
    ...prepared.env,
  };

  const started = Date.now();
  const proc = await runProcess({
    command: prepared.command,
    args: prepared.args,
    cwd: workspace,
    env,
    stdoutPath,
    stderrPath,
    timeoutMs,
    costLimitUsd,
    lineInspector: (() => {
      const update = createLineCostInspector(harness, { pricing, onDelta: onCostDelta });
      return (line) => {
        update(line);
        return typeof isCostLimitReached === "function" ? isCostLimitReached() : false;
      };
    })(),
    uid,
    gid,
  });
  const durationMs = Date.now() - started;

  const trajectoryCopies = [];
  for (const extra of prepared.extraTrajectoryCopies ?? []) {
    const target = path.join(eventsDir, `${fileSlug}.${extra.suffix}`);
    fs.rmSync(target, { recursive: true, force: true });
    if (fs.existsSync(extra.source)) {
      fs.cpSync(extra.source, target, { recursive: true });
      trajectoryCopies.push(target);
    }
  }

  const sourceSubmission = path.join(workspace, "submissions", task.id);
  const targetSubmission = path.join(SUBMISSIONS_DIR, task.id);
  fs.rmSync(targetSubmission, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetSubmission), { recursive: true });
  if (fs.existsSync(sourceSubmission)) fs.cpSync(sourceSubmission, targetSubmission, { recursive: true });
  else fs.mkdirSync(targetSubmission, { recursive: true });

  if (!keepTemp) fs.rmSync(base, { recursive: true, force: true });

  const status = proc.timedOut ? "timeout" : proc.costLimited ? "cost_limit" : proc.spawnError ? "error" : proc.exitCode === 0 ? "completed" : "failed";
  return {
    status,
    exitCode: proc.exitCode,
    signal: proc.signal,
    timedOut: proc.timedOut,
    costLimited: proc.costLimited,
    spawnError: proc.spawnError,
    durationMs,
    stdoutPath,
    stderrPath,
    trajectoryCopies,
    error: proc.spawnError ?? (proc.timedOut ? `Timed out after ${Math.round(timeoutMs / 1000)}s` : proc.costLimited ? `Stopped at cost limit $${costLimitUsd}` : proc.exitCode === 0 ? null : readStderrTail(stderrPath)),
    tempWorkspace: keepTemp ? workspace : null,
  };
}

function printPlan(tasks, options) {
  const { provider, model, harness, effort } = options;
  const modelRef = `${provider}/${model}`;
  process.stdout.write(`Harness: ${harness}\n`);
  process.stdout.write(`Provider: ${provider}\n`);
  process.stdout.write(`Model: ${model}\n`);
  process.stdout.write(`Model ref: ${modelRef}\n`);
  process.stdout.write(`Effort: ${effort}\n`);
  process.stdout.write(`Tasks: ${tasks.length}\n`);
  for (const task of tasks) process.stdout.write(`  ${task.id} (weight ${task.weight})\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const manifest = loadManifest();
  let tasks = manifest.tasks;
  if (args.task) {
    tasks = manifest.tasks.filter((task) => task.id === args.task);
    if (tasks.length === 0) throw new UsageError(`Unknown task id: ${args.task}`);
  }

  if (args.dryRun) {
    printPlan(tasks, { provider: args.provider, model: args.model, harness: args.harness, effort: args.effort });
    return;
  }

  if (process.env.ARC_BENCH_REMOTE !== "1" && process.env.ARC_BENCH_LOCAL !== "1") {
    const python = process.platform === "win32" ? "python" : "python3";
    const launched = spawnSync(python, [MODAL_LAUNCHER, ...process.argv.slice(2)], {
      cwd: ROOT,
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
    });
    if (launched.error) throw new Error(`Failed to start Modal launcher: ${launched.error.message}`);
    process.exitCode = launched.status ?? 1;
    return;
  }

  hardenRemotePlayground();
  const bin = resolveHarness();
  const modelRef = `${args.provider}/${args.model}`;
  const runSlug = sanitizeName(args.harness === "arc"
    ? `${args.provider}-${args.model}`
    : `${args.harness}-${args.provider}-${args.model}`);
  const runDir = path.join(RESULTS_DIR, "runs", runSlug);
  const eventsDir = path.join(runDir, "trajectories");

  clearDirectory(SUBMISSIONS_DIR);
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(eventsDir, { recursive: true });

  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const cumulative = { prompt: 0, completion: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const allTraceEvents = [];
  const taskSummaries = [];
  const skippedTasks = [];
  const explicitPricing = args.inputPrice !== null && args.outputPrice !== null
    ? { inputPrice: args.inputPrice, outputPrice: args.outputPrice, cacheReadPrice: args.cacheReadPrice }
    : null;
  const pricing = resolveEffectivePricing(explicitPricing, args.model);
  const sharedSpent = { total: 0 };
  const addCostDelta = (delta) => {
    if (typeof delta === "number" && Number.isFinite(delta) && delta > 0) sharedSpent.total += delta;
  };
  const isCostLimitReached = () => args.maxCostUsd !== null && sharedSpent.total >= args.maxCostUsd;
  const concurrency = Math.max(1, Math.min(args.concurrency, tasks.length));
  const resultsByIndex = new Array(tasks.length);
  const skippedIndexes = new Set();
  let nextIndex = 0;

  process.stdout.write(`Running ${tasks.length} task${tasks.length === 1 ? "" : "s"} with ${args.harness} (${modelRef}, effort ${args.effort}, concurrency ${concurrency})\n`);

  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= tasks.length) return;
      const task = tasks[index];
      if (isCostLimitReached()) {
        skippedIndexes.add(index);
        continue;
      }
      const timeoutMs = Math.round((task.timeoutMinutes ?? args.timeoutMinutes) * 60 * 1000);
      process.stdout.write(`[${index + 1}/${tasks.length}] ${task.id} ... started\n`);
      let result;
      try {
        result = await runOneTask({
          task,
          harness: args.harness,
          bin,
          modelRef,
          provider: args.provider,
          providerKind: args.providerKind,
          baseUrl: args.baseUrl,
          apiKeys: args.apiKeys,
          model: args.model,
          modelLabel: args.modelLabel,
          effort: args.effort,
          contextWindow: args.contextWindow,
          maxOutputTokens: args.maxOutputTokens,
          timeoutMs,
          maxSteps: task.maxSteps ?? args.maxSteps,
          eventsDir,
          keepTemp: args.keepTemp,
          costLimitUsd: args.maxCostUsd !== null ? Math.max(0.000001, args.maxCostUsd - sharedSpent.total) : null,
          pricing,
          isCostLimitReached,
          onCostDelta: addCostDelta,
        });
      } catch (error) {
        result = {
          status: "error",
          exitCode: null,
          signal: null,
          timedOut: false,
          costLimited: false,
          spawnError: String(error.message ?? error),
          durationMs: 0,
          stdoutPath: null,
          stderrPath: null,
          trajectoryCopies: [],
          error: String(error.message ?? error),
          tempWorkspace: null,
        };
      }
      resultsByIndex[index] = result;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (skippedIndexes.has(i) || !resultsByIndex[i]) {
      skippedTasks.push(task.id);
      continue;
    }
    const result = resultsByIndex[i];
    const parsed = result.stdoutPath ? parseJsonLinesFile(result.stdoutPath) : { events: [], malformedLines: 0 };
    const normalized = normalizeHarnessEvents(args.harness, parsed.events, {
      pricing,
      provider: args.provider,
      model: args.model,
      modelRef,
      effort: args.effort,
      exitCode: result.exitCode,
      stderrTail: result.error ?? readStderrTail(result.stderrPath),
    });
    const converted = convertArcEvents(normalized, { provider: args.provider, modelRef }, cumulative);
    allTraceEvents.push(...converted.traceEvents);
    const resultEvent = [...normalized].reverse().find((event) => event?.type === "result");
    const errorEvent = [...normalized].reverse().find((event) => event?.type === "error");
    const eventError = resultEvent?.error || errorEvent?.message || null;
    const effectiveError = result.error ?? eventError;

    taskSummaries.push({
      id: task.id,
      category: task.category,
      weight: task.weight,
      harness: args.harness,
      status: result.status,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      costLimited: Boolean(result.costLimited),
      durationMs: result.durationMs,
      error: effectiveError,
      malformedEventLines: parsed.malformedLines,
      trajectory: result.stdoutPath ? toPosix(path.relative(ROOT, result.stdoutPath)) : null,
      trajectoryCopies: (result.trajectoryCopies ?? []).map((copyPath) => toPosix(path.relative(ROOT, copyPath))),
      tempWorkspace: result.tempWorkspace,
      ...converted.stats,
    });

    const costText = converted.stats.costUsd > 0 ? ` $${converted.stats.costUsd.toFixed(4)}` : "";
    process.stdout.write(`[${i + 1}/${tasks.length}] ${task.id} ... ${result.status} ${(result.durationMs / 1000).toFixed(1)}s ${converted.stats.modelCalls} calls${costText}\n`);
  }
  if (skippedTasks.length > 0 && args.maxCostUsd !== null) {
    const spent = Math.max(cumulative.cost, sharedSpent.total);
    process.stdout.write(`Cost limit reached ($${spent.toFixed(4)} >= $${args.maxCostUsd}); skipping ${skippedTasks.length} task(s)\n`);
  }

  const tracePath = path.join(runDir, "trace.json");
  fs.writeFileSync(tracePath, `${JSON.stringify({ events: allTraceEvents })}\n`, "utf8");
  const traceRelative = toPosix(path.relative(ROOT, tracePath));
  const gradeArgs = [GRADE_PATH, "--trace", traceRelative];
  if (args.task) gradeArgs.push("--task", args.task);
  const grade = spawnSync(process.execPath, gradeArgs, { cwd: ROOT, stdio: "inherit", windowsHide: true });
  if (grade.error) throw new Error(`Failed to run grader: ${grade.error.message}`);
  if (grade.status !== 0) throw new Error(`Grader exited with code ${grade.status}`);

  const reportPath = path.join(RESULTS_DIR, "report.json");
  const reportMdPath = path.join(RESULTS_DIR, "report.md");
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  for (const summary of taskSummaries) {
    const evaluation = report.evaluations?.find((entry) => entry.id === summary.id);
    if (evaluation) {
      summary.score = evaluation.score;
      summary.passed = evaluation.passed;
      summary.checksPassed = evaluation.checksPassed;
      summary.checksTotal = evaluation.checksTotal;
    }
  }
  fs.copyFileSync(reportPath, path.join(runDir, "report.json"));
  fs.copyFileSync(reportMdPath, path.join(runDir, "report.md"));

  const finishedAt = new Date().toISOString();
  const summary = {
    harness: args.harness,
    provider: args.provider,
    model: args.model,
    modelRef,
    effort: args.effort,
    contextWindow: args.contextWindow,
    maxOutputTokens: args.maxOutputTokens,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    options: {
      harness: args.harness,
      effort: args.effort,
      contextWindow: args.contextWindow,
      maxOutputTokens: args.maxOutputTokens,
      task: args.task,
      timeoutMinutes: args.timeoutMinutes,
      maxSteps: args.maxSteps,
      concurrency: args.concurrency,
      maxCostUsd: args.maxCostUsd,
      pricing,
    },
    totals: {
      modelCalls: taskSummaries.reduce((sum, task) => sum + task.modelCalls, 0),
      toolCalls: taskSummaries.reduce((sum, task) => sum + task.toolCalls, 0),
      failedToolCalls: taskSummaries.reduce((sum, task) => sum + task.failedToolCalls, 0),
      promptTokens: round6(taskSummaries.reduce((sum, task) => sum + task.promptTokens, 0)),
      completionTokens: round6(taskSummaries.reduce((sum, task) => sum + task.completionTokens, 0)),
      thinkingTokens: round6(taskSummaries.reduce((sum, task) => sum + task.thinkingTokens, 0)),
      cacheReadTokens: round6(taskSummaries.reduce((sum, task) => sum + task.cacheReadTokens, 0)),
      cacheWriteTokens: round6(taskSummaries.reduce((sum, task) => sum + task.cacheWriteTokens, 0)),
      costUsd: round6(taskSummaries.reduce((sum, task) => sum + task.costUsd, 0)),
      taskDurationMs: taskSummaries.reduce((sum, task) => sum + task.durationMs, 0),
      toolDurationMs: taskSummaries.reduce((sum, task) => sum + task.toolDurationMs, 0),
      modelDurationMs: taskSummaries.reduce((sum, task) => sum + task.modelDurationMs, 0),
    },
    performanceIndex: report.performanceIndex,
    composite: report.composite,
    skippedTasks,
    tasks: taskSummaries,
    report: toPosix(path.relative(ROOT, path.join(runDir, "report.json"))),
    markdownReport: toPosix(path.relative(ROOT, path.join(runDir, "report.md"))),
    trace: traceRelative,
  };
  fs.writeFileSync(path.join(runDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  process.stdout.write(`Summary: ${toPosix(path.relative(ROOT, path.join(runDir, "summary.json"))) }\n`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  if (error instanceof UsageError) process.stderr.write(`${USAGE}\n`);
  process.exitCode = 1;
});
