#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const BENCHMARK_DIR = path.dirname(SCRIPT_PATH);
const PLAYGROUND_ROOT = path.resolve(BENCHMARK_DIR, "..");
const MANIFEST_PATH = path.join(BENCHMARK_DIR, "manifest.json");

const VERIFIER_TIMEOUT_MS = 10_800_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const COMPOSITE_PERFORMANCE_WEIGHT = 0.7;
const COMPOSITE_COST_WEIGHT = 0.3;
const TRACE_DEFAULT_CANDIDATES = ["trace.md", "trace.json"];

const USAGE = `Usage: node benchmark/grade.mjs [--json] [--task <id>] [--no-write] [--reference-cost <usd>] [--trace <path>]`;

class UsageError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function roundTo(value, digits) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sum(values) {
  return values.reduce((acc, value) => acc + value, 0);
}

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function truncate(value, maxLength) {
  const text = String(value ?? "");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}...` : text;
}

function snippet(value, maxLength = 400) {
  return truncate(String(value ?? "").replace(/\s+/g, " ").trim(), maxLength);
}

function tryParseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function numOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseArgs(argv) {
  const args = {
    json: false,
    noWrite: false,
    task: null,
    trace: null,
    referenceCostRaw: null,
    referenceCost: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      args.help = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      throw new UsageError(`Unexpected positional argument: ${arg}`);
    }

    let value = null;
    const eq = arg.indexOf("=");
    if (eq > 0) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (arg === "--json") {
      if (value !== null) throw new UsageError("--json does not take a value");
      args.json = true;
    } else if (arg === "--no-write") {
      if (value !== null) throw new UsageError("--no-write does not take a value");
      args.noWrite = true;
    } else if (arg === "--task" || arg === "--reference-cost" || arg === "--trace") {
      if (value === null) {
        if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}`);
        value = argv[++i];
      }
      if (value === "") throw new UsageError(`Empty value for ${arg}`);
      if (arg === "--task") args.task = value;
      else if (arg === "--trace") args.trace = value;
      else args.referenceCostRaw = value;
    } else {
      throw new UsageError(`Unknown option: ${arg}`);
    }
  }

  if (args.referenceCostRaw !== null) {
    const parsed = Number(args.referenceCostRaw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new UsageError(`--reference-cost must be a non-negative number (got "${args.referenceCostRaw}")`);
    }
    args.referenceCost = parsed;
  }

  return args;
}

function loadManifest() {
  let raw;
  try {
    raw = fs.readFileSync(MANIFEST_PATH, "utf8");
  } catch (error) {
    throw new Error(`Cannot read manifest at ${MANIFEST_PATH}: ${error.message}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Manifest is not valid JSON: ${error.message}`);
  }

  if (!isPlainObject(manifest)) throw new Error("Manifest must be a JSON object");
  if (!Array.isArray(manifest.tasks) || manifest.tasks.length === 0) {
    throw new Error("Manifest must contain a non-empty tasks array");
  }

  const seen = new Set();
  for (let i = 0; i < manifest.tasks.length; i++) {
    const task = manifest.tasks[i];
    if (!isPlainObject(task)) throw new Error(`Manifest tasks[${i}] must be an object`);
    if (typeof task.id !== "string" || task.id.length === 0) {
      throw new Error(`Manifest tasks[${i}] is missing a string id`);
    }
    if (seen.has(task.id)) throw new Error(`Duplicate task id in manifest: ${task.id}`);
    seen.add(task.id);
    if (typeof task.weight !== "number" || !Number.isFinite(task.weight) || task.weight <= 0) {
      throw new Error(`Task ${task.id} has an invalid weight`);
    }
    if (typeof task.category !== "string" || task.category.length === 0) {
      throw new Error(`Task ${task.id} is missing a category`);
    }
  }

  return manifest;
}

// Verifiers print one JSON object; tolerate leading noise and take the last valid object.
function parseVerifierOutput(stdout) {
  const text = String(stdout ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Verifier produced no stdout" };

  const whole = tryParseJson(text);
  if (whole.ok) return { ok: true, value: whole.value };

  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    const parsed = tryParseJson(line);
    if (parsed.ok && isPlainObject(parsed.value)) return { ok: true, value: parsed.value };
  }

  // Balanced-brace fallback for a pretty-printed object surrounded by noise.
  let last = null;
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) continue;
    const parsed = tryParseJson(text.slice(start, end + 1));
    if (parsed.ok && isPlainObject(parsed.value)) {
      last = parsed.value;
      start = end; // Do not descend into nested objects of a valid outer object.
    }
  }
  if (last !== null) return { ok: true, value: last };
  return { ok: false, error: "Could not parse a JSON object from verifier stdout" };
}

function validateVerifierResult(value, expectedId) {
  if (!isPlainObject(value)) return { ok: false, error: "verifier JSON is not an object" };

  const errors = [];
  if (typeof value.id !== "string") errors.push("id must be a string");
  else if (value.id !== expectedId) errors.push(`id "${value.id}" does not match task "${expectedId}"`);
  if (typeof value.passed !== "boolean") errors.push("passed must be a boolean");
  if (typeof value.score !== "number" || !Number.isFinite(value.score)) errors.push("score must be a finite number");
  else if (value.score < 0 || value.score > 100) errors.push("score must be between 0 and 100");
  if (!isPlainObject(value.metrics)) errors.push("metrics must be an object");

  const checks = [];
  if (!Array.isArray(value.checks)) {
    errors.push("checks must be an array");
  } else {
    for (let i = 0; i < value.checks.length; i++) {
      const check = value.checks[i];
      if (!isPlainObject(check)) {
        errors.push(`checks[${i}] must be an object`);
        continue;
      }
      const local = [];
      if (typeof check.id !== "string" || check.id.trim() === "") local.push("id");
      if (typeof check.name !== "string" || check.name.trim() === "") local.push("name");
      if (typeof check.passed !== "boolean") local.push("passed");
      if (typeof check.weight !== "number" || !Number.isFinite(check.weight) || check.weight < 0) local.push("weight");
      if (typeof check.detail !== "string") local.push("detail");
      if (local.length > 0) {
        errors.push(`checks[${i}] has invalid field(s): ${local.join(", ")}`);
      } else {
        checks.push({
          id: check.id,
          name: check.name,
          passed: check.passed,
          weight: check.weight,
          detail: check.detail,
        });
      }
    }
  }

  if (errors.length > 0) return { ok: false, error: errors.join("; ") };
  return {
    ok: true,
    result: {
      id: value.id,
      passed: value.passed,
      score: value.score,
      checks,
      metrics: value.metrics,
    },
  };
}

function taskDirRelative(task) {
  const raw = typeof task.taskDir === "string" && task.taskDir.trim()
    ? task.taskDir
    : `tasks/${task.id}`;
  return toPosix(path.normalize(raw)).replace(/^\.\//, "").replace(/\/+$/, "");
}

function runVerifier(task) {
  const taskDir = taskDirRelative(task);
  const verifierAbs = path.resolve(PLAYGROUND_ROOT, taskDir, "verify.mjs");
  const submissionAbs = path.join(PLAYGROUND_ROOT, "submissions", task.id);
  const verifierRel = toPosix(path.relative(PLAYGROUND_ROOT, verifierAbs));

  // The verifier always receives an existing submission directory; an empty
  // directory is handled by the verifier as a zero-score submission.
  fs.mkdirSync(submissionAbs, { recursive: true });

  const base = {
    id: task.id,
    category: task.category,
    weight: task.weight,
    taskDir,
    verifier: verifierRel,
  };
  const make = (extra) => ({
    ...base,
    status: "ok",
    score: 0,
    passed: false,
    checks: [],
    metrics: {},
    error: null,
    durationMs: 0,
    ...extra,
  });

  if (!fs.existsSync(verifierAbs) || !fs.statSync(verifierAbs).isFile()) {
    return make({
      status: "missing-verifier",
      error: `Verifier not found: ${verifierRel}`,
    });
  }

  const started = Date.now();
  const proc = spawnSync(process.execPath, [verifierAbs, submissionAbs, PLAYGROUND_ROOT], {
    cwd: PLAYGROUND_ROOT,
    encoding: "utf8",
    timeout: VERIFIER_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
  });
  const durationMs = Date.now() - started;

  if (proc.error) {
    const timedOut = proc.error.code === "ETIMEDOUT";
    return make({
      status: timedOut ? "timeout" : "crash",
      error: timedOut
        ? `Verifier timed out after ${VERIFIER_TIMEOUT_MS} ms`
        : `Failed to run verifier: ${proc.error.message}`,
      durationMs,
    });
  }

  if (proc.signal) {
    return make({
      status: "crash",
      error: `Verifier was terminated by signal ${proc.signal}`,
      durationMs,
    });
  }

  if (proc.status !== 0) {
    const stderr = snippet(proc.stderr, 500);
    const stdout = snippet(proc.stdout, 300);
    let message = `Verifier exited with code ${proc.status}`;
    if (stderr) message += `; stderr: ${stderr}`;
    else if (stdout) message += `; stdout: ${stdout}`;
    return make({ status: "crash", error: message, durationMs });
  }

  const parsed = parseVerifierOutput(proc.stdout);
  if (!parsed.ok) {
    const stderr = snippet(proc.stderr, 500);
    return make({
      status: "invalid-output",
      error: `${parsed.error}${stderr ? ` (stderr: ${stderr})` : ""}`,
      durationMs,
    });
  }

  const validated = validateVerifierResult(parsed.value, task.id);
  if (!validated.ok) {
    return make({
      status: "invalid-output",
      error: `Invalid verifier result: ${validated.error}`,
      durationMs,
    });
  }

  return make({
    status: "ok",
    score: validated.result.score,
    passed: validated.result.passed,
    checks: validated.result.checks,
    metrics: validated.result.metrics,
    durationMs,
  });
}

function toEvents(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (isPlainObject(parsed)) {
    if (Array.isArray(parsed.events)) return parsed.events;
    if (Array.isArray(parsed.timeline)) return parsed.timeline;
  }
  return null;
}


function parseTraceContent(content) {
  const rawText = String(content ?? "").replace(/^\uFEFF/, "");
  if (!rawText.trim()) return null;

  const direct = tryParseJson(rawText.trim());
  if (direct.ok) {
    const events = toEvents(direct.value);
    if (events !== null) return { events, format: "raw-json" };
  }

  const opener = /```json[ \t]*\r?\n/gi;
  let lastEnd = -1;
  let match;
  while ((match = opener.exec(rawText)) !== null) {
    lastEnd = match.index + match[0].length;
  }

  if (lastEnd >= 0) {
    let body = rawText.slice(lastEnd).replace(/\s+$/, "");
    if (body.endsWith("```")) body = body.slice(0, -3).replace(/\s+$/, "");
    const parsed = tryParseJson(body);
    if (parsed.ok) {
      const events = toEvents(parsed.value);
      if (events !== null) return { events, format: "markdown-fenced-json" };
    }
  }

  const fence = /```json[ \t]*\r?\n([\s\S]*?)```/gi;
  let found = null;
  while ((match = fence.exec(rawText)) !== null) {
    const parsed = tryParseJson(match[1].trim());
    if (!parsed.ok) continue;
    const events = toEvents(parsed.value);
    if (events !== null) found = { events, format: "markdown-fenced-json" };
  }
  return found;
}

function displayPath(absPath) {
  const relative = path.relative(PLAYGROUND_ROOT, absPath);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    return toPosix(relative);
  }
  return absPath;
}

function loadTrace(traceArg, warnings) {
  const explicit = typeof traceArg === "string" && traceArg.length > 0;

  if (explicit) {
    const cwdCandidate = path.resolve(process.cwd(), traceArg);
    const rootCandidate = path.resolve(PLAYGROUND_ROOT, traceArg);
    let abs = null;
    if (fs.existsSync(cwdCandidate)) abs = cwdCandidate;
    else if (fs.existsSync(rootCandidate)) abs = rootCandidate;
    if (!abs) {
      warnings.push(`Trace file not found: ${traceArg}`);
      return null;
    }
    try {
      if (!fs.statSync(abs).isFile()) {
        warnings.push(`Trace path is not a file: ${traceArg}`);
        return null;
      }
      const text = fs.readFileSync(abs, "utf8");
      const parsed = parseTraceContent(text);
      if (!parsed) {
        warnings.push(`Could not extract timeline events JSON from trace file: ${displayPath(abs)}`);
        return null;
      }
      return { events: parsed.events, format: parsed.format, path: displayPath(abs) };
    } catch (error) {
      warnings.push(`Could not read trace file ${traceArg}: ${error.message}`);
      return null;
    }
  }

  for (const name of TRACE_DEFAULT_CANDIDATES) {
    const abs = path.join(PLAYGROUND_ROOT, "results", name);
    if (!fs.existsSync(abs)) continue;
    try {
      if (!fs.statSync(abs).isFile()) continue;
      const text = fs.readFileSync(abs, "utf8");
      const parsed = parseTraceContent(text);
      if (parsed) {
        return { events: parsed.events, format: parsed.format, path: displayPath(abs) };
      }
      warnings.push(`Could not extract timeline events JSON from trace file: ${displayPath(abs)}`);
    } catch (error) {
      warnings.push(`Could not read trace file ${displayPath(abs)}: ${error.message}`);
    }
  }
  return null;
}

// Usage fields are cumulative per model, so keep the maximum seen per model rather than summing calls.
function computeHarnessTelemetry(events, traceInfo) {
  const byModel = new Map();
  let modelCalls = 0;
  let toolCalls = 0;
  let failedToolCalls = 0;
  let approvalsAllowed = 0;
  let approvalsDenied = 0;
  let retries = 0;
  let errors = 0;
  let compactions = 0;
  let contextCompressions = 0;
  let handoffs = 0;
  let subagentSpawns = 0;
  let minTs = Infinity;
  let maxTs = -Infinity;
  let modelDurationMs = 0;
  let toolDurationMs = 0;
  let hasUsage = false;
  let hasCost = false;

  for (const event of events) {
    if (!isPlainObject(event)) continue;
    const type = typeof event.type === "string" ? event.type : "";
    const ts = numOrNull(event.ts);
    const duration = numOrNull(event.durationMs);

    if (ts !== null) {
      if (type === "model_call") {
        const d = duration !== null && duration > 0 ? duration : 0;
        minTs = Math.min(minTs, ts - d);
        maxTs = Math.max(maxTs, ts);
      } else {
        minTs = Math.min(minTs, ts);
        maxTs = Math.max(maxTs, ts + (duration !== null && duration > 0 ? duration : 0));
      }
    }

    switch (type) {
      case "model_call": {
        modelCalls++;
        if (duration !== null && duration > 0) modelDurationMs += duration;
        const modelId = typeof event.modelId === "string" && event.modelId.length > 0
          ? event.modelId
          : "unknown";
        let record = byModel.get(modelId);
        if (!record) {
          record = {
            modelId,
            modelCalls: 0,
            promptTokens: 0,
            completionTokens: 0,
            thinkingTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0,
            costSeen: false,
          };
          byModel.set(modelId, record);
        }
        record.modelCalls++;

        if (isPlainObject(event.usage)) {
          const usage = event.usage;
          const applyMax = (field, key) => {
            const value = numOrNull(usage[field]);
            if (value !== null) {
              record[key] = Math.max(record[key], value);
              hasUsage = true;
            }
          };
          applyMax("prompt", "promptTokens");
          applyMax("completion", "completionTokens");
          applyMax("thinking", "thinkingTokens");
          applyMax("cacheRead", "cacheReadTokens");
          applyMax("cacheWrite", "cacheWriteTokens");
          const cost = numOrNull(usage.cost);
          if (cost !== null && cost >= 0) {
            record.costUsd = Math.max(record.costUsd, cost);
            record.costSeen = true;
            hasCost = true;
            hasUsage = true;
          }
        }
        break;
      }
      case "tool_call":
        toolCalls++;
        if (event.ok === false) failedToolCalls++;
        if (duration !== null && duration > 0) toolDurationMs += duration;
        break;
      case "approval":
        if (event.allowed === true) approvalsAllowed++;
        else if (event.allowed === false) approvalsDenied++;
        break;
      case "retry":
        retries++;
        break;
      case "error":
        errors++;
        break;
      case "compaction":
        compactions++;
        break;
      case "context_compressed":
        contextCompressions++;
        break;
      case "handoff":
        handoffs++;
        break;
      case "subagent_spawn":
        subagentSpawns++;
        break;
      default:
        break;
    }
  }

  const models = [...byModel.values()]
    .sort((a, b) => b.modelCalls - a.modelCalls || a.modelId.localeCompare(b.modelId))
    .map((record) => ({
      modelId: record.modelId,
      modelCalls: record.modelCalls,
      promptTokens: record.promptTokens,
      completionTokens: record.completionTokens,
      thinkingTokens: record.thinkingTokens,
      cacheReadTokens: record.cacheReadTokens,
      cacheWriteTokens: record.cacheWriteTokens,
      totalCostUsd: record.costSeen ? roundTo(record.costUsd, 6) : null,
    }));

  const sumField = (field) => sum(models.map((model) => model[field]));
  const promptTokens = sumField("promptTokens");
  const completionTokens = sumField("completionTokens");
  const thinkingTokens = sumField("thinkingTokens");
  const cacheReadTokens = sumField("cacheReadTokens");
  const cacheWriteTokens = sumField("cacheWriteTokens");
  const totalCostUsd = hasCost ? roundTo(sum(models.map((model) => model.totalCostUsd ?? 0)), 6) : null;
  const durationMs = minTs !== Infinity && maxTs >= minTs ? Math.max(0, Math.round(maxTs - minTs)) : 0;
  const toolFailureRate = toolCalls > 0 ? roundTo(failedToolCalls / toolCalls, 4) : 0;

  return {
    traceFile: traceInfo.path,
    traceFormat: traceInfo.format,
    eventCount: events.length,
    modelCalls,
    toolCalls,
    failedToolCalls,
    toolFailureRate,
    toolFailureRatePct: roundTo(toolFailureRate * 100, 2),
    approvalsAllowed,
    approvalsDenied,
    retries,
    errors,
    compactions,
    contextCompressions,
    handoffs,
    subagentSpawns,
    durationMs,
    durationSeconds: roundTo(durationMs / 1000, 3),
    modelDurationMs: Math.round(modelDurationMs),
    toolDurationMs: Math.round(toolDurationMs),
    promptTokens,
    completionTokens,
    thinkingTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalCostUsd,
    usageAvailable: hasUsage,
    costAvailable: hasCost,
    usageAggregation: "max cumulative usage per modelId per field across model_call events",
    models,
  };
}

function resolveCategories(manifest, allTasks) {
  const categories = [];
  if (Array.isArray(manifest.categories)) {
    for (const category of manifest.categories) {
      if (!isPlainObject(category) || typeof category.name !== "string" || !category.name) continue;
      categories.push({
        id: category.id ?? category.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        name: category.name,
        weight: numOrNull(category.weight),
      });
    }
  }
  const known = new Set(categories.map((category) => category.name));
  for (const task of allTasks) {
    if (!known.has(task.category)) {
      categories.push({
        id: String(task.category).toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        name: task.category,
        weight: null,
      });
      known.add(task.category);
    }
  }
  return categories;
}

function computeCostAndComposite(performanceIndex, harness, referenceCostUsd, warnings) {
  const actualCostUsd = harness !== null && typeof harness.totalCostUsd === "number"
    ? harness.totalCostUsd
    : null;
  const cost = {
    referenceCostUsd: referenceCostUsd ?? null,
    actualCostUsd,
    score: null,
    weight: COMPOSITE_COST_WEIGHT,
    formula: "costScore = 100 if actualCostUsd <= referenceCostUsd, else clamp(100 * referenceCostUsd / actualCostUsd, 0, 100)",
    note: null,
  };

  let costScore = null;
  if (referenceCostUsd !== null && actualCostUsd !== null) {
    const rawScore = actualCostUsd <= referenceCostUsd
      ? 100
      : 100 * referenceCostUsd / actualCostUsd;
    costScore = roundTo(clamp(rawScore, 0, 100), 2);
    cost.score = costScore;
    cost.note = actualCostUsd <= referenceCostUsd
      ? "Actual trace cost is at or below the reference cost; cost score is capped at 100."
      : "Actual trace cost exceeds the reference cost; cost score is scaled by reference / actual.";
  } else {
    const reasons = [];
    if (referenceCostUsd === null) reasons.push("--reference-cost not provided");
    if (actualCostUsd === null) reasons.push("trace cost not available");
    cost.note = `Cost component is null (${reasons.join("; ")}); composite equals performance index.`;
    if (referenceCostUsd !== null && actualCostUsd === null) {
      warnings.push("Reference cost provided but no trace cost is available; cost score is null and composite equals the performance index.");
    }
  }

  const composite = costScore === null
    ? performanceIndex
    : roundTo(COMPOSITE_PERFORMANCE_WEIGHT * performanceIndex + COMPOSITE_COST_WEIGHT * costScore, 2);

  return { costScore, cost, composite };
}

function buildReport({
  manifest,
  allTasks,
  selectedTasks,
  taskResults,
  taskFilter,
  harness,
  referenceCostUsd,
  warnings,
}) {
  const weightTotal = roundTo(sum(allTasks.map((task) => task.weight)), 4);
  const weightEvaluated = roundTo(sum(selectedTasks.map((task) => task.weight)), 4);
  const performanceIndex = weightEvaluated > 0
    ? roundTo(sum(taskResults.map((result) => result.weight * result.score)) / weightEvaluated, 2)
    : 0;

  const categoryDefs = resolveCategories(manifest, allTasks);
  const categories = categoryDefs.map((category) => {
    const results = taskResults.filter((result) => result.category === category.name);
    const evaluatedWeight = roundTo(sum(results.map((result) => result.weight)), 4);
    const score = evaluatedWeight > 0
      ? roundTo(sum(results.map((result) => result.weight * result.score)) / evaluatedWeight, 2)
      : null;
    return {
      id: category.id,
      name: category.name,
      weight: category.weight,
      score,
      weightEvaluated: evaluatedWeight,
      complete: category.weight === null ? null : Math.abs(evaluatedWeight - category.weight) < 1e-9,
      taskIds: results.map((result) => result.id),
    };
  });

  const evaluations = taskResults.map((result) => ({
    id: result.id,
    category: result.category,
    weight: result.weight,
    score: result.score,
    passed: result.passed,
    status: result.status,
    checksPassed: result.checks.filter((check) => check.passed).length,
    checksTotal: result.checks.length,
    durationMs: result.durationMs,
    error: result.error,
    taskDir: result.taskDir,
    verifier: result.verifier,
    checks: result.checks,
    metrics: result.metrics,
  }));

  const failures = taskResults
    .filter((result) => result.status !== "ok" || result.error || !result.passed || result.checks.some((check) => !check.passed))
    .map((result) => ({
      taskId: result.id,
      status: result.status,
      score: result.score,
      passed: result.passed,
      error: result.error ?? null,
      failedChecks: result.checks.filter((check) => !check.passed),
    }));

  const { costScore, cost, composite } = computeCostAndComposite(
    performanceIndex,
    harness,
    referenceCostUsd,
    warnings,
  );

  const isPartial = taskFilter !== null
    || selectedTasks.length !== allTasks.length
    || Math.abs(weightEvaluated - weightTotal) > 1e-9;

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    index: {
      name: manifest.name ?? "Simple Index",
      version: manifest.version ?? "v0.1.0",
    },
    scope: {
      taskFilter,
      tasksInManifest: allTasks.length,
      tasksEvaluated: taskResults.length,
      weightEvaluated,
      weightTotal,
      isPartial,
      normalizedForSelection: isPartial,
    },
    performanceIndex,
    costScore,
    composite,
    compositeFormula: costScore === null
      ? "composite = performanceIndex (costScore is null)"
      : "composite = 0.70 * performanceIndex + 0.30 * costScore",
    cost,
    categories,
    evaluations,
    harness,
    failures,
    warnings: [...warnings],
    formulas: {
      performanceIndex: "sum(weight_i * score_i) / sum(weight_i) over evaluated tasks; equals sum(weight_i * score_i / 100) when all selected weights sum to 100",
      categoryScore: "sum(weight_i * score_i) / sum(weight_i) within category",
      costScore: "100 if actualCostUsd <= referenceCostUsd, else clamp(100 * referenceCostUsd / actualCostUsd, 0, 100)",
      composite: "0.70 * performanceIndex + 0.30 * costScore when costScore is available; otherwise performanceIndex",
    },
  };
}

function escapeMd(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function fmt2(value) {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : "n/a";
}

function fmtWeight(value) {
  return typeof value === "number" && Number.isFinite(value) ? `${value}%` : "n/a";
}

function fmtInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return Math.round(value).toLocaleString("en-US");
}

function fmtDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "n/a";
  return `${Math.round(ms).toLocaleString("en-US")} ms (${(ms / 1000).toFixed(2)} s)`;
}

function fmtUsd(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  if (value > 0 && value < 0.000001) return `$${value.toExponential(2)}`;
  const text = value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `$${text === "-0" ? "0" : text}`;
}

function renderMarkdownReport(report) {
  const lines = [];
  lines.push(`# ${report.index.name} Report`, "");
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Index:** ${escapeMd(report.index.name)} ${escapeMd(report.index.version)}`);
  const scope = report.scope;
  if (scope.isPartial) {
    const filter = scope.taskFilter ? `task \`${escapeMd(scope.taskFilter)}\`` : "subset";
    lines.push(`- **Scope:** partial - ${filter}; ${scope.tasksEvaluated}/${scope.tasksInManifest} tasks, weight ${scope.weightEvaluated}/${scope.weightTotal}; scores normalized over selected weight`);
  } else {
    lines.push(`- **Scope:** full suite - ${scope.tasksEvaluated}/${scope.tasksInManifest} tasks, weight ${scope.weightEvaluated}/${scope.weightTotal}`);
  }
  lines.push(`- **Root:** \`${escapeMd(PLAYGROUND_ROOT)}\``, "");

  lines.push("## Summary", "", "| Metric | Value |", "| --- | --- |");
  lines.push(`| Performance Index | ${fmt2(report.performanceIndex)} / 100 |`);
  lines.push(`| Cost Score | ${report.costScore === null ? "n/a (cost component null)" : `${fmt2(report.costScore)} / 100`} |`);
  lines.push(`| Composite | **${fmt2(report.composite)} / 100** |`);
  lines.push(`| Composite basis | ${report.costScore === null ? "Composite = Performance Index (cost component null)" : "0.70 x Performance Index + 0.30 x Cost Score"} |`);
  lines.push("");

  lines.push("## Categories", "", "| Category | Index weight | Category score | Weight evaluated | Complete |", "| --- | ---: | ---: | ---: | --- |");
  for (const category of report.categories) {
    const complete = category.complete === null ? "n/a" : category.complete ? "yes" : "no";
    lines.push(`| ${escapeMd(category.name)} | ${fmtWeight(category.weight)} | ${fmt2(category.score)} | ${category.weightEvaluated}% | ${complete} |`);
  }
  lines.push("");

  lines.push("## Tasks", "", "| Task ID | Category | Weight | Score | Checks | Status |", "| --- | --- | ---: | ---: | ---: | --- |");
  for (const evaluation of report.evaluations) {
    lines.push(`| \`${escapeMd(evaluation.id)}\` | ${escapeMd(evaluation.category)} | ${fmtWeight(evaluation.weight)} | ${fmt2(evaluation.score)} | ${evaluation.checksPassed}/${evaluation.checksTotal} | ${escapeMd(evaluation.status)} |`);
  }
  lines.push("");

  lines.push("## Telemetry", "");
  if (!report.harness) {
    lines.push("No trace found or parsed. Telemetry is unavailable and the cost component is null.", "");
  } else {
    const harness = report.harness;
    lines.push(`Trace: \`${escapeMd(harness.traceFile)}\` (${escapeMd(harness.traceFormat)}, ${harness.eventCount} events)`, "");
    const rows = [
      ["Model calls", fmtInt(harness.modelCalls)],
      ["Tool calls", fmtInt(harness.toolCalls)],
      ["Failed tool calls", fmtInt(harness.failedToolCalls)],
      ["Tool failure rate", `${fmt2(harness.toolFailureRatePct)}% (${Number(harness.toolFailureRate).toFixed(4)})`],
      ["Approvals allowed / denied", `${fmtInt(harness.approvalsAllowed)} / ${fmtInt(harness.approvalsDenied)}`],
      ["Retries", fmtInt(harness.retries)],
      ["Compactions", fmtInt(harness.compactions)],
      ["Context compressions", fmtInt(harness.contextCompressions)],
      ["Handoffs", fmtInt(harness.handoffs)],
      ["Subagent spawns", fmtInt(harness.subagentSpawns)],
      ["Error events", fmtInt(harness.errors)],
      ["Duration", fmtDuration(harness.durationMs)],
      ["Prompt tokens", fmtInt(harness.promptTokens)],
      ["Completion tokens", fmtInt(harness.completionTokens)],
      ["Thinking tokens", fmtInt(harness.thinkingTokens)],
      ["Cache read tokens", fmtInt(harness.cacheReadTokens)],
      ["Cache write tokens", fmtInt(harness.cacheWriteTokens)],
      ["Total cost (USD)", fmtUsd(harness.totalCostUsd)],
      ["Usage aggregation", escapeMd(harness.usageAggregation)],
    ];
    lines.push("| Metric | Value |", "| --- | --- |");
    for (const [label, value] of rows) lines.push(`| ${label} | ${value} |`);
    lines.push("");

    if (Array.isArray(harness.models) && harness.models.length > 0) {
      lines.push("### Usage by model", "", "| Model | Model calls | Prompt | Completion | Thinking | Cache read | Cache write | Cost (USD) |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
      for (const model of harness.models) {
        lines.push(`| ${escapeMd(model.modelId)} | ${fmtInt(model.modelCalls)} | ${fmtInt(model.promptTokens)} | ${fmtInt(model.completionTokens)} | ${fmtInt(model.thinkingTokens)} | ${fmtInt(model.cacheReadTokens)} | ${fmtInt(model.cacheWriteTokens)} | ${fmtUsd(model.totalCostUsd)} |`);
      }
      lines.push("");
    }
  }

  if (report.cost === null) {
    lines.push("Cost component: null.", "");
  } else {
    lines.push("## Cost & Composite", "");
    lines.push(`- Reference cost budget: ${fmtUsd(report.cost.referenceCostUsd)}`);
    lines.push(`- Actual trace cost: ${fmtUsd(report.cost.actualCostUsd)}`);
    lines.push(`- Cost score: ${report.cost.score === null ? "n/a (null)" : `${fmt2(report.cost.score)} / 100`}`);
    lines.push(`- Composite: **${fmt2(report.composite)} / 100**`);
    lines.push(`- Formula: ${escapeMd(report.cost.formula)}`);
    lines.push(`- Detail: ${escapeMd(report.cost.note ?? "n/a")}`);
    lines.push("");
  }

  lines.push("## Per-Task Failures", "");
  if (report.failures.length === 0) {
    lines.push("All evaluated tasks passed every check.", "");
  } else {
    for (const failure of report.failures) {
      lines.push(`### \`${escapeMd(failure.taskId)}\` - ${fmt2(failure.score)} / 100 (status: ${escapeMd(failure.status)})`, "");
      if (failure.error) lines.push(`- **Error:** ${escapeMd(truncate(failure.error, 800))}`);
      if (failure.failedChecks.length === 0 && !failure.error) {
        lines.push(failure.passed ? "- No failed checks." : "- Task reported `passed: false` with no failed checks.");
      }
      for (const check of failure.failedChecks) {
        lines.push(`- **FAIL** \`${escapeMd(check.id)}\` - ${escapeMd(check.name)} (weight ${escapeMd(check.weight)}): ${escapeMd(truncate(check.detail, 600))}`);
      }
      lines.push("");
    }
  }

  if (report.warnings.length > 0) {
    lines.push("## Warnings", "");
    for (const warning of report.warnings) lines.push(`- ${escapeMd(warning)}`);
    lines.push("");
  }

  return lines.join("\n");
}

function writeReports(report) {
  const resultsDir = path.join(PLAYGROUND_ROOT, "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  const jsonAbs = path.join(resultsDir, "report.json");
  const mdAbs = path.join(resultsDir, "report.md");
  fs.writeFileSync(jsonAbs, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.writeFileSync(mdAbs, renderMarkdownReport(report), "utf8");
  return { json: displayPath(jsonAbs), markdown: displayPath(mdAbs) };
}

function printSummary(report, written) {
  const lines = [];
  lines.push(`${report.index.name} ${report.index.version}`);
  lines.push(report.scope.isPartial
    ? `Scope: partial (${report.scope.tasksEvaluated}/${report.scope.tasksInManifest} tasks; weight ${report.scope.weightEvaluated}/${report.scope.weightTotal}; normalized over selected weight)`
    : `Scope: full suite (${report.scope.tasksEvaluated}/${report.scope.tasksInManifest} tasks; weight ${report.scope.weightEvaluated}/${report.scope.weightTotal})`);
  for (const evaluation of report.evaluations) {
    const id = String(evaluation.id).padEnd(20);
    const weight = `${evaluation.weight}%`.padStart(4);
    const score = fmt2(evaluation.score).padStart(6);
    const error = evaluation.error ? ` - ${truncate(evaluation.error, 140)}` : "";
    lines.push(`  ${id} ${weight}  score ${score}  ${evaluation.status}${error}`);
  }
  lines.push(`Performance Index: ${fmt2(report.performanceIndex)} / 100`);
  lines.push(`Cost Score: ${report.costScore === null ? "n/a (cost component null)" : `${fmt2(report.costScore)} / 100`}`);
  if (report.harness) {
    lines.push(`Harness: ${report.harness.modelCalls} model calls, ${report.harness.toolCalls} tool calls (${report.harness.failedToolCalls} failed), ${fmtUsd(report.harness.totalCostUsd)} trace cost`);
  } else {
    lines.push("Harness: no trace parsed");
  }
  lines.push(`Composite: ${fmt2(report.composite)} / 100`);
  lines.push(written
    ? `Reports written: ${written.json}, ${written.markdown}`
    : "Reports not written (--no-write).");
  if (report.warnings.length > 0) {
    lines.push("Warnings:");
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }

  const manifest = loadManifest();
  const allTasks = manifest.tasks;
  let selectedTasks = allTasks;
  if (args.task !== null) {
    selectedTasks = allTasks.filter((task) => task.id === args.task);
    if (selectedTasks.length === 0) {
      throw new UsageError(`Unknown task id "${args.task}". Available: ${allTasks.map((task) => task.id).join(", ")}`);
    }
  }

  const warnings = [];
  const manifestWeightTotal = roundTo(sum(allTasks.map((task) => task.weight)), 4);
  if (Math.abs(manifestWeightTotal - 100) > 1e-9) {
    warnings.push(`Manifest task weights sum to ${manifestWeightTotal}, not 100.`);
  }

  const taskResults = selectedTasks.map((task) => runVerifier(task));
  const traceInfo = loadTrace(args.trace, warnings);
  const harness = traceInfo ? computeHarnessTelemetry(traceInfo.events, traceInfo) : null;
  const report = buildReport({
    manifest,
    allTasks,
    selectedTasks,
    taskResults,
    taskFilter: args.task,
    harness,
    referenceCostUsd: args.referenceCost,
    warnings,
  });

  let written = null;
  if (!args.noWrite) written = writeReports(report);

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printSummary(report, written);
  }
}

try {
  main();
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`Error: ${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
