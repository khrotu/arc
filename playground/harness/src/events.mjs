function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function copyUsage(usage) {
  return {
    prompt: num(usage?.prompt),
    completion: num(usage?.completion),
    thinking: num(usage?.thinking),
    cost: num(usage?.cost),
    cacheRead: num(usage?.cacheRead),
    cacheWrite: num(usage?.cacheWrite),
    cacheReadCost: num(usage?.cacheReadCost),
    costIn: num(usage?.costIn),
    costOut: num(usage?.costOut),
  };
}

function addUsage(a, b) {
  return {
    prompt: a.prompt + b.prompt,
    completion: a.completion + b.completion,
    thinking: a.thinking + b.thinking,
    cost: a.cost + b.cost,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cacheReadCost: a.cacheReadCost + b.cacheReadCost,
    costIn: a.costIn + b.costIn,
    costOut: a.costOut + b.costOut,
  };
}

function flattenSteps(steps, out = []) {
  for (const step of steps ?? []) {
    if (!step || typeof step !== "object") continue;
    out.push(step);
    if (Array.isArray(step.children)) flattenSteps(step.children, out);
  }
  return out;
}

export class ArcEventNormalizer {
  constructor(options = {}) {
    this.providerId = options.providerId ?? null;
    this.modelId = options.modelId ?? null;
    this.emit = options.emit ?? (() => {});
    this.onCost = options.onCost ?? (() => {});
    this.maxCostUsd = options.maxCostUsd ?? null;
    this.currentModelId = options.modelId ?? null;
    this.currentProviderId = options.providerId ?? null;
    this.models = new Map();
    this.providers = new Map();
    this.currentTurnId = null;
    this.currentTurn = null;
    this.prevPerModel = {};
    this.cumulativeByModel = {};
    this.totalUsage = copyUsage({});
    this.totalCostUsd = 0;
    this.seenSteps = new Map();
    this.emittedToolSteps = new Set();
    this.sessionId = null;
    this.eventCounts = {};
  }

  _emit(event) {
    this.eventCounts[event.type] = (this.eventCounts[event.type] ?? 0) + 1;
    this.emit(event);
  }

  handle(msg) {
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      case "session/init": {
        this.sessionId = msg.sessionId ?? null;
        this.models.clear();
        this.providers.clear();
        for (const model of msg.models ?? []) {
          this.models.set(model.id, model);
          for (const ref of model.providers ?? []) this.providers.set(ref.id, ref);
        }
        this.currentModelId = msg.currentModelId || this.currentModelId;
        this.currentProviderId = this._providerFor(this.currentModelId) ?? this.currentProviderId;
        this._emit({
          type: "session",
          sessionId: this.sessionId,
          modelId: this.currentModelId,
          providerId: this.currentProviderId,
          models: [...this.models.keys()],
          ts: Date.now(),
        });
        return;
      }
      case "session/turnStart": {
        this.currentTurnId = msg.turnId ?? null;
        this.currentTurn = { turnId: msg.turnId ?? null, startTs: Date.now(), error: null };
        this._emit({ type: "turn_start", turnId: this.currentTurnId, ts: Date.now() });
        return;
      }
      case "session/usage": {
        const delta = copyUsage(msg.usage);
        const modelId = this._changedModel(msg.perModel, delta);
        const providerId = this._providerFor(modelId) ?? this.currentProviderId;
        const prior = this.cumulativeByModel[modelId] ?? copyUsage({});
        const cumulative = addUsage(prior, delta);
        this.cumulativeByModel[modelId] = cumulative;
        this.totalUsage = addUsage(this.totalUsage, delta);
        this.totalCostUsd = round6(this.totalCostUsd + delta.cost);
        this.prevPerModel = structuredCloneSafe(msg.perModel ?? {});
        this.currentModelId = modelId;
        this.currentProviderId = providerId ?? this.currentProviderId;
        const event = {
          type: "model_call",
          turnId: this.currentTurnId,
          modelId,
          providerId,
          tier: this.models.get(modelId)?.tier ?? null,
          ts: Date.now(),
          durationMs: 0,
          usage: {
            prompt: round6(cumulative.prompt),
            completion: round6(cumulative.completion),
            thinking: round6(cumulative.thinking),
            cost: round6(cumulative.cost),
            cacheRead: round6(cumulative.cacheRead),
            cacheWrite: round6(cumulative.cacheWrite),
            cacheReadCost: round6(cumulative.cacheReadCost),
            costIn: round6(cumulative.costIn),
            costOut: round6(cumulative.costOut),
          },
          deltaUsage: {
            prompt: round6(delta.prompt),
            completion: round6(delta.completion),
            thinking: round6(delta.thinking),
            cost: round6(delta.cost),
            cacheRead: round6(delta.cacheRead),
            cacheWrite: round6(delta.cacheWrite),
          },
          totalCostUsd: this.totalCostUsd,
        };
        this._emit(event);
        if (this.maxCostUsd !== null && this.totalCostUsd >= this.maxCostUsd) {
          this.onCost({ costUsd: this.totalCostUsd, limitUsd: this.maxCostUsd });
        }
        return;
      }
      case "session/message": {
        const message = msg.message;
        if (message?.role === "assistant" && message.meta?.modelId) {
          this.currentModelId = message.meta.modelId;
          this.currentProviderId = message.meta.providerId ?? this._providerFor(message.meta.modelId) ?? this.currentProviderId;
        }
        return;
      }
      case "session/steps":
      case "session/stepUpdate": {
        const incoming = msg.type === "session/steps" ? msg.steps : [msg.step];
        this._consumeSteps(incoming ?? []);
        return;
      }
      case "session/handoff": {
        this._emit({
          type: "handoff",
          ts: Date.now(),
          turnId: this.currentTurnId,
          fromModel: msg.fromModel,
          toModel: msg.toModel,
          direction: "escalate",
          reason: msg.reason ?? "",
        });
        return;
      }
      case "session/turnEnd": {
        const ok = msg.ok !== false;
        if (this.currentTurn) {
          this.currentTurn.ok = ok;
          this.currentTurn.error = msg.error ?? null;
          this.currentTurn.endTs = Date.now();
          this.currentTurn.durationMs = Math.max(0, this.currentTurn.endTs - this.currentTurn.startTs);
        }
        this._emit({
          type: "turn_end",
          turnId: msg.turnId ?? this.currentTurnId,
          ok,
          ...(msg.error ? { error: msg.error } : {}),
          ts: Date.now(),
          durationMs: this.currentTurn?.durationMs ?? 0,
        });
        return;
      }
      case "error": {
        this._emit({
          type: "error",
          ts: Date.now(),
          message: String(msg.message ?? "Unknown error"),
          ...(msg.code ? { code: msg.code } : {}),
          inReplyTo: msg.inReplyTo,
        });
        return;
      }
      case "harness/approval-decision": {
        const request = msg.request ?? {};
        this._emit({
          type: "approval",
          ts: Date.now(),
          turnId: this.currentTurnId,
          allowed: !!msg.allowed,
          kind: request.kind,
          ...(request.command ? { command: request.command } : {}),
          ...(request.description ? { description: request.description } : {}),
        });
        return;
      }
      case "session/clarification": {
        this._emit({
          type: "clarification",
          ts: Date.now(),
          id: msg.id,
          question: msg.question,
          options: msg.options ?? [],
        });
        return;
      }
      default:
        return;
    }
  }

  _consumeSteps(steps) {
    const now = Date.now();
    const flat = flattenSteps(steps);
    for (const step of flat) {
      if (!step?.id) continue;
      if (!this.seenSteps.has(step.id)) {
        this.seenSteps.set(step.id, {
          firstSeenTs: typeof step.ts === "number" ? step.ts : now,
          pending: step.pending !== false,
        });
      }
      const state = this.seenSteps.get(step.id);
      const pending = step.pending === true;
      if (pending) {
        if (!state.pending) state.pending = true;
        continue;
      }
      if (!pending && state.pending) state.pending = false;
      if (this.emittedToolSteps.has(step.id)) continue;
      const isTool = typeof step.toolName === "string" && step.toolName.length > 0;
      if (!isTool) continue;
      this.emittedToolSteps.add(step.id);
      const startTs = typeof step.ts === "number" ? step.ts : state.firstSeenTs;
      const durationMs = Math.max(0, now - startTs);
      const ok = step.type !== "error" && !step.interrupted;
      this._emit({
        type: "tool_call",
        turnId: this.currentTurnId,
        toolCallId: step.id,
        toolName: step.toolName,
        ts: now,
        durationMs,
        ok,
        ...(step.filePath ? { filePath: step.filePath } : {}),
        ...(step.output ? { output: String(step.output).slice(0, 400) } : {}),
      });
      if (step.toolName === "subagent.spawn" && ok) {
        this._emit({
          type: "subagent_spawn",
          turnId: this.currentTurnId,
          name: "subagent",
          tier: "lower",
          ts: now,
        });
      }
    }
  }

  _providerFor(modelId) {
    const model = this.models.get(modelId);
    const ref = model?.providers?.find((p) => p.id === this.currentProviderId) ?? model?.providers?.[0];
    return ref?.id ?? null;
  }

  _changedModel(perModel, delta) {
    if (!perModel || typeof perModel !== "object") return this.currentModelId ?? this.modelId ?? "unknown";
    let bestId = null;
    let bestScore = -1;
    for (const [modelId, totals] of Object.entries(perModel)) {
      const prev = this.prevPerModel[modelId] ?? {};
      const score =
        Math.abs(num(totals?.cost) - num(prev.cost)) * 1e6 +
        Math.abs(num(totals?.prompt) - num(prev.prompt)) +
        Math.abs(num(totals?.completion) - num(prev.completion));
      if (score > bestScore) {
        bestScore = score;
        bestId = modelId;
      }
    }
    if (bestScore > 0 && bestId) return bestId;
    if (delta.prompt || delta.completion || delta.cost) {
      if (Object.keys(perModel).length === 1) return Object.keys(perModel)[0];
      return this.currentModelId ?? this.modelId ?? Object.keys(perModel)[0] ?? "unknown";
    }
    return this.currentModelId ?? this.modelId ?? "unknown";
  }

  finalEvent(extra = {}) {
    return {
      type: "result",
      ok: extra.ok !== false,
      ...(extra.error ? { error: extra.error } : {}),
      sessionId: this.sessionId,
      modelId: extra.modelId ?? this.currentModelId,
      providerId: extra.providerId ?? this.currentProviderId,
      text: extra.text ?? "",
      usage: {
        prompt: round6(this.totalUsage.prompt),
        completion: round6(this.totalUsage.completion),
        thinking: round6(this.totalUsage.thinking),
        cacheRead: round6(this.totalUsage.cacheRead),
        cacheWrite: round6(this.totalUsage.cacheWrite),
        cost: this.totalCostUsd,
      },
      costUsd: this.totalCostUsd,
      ...(extra.costLimited ? { costLimited: true, stopReason: "cost_limit" } : {}),
      ts: Date.now(),
    };
  }
}

function structuredCloneSafe(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value ?? {}));
  }
}
