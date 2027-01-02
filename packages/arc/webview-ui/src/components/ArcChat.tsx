import { lazy, Suspense, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, MouseEvent as ReactMouseEvent } from "react";
import { Settings, Plus, Trash2, Pencil, FoldVertical, PanelLeftClose, PanelLeft, ShieldCheck, ShieldOff, ShieldHalf, Search, ArrowLeft, Undo2, X, Check, ListChecks, ChevronDown, ChevronRight, Terminal, Paperclip, Copy, ClipboardList, Diff, GitFork, Info } from "./icons";
import { TodoList, type TodoItemUI } from "./TodoList";
import { Expand } from "./anim";
import ArcProcessUI, { type ProcessStep } from "./AgentProcess";
import Composer from "./Composer";
import { AUTO_MODEL_ID } from "./ModelPicker";
import type { Effort } from "./EffortPicker";
import { isEffort } from "./EffortPicker";
import type { ModelDescriptor, TurnUsage, ChatMessage, ProviderSummary, ProviderKind, QueuedPrompt, ApprovalRequest, ComposerDraft, SettingsTarget } from "@arc/host/protocol";
import { renderMarkdown } from "../util/markdown";
import { applyFonts } from "../fonts";
import type { RpcClient } from "../rpc";
import { useArcLogo, swapOnError } from "../hooks/useArcLogo";
const ConversationSearch = lazy(() => import("./ConversationSearch"));
const AUTO_APPROVE_LABELS: Record<"off" | "safe" | "allowlist" | "all", string> = { off: "Always ask", safe: "Safelist", allowlist: "Allowlist", all: "Allow everything" };
const SettingsModal = lazy(() => import("./SettingsView"));
const AUTO_CONFIRM_CONFIDENCE = 0.45;
type ChatMeta = { id: string; title: string; updatedAt: number; cost: number; isActive: boolean };
type Props = {
  client: RpcClient;
  monoLogo: string;
  prideLogo: string;
  monoLogoText: string;
  prideActive: boolean;
  toolTreeMode: "auto" | "collapsed";
  variant: "sidebar" | "fullscreen";
  version: string;
  providerCatalog: { kind: ProviderKind; label: string; tags: string[]; defaultBaseUrl?: string }[];
  toolCatalog: { name: string; category: string; description: string }[];
};
type TodoEntry = NonNullable<ProcessStep["todos"]>[number];
function ActivityMark() {
  return (
    <svg className="arc-activity" width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M1 13C5 5 15 10 14 2" />
      <path d="M4 15C7 9 18 12 17 2" />
    </svg>
  );
}
const DEFAULT_RENDER_WINDOW = 400;
const RENDER_WINDOW_STEP = 500;
function fmtMoney(cost = 0): string {
  if (cost > 0 && cost < 0.0001) return "<$0.0001";
  const digits = cost === 0 || cost >= 1 ? 2 : cost < 0.01 ? 4 : 3;
  return `$${cost.toFixed(digits)}`;
}
function hasOpenTodos(items: TodoItemUI[]): boolean {
  return items.some((t) => (t.state !== "done" && t.state !== "skipped") || (!!t.children && hasOpenTodos(t.children)));
}
const errorHints: Record<string, string> = {
  auth: "Check your provider credentials.",
  rate_limit: "The provider reached its rate limit. Wait a moment before continuing.",
  network: "Connection lost. Check your network before continuing.",
  timeout: "The provider took too long to respond.",
  malformed: "Arc couldn't read the provider's response.",
};
function formatTurnDuration(ms: number): string {
  const totalSecs = Math.max(1, Math.round(ms / 1000));
  if (totalSecs < 60) return `${totalSecs}s`;
  if (totalSecs < 3600) {
    const m = Math.floor(totalSecs / 60);
    const s = totalSecs % 60;
    return s === 0 ? `${m}m` : `${m}m, ${s}s`;
  }
  const h = Math.floor(totalSecs / 3600);
  const rem = totalSecs % 3600;
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  const parts = [`${h}h`];
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(", ");
}
function countTurnTools(steps: ProcessStep[]): number {
  let n = 0;
  const visit = (s: ProcessStep): void => {
    if (s.type === "tool") n += 1;
    for (const c of s.children ?? []) visit(c);
  };
  for (const s of steps) visit(s);
  return n;
}
function TurnSummary({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="arc-proc-group arc-turn-summary">
      <button className={`arc-proc-group-toggle${open ? " is-open" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="arc-proc-group-icon-wrap">
          <ChevronRight size={14} className="arc-proc-group-icon-chevron" style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }} />
          <Terminal size={13} className="arc-proc-group-icon" />
        </span>
        <span className="arc-proc-group-title">{title}</span>
      </button>
      <Expand open={open}>
        <div className="arc-proc-children">
          <span className="arc-proc-treeline" />
          {children}
        </div>
      </Expand>
    </div>
  );
}
type TurnStat = {
  startTs: number;
  firstTokenTs?: number;
  endTs?: number;
  prompt: number;
  completion: number;
  thinking: number;
  cost: number;
  costIn?: number;
  costOut?: number;
};
const emptyTurnStat = (startTs: number): TurnStat => ({ startTs, prompt: 0, completion: 0, thinking: 0, cost: 0 });
function addTurnUsage(prev: TurnStat, u: TurnUsage): TurnStat {
  return {
    ...prev,
    prompt: prev.prompt + (u.prompt ?? 0),
    completion: prev.completion + (u.completion ?? 0),
    thinking: prev.thinking + (u.thinking ?? 0),
    cost: prev.cost + (u.cost ?? 0),
    costIn: (prev.costIn ?? 0) + (u.costIn ?? 0),
    costOut: (prev.costOut ?? 0) + (u.costOut ?? 0),
  };
}
function flattenToolSteps(steps: ProcessStep[]): ProcessStep[] {
  const out: ProcessStep[] = [];
  const visit = (s: ProcessStep): void => {
    out.push(s);
    for (const c of s.children ?? []) visit(c);
  };
  for (const s of steps) visit(s);
  return out;
}
function buildTurnTraceText(userContent: string, assistantContents: string[], steps: ProcessStep[]): string {
  const lines: string[] = [];
  if (userContent.trim()) {
    lines.push("User:", userContent.trim(), "");
  }
  const flat = flattenToolSteps(steps);
  const toolSteps = flat.filter((s) => s.type === "tool" || s.type === "handoff");
  for (const s of toolSteps) {
    const label = s.title || s.toolName || "tool";
    lines.push(`Tool: ${label}${s.toolName ? ` (${s.toolName})` : ""}`);
    if (s.command) lines.push(`Command: ${s.command}`);
    if (s.content) lines.push(`Input: ${s.content.slice(0, 2000)}`);
    if (s.output) lines.push(`Result: ${s.output.slice(0, 8000)}`);
    lines.push("");
  }
  const nonFinal = assistantContents.slice(0, -1).filter((c) => c.trim());
  for (const c of nonFinal) {
    lines.push("Assistant:", c.trim(), "");
  }
  const final = assistantContents.length ? assistantContents[assistantContents.length - 1] : "";
  if (final.trim()) {
    lines.push("Final response:", final.trim());
  }
  return lines.join("\n").trim();
}
function TurnActions({ messageId, finalContent, traceText, diffs, turnStartTs, turnEndTs, hasFileActivity, stat, client }: {
  messageId: string;
  finalContent: string;
  traceText: string;
  diffs: { path: string; hunks: import("./AgentProcess").DiffHunk[]; afterHunks?: import("./AgentProcess").DiffHunk[] }[];
  turnStartTs: number;
  turnEndTs: number;
  hasFileActivity: boolean;
  stat?: TurnStat;
  client: RpcClient;
}) {
  const [tipOpen, setTipOpen] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  useEffect(() => () => { if (flashTimer.current != null) window.clearTimeout(flashTimer.current); }, []);
  const flagFlash = (kind: string, ms = 1200) => {
    setFlash(kind);
    if (flashTimer.current != null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), ms);
  };
  const copyText = (kind: string, text: string) => {
    const done = () => flagFlash(kind, 1400);
    try {
      const p = navigator.clipboard?.writeText(text);
      if (p && typeof p.then === "function") p.then(done, () => flagFlash(`${kind}-failed`));
      else done();
    } catch {
      flagFlash(`${kind}-failed`);
    }
  };
  const fmtTokLocal = (n: number | undefined) => {
    const v = n ?? 0;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  };
  const hasUsage = !!stat && (stat.prompt > 0 || stat.completion > 0 || stat.cost > 0);
  const tps = (() => {
    if (!stat || !hasUsage || !stat.firstTokenTs || !stat.endTs || stat.completion <= 0) return null;
    const secs = (stat.endTs - stat.firstTokenTs) / 1000;
    if (!(secs > 0)) return null;
    return stat.completion / secs;
  })();
  const ttft = stat?.firstTokenTs != null && stat ? Math.max(0, stat.firstTokenTs - stat.startTs) : null;
  const fmtTtft = (ms: number | null) => {
    if (ms == null) return "—";
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
    if (s < 3600) {
      const m = Math.floor(s / 60);
      const r = Math.round(s % 60);
      return r === 0 ? `${m}m` : `${m}m, ${r}s`;
    }
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m === 0 ? `${h}h` : `${h}h, ${m}m`;
  };
  return (
    <div className="arc-turn-actions" role="toolbar" aria-label="Turn actions">
      <button className={`arc-iconbtn arc-turn-action${flash === "response" ? " is-done" : ""}`} style={{ width: 22, height: 22 }} title={flash === "response" ? "Copied" : "Copy response"} onClick={() => copyText("response", finalContent)}>
        {flash === "response" ? <Check size={14} strokeWidth={2.25} /> : <Copy size={14} />}
      </button>
      <button className={`arc-iconbtn arc-turn-action${flash === "trace" ? " is-done" : ""}`} style={{ width: 22, height: 22 }} title={flash === "trace" ? "Copied" : "Copy turn trace"} onClick={() => copyText("trace", traceText)}>
        {flash === "trace" ? <Check size={14} strokeWidth={2.25} /> : <ClipboardList size={14} strokeWidth={1.75} />}
      </button>
      <button className={`arc-iconbtn arc-turn-action${flash === "diff" ? " is-done" : ""}`} style={{ width: 22, height: 22 }} title={diffs.length || hasFileActivity ? "Open diff" : "No diffs in this turn"} disabled={!diffs.length && !hasFileActivity} onClick={() => {
        flagFlash("diff", 800);
        client.send({ type: "ui/openTurnDiff", startTs: turnStartTs, endTs: turnEndTs });
      }}>
        <Diff size={14} strokeWidth={1.75} />
      </button>
      <button className={`arc-iconbtn arc-turn-action${flash === "fork" ? " is-done" : ""}`} style={{ width: 22, height: 22 }} title="Fork session" onClick={() => { flagFlash("fork", 800); client.send({ type: "chat/fork", messageId }); }}>
        <GitFork size={14} strokeWidth={1.75} />
      </button>
      <span className="arc-turn-actions-sep" aria-hidden="true" />
      <span className="arc-turn-info-group" tabIndex={0} onFocus={() => setTipOpen(true)} onBlur={() => setTipOpen(false)} onMouseEnter={() => setTipOpen(true)} onMouseLeave={() => setTipOpen(false)}>
        <span className="arc-turn-info-icon" role="img" aria-label="Turn stats">
          <Info size={13} />
        </span>
        {tipOpen && (
          <div className="arc-ctx-tooltip arc-turn-tooltip" role="status">
            <div className="arc-ctx-tip-row"><span>TPS</span><span>{tps != null ? `${tps.toFixed(1)} tok/s` : "—"}</span></div>
            <div className="arc-ctx-tip-row"><span>TTFT</span><span>{fmtTtft(ttft)}</span></div>
            <div className="arc-ctx-tip-row"><span>Cost</span><span>{hasUsage ? fmtMoney(stat?.cost) : "—"}</span></div>
            <div className="arc-ctx-tip-row"><span>Tokens</span><span>{hasUsage ? `${fmtTokLocal(stat?.prompt)} in / ${fmtTokLocal(stat?.completion)} out` : "—"}</span></div>
          </div>
        )}
      </span>
    </div>
  );
}
export default function ArcChat({ client, monoLogo, prideLogo, monoLogoText, prideActive, toolTreeMode, variant, version, providerCatalog, toolCatalog }: Props) {
  const [prideModeLive, setPrideModeLive] = useState<"always" | "june" | "never" | null>(null);
  const effectivePride = prideModeLive === "always" ? true : prideModeLive === "never" ? false : prideModeLive === "june" ? new Date().getUTCMonth() === 5 : prideActive;
  const logoUri = useArcLogo(monoLogo, prideLogo, effectivePride);
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [steps, setSteps] = useState<ProcessStep[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [preparing, setPreparing] = useState<string>();
  const [streaming, setStreaming] = useState<{ id: string; text: string; ts?: number } | null>(null);
  const [liveTodos, setLiveTodos] = useState<TodoEntry[] | null>(null);
  const attentionRef = useRef({ enabled: false, volume: 70, completion: true, approval: true, error: true, sound: "beep" as "beep" | "system" | "pop" });
  const playAttention = useCallback((kind: "done" | "approval" | "error") => {
    const a = attentionRef.current;
    if (!a.enabled) return;
    if (a.sound === "system") { client.send({ type: "attention/sound", event: kind }); return; }
    try {
      const Ctx = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const pop = a.sound === "pop";
      const dur = pop ? 0.09 : kind === "done" ? 0.12 : kind === "approval" ? 0.2 : 0.25;
      const base = kind === "done" ? 880 : kind === "approval" ? 440 : 220;
      const freq = pop ? (kind === "done" ? 560 : kind === "approval" ? 470 : 360) : base;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      if (pop) osc.frequency.exponentialRampToValueAtTime(Math.max(80, freq * 0.28), ctx.currentTime + dur);
      gain.gain.setValueAtTime(0.07 * (a.volume / 70), ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.onended = () => {
        try { void ctx.close().catch(() => {}); } catch { }
      };
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch { }
  }, [client]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.innerWidth < 600);
  const [showSidebarList, setShowSidebarList] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [clarification, setClarification] = useState<{ id: string; question: string; options: string[] } | null>(null);
  const [ctxStats, setCtxStats] = useState<{ usedPct: number; tokens: number; window: number; cost: number; inputTokens?: number; cacheRead?: number; cacheWrite?: number; cacheReadCost?: number; completionTokens?: number; costIn?: number; costOut?: number } | null>(null);
  const [groupSummaryMode, setGroupSummaryMode] = useState<"count" | "tools" | "ai">("count");
  const [turnSummaryEnabled, setTurnSummaryEnabled] = useState(false);
  const [turnStats, setTurnStats] = useState<Record<string, TurnStat>>({});
  const activeTurnUserIdRef = useRef<string | null>(null);
  const turnStartedUidsRef = useRef<Set<string>>(new Set());
  const [logoVisible, setLogoVisible] = useState(true);
  const [toolTreeLive, setToolTreeLive] = useState<"auto" | "collapsed">(toolTreeMode);
  useEffect(() => { setToolTreeLive(toolTreeMode); }, [toolTreeMode]);
  const pendingToolSummaries = useRef(new Map<string, (text: string) => void>());
  const [models, setModels] = useState<ModelDescriptor[]>([]);
  const [currentModel, setCurrentModel] = useState<string>("");
  const [modes, setModes] = useState<{ slug: string; description: string; source?: string }[]>([]);
  const [currentMode, setCurrentMode] = useState<string>("code");
  const [pendingAttachment, setPendingAttachment] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(true);
  const [lastTurnError, setLastTurnError] = useState<{ message: string; code?: string } | null>(null);
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [turnStopped, setTurnStopped] = useState(false);
  const stopRequestedRef = useRef(false);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [settings, setSettings] = useState<{ tab?: SettingsTarget } | null>(null);
  const setChatInert = useCallback((el: HTMLElement | null) => {
    if (el) el.inert = !!settings;
  }, [settings]);
  const [showUpdate, setShowUpdate] = useState<{ version: string; url: string } | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [serverStates, setServerStates] = useState<Record<string, { running: boolean; pid?: number; error?: string; starting?: boolean }>>({});
  const [approvalQueue, setApprovalQueue] = useState<ApprovalRequest[]>([]);
  const [approvalMenuOpen, setApprovalMenuOpen] = useState(false);
  const [queuedMessage, setQueuedMessage] = useState<QueuedPrompt | null>(null);
  const [draft, setDraft] = useState<Partial<ComposerDraft>>({});
  const changeDraft = useCallback((patch: Partial<ComposerDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    if (sessionIdRef.current) client.send({ type: "chat/draft", chatId: sessionIdRef.current, patch });
  }, [client]);
  const [revertAttachments, setRevertAttachments] = useState<{ uri: string; preview?: string }[] | null>(null);
  const [revertImages, setRevertImages] = useState<string[] | null>(null);
  const [prefillText, setPrefillText] = useState<string | null>(null);
  const [prefillSeq, setPrefillSeq] = useState(0);
  const [polishLevel, setPolishLevel] = useState<"off" | "basic" | "polish">("off");
  const [polishing, setPolishing] = useState(false);
  const [polishPending, setPolishPending] = useState<{ original: string; polished: string } | null>(null);
  const [routing, setRouting] = useState(false);
  const [routePending, setRoutePending] = useState<{ original: string; modelId: string; modelLabel: string; domain?: string; confidence?: number } | null>(null);
  const routeRef = useRef<{ text: string; attachments?: { uri: string; preview?: string }[]; images?: string[] } | null>(null);
  const autoRouteRef = useRef(false);
  const [autoApproveMode, setAutoApproveModeState] = useState<"off" | "safe" | "allowlist" | "all">("off");
  const [reasoningEffort, setReasoningEffort] = useState<Effort>("high");
  const [chatLoading, setChatLoading] = useState(false);
  const [renderWindow, setRenderWindow] = useState(DEFAULT_RENDER_WINDOW);
  const renderWindowRef = useRef(DEFAULT_RENDER_WINDOW);
  renderWindowRef.current = renderWindow;
  const totalTimelineRef = useRef(0);
  const loadMoreScrollRef = useRef<{ h: number; top: number } | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const pendingTextRef = useRef<{ id: string; text: string; ts?: number } | null>(null);
  const fontSyncTimer = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const sessionIdRef = useRef<string>("");
  const stopSeqRef = useRef(0);
  const cancelStreamFlush = () => {
    if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    pendingTextRef.current = null;
  };
  useEffect(() => {
    void Promise.all([
      client.request<boolean>("arc.attention.enabled"),
      client.request<number>("arc.attention.volume"),
      client.request<boolean>("arc.attention.completion"),
      client.request<boolean>("arc.attention.approval"),
      client.request<boolean>("arc.attention.error"),
      client.request<string>("arc.attention.sound"),
      client.request<string>("arc.promptPolish"),
      client.request<boolean>("arc.router.autoRoute"),
    ]).then(([enabled, volume, completion, approval, error, attentionSound, promptPolish, autoRoute]) => {
      attentionRef.current = {
        enabled: enabled === true,
        volume: typeof volume === "number" ? volume : 70,
        completion: completion !== false,
        approval: approval !== false,
        error: error !== false,
        sound: attentionSound === "system" || attentionSound === "pop" ? attentionSound : "beep",
      };
      setPolishLevel(promptPolish === "basic" || promptPolish === "polish" ? promptPolish : "off");
      autoRouteRef.current = autoRoute === true;
    });
    const off = client.on((e) => {
      if (e.type !== "session/init" && "sessionId" in e && e.sessionId && sessionIdRef.current && e.sessionId !== sessionIdRef.current) return;
      switch (e.type) {
        case "session/init":
          sessionIdRef.current = e.chatId ?? e.sessionId;
          if (e.chatId) setActiveId(e.chatId);
          if (Array.isArray(e.models)) setModels(e.models);
          if (e.currentModelId) setCurrentModel(e.currentModelId);
          if (Array.isArray(e.modes) && e.modes.length) {
            setModes(e.modes);
            if (typeof e.currentMode === "string" && e.modes.some((m: { slug: string }) => m?.slug === e.currentMode)) {
              setCurrentMode(e.currentMode);
            }
          }
          if (e.reasoningEffort && isEffort(e.reasoningEffort)) setReasoningEffort(e.reasoningEffort);
          break;
        case "mode/current": setCurrentMode(e.mode); break;
        case "session/preparing": setPreparing(e.text); break;
        case "session/draft":
          setDraft((prev) => ({ ...prev, ...e.patch }));
          setRouting(false);
          setRoutePending(null);
          setPolishing(false);
          setPolishPending(null);
          routeRef.current = null;
          break;
        case "session/queue": setQueuedMessage(e.queued ?? null); break;
        case "session/answered": setClarification((q) => q?.id === e.id ? null : q); break;
        case "approval/resolved":
          setApprovalQueue((q) => q.filter((a) => a.id !== e.id));
          setApprovalMenuOpen(false);
          break;
        case "mode/list":
          if (Array.isArray(e.modes) && e.modes.length) {
            setModes(e.modes);
            setCurrentMode((prev) => (prev && e.modes.some((m: { slug: string }) => m?.slug === prev) ? prev : e.modes[0].slug));
          }
          break;
        case "chat/list": if (Array.isArray(e.chats)) setChats(e.chats); break;
        case "chat/current":
          cancelStreamFlush();
          sessionIdRef.current = e.chatId;
          activeTurnUserIdRef.current = null;
          turnStartedUidsRef.current.clear();
          setTurnStats({});
          setActiveId(e.chatId);
          setDraft({});
          setPreparing(undefined);
          setCtxStats(null);
          atBottomRef.current = true;
          setShowOnboarding(true);
          setSteps([]);
          setMessages([]);
          setStreaming(null);
          setLiveTodos(null);
          setLastTurnError(null);
          setTurnStopped(false);
          setErrorExpanded(false);
          stopRequestedRef.current = false;
          setQueuedMessage(null);
          setPendingAttachment(null);
          setPrefillText(null);
          setRevertAttachments(null);
          setRevertImages(null);
          setPolishing(false);
          setPolishPending(null);
          setRoutePending(null);
          setRouting(false);
          routeRef.current = null;
          setStopping(false);
          setShowSidebarList(false);
          setApprovalQueue([]);
          setApprovalMenuOpen(false);
          setClarification(null);
          setChatLoading(true);
          setRenderWindow(DEFAULT_RENDER_WINDOW);
          break;
        case "session/assistantText":
          {
            const uid = activeTurnUserIdRef.current;
            if (uid && turnStartedUidsRef.current.has(uid)) {
              setTurnStats((prev) => {
                const cur = prev[uid] ?? emptyTurnStat(Date.now());
                if (cur.firstTokenTs != null) return prev;
                return { ...prev, [uid]: { ...cur, firstTokenTs: Date.now() } };
              });
            }
          }
          pendingTextRef.current = { id: e.id, text: e.text, ts: e.ts };
          if (rafRef.current == null) {
            rafRef.current = requestAnimationFrame(() => {
              rafRef.current = null;
              const p = pendingTextRef.current;
              if (p) setStreaming((s) => ({ ...p, ts: p.ts ?? s?.ts ?? Date.now() }));
            });
          }
          break;
        case "session/message":
          if (e.message.role === "user") {
            setPreparing(undefined);
            activeTurnUserIdRef.current = e.message.id;
            setTurnStats((prev) => {
              if (prev[e.message.id]) return prev;
              return { ...prev, [e.message.id]: emptyTurnStat(e.message.ts ?? Date.now()) };
            });
          }
          if (e.message.role === "assistant") {
            cancelStreamFlush();
            setStreaming((s) => (s && (s.id === e.message.id || s.id === "pending") ? null : s));
            if (e.message.toolCalls?.length) {
              setStreaming({ id: "pending", text: "" });
            }
          }
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === e.message.id);
            if (idx >= 0) {
              const next = prev.slice();
              next[idx] = e.message;
              return next;
            }
            return [...prev, e.message];
          });
          break;
        case "session/steps": {
          setSteps(e.steps);
          const uid = activeTurnUserIdRef.current;
          if (uid && turnStartedUidsRef.current.has(uid)) {
            setTurnStats((prev) => {
              const cur = prev[uid];
              if (!cur || cur.firstTokenTs != null) return prev;
              if (!e.steps.some((s) => (s.ts ?? 0) >= cur.startTs)) return prev;
              return { ...prev, [uid]: { ...cur, firstTokenTs: Date.now() } };
            });
          }
          break;
        }
        case "session/stepUpdate":
          setSteps((prev) => {
            const idx = prev.findIndex((s) => s.id === e.step.id);
            if (idx < 0) return [...prev, e.step];
            const next = prev.slice();
            next[idx] = e.step;
            return next;
          });
          break;
        case "session/replaceState":
          cancelStreamFlush();
          setLiveTodos(e.live?.todos ?? null);
          if (e.live) {
            setPreparing(e.live.preparing);
            setDraft(e.live.draft ?? {});
            setStreaming(e.live.turnId ? e.live.partial ?? { id: "pending", text: "" } : null);
            setApprovalQueue(e.live.approvals);
            setClarification(e.live.question ?? null);
            setQueuedMessage(e.live.queued ?? null);
            setTurnStopped(!!e.live.stopped);
            setLastTurnError(e.live.error ?? null);
          }
          setMessages(e.messages);
          setSteps(e.steps);
          if (e.turnStats) setTurnStats({ ...e.turnStats });
          else setTurnStats({});
          {
            let lastUser: string | null = null;
            for (const m of (e.messages ?? []) as ChatMessage[]) {
              if ((m as ChatMessage).role === "user") lastUser = (m as ChatMessage).id;
            }
            activeTurnUserIdRef.current = lastUser;
            if (lastUser && e.live?.turnId) turnStartedUidsRef.current.add(lastUser);
          }
          setChatLoading(false);
          if (e.loadComposer) {
            setRevertAttachments(null);
            setRevertImages(null);
            setPrefillText(e.loadComposer);
            setPrefillSeq((s) => s + 1);
          }
          break;
        case "session/turnStart":
          setPreparing(undefined);
          stopSeqRef.current++;
          if (e.sessionId && sessionIdRef.current !== e.sessionId) sessionIdRef.current = e.sessionId;
          stopRequestedRef.current = false;
          {
            const uid = activeTurnUserIdRef.current;
            if (uid) {
              turnStartedUidsRef.current.add(uid);
              setTurnStats((prev) => {
                const cur = prev[uid];
                if (!cur || cur.endTs == null) return prev;
                const next = { ...cur };
                delete next.endTs;
                return { ...prev, [uid]: next };
              });
            }
          }
          setStreaming({ id: "pending", text: "" }); setShowOnboarding(false); setLastTurnError(null); setTurnStopped(false); setErrorExpanded(false); break;
        case "session/turnEnd": {
          setPreparing(undefined);
          stopSeqRef.current++;
          setStopping(false);
          const turnErr = (e as { ok?: boolean; error?: string }).error;
          const turnOk = (e as { ok?: boolean }).ok;
          if (!e.silent && !e.stopped && attentionRef.current.completion && turnOk !== false && !turnErr) playAttention("done");
          cancelStreamFlush();
          setStreaming(null);
          {
            const uid = activeTurnUserIdRef.current;
            if (uid) {
              const now = Date.now();
              setTurnStats((prev) => {
                const cur = prev[uid] ?? emptyTurnStat(now);
                if (cur.endTs != null) return prev;
                return { ...prev, [uid]: { ...cur, endTs: now } };
              });
            }
          }
          const wasStopRequested = stopRequestedRef.current;
          stopRequestedRef.current = false;
          if (e.stopped) setClarification(null);
          if ((e.stopped || wasStopRequested) && turnOk !== false && !turnErr) {
            setTurnStopped(true);
            setErrorExpanded(false);
          }
          break;
        }
        case "session/clarification": setClarification({ id: String(e.id ?? ""), question: String(e.question ?? ""), options: Array.isArray(e.options) ? e.options.map((o: unknown) => String(o)) : [] }); break;
        case "suggestions/list":
          setSuggestions((e as { items: { kind: string; id: string; label: string; detail?: string; tokens: number }[] }).items ?? []);
          break;
        case "session/attachment": setPendingAttachment(e.preview); break;
        case "todo/update":
          setLiveTodos(Array.isArray(e.items) ? e.items as TodoEntry[] : []);
          break;
        case "session/usage":
          {
            const uid = activeTurnUserIdRef.current;
            if (uid && e.usage) {
              const u = e.usage as TurnUsage;
              setTurnStats((prev) => ({ ...prev, [uid]: addTurnUsage(prev[uid] ?? emptyTurnStat(Date.now()), u) }));
            }
          }
          break;
        case "context/stats": setCtxStats(e); break;
        case "session/turnStats":
          if (e.userMsgId && e.stats) setTurnStats((prev) => ({ ...prev, [e.userMsgId]: e.stats }));
          break;
        case "chat/toolsSummary":
          pendingToolSummaries.current.get(e.id)?.(e.text ?? "");
          pendingToolSummaries.current.delete(e.id);
          break;
        case "model/list": setModels(e.models); setCurrentModel(e.currentModelId); break;
        case "provider/list": setProviders(e.providers); break;
        case "provider/serverState":
          setServerStates((prev) => ({ ...prev, [e.providerId]: { running: e.running, pid: e.pid, error: e.error, starting: false } }));
          break;
        case "ui/showSettings":
          if (variant === "fullscreen") {
            setShowSearch(false);
            setSettings(e);
          }
          break;
        case "ui/showUpdate": setShowUpdate({ version: e.version, url: e.url }); break;
        case "ui/showSearch": setShowSearch(true); break;
        case "autoApproveState": setAutoApproveModeState(e.mode ?? (e.active ? "all" : "off")); break;
        case "approval/request":
          if (!e.silent && attentionRef.current.approval) playAttention("approval");
          setApprovalQueue((q) => (q.some((a) => a.id === e.id) ? q : [...q, e]));
          break;
        case "chat/polishResult":
          setPolishing(false);
          setPolishPending({ original: e.original, polished: e.polished });
          break;
        case "chat/polishFailed":
          setPolishing(false);
          setPolishPending({ original: e.original, polished: e.original });
          break;
        case "chat/routeResult":
          if (routeRef.current?.text !== e.original) break;
          setRouting(false);
          if (autoRouteRef.current && (e.confidence ?? 1) >= AUTO_CONFIRM_CONFIDENCE) {
            const r = routeRef.current;
            setRoutePending(null);
            routeRef.current = null;
            if (r) send(r.text, r.attachments, r.images, e.modelId, true);
          } else {
            setRoutePending({
              original: e.original,
              modelId: e.modelId,
              modelLabel: e.modelLabel || models.find((m) => m.id === e.modelId)?.label || e.modelId,
              domain: e.domain,
              confidence: e.confidence,
            });
          }
          break;
        case "chat/routeFailed":
          {
            if (routeRef.current?.text !== e.original) break;
            setRouting(false);
            const routed = routeRef.current;
            routeRef.current = null;
            if (routed) send(routed.text, routed.attachments, routed.images);
          }
          break;
        case "config/changed":
          if (e.key === "arc.promptPolish") setPolishLevel(e.value === "basic" || e.value === "polish" ? e.value : "off");
          if (e.key === "arc.diffView.autoOpen") setAutoOpenDiff(e.value !== false);
          if (e.key === "arc.router.autoRoute") autoRouteRef.current = e.value === true;
          if (e.key === "arc.appearance.toolGroupSummary") setGroupSummaryMode(e.value === "tools" ? "tools" : e.value === "ai" ? "ai" : "count");
          if (e.key === "arc.appearance.turnSummary") setTurnSummaryEnabled(e.value === true);
          if (e.key === "arc.appearance.logo") setLogoVisible(e.value !== false);
          if (e.key === "arc.appearance.prideLogo") setPrideModeLive(e.value === "always" || e.value === "never" ? e.value : "june");
          if (e.key === "arc.appearance.toolTree") setToolTreeLive(e.value === "collapsed" ? "collapsed" : "auto");
          if (e.key === "arc.reasoning.effort" && typeof e.value === "string" && isEffort(e.value)) setReasoningEffort(e.value);
          if (e.key === "arc.appearance.fontFamily" || e.key === "arc.appearance.monoFontFamily" || e.key === "arc.appearance.customFontFamily" || e.key === "arc.appearance.customMonoFontFamily") {
            if (fontSyncTimer.current != null) window.clearTimeout(fontSyncTimer.current);
            fontSyncTimer.current = window.setTimeout(() => {
              fontSyncTimer.current = null;
              void Promise.all([
                client.request<string>("arc.appearance.fontFamily"),
                client.request<string>("arc.appearance.customFontFamily"),
                client.request<string>("arc.appearance.monoFontFamily"),
                client.request<string>("arc.appearance.customMonoFontFamily"),
              ]).then(([ui, customUi, mono, customMono]) => applyFonts(
                typeof ui === "string" ? ui : "atkinson",
                typeof customUi === "string" ? customUi : "",
                typeof mono === "string" ? mono : "ibm-plex-mono",
                typeof customMono === "string" ? customMono : "",
              ));
            }, 60);
          }
          if (typeof e.key === "string" && e.key.startsWith("arc.attention.")) {
            const k = e.key.slice("arc.attention.".length);
            const a = attentionRef.current;
            if (k === "enabled") a.enabled = e.value === true;
            else if (k === "volume" && typeof e.value === "number") a.volume = Math.max(0, Math.min(100, e.value));
            else if (k === "sound" && (e.value === "beep" || e.value === "system" || e.value === "pop")) a.sound = e.value;
            else if ((k === "completion" || k === "approval" || k === "error") && e.value !== undefined) attentionRef.current[k as "completion" | "approval" | "error"] = e.value !== false;
          }
          if (e.key === "arc.notifications.enabled" && e.value !== undefined) attentionRef.current.enabled = e.value !== false;
          break;
        case "error":
          if (!e.silent && attentionRef.current.error) playAttention("error");
          setLastTurnError({ message: e.message, code: e.code });
          setTurnStopped(false);
          setErrorExpanded(false);
          break;
      }
    });
    client.send({ type: "ready" });
    const sync = () => {
      if (!document.hidden && sessionIdRef.current) client.send({ type: "chat/sync", chatId: sessionIdRef.current });
    };
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      off();
      cancelStreamFlush();
      if (fontSyncTimer.current != null) {
        window.clearTimeout(fontSyncTimer.current);
        fontSyncTimer.current = null;
      }
    };
  }, [client, variant]);
  const approval = approvalQueue[0] ?? null;
  const awaitingResponse = !!streaming && !streaming.text && !clarification && !approval && !steps.some((step) => step.pending);
  useEffect(() => {
    setWaiting(false);
    if (!awaitingResponse) return;
    const id = setTimeout(() => setWaiting(true), 3000);
    return () => clearTimeout(id);
  }, [awaitingResponse]);
  const atBottomRef = useRef(true);
  const onTranscriptScroll = () => {
    const el = transcriptRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < 80 && renderWindowRef.current < totalTimelineRef.current && !loadMoreScrollRef.current && !chatLoading) {
      loadMoreScrollRef.current = { h: el.scrollHeight, top: el.scrollTop };
      setRenderWindow((w) => w + RENDER_WINDOW_STEP);
    }
  };
  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [steps, streaming, clarification, approval, messages, lastTurnError, preparing]);
  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [showSidebarList]);
  const [stopping, setStopping] = useState(false);
  const send = (text: string, attachments?: { uri: string; preview?: string }[], images?: string[], modelId?: string, autoRouted?: boolean) => {
    setPrefillText(null);
    setRevertAttachments(null);
    setRevertImages(null);
    setRouting(false);
    setRoutePending(null);
    routeRef.current = null;
    setPolishing(false);
    setPolishPending(null);
    setShowOnboarding(false);
    setLastTurnError(null);
    setTurnStopped(false);
    setErrorExpanded(false);
    stopRequestedRef.current = false;
    setPendingAttachment(null);
    client.send({ type: streaming || stopping ? "chat/queue" : "chat/send", chatId: sessionIdRef.current, text, attachments, images, ...(modelId ? { modelId } : {}), ...(autoRouted ? { autoRouted: true } : {}) });
    changeDraft({ text: "", attachments: [], images: [], pastes: [] });
  };
  const route = (text: string, attachments?: { uri: string; preview?: string }[], images?: string[]) => {
    routeRef.current = { text, attachments, images };
    setPolishing(false);
    setPolishPending(null);
    setShowOnboarding(false);
    setLastTurnError(null);
    setTurnStopped(false);
    setErrorExpanded(false);
    stopRequestedRef.current = false;
    setPendingAttachment(null);
    setRouting(true);
    client.send({ type: "chat/route", text, attachments, images });
  };
  const handleSend = (text: string, attachments?: { uri: string; preview?: string }[], images?: string[]) => {
    if (currentModel === AUTO_MODEL_ID) {
      route(text, attachments, images);
      return;
    }
    send(text, attachments, images, currentModel);
  };
  const acceptRouted = () => {
    const r = routeRef.current;
    const p = routePending;
    setRoutePending(null);
    setRouting(false);
    routeRef.current = null;
    if (r) send(r.text, r.attachments, r.images, p?.modelId);
  };
  const rejectRouted = () => {
    setRoutePending(null);
    setRouting(false);
    routeRef.current = null;
  };
  const polish = (text: string) => {
    setPolishing(true);
    client.send({ type: "chat/polish", text });
  };
  const stop = () => {
    const seq = ++stopSeqRef.current;
    setStopping(true);
    setApprovalQueue([]);
    setApprovalMenuOpen(false);
    stopRequestedRef.current = true;
    client.send({ type: "chat/stop" });
    window.setTimeout(() => {
      if (stopSeqRef.current === seq) setStopping(false);
    }, 5000);
  };
  const continueTurn = () => {
    setTurnStopped(false);
    setLastTurnError(null);
    setErrorExpanded(false);
    stopRequestedRef.current = false;
    client.send({ type: "chat/continue" });
  };
  const guide = (text: string) => client.send({ type: "chat/guidance", text });
  const cancelQueue = () => { if (queuedMessage) client.send({ type: "chat/queueAction", id: queuedMessage.id, action: "cancel" }); };
  const revertQueue = () => {
    const q = queuedMessage;
    if (!q) return;
    cancelQueue();
    setRevertAttachments(q.attachments ?? null);
    setRevertImages(q.images ?? null);
    setPrefillText(q.text);
    setPrefillSeq((s) => s + 1);
  };
  const updateQueueText = (text: string) => {
    if (queuedMessage) client.send({ type: "chat/queueAction", id: queuedMessage.id, action: "edit", text });
  };
  const setQueueMode = (mode: "queued" | "now") => {
    if (queuedMessage && mode === "now") client.send({ type: "chat/queueAction", id: queuedMessage.id, action: "now" });
  };
  const closeChatList = () => {
    setPrefillText(null);
    setPendingAttachment(null);
    setShowSidebarList(false);
    if (window.innerWidth < 600) setSidebarCollapsed(true);
  };
  const newChat = () => { closeChatList(); setShowOnboarding(true); client.send({ type: "chat/new" }); };
  const switchChat = (id: string) => { closeChatList(); client.send({ type: "chat/switch", chatId: id }); };
  const renameChat = (id: string, title: string) => client.send({ type: "chat/rename", chatId: id, title });
  const deleteChat = (id: string) => client.send({ type: "chat/delete", chatId: id });
  const compact = () => client.send({ type: "chat/compact" });
  const openSettings = (tab?: SettingsTarget) => {
    if (variant === "fullscreen") setSettings({ tab });
    else client.send({ type: "ui/openSettings", tab });
  };
  const closeSettings = () => {
    setSettings(null);
    void client.request<string>("arc.promptPolish").then((v) => setPolishLevel(v === "basic" || v === "polish" ? v : "off"));
  };
  const openFile = (path: string, line?: number, endLine?: number) => {
    client.send({ type: "ui/openFile", path, ...(line ? { line } : {}), ...(line && endLine && endLine > line ? { endLine } : {}) });
  };
  const onTranscriptClick = (e: ReactMouseEvent) => {
    const target = e.target as HTMLElement;
    const anchor = target.closest?.("a[href]") as HTMLAnchorElement | null;
    if (anchor) {
      e.preventDefault();
      const url = anchor.getAttribute("href");
      if (url && /^https?:\/\//i.test(url)) client.send({ type: "ui/openExternal", url });
      return;
    }
    const copyBtn = target.closest?.(".arc-md-copy") as HTMLElement | null;
    if (copyBtn) {
      const block = copyBtn.closest?.(".arc-md-codeblock") as HTMLElement | null;
      const pre = block?.querySelector("pre.arc-md-pre") as HTMLElement | null;
      const code = pre?.textContent ?? "";
      if (code) {
        void navigator.clipboard.writeText(code).then(() => {
          copyBtn.classList.add("is-copied");
          copyBtn.setAttribute("aria-label", "Copied");
          window.setTimeout(() => {
            copyBtn.classList.remove("is-copied");
            copyBtn.setAttribute("aria-label", "Copy code");
          }, 1400);
        }, () => {});
      }
      return;
    }
    const ref = target.closest?.(".arc-ref, .arc-ref-code") as HTMLElement | null;
    if (!ref) return;
    const path = ref.getAttribute("data-path");
    if (!path) return;
    const line = Number(ref.getAttribute("data-line") || 0) || undefined;
    const endLine = Number(ref.getAttribute("data-end-line") || 0) || undefined;
    openFile(path, line, endLine);
  };
  const onTranscriptKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target as HTMLElement;
    const ref = target.closest?.(".arc-ref, .arc-ref-code") as HTMLElement | null;
    if (!ref) return;
    e.preventDefault();
    const path = ref.getAttribute("data-path");
    if (!path) return;
    const line = Number(ref.getAttribute("data-line") || 0) || undefined;
    const endLine = Number(ref.getAttribute("data-end-line") || 0) || undefined;
    openFile(path, line, endLine);
  };
  const selectModel = (id: string) => {
    setCurrentModel(id);
    setRoutePending(null);
    setRouting(false);
    routeRef.current = null;
    client.send({ type: "model/select", modelId: id });
  };
  const selectEffort = (e: Effort) => {
    setReasoningEffort(e);
    client.send({ type: "config/set", key: "arc.reasoning.effort", value: e });
  };
  const selectMode = (mode: string) => {
    setCurrentMode(mode);
    client.send({ type: "mode/select", mode });
  };
  const setAutoApprove = (mode: "off" | "safe" | "allowlist" | "all") => client.send({ type: "autoApprove/set", mode });
  const [autoApproveMenuOpen, setAutoApproveMenuOpen] = useState(false);
  const respondApproval = (allowed: boolean, rememberCommand?: string, rememberPrefix?: string) => {
    const current = approvalQueue[0];
    if (!current) return;
    client.send({ type: "approval/response", id: current.id, allowed, ...(rememberCommand ? { rememberCommand } : {}), ...(rememberPrefix ? { rememberPrefix } : {}) });
    setApprovalQueue((q) => q.filter((a) => a.id !== current.id));
  };
  const getApprovalCommand = (desc: string): string | undefined => {
    if (approval?.command) return approval.command;
    const lines = desc.split("\n\n");
    return lines.length > 1 ? lines[1].trim() : undefined;
  };
  const unwrapPrefix = (cmd: string): string => {
    let s = cmd.trim().replace(/^([A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|[^\s]*)\s+)+/, "");
    for (let depth = 0; depth < 5; depth++) {
      const m = s.match(/^(sudo|doas|su|runas|env|nice|timeout|stdbuf|unshare|chroot|npx|sh|bash|zsh|fish|pwsh|powershell|cmd)(?:\s+|$)/i);
      if (!m) break;
      s = s.slice(m[0].length).trim().replace(/^[-/]c\s+/i, "").replace(/^((-[a-zA-Z]+\s+[^\s-][^\s]*|--\s+|\d[\d.]*(ms|s|m|h|d)?)\s+)+/, "").trim();
      if ((s[0] === '"' || s[0] === "'") && s.length > 1) {
        const close = s.indexOf(s[0], 1);
        s = (close > 0 ? s.slice(1, close) : s.slice(1)).trim();
      }
    }
    return s;
  };
  const getApprovalPrefix = (desc: string): string | undefined => {
    const cmd = approval?.command ?? getApprovalCommand(desc);
    if (!cmd) return;
    const stripped = unwrapPrefix(cmd);
    const first = stripped.split(/\s+/)[0] || undefined;
    if (!first) return;
    const unquoted = first.replace(/^["']|["']$/g, "");
    return unquoted.split(/[\\/]/).pop() || undefined;
  };
  const isEditableTarget = (t: EventTarget | null): boolean => {
    const el = t as HTMLElement | null;
    if (!el || typeof (el as HTMLElement).tagName !== "string") return false;
    const tag = (el as HTMLElement).tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    return (el as HTMLElement).isContentEditable;
  };
  useEffect(() => {
    if (!approval || settings || showSearch || showUpdate || showSidebarList) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isEditableTarget(e.target)) return;
      if (approvalMenuOpen) setApprovalMenuOpen(false);
      else respondApproval(false);
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approval, approvalMenuOpen, settings, showSearch, showUpdate, showSidebarList]);
  useEffect(() => {
    if (!clarification || approval || settings || showSearch || showUpdate || showSidebarList) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.key >= "1" && e.key <= "9" && !e.ctrlKey && !e.metaKey) {
        const idx = parseInt(e.key) - 1;
        if (idx < clarification.options.length) {
          client.send({ type: "chat/answerClarification", id: clarification.id, answer: clarification.options[idx] });
          setClarification(null);
          e.preventDefault();
        }
      }
      if (e.key === "Escape") {
        client.send({ type: "chat/answerClarification", id: clarification.id, answer: "" });
        setClarification(null);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [clarification, approval, settings, showSearch, showUpdate, showSidebarList]);
  useEffect(() => {
    if (!showUpdate) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowUpdate(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showUpdate]);
  useEffect(() => {
    const onFocus = () => {
      if (document.querySelector(".arc-modal-overlay, [role='dialog']")) return;
      const focusComposer = () => {
        const el = document.querySelector<HTMLElement>(".arc-composer-editable[contenteditable='true']");
        el?.focus();
      };
      const active = document.activeElement;
      if (!active || active === document.body || active === document.getElementById("root")) {
        focusComposer();
        return;
      }
      const tag = active.tagName.toLowerCase();
      const isEditable = active.getAttribute("contenteditable") === "true";
      if (tag !== "input" && tag !== "textarea" && tag !== "select" && !isEditable) {
        focusComposer();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  const pct = ctxStats?.usedPct ?? 0;
  const chatCost = ctxStats?.cost ?? 0;
  const [ctxTipOpen, setCtxTipOpen] = useState(false);
  const fmtTok = (n: number | undefined) => {
    const v = n ?? 0;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  };
  const hitTokens = ctxStats?.cacheRead ?? 0;
  const missTokens = Math.max(0, (ctxStats?.inputTokens ?? 0) - hitTokens);
  const missCost = Math.max(0, (ctxStats?.costIn ?? 0) - (ctxStats?.cacheReadCost ?? 0));
  const hitRate = (ctxStats?.inputTokens ?? 0) > 0 ? hitTokens / (ctxStats?.inputTokens ?? 0) : 0;
  const isEmpty = !steps.length && !messages.some((m) => m.role === "user" || m.role === "assistant") && !streaming && !preparing;
  const currentModelLabel = models.find((m) => m.id === currentModel)?.label;
  const errorHint = lastTurnError?.code && errorHints[lastTurnError.code];
  type TimelineItem =
    | { kind: "msg"; ts: number; seq: number; msg: ChatMessage }
    | { kind: "step"; ts: number; seq: number; step: ProcessStep }
    | { kind: "stream"; ts: number; seq: number }
    | { kind: "compaction"; ts: number; seq: number; msg: ChatMessage };
  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];
    let seq = 0;
    for (const m of messages) {
      if (m.role === "system") {
        if (m.content && m.content.startsWith("## Compaction summary of")) {
          items.push({ kind: "compaction", ts: m.ts ?? 0, seq: seq++, msg: m });
        }
        continue;
      }
      items.push({ kind: "msg", ts: m.ts ?? 0, seq: seq++, msg: m });
    }
    for (const s of steps) {
      const step = s.pending && s.command && s.command === approval?.command
        ? { ...s, title: "Awaiting command approval", awaitingApproval: true } : s;
      items.push({ kind: "step", ts: s.ts ?? 0, seq: seq++, step });
    }
    if (streaming?.text && streaming.ts) {
      items.push({ kind: "stream", ts: streaming.ts, seq: seq++ });
    }
    items.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    totalTimelineRef.current = items.length;
    return items;
  }, [messages, steps, streaming, approval]);
  const requestAISummary = useCallback((groupId: string, titles: string[]): Promise<string> => {
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        pendingToolSummaries.current.delete(groupId);
        resolve("");
      }, 15_000);
      pendingToolSummaries.current.set(groupId, (t) => {
        clearTimeout(timer);
        pendingToolSummaries.current.delete(groupId);
        resolve(t);
      });
      client.send({ type: "chat/summarizeTools", id: groupId, titles });
    });
  }, [client]);
  const saveGroupTitle = useCallback((stepId: string, title: string, mode: string) => {
    client.send({ type: "chat/saveGroupTitle", stepId, title, mode });
  }, [client]);
  const normDiffPath = (p: string): string => p.replace(/\\/g, "/").trim();
  const handleResolveDiff = useCallback((filePath: string, action: "accept" | "reject") => {
    client.send({ type: action === "accept" ? "diff/accept" : "diff/reject", filePath });
  }, [client]);
  const countHunkLines = (h: { value?: string }): number => {
    const v = h.value ?? "";
    if (v === "") return 0;
    const parts = v.split(/\r?\n/);
    if (parts.length && parts[parts.length - 1] === "") parts.pop();
    return parts.length;
  };
  const isReviewableDiffStep = (s: ProcessStep): boolean => {
    return !!s.filePath && s.type !== "error" && !s.pending && !s.review && !!s.diffHunks && s.diffHunks.length > 0;
  };
  const pendingDiffs = useMemo(() => {
    const order: string[] = [];
    const rows = new Map<string, { added: number; removed: number; display: string }>();
    const visit = (s: ProcessStep): void => {
      if (isReviewableDiffStep(s)) {
        const key = normDiffPath(s.filePath!);
        let row = rows.get(key);
        if (!row) { row = { added: 0, removed: 0, display: s.filePath! }; rows.set(key, row); order.push(key); }
        for (const h of s.diffHunks!) {
          const lines = countHunkLines(h);
          if (h.added) row.added += lines;
          else if (h.removed) row.removed += lines;
        }
      }
      s.children?.forEach(visit);
    };
    steps.forEach(visit);
    return order.map((key) => {
      const r = rows.get(key)!;
      return { filePath: r.display, added: r.added, removed: r.removed };
    });
  }, [steps]);
  const timelineNodes = useMemo<ReactNode[]>(() => {
    const out: ReactNode[] = [];
    const flushInto = (target: ReactNode[], runRef: { steps: ProcessStep[] }) => {
      if (runRef.steps.length) {
        target.push(
          <ArcProcessUI
            key={`steps-${runRef.steps[0].id}`}
            steps={runRef.steps.slice()}
            onOpenFile={openFile}
            onOpenFullscreenDiff={(payload) => {
              if (!payload.filePath) return;
              client.send({ type: "ui/openFileDiff", path: payload.filePath, hunks: payload.hunks });
            }}
            toolTreeMode={toolTreeLive}
            groupSummaryMode={groupSummaryMode}
            requestAISummary={requestAISummary}
            saveGroupTitle={saveGroupTitle}
          />,
        );
        runRef.steps = [];
      }
    };
    const visible = timeline.length > renderWindow ? timeline.slice(timeline.length - renderWindow) : timeline;
    const hiddenCount = timeline.length - visible.length;
    if (hiddenCount > 0) {
      out.push(
        <button key="load-earlier" className="arc-btn" style={{ margin: "8px auto 12px", display: "block" }} onClick={() => {
          const el = transcriptRef.current;
          if (el) loadMoreScrollRef.current = { h: el.scrollHeight, top: el.scrollTop };
          setRenderWindow((w) => w + RENDER_WINDOW_STEP);
        }}>
          Load {Math.min(RENDER_WINDOW_STEP, hiddenCount)} earlier messages ({hiddenCount} hidden)
        </button>,
      );
    }
    const renderStandaloneInto = (target: ReactNode[], item: TimelineItem, keyPrefix: string, runRef: { steps: ProcessStep[] }) => {
      if (item.kind === "step") {
        runRef.steps.push(item.step);
        return;
      }
      if (item.kind === "stream") {
        flushInto(target, runRef);
        const full = streaming?.text ?? "";
        const shown = full.length > 12000 ? `${full.slice(0, 4000)}\n\n... (${full.length - 8000} chars elided while streaming) ...\n\n${full.slice(-4000)}` : full;
        target.push(
          <div key={`${keyPrefix}-stream`} className="arc-streaming" aria-live="polite">
            <span className="arc-streaming-text arc-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(shown) }} />
          </div>,
        );
        return;
      }
      if (item.kind === "compaction") {
        flushInto(target, runRef);
        target.push(
          <ArcProcessUI
            key={`${keyPrefix}-compaction-${item.msg.id}`}
            steps={[compactionStepFor(item.msg)]}
            onOpenFile={openFile}
            onOpenFullscreenDiff={(payload) => {
              if (!payload.filePath) return;
              client.send({ type: "ui/openFileDiff", path: payload.filePath, hunks: payload.hunks });
            }}
            toolTreeMode={toolTreeLive}
          />,
        );
        return;
      }
      const m = item.msg;
      if (m.role === "assistant" && m.toolCalls?.length && !m.content) return;
      if (m.role === "tool") return;
      flushInto(target, runRef);
      target.push(<MessageBubble key={`${keyPrefix}-${m.id}`} message={m} client={client} />);
    };
    type Turn = { userMsg?: ChatMessage; userTs: number; body: TimelineItem[]; startTs: number; endTs: number };
    const turns: Turn[] = [];
    let cur: Turn | null = null;
    for (const item of visible) {
      if (item.kind === "msg" && item.msg.role === "user") {
        if (cur) turns.push(cur);
        cur = { userMsg: item.msg, userTs: item.ts, body: [], startTs: item.ts, endTs: item.ts };
        continue;
      }
      if (!cur) {
        cur = { body: [], startTs: item.ts, endTs: item.ts, userTs: item.ts };
      }
      cur.body.push(item);
      if (item.ts > cur.endTs) cur.endTs = item.ts;
      if (item.ts < cur.startTs && !cur.userMsg) cur.startTs = item.ts;
    }
    if (cur) turns.push(cur);
    const findFinalIdx = (body: TimelineItem[]): number => {
      for (let i = body.length - 1; i >= 0; i--) {
        const it = body[i];
        if (it.kind === "msg" && it.msg.role === "assistant" && (it.msg.content ?? "").trim() !== "") {
          if (it.msg.toolCalls?.length && !it.msg.content) continue;
          return i;
        }
      }
      return -1;
    };
    const collectTurnContext = (turn: Turn) => {
      const steps: ProcessStep[] = [];
      const assistantContents: string[] = [];
      for (const it of turn.body) {
        if (it.kind === "step") steps.push(it.step);
        else if (it.kind === "msg" && it.msg.role === "assistant" && (it.msg.content ?? "").trim() !== "") {
          if (it.msg.toolCalls?.length && !it.msg.content) continue;
          assistantContents.push(it.msg.content ?? "");
        }
      }
      const diffsByFile = new Map<string, { path: string; first: import("./AgentProcess").DiffHunk[]; last: import("./AgentProcess").DiffHunk[] }>();
      for (const s of flattenToolSteps(steps)) {
        if (s.filePath && s.diffHunks?.length) {
          const key = normDiffPath(s.filePath);
          const e = diffsByFile.get(key);
          if (e) e.last = s.diffHunks;
          else diffsByFile.set(key, { path: s.filePath, first: s.diffHunks, last: s.diffHunks });
        }
      }
      const diffs = [...diffsByFile.values()].map((e) => ({ path: e.path, hunks: e.first, afterHunks: e.last }));
      const hasFileActivity = steps.some((s) => {
        const t = s.toolName ?? "";
        return t === "file.edit" || t === "file.write"
          || t.startsWith("shell.") || t.startsWith("notebook.")
          || t === "browser.runCode" || t === "browser.screenshot"
          || t === "mcp.call" || t.startsWith("mcp.");
      });
      const traceText = buildTurnTraceText(turn.userMsg?.content ?? "", assistantContents, steps);
      return { steps, assistantContents, diffs, hasFileActivity, traceText };
    };
    const pushFinalWithActions = (target: ReactNode[], turn: Turn, finalItem: TimelineItem, prefix: string, runRef: { steps: ProcessStep[] }, isComplete: boolean) => {
      if (finalItem.kind !== "msg" || finalItem.msg.role !== "assistant") {
        renderStandaloneInto(target, finalItem, `${prefix}-f`, runRef);
        return;
      }
      flushInto(target, runRef);
      const finalMsg = finalItem.msg;
      if (!isComplete) {
        target.push(<MessageBubble key={`${prefix}-${finalMsg.id}`} message={finalMsg} client={client} />);
        return;
      }
      const { diffs, hasFileActivity, traceText } = collectTurnContext(turn);
      const stat = turn.userMsg ? turnStats[turn.userMsg.id] : undefined;
      target.push(
        <div key={`${prefix}-finalwrap`} className="arc-assistant-wrap">
          <MessageBubble key={`${prefix}-${finalMsg.id}`} message={finalMsg} client={client} />
          <TurnActions messageId={finalMsg.id} finalContent={finalMsg.content ?? ""} traceText={traceText} diffs={diffs} turnStartTs={turn.startTs} turnEndTs={turn.endTs} hasFileActivity={hasFileActivity} stat={stat} client={client} />
        </div>,
      );
    };
    const renderTurnPlain = (target: ReactNode[], turn: Turn, prefix: string, isComplete: boolean) => {
      const finalIdx = findFinalIdx(turn.body);
      const runRef = { steps: [] as ProcessStep[] };
      if (finalIdx < 0) {
        for (const item of turn.body) renderStandaloneInto(target, item, prefix, runRef);
        flushInto(target, runRef);
        return;
      }
      turn.body.forEach((item, i) => {
        if (i === finalIdx) pushFinalWithActions(target, turn, item, `${prefix}-f`, runRef, isComplete);
        else renderStandaloneInto(target, item, `${prefix}-b${i}`, runRef);
      });
      flushInto(target, runRef);
    };
    const isTurnComplete = (turn: Turn, isLastTurn: boolean): boolean => {
      if (!isLastTurn) return true;
      if (!turn.userMsg) return streaming == null;
      return !!turnStats[turn.userMsg.id]?.endTs;
    };
    turns.forEach((turn, ti) => {
      const prefix = `t${ti}`;
      const isLastTurn = ti === turns.length - 1;
      const isComplete = isTurnComplete(turn, isLastTurn);
      if (!turn.userMsg) {
        renderTurnPlain(out, turn, `${prefix}-pre`, isComplete);
        return;
      }
      out.push(<MessageBubble key={`${prefix}-${turn.userMsg.id}`} message={turn.userMsg} client={client} />);
      if (!turn.body.length) return;
      if (!turnSummaryEnabled) {
        renderTurnPlain(out, turn, prefix, isComplete);
        return;
      }
      const hasCompaction = turn.body.some((i) => i.kind === "compaction");
      if (hasCompaction) {
        renderTurnPlain(out, turn, prefix, isComplete);
        return;
      }
      const finalIdx = findFinalIdx(turn.body);
      if (finalIdx < 0) {
        renderTurnPlain(out, turn, prefix, isComplete);
        return;
      }
      const hiddenItems = turn.body.slice(0, finalIdx);
      const finalItem = turn.body[finalIdx];
      const trailingItems = turn.body.slice(finalIdx + 1);
      const hiddenSteps: ProcessStep[] = [];
      for (const h of hiddenItems) if (h.kind === "step") hiddenSteps.push(h.step);
      const toolCount = countTurnTools(hiddenSteps);
      if (toolCount === 0) {
        renderTurnPlain(out, turn, prefix, isComplete);
        return;
      }
      const hasPending = hiddenItems.some((h) => h.kind === "step" && h.step.pending) || trailingItems.some((h) => h.kind === "step" && (h.step as ProcessStep).pending);
      const hasStream = hiddenItems.some((h) => h.kind === "stream") || trailingItems.some((h) => h.kind === "stream");
      if (isLastTurn && (streaming != null || hasPending || hasStream)) {
        renderTurnPlain(out, turn, prefix, isComplete);
        return;
      }
      const finalTs = finalItem.kind === "msg" ? (finalItem.msg.ts ?? turn.endTs) : turn.endTs;
      const durationMs = Math.max(0, (finalTs ?? turn.endTs) - turn.startTs);
      const title = `Worked for ${formatTurnDuration(durationMs)}, called ${toolCount} ${toolCount === 1 ? "tool" : "tools"}`;
      const hiddenNodes: ReactNode[] = [];
      const hiddenRunRef = { steps: [] as ProcessStep[] };
      hiddenItems.forEach((h, hi) => renderStandaloneInto(hiddenNodes, h, `${prefix}-h${hi}`, hiddenRunRef));
      flushInto(hiddenNodes, hiddenRunRef);
      out.push(<TurnSummary key={`${prefix}-turn`} title={title}>{hiddenNodes}</TurnSummary>);
      const finalRunRef = { steps: [] as ProcessStep[] };
      pushFinalWithActions(out, turn, finalItem, `${prefix}-f`, finalRunRef, isComplete);
      flushInto(out, finalRunRef);
      if (trailingItems.length) {
        const runRef = { steps: [] as ProcessStep[] };
        for (const item of trailingItems) renderStandaloneInto(out, item, `${prefix}-post`, runRef);
        flushInto(out, runRef);
      }
    });
    return out;
  }, [timeline, toolTreeLive, turnSummaryEnabled, turnStats, streaming, variant, client, groupSummaryMode, requestAISummary, saveGroupTitle, renderWindow]);
  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (!el || !loadMoreScrollRef.current) return;
    const { h, top } = loadMoreScrollRef.current;
    loadMoreScrollRef.current = null;
    el.scrollTop = el.scrollHeight - h + top;
  }, [timelineNodes]);
  const latestTodos = useMemo<TodoEntry[] | null>(() => {
    if (liveTodos !== null) return liveTodos;
    for (let i = steps.length - 1; i >= 0; i--) {
      if (steps[i].type === "todo_list" && steps[i].todos?.length) return steps[i].todos ?? null;
    }
    return null;
  }, [steps, liveTodos]);
  const [todosOpen, setTodosOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<{ kind: string; id: string; label: string; detail?: string; tokens: number }[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  useEffect(() => {
    client.send({ type: "suggestions/list" });
    const t = setInterval(() => client.send({ type: "suggestions/list" }), 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [client, activeId]);
  const todosVisible = !!latestTodos && hasOpenTodos(latestTodos);
  useEffect(() => { setTodosOpen(false); }, [activeId, todosVisible]);
  const [autoOpenDiff, setAutoOpenDiff] = useState(true);
  useEffect(() => {
    void client.request<boolean>("arc.diffView.autoOpen").then((v) => setAutoOpenDiff(v !== false));
    void client.request<string>("arc.appearance.toolGroupSummary").then((v) => setGroupSummaryMode(v === "tools" ? "tools" : v === "ai" ? "ai" : "count"));
    void client.request<boolean>("arc.appearance.turnSummary").then((v) => setTurnSummaryEnabled(v === true));
    void client.request<boolean>("arc.appearance.logo").then((v) => setLogoVisible(v !== false));
    void client.request<string>("arc.appearance.toolTree").then((v) => setToolTreeLive(v === "collapsed" ? "collapsed" : "auto"));
    void client.request<string>("arc.appearance.prideLogo").then((v) => setPrideModeLive(v === "always" || v === "never" ? v : "june"));
  }, [client]);
  const latestStreamingDiff = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step.type !== "tool") continue;
      if (step.toolName !== "file.edit" && step.toolName !== "file.write") continue;
      if (!step.diffHunks || !step.diffHunks.length) continue;
      return { signature: `${step.id}:${step.filePath ?? ""}:${step.diffHunks.length}`, filePath: step.filePath, hunks: step.diffHunks };
    }
    return null;
  }, [steps]);
  useEffect(() => {
    if (variant !== "sidebar") return;
    if (!autoOpenDiff) return;
    if (!streaming) return;
    if (!latestStreamingDiff) return;
    if (!latestStreamingDiff.filePath) return;
    client.send({ type: "ui/openFileDiff", path: latestStreamingDiff.filePath, hunks: latestStreamingDiff.hunks, streamId: latestStreamingDiff.signature });
  }, [variant, streaming, latestStreamingDiff, autoOpenDiff, client]);
  const activeTitle = chats.find((c) => c.id === activeId)?.title ?? "Chat";
  const activity = approval ? "Approval needed" : clarification ? "Answer needed" : streaming ? "Running" : undefined;
  return (
    <div className={`arc-shell arc-shell-${variant}${approval || clarification ? " needs-input" : ""}`}>
      {variant === "sidebar" && showSidebarList ? (
        <div className="arc-body arc-body-sidebar">
          <div className="arc-sidebar-nav">
            <button className="arc-iconbtn" title="Back to chat" onClick={closeChatList}>
              <ArrowLeft size={15} />
            </button>
            <span className="arc-sidebar-nav-label">Chats</span>
            <span className="arc-topbar-spacer" />
            <button className="arc-iconbtn" title="Search conversations" onClick={() => setShowSearch(true)}>
              <Search size={14} />
            </button>
            <button className="arc-iconbtn" title="New chat" onClick={newChat}>
              <Plus size={15} />
            </button>
          </div>
          <div className="arc-sidebar-list-wrap">
            <ChatList
              chats={chats}
              activeId={activeId}
              activity={activity}
              onSelect={switchChat}
              onNew={newChat}
              onSearch={() => setShowSearch(true)}
              onRename={(id) => setRenaming({ id, value: chats.find((x) => x.id === id)?.title ?? "" })}
              onDelete={deleteChat}
              renaming={renaming}
              setRenaming={setRenaming}
              onCommitRename={(id, value) => { renameChat(id, value); setRenaming(null); }}
              hideHeader
            />
          </div>
        </div>
      ) : (
        <>
          <header className="arc-topbar" ref={setChatInert}>
            {variant === "fullscreen" && (
              <button className="arc-iconbtn" title={sidebarCollapsed ? "Show chat list" : "Hide chat list"} onClick={() => setSidebarCollapsed((c) => !c)}>
                {sidebarCollapsed ? <PanelLeft size={14} /> : <PanelLeftClose size={14} />}
              </button>
            )}
            {variant === "sidebar" && (
              <button className="arc-iconbtn" title="Back to chat list" onClick={() => setShowSidebarList(true)}>
                <ArrowLeft size={15} />
              </button>
            )}
            <span className="arc-topbar-title" title={activeTitle}>{activeTitle}</span>
            <span className="arc-topbar-spacer" />
            {(!isEmpty || !!chatCost || !!pct) && <span
              className="arc-ctx-group"
              tabIndex={0}
              role="group"
              aria-label={`Context ${pct.toFixed(0)}%, cost ${fmtMoney(chatCost)}`}
              onFocus={() => setCtxTipOpen(true)}
              onBlur={() => setCtxTipOpen(false)}
              onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setCtxTipOpen(false); } }}
              onMouseEnter={() => setCtxTipOpen(true)}
              onMouseLeave={(e) => { if (e.currentTarget !== document.activeElement) setCtxTipOpen(false); }}
            >
              <span className="arc-ctx-pct">{pct.toFixed(0)}%</span>
              <span className="arc-ctx-dot">·</span>
              <span className="arc-topbar-cost">{fmtMoney(chatCost)}</span>
              {ctxTipOpen && (
                <div className="arc-ctx-tooltip" role="status">
                  <div className="arc-ctx-tip-row arc-ctx-tip-head">
                    <span>Context</span>
                    <span>{fmtTok(ctxStats?.tokens)} / {fmtTok(ctxStats?.window)} ({pct.toFixed(1)}%)</span>
                  </div>
                  <div className="arc-ctx-tip-row"><span>Cache hit</span><span>{fmtTok(hitTokens)} tok · {fmtMoney(ctxStats?.cacheReadCost)}</span></div>
                  <div className="arc-ctx-tip-row"><span>Cache miss</span><span>{fmtTok(missTokens)} tok · {fmtMoney(missCost)}</span></div>
                  <div className="arc-ctx-tip-row"><span>Output</span><span>{fmtTok(ctxStats?.completionTokens)} tok · {fmtMoney(ctxStats?.costOut)}</span></div>
                  <div className="arc-ctx-tip-row"><span>Input total</span><span>{fmtMoney(ctxStats?.costIn)}</span></div>
                  <div className="arc-ctx-tip-row arc-ctx-tip-total"><span>Total</span><span>{fmtMoney(chatCost)}</span></div>
                  <div className="arc-ctx-tip-row"><span>Cache hit rate</span><span>{(hitRate * 100).toFixed(1)}%</span></div>
                </div>
              )}
            </span>}
            {!isEmpty && <span className="arc-topbar-sep" />}
            {!isEmpty && <button className="arc-iconbtn" title="Compress context" onClick={compact} disabled={!!streaming}>
              <FoldVertical size={15} />
            </button>}
            <div className="arc-autoapprove-wrap">
              <button className={`arc-iconbtn arc-aam-btn arc-aam-${autoApproveMode}`} title={`Auto-approve: ${AUTO_APPROVE_LABELS[autoApproveMode]}`} onClick={() => setAutoApproveMenuOpen((o) => !o)} aria-expanded={autoApproveMenuOpen} aria-haspopup="menu">
                {autoApproveMode === "all" ? <ShieldCheck size={15} /> : autoApproveMode === "safe" ? <ShieldHalf size={15} /> : autoApproveMode === "allowlist" ? <ListChecks size={15} /> : <ShieldOff size={15} />}
              </button>
              {autoApproveMenuOpen && (
                <>
                  <div style={{ position: "fixed", inset: 0, zIndex: 55 }} onClick={() => setAutoApproveMenuOpen(false)} />
                  <div className="arc-approval-menu arc-autoapprove-menu" role="menu">
                    <button role="menuitem" className={autoApproveMode === "off" ? "is-current" : ""} onClick={() => { setAutoApprove("off"); setAutoApproveMenuOpen(false); }}>Always ask</button>
                    <button role="menuitem" className={autoApproveMode === "safe" ? "is-current" : ""} onClick={() => { setAutoApprove("safe"); setAutoApproveMenuOpen(false); }}>Safelist</button>
                    <button role="menuitem" className={autoApproveMode === "allowlist" ? "is-current" : ""} onClick={() => { setAutoApprove("allowlist"); setAutoApproveMenuOpen(false); }}>Allowlist</button>
                    <button role="menuitem" className={autoApproveMode === "all" ? "is-current" : ""} onClick={() => { setAutoApprove("all"); setAutoApproveMenuOpen(false); }}>Allow everything</button>
                  </div>
                </>
              )}
            </div>
            {variant === "fullscreen" && (
              <button className="arc-iconbtn" title="Settings" onClick={() => openSettings()}>
                <Settings size={15} />
              </button>
            )}
          </header>
          <div className={`arc-body arc-body-${variant}`} ref={setChatInert}>
            {variant === "fullscreen" && !sidebarCollapsed && (
              <ChatList
                chats={chats}
                activeId={activeId}
                activity={activity}
                onSelect={switchChat}
                onNew={newChat}
                onSearch={() => setShowSearch(true)}
                onRename={(id) => setRenaming({ id, value: chats.find((x) => x.id === id)?.title ?? "" })}
                onDelete={deleteChat}
                renaming={renaming}
                setRenaming={setRenaming}
                onCommitRename={(id, value) => { renameChat(id, value); setRenaming(null); }}
                todos={todosVisible ? latestTodos : null}
              />
            )}
            <main className="arc-main">
              <div className="arc-transcript" ref={transcriptRef} onScroll={onTranscriptScroll} onClick={onTranscriptClick} onKeyDown={onTranscriptKeyDown}>
                {chatLoading && (
                  <div className="arc-streaming" aria-live="polite" role="status">
                    <span className="arc-working"><ActivityMark />Loading messages</span>
                  </div>
                )}
                {showOnboarding && isEmpty && !chatLoading && !lastTurnError && (
                  <Onboarding client={client} logoUri={logoVisible ? logoUri : ""} monoLogo={monoLogo} hasModels={!!models.length} hasProviders={!!providers.length} onOpenSettings={openSettings} />
                )}
                {timelineNodes}
                {preparing && <div className="arc-bubble arc-bubble-user"><div className="arc-bubble-text is-collapsed">{preparing}</div></div>}
                {lastTurnError && !streaming && (
                  <div className={`arc-transcript-error ${errorExpanded ? "is-expanded" : ""}`} role="status">
                    {errorHint && <strong>{errorHint}</strong>}
                    {(!errorHint || errorExpanded) && <div className="arc-transcript-error-body">{lastTurnError.message}</div>}
                    <div className="arc-transcript-error-actions">
                      {lastTurnError.code === "auth" && <button className="arc-link" onClick={() => openSettings("providers")}>Provider settings</button>}
                      <button
                        className="arc-transcript-error-toggle"
                        onClick={isEmpty ? () => setLastTurnError(null) : continueTurn}
                      >
                        {isEmpty ? "Dismiss" : "Continue"}
                      </button>
                      {(errorHint || lastTurnError.message.length > 120 || lastTurnError.message.includes("\n")) && <button
                        className="arc-transcript-error-toggle"
                        onClick={() => setErrorExpanded((v) => !v)}
                        aria-expanded={errorExpanded}
                      >
                        {errorExpanded ? "Show less" : errorHint ? "Details" : "Expand"}
                      </button>}
                    </div>
                  </div>
                )}
                {!lastTurnError && turnStopped && !streaming && (
                  <div className="arc-stopped-hint" role="status">
                    <span className="arc-stopped-hint-dot" />
                    <span className="arc-stopped-hint-text">You stopped this response.</span>
                    <button
                      className="arc-transcript-error-toggle"
                      onClick={continueTurn}
                    >
                      Continue
                    </button>
                  </div>
                )}
                {(preparing || awaitingResponse) && (
                  <div className="arc-streaming" role="status">
                    <span className="arc-working">
                      <ActivityMark />
                      {preparing ? "Preparing context" : waiting ? "Waiting for a response" : "Working"}
                    </span>
                  </div>
                )}
              </div>
              <footer className="arc-footer">
                <Composer
                  key={activeId}
                  autoFocus={!settings}
                  draft={draft}
                  onDraft={changeDraft}
                  onSend={handleSend}
                  onStop={stop}
                  onGuidance={guide}
                  streaming={!!streaming}
                  pendingAttachment={pendingAttachment}
                  queued={queuedMessage ? { text: queuedMessage.text, mode: queuedMessage.mode, attachmentCount: (queuedMessage.attachments?.length ?? 0) + (queuedMessage.images?.length ?? 0), attachmentNames: [...(queuedMessage.attachments?.map((a) => a.preview ?? a.uri) ?? [])] } : null}
                  onCancelQueue={cancelQueue}
                  onRevertQueue={revertQueue}
                  onUpdateQueue={updateQueueText}
                  onQueueModeChange={setQueueMode}
                  prefillText={prefillText}
                  prefillSeq={prefillSeq}
                  prefillAttachments={revertAttachments}
                  prefillImages={revertImages}
                  todos={variant === "sidebar" && todosVisible ? latestTodos : null}
                  todosOpen={todosOpen}
                  onToggleTodos={() => setTodosOpen((o) => !o)}
                  polishing={polishing}
                  polishPending={polishPending}
                  onRejectPolished={() => setPolishPending(null)}
                  polishLevel={polishLevel}
                  onPolish={polish}
                  routing={routing}
                  routePending={routePending ? { modelLabel: routePending.modelLabel, confidence: routePending.confidence } : null}
                  onAcceptRouted={acceptRouted}
                  onRejectRouted={rejectRouted}
                  approval={approval ? { description: approval.description, queueCount: approvalQueue.length } : null}
                  approvalMenuOpen={approvalMenuOpen}
                  onToggleApprovalMenu={() => setApprovalMenuOpen((o) => !o)}
                  onRespondApproval={(allowed, rememberCommand, rememberPrefix) => { setApprovalMenuOpen(false); respondApproval(allowed, rememberCommand, rememberPrefix); }}
                  approvalCommand={approval ? getApprovalCommand(approval.description) : undefined}
                  approvalPrefix={approval ? getApprovalPrefix(approval.description) : undefined}
                  clarification={clarification ? { question: clarification.question, options: clarification.options } : null}
                  onAnswerClarification={(answer) => { if (clarification) client.send({ type: "chat/answerClarification", id: clarification.id, answer }); setClarification(null); }}
                  onDismissClarification={() => { if (clarification) client.send({ type: "chat/answerClarification", id: clarification.id, answer: "" }); setClarification(null); }}
                  suggestions={suggestions.length ? suggestions : null}
                  suggestionsOpen={suggestionsOpen}
                  onToggleSuggestions={() => setSuggestionsOpen((o) => !o)}
                  diffs={pendingDiffs}
                  onResolveDiff={handleResolveDiff}
                  onResolveAllDiffs={(action) => {
                    for (const d of pendingDiffs) handleResolveDiff(d.filePath, action);
                  }}
                  onUnloadSuggestion={(kind, id) => client.send({ type: "suggestions/unload", kind, id })}
                  onDismissSuggestion={(kind, id) => {
                    setSuggestions((prev) => prev.filter((s) => !(s.kind === kind && s.id === id)));
                    client.send({ type: "suggestions/dismiss", kind, id });
                  }}
                  onOpenFile={openFile}
                  placeholder={streaming ? "Steer or queue a follow-up" : !models.length ? "Set up a model to send a task" : currentModelLabel ? `Ask ${currentModelLabel}` : "Ask anything"}
                  disabled={!!preparing || (!models.length && !streaming)}
                  variant={variant}
                  models={models}
                  currentModelId={currentModel}
                  onSelectModel={selectModel}
                  modes={modes}
                  currentMode={currentMode}
                  onSelectMode={selectMode}
                  effort={reasoningEffort}
                  onSelectEffort={selectEffort}
                />
              </footer>
            </main>
          </div>
        </> )}
      {showSearch && (
        <Suspense fallback={null}>
          <ConversationSearch
            client={client}
            chats={chats}
            onClose={() => setShowSearch(false)}
          />
        </Suspense>
      )}
      {showUpdate && (
        <div className="arc-modal-overlay" onClick={() => setShowUpdate(null)}>
          <div className="arc-modal arc-modal-sm" role="dialog" aria-modal="true" aria-label="Arc has been updated" onClick={(e) => e.stopPropagation()}>
            <header className="arc-modal-head">
              <h2>Arc has been updated</h2>
              <button className="arc-iconbtn" onClick={() => setShowUpdate(null)} title="Close" aria-label="Close"><X size={16} /></button>
            </header>
            <main className="arc-modal-body">
              <div className="arc-update">
                <p>See what changed in version {showUpdate.version}.</p>
                <button className="arc-update-cta" onClick={() => client.send({ type: "ui/openExternal", url: showUpdate.url })}>
                  View release notes
                </button>
              </div>
            </main>
          </div>
        </div>
      )}
      {variant === "fullscreen" && settings && (
        <Suspense fallback={null}>
          <SettingsModal
            request={settings}
            client={client}
            onClose={closeSettings}
            onUseChat={(t) => { setSettings(null); setPrefillText(t); setPrefillSeq((s) => s + 1); }}
            models={models}
            providers={providers}
            serverStates={serverStates}
            setServerStates={setServerStates}
            monoLogoText={monoLogoText}
            version={version}
            providerCatalog={providerCatalog}
            toolCatalog={toolCatalog}
          />
        </Suspense>
      )}
    </div>
  );
}
function compactionStepFor(message: ChatMessage): ProcessStep {
  const content = message.content || "";
  const m = /^## Compaction summary of (\d+) earlier messages/.exec(content);
  const count = m ? Number(m[1]) : null;
  return {
    id: `compaction-${message.id}`,
    type: "tool",
    toolName: "context.compact",
    title: count != null ? `Compacted ${count} messages` : "Context compacted",
    ts: message.ts,
    pending: false,
    noMark: true,
  };
}
const USER_COLLAPSE_LINES = 4;
const USER_COLLAPSE_CHARS = 600;
function UserBubbleText({ content, edited, expanded, onToggle }: { content: string; edited: boolean; expanded: boolean; onToggle: () => void }) {
  const long = content.split("\n").length > USER_COLLAPSE_LINES || content.length > USER_COLLAPSE_CHARS;
  if (!long) {
    return (
      <div className="arc-bubble-text">{content}{edited && (
        <span className="arc-msg-edited" title="Edited after sending"> (edited)</span>
      )}</div>
    );
  }
  return (
    <div className={`arc-bubble-text is-collapsible${expanded ? "" : " is-collapsed"}`}>{content}{edited && (
      <span className="arc-msg-edited" title="Edited after sending"> (edited)</span>
    )}
    <button className="arc-bubble-expand" aria-expanded={expanded} title={expanded ? "Collapse message" : "Expand message"} aria-label={expanded ? "Collapse message" : "Expand message"} onClick={onToggle}>
      <ChevronDown size={13} className={expanded ? "is-open" : ""} />
    </button>
    </div>
  );
}
const MessageBubble = memo(function MessageBubble({ message, client }: { message: ChatMessage; client?: RpcClient }) {
  const isUser = message.role === "user";
  const isTool = message.role === "tool";
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [msgExpanded, setMsgExpanded] = useState(false);
  const editRef = useRef<HTMLTextAreaElement>(null);
  if (isTool) {
    return (
      <div className="arc-bubble arc-bubble-tool" role="note">
        <span className="arc-bubble-tool-id">{message.toolCallId ?? "tool"}</span>
        <pre className="arc-bubble-tool-body">{message.content}</pre>
      </div>
    );
  }
  const userImages = (message as ChatMessage & { images?: { image_url: { url: string } }[] }).images;
  const userAttachments = (message as { attachments?: { uri: string; preview?: string }[] }).attachments;
  const attachPills = isUser && userAttachments?.length ? (
    <div className="arc-bubble-attachments">
      {userAttachments.map((a) => (
        <span key={a.uri} className="arc-attach-pill" title={a.uri}>
          <Paperclip size={11} />
          <span className="arc-attach-pill-text">{a.preview ?? a.uri}</span>
        </span>
      ))}
    </div>
  ) : null;
  const imgs = userImages?.length ? (
    <div className="arc-bubble-images">
      {userImages.map((img, i) => (
        <img key={i} src={img.image_url.url} alt={`Pasted ${i + 1}`} className="arc-bubble-img" onClick={() => setEnlarged(img.image_url.url)} />
      ))}
    </div>
  ) : null;
  return (
    <>
      <div className={`arc-bubble ${isUser ? "arc-bubble-user" : "arc-bubble-assistant"}${isUser && editing ? " is-editing" : ""}`}>
        {isUser && attachPills}
        {isUser && imgs}
        {isUser ? (
          editing ? (
            <div className="arc-bubble-text" style={{ padding: 0 }}>
              <textarea
                ref={editRef}
                autoFocus
                defaultValue={message.content}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setEditing(false);
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    const newText = editRef.current?.value ?? "";
                    if (newText.trim()) {
                      client?.send({ type: "chat/editMessage", messageId: message.id, content: message.content, newContent: newText });
                    }
                    setEditing(false);
                  }
                }}
                style={{ width: "100%", minHeight: 120, maxHeight: "50vh", overflowY: "auto", background: "var(--vscode-input-background)", color: "var(--vscode-input-foreground)", border: "1px solid var(--vscode-input-border)", borderRadius: "var(--arc-radius)", padding: "8px 10px", font: "inherit", fontSize: 13, resize: "none", outline: "none", lineHeight: 1.5 }}
                rows={Math.min(24, Math.max(8, message.content.split("\n").length))}
              />
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "flex-start", gap: 4, flexDirection: "row-reverse" }}>
              <UserBubbleText content={message.content} edited={((message as unknown as { editedOriginal?: string }).editedOriginal !== undefined)} expanded={msgExpanded} onToggle={() => setMsgExpanded((v) => !v)} />
              {client && (
                <span style={{ display: "flex", gap: 2, opacity: 0, transition: "opacity 0.18s", flexShrink: 0, alignSelf: "flex-start", marginTop: 2 }} className="arc-msg-actions">
                  <button className="arc-iconbtn" style={{ width: 22, height: 22 }} title="Revert to here" onClick={() => { client.send({ type: "chat/revertToMessage", messageId: message.id, content: message.content, restoreFiles: true, loadToComposer: true }); }}>
                    <Undo2 size={12} />
                  </button>
                  <button className="arc-iconbtn" style={{ width: 22, height: 22 }} title="Edit message" onClick={() => { setEditing(true); }}>
                    <Pencil size={12} />
                  </button>
                </span>
              )}
            </div>
          )
        ) : (
          <div
            className="arc-bubble-text arc-md"
            dangerouslySetInnerHTML={{ __html: message.content ? renderMarkdown(message.content) : '<span class="arc-bubble-empty">(empty response)</span>' }}
          />
        )}
      </div>
      {enlarged && (
        <div className="arc-image-overlay" onClick={() => setEnlarged(null)}>
          <img src={enlarged} alt="Enlarged" />
        </div>
      )}
    </>
  );
});
function Onboarding({ client, logoUri, monoLogo, hasModels, hasProviders, onOpenSettings }: {
  client: RpcClient;
  logoUri: string;
  monoLogo: string;
  hasModels: boolean;
  hasProviders: boolean;
  onOpenSettings: (tab: SettingsTarget) => void;
}) {
  return (
    <div className="arc-onboarding">
      {logoUri && <img className="arc-onboarding-mark" src={logoUri} alt="Arc" onError={swapOnError(monoLogo)} />}
      {hasModels ? (
        <div className="arc-onboarding-actions">
          <button className="arc-btn-ghost" onClick={() => client.send({ type: "ui/attachSelection" })}><Paperclip size={13} />Attach selection</button>
          <button className="arc-btn-ghost" onClick={() => client.send({ type: "ui/attachGitDiff" })}><Diff size={13} />Attach unstaged diff</button>
        </div>
      ) : (
        <button className="arc-link" onClick={() => onOpenSettings(hasProviders ? "models" : "providers")}>{hasProviders ? "Add a model" : "Set up a provider"}</button>
      )}
    </div>
  );
}
function ChatList({
  chats, activeId, activity, onSelect, onNew, onSearch, onRename, onDelete, renaming, setRenaming, onCommitRename, todos, hideHeader,
}: {
  chats: ChatMeta[];
  activeId: string | null;
  activity?: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSearch: () => void;
  onRename: (id: string) => void;
  onDelete: (id: string) => void;
  renaming: { id: string; value: string } | null;
  setRenaming: (r: { id: string; value: string } | null) => void;
  onCommitRename: (id: string, value: string) => void;
  todos?: { id: string; text: string; state: "pending" | "in_progress" | "done" | "skipped" | "blocked" | "failed" }[] | null;
  hideHeader?: boolean;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  return (
    <aside className="arc-chatlist">
      {!hideHeader && (
        <div className="arc-chatlist-head">
          <span>Chats</span>
          <span style={{ display: "flex", alignItems: "center", gap: 2 }}>
            <button className="arc-iconbtn" title="Search conversations" onClick={onSearch}>
              <Search size={14} />
            </button>
            <button className="arc-iconbtn" onClick={onNew} title="New chat"><Plus size={15} /></button>
          </span>
        </div>
      )}
      <ul className="arc-chatlist-list">
        {chats.length === 0 && <li className="arc-chatlist-empty">No chats yet.</li>}
        {chats.map((c) => (
          <li
            key={c.id}
            className={`arc-chatlist-item ${c.id === activeId ? "is-active" : ""}`}
            aria-current={c.id === activeId ? "true" : undefined}
            role="button"
            tabIndex={0}
            onClick={() => onSelect(c.id)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(c.id); }
            }}
            onMouseLeave={() => { if (confirmId === c.id) setConfirmId(null); }}
          >
            {renaming?.id === c.id ? (
              <input
                className="arc-chatlist-rename"
                autoFocus
                value={renaming.value}
                onChange={(e) => setRenaming({ id: c.id, value: e.target.value })}
                onBlur={() => onCommitRename(c.id, renaming.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onCommitRename(c.id, renaming.value);
                  if (e.key === "Escape") setRenaming(null);
                }}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span className="arc-chatlist-title" title={c.title} onDoubleClick={(e) => { e.stopPropagation(); onRename(c.id); }}>
                {c.title}
                {c.id === activeId && activity && <span className="arc-chatlist-activity"><span className="arc-proc-bend" />{activity}</span>}
              </span>
            )}
            <span className="arc-chatlist-cost">{fmtMoney(c.cost)}</span>
            <span className="arc-chatlist-actions">
              <button className="arc-chatlist-action" title="Rename" aria-label={`Rename ${c.title}`} onClick={(e) => { e.stopPropagation(); onRename(c.id); }}><Pencil size={12} /></button>
              <button
                className={`arc-chatlist-action${confirmId === c.id ? " is-confirm" : ""}`}
                title={confirmId === c.id ? "Click again to delete" : "Delete"}
                aria-label={confirmId === c.id ? `Confirm delete ${c.title}` : `Delete ${c.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirmId === c.id) { setConfirmId(null); onDelete(c.id); }
                  else setConfirmId(c.id);
                }}
              ><Trash2 size={12} /></button>
            </span>
          </li>
        ))}
      </ul>
      {todos && todos.length > 0 && (
        <div className="arc-todo-sidebar">
          <TodoList items={todos} level={0} />
        </div>
      )}
    </aside>
  );
}