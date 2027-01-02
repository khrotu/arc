import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BENCHMARK_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLAYGROUND_ROOT = path.resolve(BENCHMARK_DIR, "..");
const REPO_ROOT = path.resolve(PLAYGROUND_ROOT, "..");

export const HARNESSES = ["arc", "oppi", "opencode", "kilo"];
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const FALLBACK_BASE_URLS = {
  "opencode-go": "https://opencode.ai/inference/go/openai/v1",
  opencode: "https://opencode.ai/inference/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  meta: "https://api.meta.ai/v1",
  kilo: "https://api.kilo.ai/api/gateway",
};

const KNOWN_MODELS = {
  "muse-ember-1.1": {
    inputPrice: 0.07,
    outputPrice: 0.35,
    cacheReadPrice: 0.002,
    cacheWritePrice: 0.07,
  },
  "deepseek-v4.1-flash": {
    inputPrice: 0.15,
    outputPrice: 0.6,
    cacheReadPrice: 0.003,
    cacheWritePrice: 0.15,
  },
};

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function writeFilePrivate(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
}

export function defaultPricingForModel(model) {
  const key = String(model ?? "").split("/").pop();
  const found = KNOWN_MODELS[key];
  return found ? { ...found } : null;
}

export function resolveEffectivePricing(pricing, model) {
  if (pricing) {
    return {
      inputPrice: pricing.inputPrice,
      outputPrice: pricing.outputPrice,
      cacheReadPrice: pricing.cacheReadPrice ?? pricing.inputPrice,
      cacheWritePrice: pricing.cacheWritePrice ?? pricing.inputPrice,
    };
  }
  return defaultPricingForModel(model);
}

export function normalizeProviderSlug(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
}

export function resolveProviderBaseUrl(provider) {
  if (!provider) return undefined;
  if (FALLBACK_BASE_URLS[provider]) return FALLBACK_BASE_URLS[provider];
  try {
    const catalogPath = path.join(REPO_ROOT, "packages", "arc", "resources", "providers", "providers.json");
    const raw = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.providers) ? raw.providers : [];
    const item = list.find((entry) => entry?.kind === provider);
    if (item?.defaultBaseUrl) return item.defaultBaseUrl;
  } catch {}
  return undefined;
}

export function resolveApiKey({ apiKeys = [], provider, providerKind, env = process.env }) {
  if (apiKeys.length > 0 && apiKeys[0]) return apiKeys[0];
  const candidates = [
    env[`${normalizeProviderSlug(providerKind ?? provider)}_API_KEY`],
    env[`${normalizeProviderSlug(provider)}_API_KEY`],
    env.OPENCODE_GO_API_KEY,
    env.OPENCODE_API_KEY,
    env.ARC_API_KEY,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return "";
}

function buildOpenCodePermissions(allowShell) {
  const rules = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    ...(allowShell ? [{ action: "shell", resource: "*", effect: "allow" }] : []),
    { action: "question", resource: "*", effect: "deny" },
    { action: "webfetch", resource: "*", effect: "deny" },
    { action: "websearch", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    { action: "skill", resource: "*", effect: "deny" },
    { action: "generate_image", resource: "*", effect: "deny" },
    { action: "experimental_image_generate", resource: "*", effect: "deny" },
  ];
  return rules;
}

function buildKiloPermission(allowShell) {
  return {
    read: "allow",
    edit: "allow",
    glob: "allow",
    grep: "allow",
    bash: allowShell ? "allow" : "deny",
    task: "deny",
    question: "deny",
    webfetch: "deny",
    websearch: "deny",
    external_directory: "deny",
    skill: "deny",
  };
}

function effortVariants() {
  return Object.fromEntries(EFFORT_LEVELS.map((level) => [level, { reasoningEffort: level }]));
}

function piThinkingMap() {
  return Object.fromEntries(EFFORT_LEVELS.filter((level) => level !== "off").map((level) => [level, level]));
}

export function prepareHarnessTask(options) {
  const {
    harness,
    arcBin,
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
    env,
  } = options;
  const providerId = provider;
  const modelRef = `${provider}/${model}`;
  const resolvedBaseUrl = baseUrl || resolveProviderBaseUrl(providerKind || provider) || "";
  const apiKey = resolveApiKey({ apiKeys, provider, providerKind, env });
  const label = modelLabel || model;

  if (harness === "arc") {
    const disabledTools = ["web.fetch", "web.search", "clarification.askUser", "subagent.spawn", "handoff"];
    if (task.allowShell === false) {
      disabledTools.push("shell.run", "shell.backgroundRun", "shell.check", "shell.write", "shell.kill");
    }
    const harnessArgs = [
      "run",
      "--workspace", workspace,
      "--profile", profileDir,
      "--provider", provider,
      ...(providerKind ? ["--provider-kind", providerKind] : []),
      ...(baseUrl ? ["--base-url", baseUrl] : []),
      ...(apiKeys ? apiKeys.flatMap((key) => ["--api-key", key]) : []),
      "--model", model,
      ...(modelLabel ? ["--model-label", modelLabel] : []),
      "--reasoning-effort", effort,
      "--context-window", String(contextWindow),
      "--max-output-tokens", String(maxOutputTokens),
      "--auto-approve", "all",
      "--max-steps", String(maxSteps),
      "--disable-tools", disabledTools.join(","),
      "--json",
    ];
    if (pricing) {
      harnessArgs.push(
        "--input-price", String(pricing.inputPrice),
        "--output-price", String(pricing.outputPrice),
        "--cache-read-price", String(pricing.cacheReadPrice ?? pricing.inputPrice),
        "--cache-write-price", String(pricing.cacheWritePrice ?? pricing.inputPrice),
      );
    }
    if (costLimitUsd !== null && costLimitUsd > 0) harnessArgs.push("--max-cost", String(costLimitUsd));
    harnessArgs.push(prompt);
    return {
      command: arcBin.command,
      args: [...arcBin.prefixArgs, ...harnessArgs],
      env: {},
      extraTrajectoryCopies: [],
    };
  }

  if (harness === "opencode") {
    if (!resolvedBaseUrl) throw new Error(`No base URL known for provider "${provider}". Pass --base-url.`);
    if (!apiKey) throw new Error("No provider API key found for opencode. Set OPENCODE_GO_API_KEY / OPENCODE_API_KEY or pass --api-key.");
    const opencodeConfig = {
      $schema: "https://opencode.ai/config.json",
      providers: {
        [providerId]: {
          name: providerKind || providerId,
          package: "@opencode/ai/providers/openai-compatible",
          env: ["OPENCODE_API_KEY"],
          settings: { baseURL: resolvedBaseUrl },
          models: {
            [model]: {
              modelID: model,
              name: label,
              settings: { reasoningEffort: effort },
              limit: { context: contextWindow, output: maxOutputTokens },
              capabilities: { input: ["text", "image"] },
            },
          },
        },
      },
      permissions: buildOpenCodePermissions(task.allowShell !== false),
      websearch: false,
    };
    writeFilePrivate(
      path.join(homeDir, ".config", "opencode", "opencode.json"),
      `${JSON.stringify(opencodeConfig, null, 2)}\n`,
    );
    return {
      command: process.env.ARC_OPENCODE_BIN || process.env.OPENCODE_BIN || "opencode",
      args: [
        "run",
        `--model=${modelRef}`,
        "--format=json",
        "--thinking",
        "--auto",
        "--",
        prompt,
      ],
      env: {
        XDG_CONFIG_HOME: path.join(homeDir, ".config"),
        XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
        XDG_CACHE_HOME: path.join(homeDir, ".cache"),
        XDG_STATE_HOME: path.join(homeDir, ".local", "state"),
        OPENCODE_API_KEY: apiKey,
        OPENCODE_GO_API_KEY: apiKey,
      },
      extraTrajectoryCopies: [],
    };
  }

  if (harness === "kilo") {
    if (!resolvedBaseUrl) throw new Error(`No base URL known for provider "${provider}". Pass --base-url.`);
    if (!apiKey) throw new Error("No provider API key found for kilo. Set OPENCODE_GO_API_KEY / OPENCODE_API_KEY or pass --api-key.");
    const modelEntry = {
      id: model,
      name: label,
      family: "muse-ember",
      reasoning: true,
      tool_call: true,
      attachment: true,
      temperature: true,
      modalities: { input: ["text", "image", "video", "pdf"], output: ["text"] },
      limit: { context: contextWindow, output: maxOutputTokens },
      variants: effortVariants(),
    };
    if (pricing) {
      modelEntry.cost = {
        input: pricing.inputPrice,
        output: pricing.outputPrice,
        cache_read: pricing.cacheReadPrice ?? pricing.inputPrice,
        cache_write: pricing.cacheWritePrice ?? pricing.inputPrice,
      };
    }
    const kiloConfig = {
      $schema: "https://app.kilo.ai/config.json",
      model: modelRef,
      provider: {
        [providerId]: {
          name: providerKind || providerId,
          npm: "@ai-sdk/openai-compatible",
          api: resolvedBaseUrl,
          env: ["OPENCODE_API_KEY"],
          options: {
            baseURL: resolvedBaseUrl,
            apiKey: "{env:OPENCODE_API_KEY}",
          },
          models: { [model]: modelEntry },
        },
      },
      permission: buildKiloPermission(task.allowShell !== false),
      web_search: false,
    };
    const kiloConfigText = `${JSON.stringify(kiloConfig, null, 2)}\n`;
    writeFilePrivate(path.join(homeDir, ".config", "kilo", "kilo.jsonc"), kiloConfigText);
    return {
      command: process.env.ARC_KILO_BIN || process.env.KILO_BIN || "kilo",
      args: [
        "run",
        "--model", modelRef,
        "--variant", effort,
        "--format", "json",
        "--thinking",
        "--auto",
        "--",
        prompt,
      ],
      env: {
        XDG_CONFIG_HOME: path.join(homeDir, ".config"),
        XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
        XDG_CACHE_HOME: path.join(homeDir, ".cache"),
        XDG_STATE_HOME: path.join(homeDir, ".local", "state"),
        KILO_CONFIG_CONTENT: JSON.stringify(kiloConfig),
        KILO_TELEMETRY_LEVEL: "off",
        OPENCODE_API_KEY: apiKey,
        OPENCODE_GO_API_KEY: apiKey,
      },
      extraTrajectoryCopies: [],
    };
  }

  if (harness === "oppi") {
    if (!resolvedBaseUrl) throw new Error(`No base URL known for provider "${provider}". Pass --base-url.`);
    if (!apiKey) throw new Error("No provider API key found for oppi. Set OPENCODE_GO_API_KEY / OPENCODE_API_KEY or pass --api-key.");
    const modelEntry = {
      id: model,
      name: label,
      reasoning: true,
      input: ["text", "image"],
      contextWindow,
      maxTokens: maxOutputTokens,
      thinkingLevelMap: piThinkingMap(),
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
    };
    if (pricing) {
      modelEntry.cost = {
        input: pricing.inputPrice,
        output: pricing.outputPrice,
        cacheRead: pricing.cacheReadPrice ?? pricing.inputPrice,
        cacheWrite: pricing.cacheWritePrice ?? pricing.inputPrice,
      };
    }
    const modelsConfig = {
      providers: {
        "harbor-endpoint": {
          baseUrl: resolvedBaseUrl,
          api: "openai-completions",
          apiKey: "${OPENCODE_API_KEY}",
          models: [modelEntry],
        },
      },
    };
    writeFilePrivate(
      path.join(homeDir, ".pi", "agent", "models.json"),
      `${JSON.stringify(modelsConfig, null, 2)}\n`,
    );
    const extensionPath = process.env.ARC_OPPI_EXTENSION || "/opt/arc-bench/pi/oppi.ts";
    const sessionDir = path.join(homeDir, ".pi", "sessions");
    fs.mkdirSync(sessionDir, { recursive: true });
    const args = [
      "--print",
      "--mode", "json",
      "--provider", "harbor-endpoint",
      "--model", model,
      "--extension", extensionPath,
      "--thinking", effort,
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-mcp",
      "--session-dir", sessionDir,
    ];
    if (task.allowShell === false) args.push("--exclude-tools", "bash");
    args.push("--", prompt);
    return {
      command: process.env.ARC_OPPI_BIN || process.env.OPPI_BIN || "pi",
      args,
      env: {
        PI_CODING_AGENT_DIR: path.join(homeDir, ".pi", "agent"),
        PI_CODING_AGENT_SESSION_DIR: sessionDir,
        PI_TELEMETRY: "0",
        PI_SKIP_VERSION_CHECK: "1",
        OPENCODE_API_KEY: apiKey,
        OPENCODE_GO_API_KEY: apiKey,
      },
      extraTrajectoryCopies: [{ source: sessionDir, suffix: "pi-sessions" }],
    };
  }

  throw new Error(`Unknown harness: ${harness}`);
}

export function parseJsonLinesFile(filePath) {
  if (!fs.existsSync(filePath)) return { events: [], malformedLines: 0 };
  const text = fs.readFileSync(filePath, "utf8");
  const events = [];
  let malformedLines = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") events.push(parsed);
      else malformedLines++;
    } catch {
      malformedLines++;
    }
  }
  return { events, malformedLines };
}

function pricingForTokens(tokens, pricing) {
  const prompt = num(tokens.prompt ?? tokens.input);
  const completion = num(tokens.completion ?? tokens.output);
  const thinking = num(tokens.thinking ?? tokens.reasoning);
  const cacheRead = num(tokens.cacheRead ?? tokens.cache?.read);
  const cacheWrite = num(tokens.cacheWrite ?? tokens.cache?.write);
  const cacheReadPrice = pricing.cacheReadPrice ?? pricing.inputPrice;
  const cacheWritePrice = pricing.cacheWritePrice ?? pricing.inputPrice;
  return (
    (prompt * pricing.inputPrice +
      cacheRead * cacheReadPrice +
      cacheWrite * cacheWritePrice +
      (completion + thinking) * pricing.outputPrice) /
    1e6
  );
}

export function normalizeHarnessEvents(harness, rawEvents, context) {
  if (harness === "arc") return rawEvents;
  if (harness === "opencode" || harness === "kilo") return normalizeOpenCodeLike(rawEvents, context);
  if (harness === "oppi") return normalizePi(rawEvents, context);
  throw new Error(`Unknown harness: ${harness}`);
}

function normalizeOpenCodeLike(rawEvents, context) {
  const { pricing, exitCode, stderrTail, model, provider, effort } = context;
  const out = [];
  let sessionId = null;
  let sessionEmitted = false;
  let currentTurnId = null;
  let turnCounter = 0;
  let lastStepStart = null;
  let cumulativeCost = 0;
  let lastText = "";
  const errors = [];

  const emitSession = (ts) => {
    if (sessionEmitted) return;
    sessionEmitted = true;
    out.push({
      type: "session",
      sessionId,
      modelId: model,
      providerId: provider,
      models: [model],
      ts: ts ?? Date.now(),
    });
  };

  for (const event of rawEvents) {
    if (!event || typeof event !== "object") continue;
    if (typeof event.sessionID === "string" && !sessionId) sessionId = event.sessionID;
    const timestamp = num(event.timestamp) || Date.now();
    emitSession(timestamp);
    const part = event.part && typeof event.part === "object" ? event.part : {};
    if (event.type === "step_start") {
      currentTurnId = part.messageID || `turn-${++turnCounter}`;
      lastStepStart = timestamp;
      continue;
    }
    if (event.type === "tool_use") {
      const state = part.state && typeof part.state === "object" ? part.state : {};
      const start = num(state.time?.start);
      const end = num(state.time?.end);
      const status = String(state.status ?? "");
      const ok = status !== "error" && status !== "failed";
      const output = typeof state.output === "string" ? state.output : typeof state.error === "string" ? state.error : "";
      out.push({
        type: "tool_call",
        turnId: part.messageID || currentTurnId,
        toolCallId: part.callID || part.id || null,
        toolName: part.tool || "unknown",
        args: state.input && typeof state.input === "object" ? state.input : {},
        ts: end || timestamp,
        durationMs: start && end && end >= start ? end - start : 0,
        ok,
        ...(output ? { output: output.slice(0, 2000) } : {}),
      });
      continue;
    }
    if (event.type === "step_finish") {
      const tokens = part.tokens && typeof part.tokens === "object" ? part.tokens : {};
      const reportedCost = num(part.cost);
      const deltaCost = pricing
        ? pricingForTokens(
            {
              prompt: tokens.input,
              completion: tokens.output,
              thinking: tokens.reasoning,
              cacheRead: tokens.cache?.read,
              cacheWrite: tokens.cache?.write,
            },
            pricing,
          )
        : reportedCost;
      cumulativeCost += deltaCost;
      const deltaUsage = {
        prompt: num(tokens.input),
        completion: num(tokens.output),
        thinking: num(tokens.reasoning),
        cacheRead: num(tokens.cache?.read),
        cacheWrite: num(tokens.cache?.write),
        cost: round6(deltaCost),
      };
      out.push({
        type: "model_call",
        turnId: currentTurnId,
        modelId: model,
        providerId: provider,
        tier: effort,
        ts: timestamp,
        durationMs: lastStepStart ? Math.max(0, timestamp - lastStepStart) : 0,
        deltaUsage,
        usage: deltaUsage,
        totalCostUsd: round6(cumulativeCost),
      });
      continue;
    }
    if (event.type === "text") {
      if (typeof part.text === "string" && part.text.trim()) lastText = part.text.trim();
      continue;
    }
    if (event.type === "error") {
      const message =
        typeof event.error === "string"
          ? event.error
          : String(event.error?.message ?? event.message ?? "Harness error");
      errors.push(message);
      out.push({ type: "error", message, ts: timestamp });
    }
  }

  emitSession(Date.now());
  const failure = errors[0] || (exitCode === 0 ? null : stderrTail || `Harness exited with code ${exitCode}`);
  if (failure && !errors.length) out.push({ type: "error", message: failure, ts: Date.now() });
  out.push({
    type: "result",
    ok: exitCode === 0 && !failure,
    ...(failure ? { error: failure } : {}),
    sessionId,
    modelId: model,
    providerId: provider,
    text: lastText,
    ts: Date.now(),
  });
  return out;
}

function normalizePi(rawEvents, context) {
  const { pricing, exitCode, stderrTail, model, provider, effort } = context;
  const out = [];
  let sessionId = null;
  let sessionEmitted = false;
  let currentTurnId = null;
  let turnCounter = 0;
  let cumulativeCost = 0;
  let lastText = "";
  let lastAssistantTimestamp = null;
  const toolStarts = new Map();
  const errors = [];

  const emitSession = (ts) => {
    if (sessionEmitted) return;
    sessionEmitted = true;
    out.push({
      type: "session",
      sessionId,
      modelId: model,
      providerId: provider,
      models: [model],
      ts: ts ?? Date.now(),
    });
  };

  for (const event of rawEvents) {
    if (!event || typeof event !== "object") continue;
    if (event.type === "session" && typeof event.id === "string") sessionId = event.id;
    const timestamp = num(event.timestamp) || num(event.message?.timestamp) || Date.now();
    emitSession(timestamp);
    if (event.type === "message_end" && event.message && typeof event.message === "object") {
      const message = event.message;
      if (message.role === "assistant") {
        currentTurnId = `turn-${++turnCounter}`;
        const usage = message.usage && typeof message.usage === "object" ? message.usage : {};
        const ts = num(message.timestamp) || timestamp;
        const reportedCost = num(usage.cost?.total);
        const deltaCost = pricing
          ? pricingForTokens(
              {
                prompt: usage.input,
                completion: usage.output,
                cacheRead: usage.cacheRead,
                cacheWrite: usage.cacheWrite,
              },
              pricing,
            )
          : reportedCost;
        cumulativeCost += deltaCost;
        const deltaUsage = {
          prompt: num(usage.input),
          completion: num(usage.output),
          thinking: num(usage.reasoning),
          cacheRead: num(usage.cacheRead),
          cacheWrite: num(usage.cacheWrite),
          cost: round6(deltaCost),
        };
        out.push({
          type: "model_call",
          turnId: currentTurnId,
          modelId: model,
          providerId: provider,
          tier: effort,
          ts,
          durationMs: lastAssistantTimestamp ? Math.max(0, ts - lastAssistantTimestamp) : 0,
          deltaUsage,
          usage: deltaUsage,
          totalCostUsd: round6(cumulativeCost),
        });
        lastAssistantTimestamp = ts;
        const content = Array.isArray(message.content) ? message.content : [];
        const text = content
          .filter((block) => block && block.type === "text" && typeof block.text === "string")
          .map((block) => block.text)
          .join("");
        if (text.trim()) lastText = text.trim();
        if (message.stopReason === "error") {
          const messageText = String(message.errorMessage ?? "Model error");
          errors.push(messageText);
          out.push({ type: "error", message: messageText, ts });
        }
      }
      continue;
    }
    if (event.type === "tool_execution_start") {
      toolStarts.set(event.toolCallId, {
        toolName: event.toolName,
        args: event.args && typeof event.args === "object" ? event.args : {},
        ts: timestamp,
      });
      continue;
    }
    if (event.type === "tool_execution_end") {
      const start = toolStarts.get(event.toolCallId) ?? {};
      const ok = event.isError !== true && event.result?.isError !== true;
      const result = event.result && typeof event.result === "object" ? event.result : {};
      const output = Array.isArray(result.content)
        ? result.content
            .filter((block) => block && block.type === "text" && typeof block.text === "string")
            .map((block) => block.text)
            .join("")
        : "";
      out.push({
        type: "tool_call",
        turnId: currentTurnId,
        toolCallId: event.toolCallId ?? null,
        toolName: event.toolName ?? start.toolName ?? "unknown",
        args: start.args ?? {},
        ts: timestamp,
        durationMs: num(event.durationMs),
        ok,
        ...(output ? { output: output.slice(0, 2000) } : {}),
      });
      continue;
    }
    if (event.type === "compaction_end") {
      out.push({ type: "compaction", ts: timestamp });
      continue;
    }
    if (event.type === "auto_retry_start") {
      out.push({ type: "retry", ts: timestamp });
    }
  }

  emitSession(Date.now());
  const failure = errors[0] || (exitCode === 0 ? null : stderrTail || `Harness exited with code ${exitCode}`);
  if (failure && !errors.length) out.push({ type: "error", message: failure, ts: Date.now() });
  out.push({
    type: "result",
    ok: exitCode === 0 && !failure,
    ...(failure ? { error: failure } : {}),
    sessionId,
    modelId: model,
    providerId: provider,
    text: lastText,
    ts: Date.now(),
  });
  return out;
}

export function createLineCostInspector(harness, { costLimitUsd = null, pricing = null, onDelta = null } = {}) {
  let totalCost = 0;
  return (line) => {
    if (!line.trim()) return false;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return false;
    }
    if (!event || typeof event !== "object") return false;
    let deltaCost = 0;
    if (harness === "arc") {
      if (event.type === "model_call") {
        const reportedTotal = num(event.totalCostUsd);
        const deltaCostReported = num(event.deltaUsage?.cost ?? event.usage?.cost ?? 0);
        const next = pricing
          ? reportedTotal > 0
            ? reportedTotal
            : totalCost + deltaCostReported
          : Math.max(totalCost, reportedTotal);
        deltaCost = next - totalCost;
        totalCost = next;
      }
    } else if (harness === "opencode" || harness === "kilo") {
      if (event.type === "step_finish") {
        const tokens = event.part?.tokens && typeof event.part.tokens === "object" ? event.part.tokens : {};
        deltaCost = pricing
          ? pricingForTokens(
              {
                prompt: tokens.input,
                completion: tokens.output,
                thinking: tokens.reasoning,
                cacheRead: tokens.cache?.read,
                cacheWrite: tokens.cache?.write,
              },
              pricing,
            )
          : num(event.part?.cost);
        totalCost += deltaCost;
      }
    } else if (harness === "oppi") {
      if (event.type === "message_end" && event.message?.role === "assistant") {
        const usage = event.message.usage && typeof event.message.usage === "object" ? event.message.usage : {};
        deltaCost = pricing
          ? pricingForTokens(
              {
                prompt: usage.input,
                completion: usage.output,
                cacheRead: usage.cacheRead,
                cacheWrite: usage.cacheWrite,
              },
              pricing,
            )
          : num(usage.cost?.total);
        totalCost += deltaCost;
      }
    }
    if (deltaCost !== 0) onDelta?.(deltaCost);
    return costLimitUsd !== null && costLimitUsd > 0 && totalCost >= costLimitUsd;
  };
}
