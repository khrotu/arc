import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ArcHeadlessHost, findArcRepoRoot, resolveArcExtensionBundle } from "./extension-host.mjs";
import { ArcEventNormalizer } from "./events.mjs";
import {
  bootstrapProviderModel,
  defaultDisabledTools,
  loadProfileInfo,
  profilePaths,
  providerCatalog,
  readRegistry,
  readSettingsFile,
  resolveProfileDir,
  writeSettingsFile,
} from "./config.mjs";

const VERSION = "0.1.0";

const USAGE = `Usage: arc-harness <command> [prompt] [options]

Commands:
  run [prompt...]       Run one prompt to completion through the Arc engine
  chat                  Interactive terminal chat using the Arc engine
  models                List configured models and providers
  providers             List providers known to Arc
  config [key] [value]  Read or write profile settings
  doctor                Show profile, extension, and model diagnostics
  help                  Show this help
  version               Show harness and Arc extension versions

Run options:
  -C, --workspace <dir>        Workspace root (default: current directory)
  --profile <dir>              Harness profile directory (env: ARC_HARNESS_PROFILE)
  --provider <id|kind>         Provider id or Arc provider kind (e.g. opencode-go)
  --provider-kind <kind>       Arc provider kind when the id differs
  --model <id>                 Model id to use and select as current
  --model-label <label>        Display label for a newly configured model
  --remote-model <id>          Provider-specific remote model id (default: --model)
  --tier <low|medium|high|max> Model tier (default: high)
  --context-window <n>         Context window tokens (default: 128000)
  --max-output-tokens <n>      Max output tokens (default: 8192)
  --base-url <url>             Provider API base URL
  --api-key <key>              Provider API key (repeatable; also env OPENCODE_GO_API_KEY etc.)
  --input-price <usd>          Input USD per 1M tokens
  --output-price <usd>         Output USD per 1M tokens
  --cache-read-price <usd>     Cache read USD per 1M tokens (default: input price)
  --cache-write-price <usd>    Cache write USD per 1M tokens (default: input price)
  --reasoning-effort <level>   none|minimal|low|medium|high|xhigh|max (default: high)
  --mode <slug>                Mode slug (default: code)
  --auto-approve <mode>        off|safe|allowlist|all (default: off)
  --approval-preset <preset>   readonly|safe-edit|dev|autonomous|full-trust
  --disable-tools <list>       Comma-separated tool names or prefixes to disable
  --enable-tools <list>        Comma-separated tool names or prefixes to re-enable
  --setting <key=value>        Override an Arc setting (repeatable; JSON values parsed)
  --max-steps <n>              Maximum model rounds (env ARC_MAX_MODEL_ROUNDS)
  --max-cost <usd>             Stop the run once accumulated model cost reaches USD
  --prompt <text>              Prompt text (otherwise use positional args or stdin)
  --prompt-file <file>         Read the prompt from a file
  --json                       Emit normalized JSONL events on stdout
  --verbose                    Mirror Arc logs to stderr
  -h, --help                   Show help`;

class UsageError extends Error {}

function parseScalar(raw) {
  const text = String(raw).trim();
  if (text === "") return "";
  try {
    const value = JSON.parse(text);
    if (typeof value === "object" && value !== null) return value;
    if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
    if (text.startsWith('"') || text.startsWith("[")) return value;
  } catch {}
  return text;
}

function parseArgs(argv) {
  const args = {
    command: null,
    positional: [],
    profile: null,
    workspace: null,
    provider: null,
    providerKind: null,
    model: null,
    modelLabel: null,
    remoteModel: null,
    tier: null,
    contextWindow: null,
    maxOutputTokens: null,
    baseUrl: null,
    apiKeys: [],
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
    reasoningEffort: null,
    mode: null,
    autoApprove: null,
    approvalPreset: null,
    disableTools: [],
    enableTools: [],
    settings: [],
    maxSteps: null,
    maxCost: null,
    prompt: null,
    promptFile: null,
    json: false,
    verbose: false,
    help: false,
    version: false,
  };
  const valueFlags = new Map([
    ["--profile", "profile"],
    ["--workspace", "workspace"],
    ["-C", "workspace"],
    ["--provider", "provider"],
    ["--provider-id", "provider"],
    ["--provider-kind", "providerKind"],
    ["--model", "model"],
    ["--model-label", "modelLabel"],
    ["--remote-model", "remoteModel"],
    ["--tier", "tier"],
    ["--context-window", "contextWindow"],
    ["--max-output-tokens", "maxOutputTokens"],
    ["--base-url", "baseUrl"],
    ["--input-price", "inputPrice"],
    ["--output-price", "outputPrice"],
    ["--cache-read-price", "cacheReadPrice"],
    ["--cache-write-price", "cacheWritePrice"],
    ["--reasoning-effort", "reasoningEffort"],
    ["--mode", "mode"],
    ["--auto-approve", "autoApprove"],
    ["--approval-preset", "approvalPreset"],
    ["--max-steps", "maxSteps"],
    ["--max-cost", "maxCost"],
    ["--prompt", "prompt"],
    ["--prompt-file", "promptFile"],
  ]);
  const numericFlags = new Set(["contextWindow", "maxOutputTokens", "maxSteps"]);
  const priceFlags = new Set(["inputPrice", "outputPrice", "cacheReadPrice", "cacheWritePrice", "maxCost"]);
  const commands = new Set(["run", "chat", "models", "providers", "config", "doctor", "help", "version"]);
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i];
    if (!args.command && !token.startsWith("-") && commands.has(token)) {
      args.command = token;
      continue;
    }
    if (token === "-h" || token === "--help") {
      args.help = true;
      continue;
    }
    if (token === "--json") {
      args.json = true;
      continue;
    }
    if (token === "--verbose" || token === "-v") {
      args.verbose = true;
      continue;
    }
    if (token === "--version") {
      args.version = true;
      continue;
    }
    let eqValue = null;
    const eq = token.indexOf("=");
    if (token.startsWith("--") && eq > 0) {
      eqValue = token.slice(eq + 1);
      token = token.slice(0, eq);
    }
    if (token === "--api-key" || token === "--setting" || token === "--disable-tools" || token === "--enable-tools" || token === "--tool-disable" || token === "--tool-enable") {
      const value = eqValue ?? argv[++i];
      if (value === undefined) throw new UsageError(`Missing value for ${token}`);
      if (token === "--api-key") args.apiKeys.push(value);
      else if (token === "--setting") args.settings.push(value);
      else {
        const names = String(value).split(",").map((s) => s.trim()).filter(Boolean);
        if (token === "--disable-tools" || token === "--tool-disable") args.disableTools.push(...names);
        else args.enableTools.push(...names);
      }
      continue;
    }
    if (valueFlags.has(token)) {
      const key = valueFlags.get(token);
      const value = eqValue ?? argv[++i];
      if (value === undefined) throw new UsageError(`Missing value for ${token}`);
      if (numericFlags.has(key)) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${token} must be a positive number`);
        args[key] = Math.floor(n);
      } else if (priceFlags.has(key)) {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) throw new UsageError(`${token} must be a non-negative number`);
        args[key] = n;
      } else {
        args[key] = value;
      }
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`Unknown option: ${token}`);
    args.positional.push(token);
  }
  if (!args.command) {
    if (args.help || args.version) args.command = args.help ? "help" : "version";
    else if (args.positional.length) args.command = "run";
    else args.command = "help";
  }
  if (args.providerKind && !args.provider) throw new UsageError("--provider-kind requires --provider");
  if (args.autoApprove && !["off", "safe", "allowlist", "all"].includes(args.autoApprove)) {
    throw new UsageError("--auto-approve must be one of: off, safe, allowlist, all");
  }
  if (args.approvalPreset && !["readonly", "safe-edit", "dev", "autonomous", "full-trust"].includes(args.approvalPreset)) {
    throw new UsageError("--approval-preset must be one of: readonly, safe-edit, dev, autonomous, full-trust");
  }
  if (args.tier && !["low", "medium", "high", "max"].includes(args.tier)) {
    throw new UsageError("--tier must be one of: low, medium, high, max");
  }
  return args;
}

function buildSettings(args, repoRoot) {
  const settings = {};
  if (args.reasoningEffort) settings["arc.reasoning.effort"] = args.reasoningEffort;
  if (args.autoApprove) settings["__harness.autoApprove"] = args.autoApprove;
  if (args.disableTools.length || args.enableTools.length) {
    const disabled = new Set(defaultDisabledTools(repoRoot));
    const enabled = new Set(args.enableTools);
    for (const item of args.disableTools) disabled.add(item);
    for (const item of enabled) disabled.delete(item);
    settings["arc.tools.disabled"] = [...disabled];
  }
  for (const entry of args.settings) {
    const idx = entry.indexOf("=");
    if (idx <= 0) throw new UsageError(`--setting expects key=value, got: ${entry}`);
    const key = entry.slice(0, idx).trim();
    const value = parseScalar(entry.slice(idx + 1));
    settings[key] = value;
  }
  delete settings["__harness.autoApprove"];
  return settings;
}

class TerminalPrompt {
  constructor() {
    this.rl = null;
  }
  get interactive() {
    return Boolean(process.stdin.isTTY);
  }
  ensure() {
    if (!this.rl) this.rl = readline.createInterface({ input, output: process.stderr });
    return this.rl;
  }
  async ask(question) {
    if (!this.interactive) return undefined;
    try {
      return (await this.ensure().question(question)).trim();
    } catch {
      return undefined;
    }
  }
  async close() {
    if (this.rl) {
      try {
        this.rl.close();
      } catch {}
      this.rl = null;
    }
  }
}

function formatTextOutput(args) {
  const assistantTextByMessage = new Map();
  const printedTextByMessage = new Map();
  const streamedIds = new Set();
  const write = (text) => {
    if (!text) return;
    output.write(text);
  };
  const flushRemainder = (id, content, finalize = false) => {
    if (typeof content !== "string" || content.length === 0) return;
    const printed = printedTextByMessage.get(id) ?? "";
    let next = content;
    let suffix = "";
    if (printed.length > 0 && next.startsWith(printed)) {
      suffix = next.slice(printed.length);
    } else if (printed.length === 0) {
      suffix = next;
    } else if (next !== printed) {
      suffix = `\n${next}`;
    }
    if (suffix) {
      write(suffix);
      printedTextByMessage.set(id, next);
    }
    if (finalize && (printed.length > 0 || suffix.length > 0)) {
      write("\n");
    }
  };
  return {
    handleHostMessage(msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "session/assistantText") {
        const id = msg.id ?? "assistant";
        const text = String(msg.text ?? "");
        assistantTextByMessage.set(id, text);
        streamedIds.add(id);
        const prev = printedTextByMessage.get(id) ?? "";
        if (text.startsWith(prev)) {
          const suffix = text.slice(prev.length);
          if (suffix) {
            write(suffix);
            printedTextByMessage.set(id, text);
          }
        } else if (text !== prev) {
          write(text);
          printedTextByMessage.set(id, text);
        }
        return;
      }
      if (msg.type === "session/message") {
        const message = msg.message;
        if (message?.role === "assistant" && typeof message.content === "string") {
          flushRemainder(message.id ?? "assistant", message.content, true);
          assistantTextByMessage.set(message.id ?? "assistant", message.content);
        }
        return;
      }
      if (msg.type === "session/steps" || msg.type === "session/stepUpdate") {
        const steps = msg.type === "session/steps" ? msg.steps ?? [] : [msg.step].filter(Boolean);
        for (const step of steps) {
          if (!step || step.pending === true) continue;
          if (args.verbose && step.toolName) {
            const ok = step.type !== "error" && !step.interrupted;
            process.stderr.write(`[tool] ${step.toolName} ${ok ? "ok" : "failed"}${step.title ? ` - ${step.title}` : ""}\n`);
          }
        }
        return;
      }
      if (msg.type === "error" && msg.message) {
        process.stderr.write(`Error: ${msg.message}\n`);
        return;
      }
      if (msg.type === "harness/approval-decision" && args.verbose) {
        process.stderr.write(`[approval] ${msg.allowed ? "allowed" : "denied"} ${msg.request?.description ?? ""}\n`);
      }
    },
    finish(host, outcome) {
      if (!outcome.text && !streamedIds.size) {
        const last = host._lastAssistantMessage?.();
        if (last?.content) write(`${last.content}\n`);
      }
      return outcome;
    },
  };
}

function normalizeOutputOptions(args) {
  return {
    provider: args.provider,
    providerKind: args.providerKind,
    model: args.model,
    modelLabel: args.modelLabel,
    remoteModel: args.remoteModel,
    tier: args.tier,
    contextWindow: args.contextWindow,
    maxOutputTokens: args.maxOutputTokens,
    baseUrl: args.baseUrl,
    apiKeys: args.apiKeys,
    inputPrice: args.inputPrice ?? undefined,
    outputPrice: args.outputPrice ?? undefined,
    cacheReadPrice: args.cacheReadPrice ?? undefined,
    cacheWritePrice: args.cacheWritePrice ?? undefined,
  };
}

async function ensureRuntime(args, repoRoot) {
  const profileDir = resolveProfileDir(args.profile);
  const workspaceRoot = path.resolve(args.workspace ?? process.cwd());
  if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
    throw new UsageError(`Workspace directory does not exist: ${workspaceRoot}`);
  }
  const hasBootstrap = Boolean(
    args.provider || args.model || args.baseUrl || args.apiKeys.length || args.inputPrice !== null ||
    args.outputPrice !== null || args.cacheReadPrice !== null || args.cacheWritePrice !== null,
  );
  let snapshot = readRegistry(profileDir);
  if (hasBootstrap) {
    const result = bootstrapProviderModel(profileDir, repoRoot, normalizeOutputOptions(args));
    snapshot = result.snapshot;
  }
  const currentModelId = snapshot.currentModelId ?? snapshot.models?.[0]?.id;
  const currentModel = snapshot.models?.find((m) => m.id === currentModelId);
  if (!currentModel) {
    throw new UsageError(`No model configured in profile ${profileDir}. Pass --provider and --model (see "arc-harness providers").`);
  }
  const providerRef = currentModel.providers?.[0];
  const provider = snapshot.providers?.find((p) => p.id === providerRef?.id);
  if (!provider) {
    throw new UsageError(`Model "${currentModel.id}" has no configured provider. Pass --provider and --model to configure one.`);
  }
  return {
    profileDir,
    workspaceRoot,
    currentModel,
    provider,
    snapshot,
    modelId: currentModel.id,
    providerId: provider.id,
  };
}

function makeApprovalHandler(args, prompter) {
  return async (request) => {
    if (args.autoApprove === "all") return true;
    if (!prompter.interactive) return false;
    const description = String(request.description ?? "Arc requests permission");
    const answer = await prompter.ask(`${description}\nAllow? [y/N] `);
    return /^(y|yes)$/i.test(answer ?? "");
  };
}

function makeDialogHandlers(args, prompter) {
  return {
    async onQuickPick(labels, options) {
      if (!prompter.interactive) return undefined;
      const title = options?.title ? `${options.title}\n` : "";
      const menu = labels.map((label, index) => `${index + 1}. ${label}`).join("\n");
      const answer = await prompter.ask(`${title}${menu}\nSelect [1-${labels.length}]: `);
      if (!answer) return undefined;
      const n = Number(answer);
      if (Number.isInteger(n) && n >= 1 && n <= labels.length) return labels[n - 1];
      return labels.find((label) => label.toLowerCase() === answer.toLowerCase());
    },
    async onInputBox(options) {
      if (!prompter.interactive) return undefined;
      const prompt = options?.prompt || options?.title || "Input";
      const value = await prompter.ask(`${prompt}${options?.placeHolder ? ` (${options.placeHolder})` : ""}: `);
      return value ?? undefined;
    },
    onDialog(level, message) {
      if (args.verbose || level === "error") process.stderr.write(`${level}: ${message}\n`);
      return undefined;
    },
  };
}

async function getPromptText(args) {
  if (args.promptFile) return fs.readFileSync(path.resolve(args.promptFile), "utf8");
  if (args.prompt !== null) return args.prompt;
  if (args.positional.length) return args.positional.join(" ");
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim()) return text;
  }
  throw new UsageError("No prompt provided. Pass a prompt, --prompt, --prompt-file, or pipe text on stdin.");
}

async function runOnce(args) {
  const repoRoot = findArcRepoRoot();
  const runtime = await ensureRuntime(args, repoRoot);
  if (args.maxSteps !== null) process.env.ARC_MAX_MODEL_ROUNDS = String(args.maxSteps);
  if (args.mode && args.mode !== "code") {
    throw new UsageError("Arc's extension harness creates agents in code mode; mode switching is available as a tool.");
  }
  const promptText = await getPromptText(args);
  const settings = buildSettings(args, repoRoot);
  const prompter = new TerminalPrompt();
  const json = args.json;
  let normalizer;
  let human = null;
  let costLimited = false;
  let stopRequested = false;
  let host;
  const emit = (event) => {
    if (json) output.write(`${JSON.stringify(event)}\n`);
  };
  const handleHostMessage = (msg) => {
    normalizer?.handle(msg);
    human?.handleHostMessage(msg);
  };
  const dialog = makeDialogHandlers(args, prompter);
  host = new ArcHeadlessHost({
    workspaceRoot: runtime.workspaceRoot,
    profileDir: runtime.profileDir,
    settings,
    onHostMessage: handleHostMessage,
    onLog: args.verbose ? (level, line) => process.stderr.write(`${line}\n`) : () => {},
    onApproval: makeApprovalHandler(args, prompter),
    onDialog: dialog.onDialog,
    onQuickPick: dialog.onQuickPick,
    onInputBox: dialog.onInputBox,
    onCommand: (id) => {
      if (args.verbose) process.stderr.write(`[command] ${id}\n`);
      return undefined;
    },
  });
  normalizer = new ArcEventNormalizer({
    providerId: runtime.providerId,
    modelId: runtime.modelId,
    emit,
    maxCostUsd: args.maxCost,
    onCost: ({ costUsd, limitUsd }) => {
      if (costLimited) return;
      costLimited = true;
      if (!stopRequested) {
        stopRequested = true;
        emit({ type: "cost_limit", ts: Date.now(), costUsd, limitUsd });
        host.shim.webview._emitFromClient({ type: "chat/stop" }).catch(() => {});
      }
    },
  });
  if (!json) human = formatTextOutput(args);
  let outcome;
  let exitCode = 0;
  try {
    await host.start({ autoApprove: args.autoApprove ?? "off", approvalPreset: args.approvalPreset ?? undefined });
    if (host.sessionInit?.currentModelId && host.sessionInit.currentModelId !== runtime.modelId) {
      await host.shim.webview._emitFromClient({ type: "model/select", modelId: runtime.modelId });
    }
    outcome = await host.sendMessage(promptText);
    if (normalizer.currentTurnId && normalizer.seenSteps.size) normalizer.handle({ type: "session/steps", steps: host.steps });
    human?.finish?.(host, outcome);
    const result = normalizer.finalEvent({
      ok: outcome.ok !== false && !costLimited,
      error: costLimited ? `Stopped at cost limit $${args.maxCost}` : outcome.error,
      text: outcome.text,
      modelId: runtime.modelId,
      providerId: runtime.providerId,
      costLimited,
    });
    emit(result);
    if (!outcome.ok && outcome.error && !json) process.stderr.write(`Error: ${outcome.error}\n`);
    exitCode = outcome.ok && !costLimited ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({ type: "error", ts: Date.now(), message });
    if (!json) process.stderr.write(`Error: ${message}\n`);
    exitCode = 1;
  } finally {
    try {
      await host.stop();
    } catch {}
    await prompter.close();
  }
  process.exitCode = exitCode;
}

async function runChat(args) {
  const repoRoot = findArcRepoRoot();
  const runtime = await ensureRuntime(args, repoRoot);
  if (args.maxSteps !== null) process.env.ARC_MAX_MODEL_ROUNDS = String(args.maxSteps);
  const settings = buildSettings(args, repoRoot);
  const prompter = new TerminalPrompt();
  const json = args.json;
  const normalizer = new ArcEventNormalizer({
    providerId: runtime.providerId,
    modelId: runtime.modelId,
    emit: (event) => {
      if (json) output.write(`${JSON.stringify(event)}\n`);
    },
    maxCostUsd: args.maxCost,
    onCost: () => {},
  });
  let host;
  const human = json ? null : formatTextOutput(args);
  const dialog = makeDialogHandlers(args, prompter);
  host = new ArcHeadlessHost({
    workspaceRoot: runtime.workspaceRoot,
    profileDir: runtime.profileDir,
    settings,
    onHostMessage: (msg) => {
      normalizer.handle(msg);
      human?.handleHostMessage(msg);
    },
    onLog: args.verbose ? (level, line) => process.stderr.write(`${line}\n`) : () => {},
    onApproval: makeApprovalHandler(args, prompter),
    onDialog: dialog.onDialog,
    onQuickPick: dialog.onQuickPick,
    onInputBox: dialog.onInputBox,
  });
  let exitCode = 0;
  try {
    await host.start({ autoApprove: args.autoApprove ?? "off", approvalPreset: args.approvalPreset ?? undefined });
    if (!json) process.stderr.write(`Arc chat with ${runtime.modelId} (${runtime.providerId}). Type /exit to quit.\n`);
    const rl = readline.createInterface({ input, output: process.stderr, terminal: Boolean(process.stdin.isTTY) });
    let closed = false;
    rl.on("close", () => {
      closed = true;
    });
    while (!closed) {
      let line;
      try {
        line = await rl.question("arc> ");
      } catch {
        break;
      }
      if (closed) break;
      const text = line.trim();
      if (!text) continue;
      if (text === "/exit" || text === "/quit") break;
      if (text === "/models") {
        for (const model of runtime.snapshot.models) {
          process.stderr.write(`${model.id === runtime.modelId ? "*" : " "} ${model.id} [${model.tier}]\n`);
        }
        continue;
      }
      const outcome = await host.sendMessage(text);
      if (!json) {
        human?.finish?.(host, outcome);
        if (!outcome.ok && outcome.error) process.stderr.write(`Error: ${outcome.error}\n`);
      } else {
        output.write(`${JSON.stringify(normalizer.finalEvent({ ok: outcome.ok !== false, text: outcome.text, error: outcome.error }))}\n`);
      }
      if (!outcome.ok) exitCode = 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!json) process.stderr.write(`Error: ${message}\n`);
    else output.write(`${JSON.stringify({ type: "error", ts: Date.now(), message })}\n`);
    exitCode = 1;
  } finally {
    try {
      await host.stop();
    } catch {}
    await prompter.close();
  }
  process.exitCode = exitCode;
}

function runModels(args) {
  const profileDir = resolveProfileDir(args.profile);
  const info = loadProfileInfo(profileDir);
  if (args.json) {
    output.write(`${JSON.stringify(info, null, 2)}\n`);
    return;
  }
  output.write(`Profile: ${info.profileDir}\n`);
  output.write(`Providers (${info.providers.length}):\n`);
  for (const provider of info.providers) {
    const keyCount = provider.apiKeyCount ?? 0;
    output.write(`  ${provider.id} kind=${provider.kind} enabled=${provider.enabled !== false} keys=${keyCount}${provider.baseUrl ? ` baseUrl=${provider.baseUrl}` : ""}\n`);
  }
  output.write(`Models (${info.models.length}):\n`);
  for (const model of info.models) {
    const current = model.id === info.currentModelId ? "*" : " ";
    const refs = (model.providers ?? []).map((p) => `${p.id}${p.remoteModel && p.remoteModel !== model.id ? `->${p.remoteModel}` : ""}`).join(",");
    output.write(` ${current} ${model.id} tier=${model.tier} ctx=${model.contextWindow} price=$${model.costPer1mIn}/$${model.costPer1mOut} ${refs}\n`);
  }
}

function runProviders(args) {
  const repoRoot = findArcRepoRoot();
  const catalog = [...providerCatalog(repoRoot).values()].sort((a, b) => a.kind.localeCompare(b.kind));
  if (args.json) {
    output.write(`${JSON.stringify(catalog, null, 2)}\n`);
    return;
  }
  for (const provider of catalog) {
    output.write(`${provider.kind}  ${provider.label}${provider.defaultBaseUrl ? `  ${provider.defaultBaseUrl}` : ""}\n`);
  }
}

function runConfig(args) {
  const profileDir = resolveProfileDir(args.profile);
  const key = args.positional[0];
  const valueRaw = args.positional.slice(1).join(" ");
  const current = readSettingsFile(profileDir);
  if (!key) {
    if (args.json) output.write(`${JSON.stringify({ profileDir, settings: current }, null, 2)}\n`);
    else output.write(`${JSON.stringify(current, null, 2)}\n`);
    return;
  }
  if (valueRaw === "") {
    const value = Object.prototype.hasOwnProperty.call(current, key) ? current[key] : undefined;
    if (args.json) output.write(`${JSON.stringify({ key, value })}\n`);
    else output.write(`${JSON.stringify(value ?? null)}\n`);
    return;
  }
  current[key] = parseScalar(valueRaw);
  writeSettingsFile(profileDir, current);
  output.write(`${key}=${JSON.stringify(current[key])}\n`);
}

function runDoctor(args) {
  const repoRoot = findArcRepoRoot();
  const ext = resolveArcExtensionBundle({ repoRoot });
  const profileDir = resolveProfileDir(args.profile);
  const info = loadProfileInfo(profileDir);
  const model = info.models.find((m) => m.id === info.currentModelId);
  const providerId = model?.providers?.[0]?.id;
  const provider = info.providers.find((p) => p.id === providerId);
  const report = {
    harnessVersion: VERSION,
    arcVersion: JSON.parse(fs.readFileSync(path.join(ext.extensionRoot, "package.json"), "utf8")).version,
    node: process.version,
    platform: process.platform,
    repoRoot,
    extensionRoot: ext.extensionRoot,
    extensionBundle: ext.bundlePath,
    profileDir,
    profilePaths: profilePaths(profileDir),
    currentModelId: info.currentModelId,
    currentProvider: provider ? { id: provider.id, kind: provider.kind, baseUrl: provider.baseUrl, enabled: provider.enabled } : null,
    models: info.models.length,
    providers: info.providers.length,
  };
  if (args.json) output.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    output.write(`arc-harness ${report.harnessVersion} (Arc ${report.arcVersion}, Node ${report.node}, ${report.platform})\n`);
    output.write(`Extension: ${report.extensionBundle}\n`);
    output.write(`Profile:   ${report.profileDir}\n`);
    output.write(`Model:     ${report.currentModelId ?? "(none)"}\n`);
    output.write(`Provider:  ${provider ? `${provider.id} (${provider.kind}) ${provider.baseUrl ?? ""}` : "(none)"}\n`);
  }
}

function runVersion() {
  try {
    const repoRoot = findArcRepoRoot();
    const ext = resolveArcExtensionBundle({ repoRoot });
    const pkg = JSON.parse(fs.readFileSync(path.join(ext.extensionRoot, "package.json"), "utf8"));
    output.write(`arc-harness ${VERSION} (Arc ${pkg.version})\n`);
  } catch {
    output.write(`arc-harness ${VERSION}\n`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
    if (args.command === "help" || args.command === "version" || args.command === "models" || args.command === "providers" || args.command === "config" || args.command === "doctor") {
      if (args.command === "help") output.write(`${USAGE}\n`);
      else if (args.command === "version") runVersion();
      else if (args.command === "models") runModels(args);
      else if (args.command === "providers") runProviders(args);
      else if (args.command === "config") runConfig(args);
      else if (args.command === "doctor") runDoctor(args);
      return;
    }
    if (args.command === "run") {
      await runOnce(args);
      return;
    }
    if (args.command === "chat") {
      await runChat(args);
      return;
    }
    throw new UsageError(`Unknown command: ${args.command}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    if (error instanceof UsageError) process.stderr.write(`${USAGE}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
