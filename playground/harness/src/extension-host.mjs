import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { createVscodeShim } from "./vscode-shim.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_ROOT = path.resolve(HERE, "..");

export function findArcRepoRoot(start = HARNESS_ROOT) {
  let current = path.resolve(start);
  for (let i = 0; i < 10; i++) {
    const pkgPath = path.join(current, "packages", "arc", "package.json");
    if (fs.existsSync(pkgPath)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error("Could not find the Arc repository root (packages/arc/package.json)");
}

export function resolveArcExtensionBundle(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : findArcRepoRoot();
  const extensionRoot = options.extensionRoot ? path.resolve(options.extensionRoot) : path.join(repoRoot, "packages", "arc");
  const candidates = [
    options.bundlePath,
    process.env.ARC_HARNESS_EXTENSION_CORE,
    path.join(extensionRoot, "dist", "extension-core.js"),
    path.join(repoRoot, "packages", "arc", "dist", "extension-core.js"),
    path.join(HARNESS_ROOT, ".build", "extension-core.js"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const abs = path.resolve(candidate);
    if (fs.existsSync(abs)) return { repoRoot, extensionRoot, bundlePath: abs };
  }
  throw new Error(
    `Arc extension bundle not found. Expected one of: ${candidates.join(", ")}. Run "pnpm build:ext" in the Arc repository first.`,
  );
}

function loadExtensionCore(bundlePath, vscodeApi) {
  const resolved = path.resolve(bundlePath);
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "vscode") return vscodeApi;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const req = createRequire(resolved);
    delete req.cache?.[resolved];
    try {
      delete createRequire(import.meta.url).cache?.[resolved];
    } catch {}
    const loaded = req(resolved);
    const core = loaded && typeof loaded.initializeCore === "function"
      ? loaded
      : loaded?.default && typeof loaded.default.initializeCore === "function"
        ? loaded.default
        : undefined;
    if (!core) throw new Error(`Arc extension bundle did not export initializeCore: ${resolved}`);
    return core;
  } finally {
    Module._load = originalLoad;
  }
}

function createWaiter() {
  const waiters = new Set();
  return {
    notify(value) {
      for (const waiter of [...waiters]) {
        if (waiter.predicate(value)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(value);
        }
      }
    },
    wait(predicate, timeoutMs, label) {
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer: undefined };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`Timed out waiting for ${label ?? "Arc host event"} after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.add(waiter);
      });
    },
  };
}

export class ArcHeadlessHost {
  constructor(options = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.profileDir = path.resolve(options.profileDir ?? defaultProfileDir());
    this.extension = resolveArcExtensionBundle(options);
    this.core = undefined;
    this.shim = undefined;
    this.started = false;
    this.stopped = false;
    this.onHostMessage = options.onHostMessage ?? (() => {});
    this.onHostMessageAsync = options.onHostMessageAsync ?? null;
    this.onLog = options.onLog ?? (() => {});
    this.approvalHandler = options.onApproval ?? null;
    this.clarificationHandler = options.onClarification ?? null;
    this.dialogHandler = options.onDialog ?? null;
    this.quickPickHandler = options.onQuickPick ?? null;
    this.inputBoxHandler = options.onInputBox ?? null;
    this.commandHandler = options.onCommand ?? null;
    this.options = options;
    this.messages = new Map();
    this.messageOrder = [];
    this.steps = [];
    this.stepStarts = new Map();
    this.usageByModel = {};
    this.initialized = undefined;
  }

  async start(options = {}) {
    if (this.started) return this;
    fs.mkdirSync(this.profileDir, { recursive: true });
    const logFile = path.join(this.profileDir, "logs", "arc-cli.log");
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const appendLog = (level, message) => {
      const line = `${new Date().toISOString()} ${level} ${message}`;
      try {
        fs.appendFileSync(logFile, `${line}\n`);
      } catch {}
      try {
        this.onLog(level, line);
      } catch {}
    };
    const output = {
      name: "Arc",
      append: (value) => appendLog("LOG", String(value)),
      appendLine: (value) => appendLog("LOG", String(value)),
      replace: (value) => appendLog("LOG", String(value)),
      clear: () => {},
      show: () => {},
      hide: () => {},
      dispose: () => {},
    };
    const waiter = createWaiter();
    const hostState = { pendingTurnEnd: null };
    const shim = createVscodeShim({
      workspaceRoot: this.workspaceRoot,
      profileDir: this.profileDir,
      extensionRoot: this.extension.extensionRoot,
      settings: options.settings ?? this.options.settings ?? {},
      output,
      onLog: (level, message) => {
        if (level !== "LOG" && level !== "append" && level !== "appendLine" && level !== "replace") {
          appendLog(level, message);
        }
      },
      onDialog: async (kind, message, items) => {
        if (this.dialogHandler) return this.dialogHandler(kind, message, items);
      },
      onCommand: (id, ...args) => this.commandHandler?.(id, ...args),
      onQuickPick: (labels, opts) => this.quickPickHandler?.(labels, opts),
      onInputBox: (opts) => this.inputBoxHandler?.(opts),
      onWebviewMessage: (msg) => {
        this._handleHostMessage(msg, waiter);
        try {
          this.onHostMessage(msg);
        } catch {}
        if (this.onHostMessageAsync) {
          Promise.resolve(this.onHostMessageAsync(msg)).catch(() => {});
        }
        waiter.notify(msg);
      },
    });
    this.shim = shim;
    this.core = loadExtensionCore(this.extension.bundlePath, shim.api);
    this.core.initializeCore(shim.context, shim.output);
    await this.core.resolveSidebarView(shim.webviewView);
    this.started = true;
    const initPromise = waiter.wait((msg) => msg?.type === "session/init", 30_000, "session/init");
    await shim.webview._emitFromClient({ type: "ready" });
    const init = await initPromise;
    this.sessionInit = init;
    const approvalPreset = options.approvalPreset ?? this.options.approvalPreset;
    if (approvalPreset) {
      await shim.webview._emitFromClient({ type: "approval/setPreset", preset: approvalPreset });
    }
    const autoApprove = options.autoApprove ?? this.options.autoApprove;
    if (autoApprove) {
      await shim.webview._emitFromClient({ type: "autoApprove/set", mode: autoApprove });
    }
    return this;
  }

  _handleHostMessage(msg, waiter) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "approval/request") {
      Promise.resolve(this.approvalHandler ? this.approvalHandler(msg) : false)
        .then((decision) => {
          const allowed = typeof decision === "boolean" ? decision : !!decision?.allowed;
          const rememberCommand = typeof decision === "object" && decision ? decision.rememberCommand : undefined;
          const rememberPrefix = typeof decision === "object" && decision ? decision.rememberPrefix : undefined;
          return this.shim.webview._emitFromClient({
            type: "approval/response",
            id: msg.id,
            allowed,
            ...(rememberCommand ? { rememberCommand } : {}),
            ...(rememberPrefix ? { rememberPrefix } : {}),
          }).then(() => {
            this.onHostMessage({ type: "harness/approval-decision", request: msg, allowed });
          });
        })
        .catch(() => {});
      return;
    }
    if (msg.type === "session/message" && msg.message && typeof msg.message === "object") {
      const message = msg.message;
      this.messages.set(message.id, message);
      if (!this.messageOrder.includes(message.id)) this.messageOrder.push(message.id);
      return;
    }
    if (msg.type === "session/assistantText") return;
    if (msg.type === "session/steps" && Array.isArray(msg.steps)) {
      this._mergeSteps(msg.steps);
      return;
    }
    if (msg.type === "session/stepUpdate" && msg.step) {
      this._mergeSteps([msg.step]);
      return;
    }
    if (msg.type === "session/clarification" && this.clarificationHandler) {
      Promise.resolve(this.clarificationHandler(msg.question ?? "", msg.options ?? []))
        .then((answer) => this.shim.webview._emitFromClient({ type: "chat/answerClarification", id: msg.id, answer: String(answer ?? "") }))
        .catch(() => {});
    }
  }

  _mergeSteps(steps) {
    const now = Date.now();
    const byId = new Map(this.steps.map((s) => [s.id, s]));
    for (const step of steps) {
      if (!step || !step.id) continue;
      if (!this.stepStarts.has(step.id)) this.stepStarts.set(step.id, step.ts ?? now);
      byId.set(step.id, step);
    }
    // Keep incoming order when replacing the full list, otherwise append new steps.
    if (steps.length === this.steps.length || steps.length > 1) {
      const ordered = [];
      const seen = new Set();
      for (const step of steps) {
        if (!step?.id || seen.has(step.id)) continue;
        seen.add(step.id);
        ordered.push(byId.get(step.id));
      }
      for (const step of this.steps) {
        if (!seen.has(step.id)) ordered.push(byId.get(step.id));
      }
      this.steps = ordered;
    } else {
      const step = steps[0];
      if (!this.steps.some((s) => s.id === step.id)) this.steps.push(step);
    }
  }

  async sendMessage(text, options = {}) {
    if (!this.started) await this.start();
    const shim = this.shim;
    let turnResult = null;
    const recordTurnEnd = (msg) => {
      if (msg?.type === "session/turnEnd") turnResult = msg;
    };
    // Observe the turn result without replacing the external listener.
    const previousHandler = this.onHostMessage;
    this.onHostMessage = (msg) => {
      recordTurnEnd(msg);
      try {
        previousHandler?.(msg);
      } catch {}
    };
    try {
      await shim.webview._emitFromClient({
        type: "chat/send",
        text,
        ...(options.attachments ? { attachments: options.attachments } : {}),
        ...(options.images ? { images: options.images } : {}),
        ...(options.modelId ? { modelId: options.modelId } : {}),
      });
    } finally {
      this.onHostMessage = previousHandler;
    }
    const lastAssistant = this._lastAssistantMessage();
    return {
      ok: turnResult ? turnResult.ok !== false : true,
      error: turnResult?.error,
      text: lastAssistant?.content ?? "",
      message: lastAssistant,
      messages: this.messageOrder.map((id) => this.messages.get(id)).filter(Boolean),
      steps: this.steps.slice(),
    };
  }

  _lastAssistantMessage() {
    for (let i = this.messageOrder.length - 1; i >= 0; i--) {
      const m = this.messages.get(this.messageOrder[i]);
      if (m?.role === "assistant" && typeof m.content === "string" && m.content.trim()) return m;
    }
    for (let i = this.messageOrder.length - 1; i >= 0; i--) {
      const m = this.messages.get(this.messageOrder[i]);
      if (m?.role === "assistant" && typeof m.content === "string") return m;
    }
    return undefined;
  }

  async stop() {
    if (!this.core || this.stopped) return;
    this.stopped = true;
    try {
      await this.core.deactivateCore();
    } catch {}
    try {
      for (const d of this.shim?.context?.subscriptions ?? []) {
        try {
          d?.dispose?.();
        } catch {}
      }
    } catch {}
  }
}

export function defaultProfileDir() {
  return process.env.ARC_HARNESS_PROFILE || path.join(os.homedir(), ".arc", "harness");
}
