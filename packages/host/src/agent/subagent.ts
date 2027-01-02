import { Agent, type AgentEventSink, type AgentOptions } from "./agent.js";
import { ModelRegistry } from "../routing/registry.js";
import { CheckpointStore } from "../checkpoint/store.js";
import { pickModel, fitsModelPrice } from "../routing/router.js";
import { subagentTierFor } from "../routing/handoff.js";
import { ModeRegistry } from "../modes/index.js";
import { DEFAULT_APPROVALS } from "../approvals/index.js";
import * as tools from "./tools.js";
import type { ModelDescriptor, ModelTier } from "../protocol/protocol.js";
import type { ProcessStep, TodoItem } from "../protocol/process.js";
export interface SubagentRules {
  blockedCommands?: string[];
  requireApproval?: boolean;
}
export interface SubagentSpec {
  name: string;
  instructions: string;
  tier?: ModelTier;
  maxCostPer1mIn?: number;
  maxCostPer1mOut?: number;
  modelId?: string;
  rules?: SubagentRules;
}
export interface SubagentResult {
  ok: boolean;
  output: string;
  steps: ProcessStep[];
  todo: TodoItem[];
  model?: { id: string; label: string; remoteModel?: string };
}
export interface SubagentUsage {
  prompt: number;
  completion: number;
  cost: number;
  thinking?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheReadCost?: number;
  costIn?: number;
  costOut?: number;
  modelId?: string;
}
function primaryRemoteModel(model: ModelDescriptor): string | undefined {
  let best: { priority: number; remoteModel: string } | undefined;
  for (const ref of model.providers) {
    if (!ref.remoteModel) continue;
    if (!best || ref.priority < best.priority) best = { priority: ref.priority, remoteModel: ref.remoteModel };
  }
  return best?.remoteModel;
}
const WRAPPER_COMMANDS = new Set(["sudo", "doas", "su", "runas", "env", "nice", "timeout", "stdbuf", "unshare", "chroot", "npx", "sh", "bash", "zsh", "fish", "pwsh", "powershell", "cmd"]);
function splitFirst(s: string): { first: string; rest: string } {
  let t = s.trim();
  for (;;) {
    const m = t.match(/^([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]*)\s+/);
    if (!m) break;
    t = t.slice(m[0].length);
  }
  let first: string;
  let rest: string;
  if (t[0] === '"' || t[0] === "'") {
    const close = t.indexOf(t[0], 1);
    first = close > 0 ? t.slice(1, close) : t.slice(1);
    rest = close > 0 ? t.slice(close + 1).trim() : "";
  } else {
    first = t.split(/[\s;|&]+/)[0] ?? "";
    first = first.replace(/^["']|["']$/g, "");
    rest = first ? t.slice(t.indexOf(first) + first.length).trim() : "";
    if (t.indexOf(first) < 0) rest = "";
  }
  return { first, rest };
}
function cleanBase(first: string): string {
  return ((first.split(/[\\/]/).pop() ?? first).toLowerCase().replace(/\.exe$/, ""));
}
function stripWrapperArgs(s: string): string {
  let rest = s.replace(/^[-/]c\s+/i, "").trim();
  rest = rest.replace(/^((-[a-zA-Z]+\s+[^\s-][^\s]*|--\s+|\d[\d.]*(ms|s|m|h|d)?)\s+|(-[a-zA-Z]+|--[a-zA-Z0-9][\w-]*)(?=\s|$)\s*)+/, "").trim();
  if ((rest[0] === '"' || rest[0] === "'") && rest.length > 1) {
    const close = rest.indexOf(rest[0], 1);
    rest = (close > 0 ? rest.slice(1, close) : rest.slice(1)).trim();
  }
  return rest;
}
export function baseCommand(cmd: string): string {
  const chain = commandChain(cmd);
  return chain.length > 0 ? chain[chain.length - 1] : "";
}
export function commandSegments(cmd: string): string[] {
  const segs = cmd.split(/;|\r?\n|\|\||\||&&|&/).map((s) => s.trim()).filter(Boolean);
  const extra: string[] = [];
  for (const s of segs) {
    for (const m of s.matchAll(/\$\(([^()]*)\)/g)) {
      if (m[1].trim()) extra.push(m[1].trim());
    }
    for (const m of s.matchAll(/`([^`]*)`/g)) {
      if (m[1].trim()) extra.push(m[1].trim());
    }
  }
  return [...segs, ...extra];
}
export function commandChain(cmd: string): string[] {
  const chain: string[] = [];
  let s = cmd.trim();
  for (let depth = 0; depth < 8 && s; depth++) {
    const { first, rest } = splitFirst(s);
    if (!first) break;
    const base = cleanBase(first);
    if (!base) break;
    chain.push(base);
    if (!WRAPPER_COMMANDS.has(base)) break;
    const next = stripWrapperArgs(rest);
    if (!next || next === s) break;
    s = next;
  }
  return chain;
}
type SubagentCtx = AgentOptions["toolContext"] & {
  root: string;
  shell?: { policy: "always" | "allowlist" | "off"; allowlist: string[] };
  requestApproval?: (description: string, meta?: import("../approvals/index.js").ApproveShellMeta) => Promise<boolean>;
} & {
  approvalsConfig?: import("../approvals/index.js").ApprovalsConfig;
  sessionApprovals?: import("../approvals/index.js").SessionApprovals;
  conversationId?: string;
};
export class SubagentRunner {
  constructor(
    private registry: ModelRegistry,
    private store: CheckpointStore,
    private modeRegistry?: ModeRegistry,
  ) {}
  async run(
    spec: SubagentSpec,
    parent: ModelDescriptor,
    ctx: SubagentCtx,
    askParent?: (question: string, options: string[]) => Promise<string>,
    onStep?: (steps: ProcessStep[]) => void,
    onApprovalRequest?: (description: string) => void,
    onUsage?: (usage: SubagentUsage) => void,
  ): Promise<SubagentResult> {
    const childParent = askParent
      ? ({ askFromSubagent: (q: string, o: string[]) => askParent(q, o) } as unknown as Agent)
      : undefined;
    const tier = spec.tier ?? subagentTierFor(parent);
    const capsText = [
      spec.maxCostPer1mIn !== undefined ? `max $${spec.maxCostPer1mIn}/1M input` : "",
      spec.maxCostPer1mOut !== undefined ? `max $${spec.maxCostPer1mOut}/1M output` : "",
    ].filter(Boolean).join(", ");
    const explicit = spec.modelId ? this.registry.get(spec.modelId) : undefined;
    if (spec.modelId && !explicit) {
      return { ok: false, output: `Model '${spec.modelId}' not found.`, steps: [], todo: [] };
    }
    if (spec.modelId && explicit && !fitsModelPrice(this.registry, explicit, spec)) {
      return { ok: false, output: `Model ${explicit.label} exceeds the requested price caps (${capsText}).`, steps: [], todo: [] };
    }
    const model = spec.modelId
      ? explicit
      : pickModel(this.registry, {
        tier,
        maxCostPer1mIn: spec.maxCostPer1mIn,
        maxCostPer1mOut: spec.maxCostPer1mOut,
      });
    if (!model) {
      return { ok: false, output: `No model available for tier ${tier}${capsText ? ` (${capsText})` : ""}.`, steps: [], todo: [] };
    }
    if (!this.registry.providersFor(model.id).length) {
      return { ok: false, output: `Model ${model.label} has no enabled providers.`, steps: [], todo: [] };
    }
    const collected: ProcessStep[] = [];
    const todos: TodoItem[] = [];
    let lastError: string | undefined;
    const sink: AgentEventSink = {
      message: () => {},
      assistantDelta: () => {},
      steps: (steps) => {
        collected.length = 0;
        collected.push(...steps);
        onStep?.(steps);
      },
      turnStart: () => {},
      turnEnd: (_turnId, ok, error) => {
        if (!ok) lastError = error ?? "subagent turn failed";
      },
      usage: () => {},
      handoff: () => {},
      todo: (items) => { todos.length = 0; todos.push(...items); },
      clarification: () => {},
      done: () => {},
      error: () => {},
      compaction: () => {},
      guidance: () => {},
      timeline: () => {},
    };
    const rules = spec.rules ?? {};
    const blockedChains = (rules.blockedCommands ?? []).map((r) => commandChain(r).filter(Boolean)).filter((c) => c.length > 0);
    const needsApproval = rules.requireApproval ?? false;
    const toolContext = {
      ...ctx,
      requestApproval: async (description: string, meta?: import("../approvals/index.js").ApproveShellMeta): Promise<boolean> => {
        onApprovalRequest?.(description);
        const rawCmd = meta?.command ?? description.split("\n\n")[1] ?? "";
        const blocked = commandSegments(rawCmd).some((seg) => {
          const chain = commandChain(seg);
          return blockedChains.some((rule) =>
            rule.length === 1 ? chain.includes(rule[0]) : chain.length >= rule.length && rule.every((c, i) => chain[i] === c),
          );
        });
        if (blocked) {
          return false;
        }
        if (!ctx.requestApproval) return false;
        const prefix = needsApproval ? "Subagent requires approval" : "Subagent requested a privileged operation";
        return ctx.requestApproval(`${prefix} (${spec.name}):\n\n${description}`, meta);
      },
    };
    const baseApprovals = ctx.approvalsConfig ?? DEFAULT_APPROVALS;
    const childApprovals = {
      ...baseApprovals,
      "write.local": "ask" as const,
      "write.external": "ask" as const,
      "shell.safe": "ask" as const,
      "shell.other": "ask" as const,
      browser: "ask" as const,
      "code.execute": "ask" as const,
      subagent: "ask" as const,
      mcp: { default: "ask" as const, perServer: {} },
    };
    const modeReg = this.modeRegistry ?? new ModeRegistry(ctx.root);
    const agent = new Agent(this.registry, this.store, sink, {
      systemPrompt: `${spec.instructions}\n\nWork autonomously and verify before finishing. Return a concise report with status, findings, and files touched.`,
      enabledTools: new Set([...Object.keys(tools.tools), "subagent.askParent"]),
      workspaceRoot: ctx.root,
      mode: "code",
      modeRegistry: modeReg,
      approvalsConfig: childApprovals,
      initialSessionApprovals: ctx.sessionApprovals,
      conversationId: ctx.conversationId,
      isMain: false,
      ownerTier: tier,
      parent: childParent,
      toolContext,
      modelOverride: model,
      proxyUrl: toolContext.proxyUrl,
      proxyProvider: toolContext.proxyProvider,
    });
    await agent.send(spec.instructions);
    const usage = agent.getUsage();
    if (onUsage) {
      let prompt = 0;
      let completion = 0;
      let cost = 0;
      let thinking = 0;
      let cacheRead = 0;
      let cacheWrite = 0;
      let cacheReadCost = 0;
      let costIn = 0;
      let costOut = 0;
      for (const u of Object.values(usage)) {
        prompt += u.prompt ?? 0;
        completion += u.completion ?? 0;
        cost += u.cost ?? 0;
        thinking += u.thinking ?? 0;
        cacheRead += u.cacheRead ?? 0;
        cacheWrite += u.cacheWrite ?? 0;
        cacheReadCost += u.cacheReadCost ?? 0;
        costIn += u.costIn ?? 0;
        costOut += u.costOut ?? 0;
      }
      onUsage({ prompt, completion, cost, thinking, cacheRead, cacheWrite, cacheReadCost, costIn, costOut, modelId: model.id });
    }
    const all = agent.getMessages();
    const assistantTexts = all.filter((m) => m.role === "assistant" && m.content?.trim()).map((m) => m.content);
    let finalText = assistantTexts.length ? assistantTexts[assistantTexts.length - 1] : "";
    if (!finalText) {
      const toolOuts = all.filter((m) => m.role === "tool" && m.content?.trim()).map((m) => m.content);
      const last = toolOuts.length ? toolOuts[toolOuts.length - 1] : "";
      finalText = last ? `(no summary; last tool output)\n${last.slice(0, 2000)}` : "(subagent produced no output)";
    }
    const remoteModel = primaryRemoteModel(model);
    const modelInfo = { id: model.id, label: model.label, ...(remoteModel ? { remoteModel } : {}) };
    if (lastError) return { ok: false, output: lastError, steps: collected, todo: todos, model: modelInfo };
    return { ok: true, output: finalText, steps: collected, todo: todos, model: modelInfo };
  }
  async runBatch(
    specs: SubagentSpec[],
    parent: ModelDescriptor,
    ctx: SubagentCtx,
    askParent?: (question: string, options: string[]) => Promise<string>,
    onStep?: (steps: ProcessStep[]) => void,
    onApprovalRequest?: (description: string) => void,
    onUsage?: (usage: SubagentUsage) => void,
  ): Promise<SubagentResult[]> {
    if (specs.length > 5) throw new Error(`runBatch supports at most 5 subagents (got ${specs.length})`);
    return Promise.all(specs.map((spec) => this.run(spec, parent, ctx, askParent, onStep, onApprovalRequest, onUsage)));
  }
}