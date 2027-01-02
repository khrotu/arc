import { useState, useRef, useEffect, useCallback, useLayoutEffect, type ReactNode } from "react";
import { ArrowUp, Paperclip, Square, X, Check, ChevronDown, CornerDownLeft } from "./icons";
import ModelPicker from "./ModelPicker";
import ModePicker from "./ModePicker";
import EffortPicker, { type Effort } from "./EffortPicker";
import { TodoList, type TodoItemUI } from "./TodoList";
import type { ComposerDraft, ModelDescriptor } from "@arc/host/protocol";
type Attachment = { uri: string; preview?: string };
type PasteBlock = ComposerDraft["pastes"][number];
const PASTE_COLLAPSE_CHARS = 1000;
const pasteMarker = (name: string) => `[${name}]`;
const PASTE_MARKER_RE = /\[Pasted content \d+\]/g;
function knownMarkers(pastes: PasteBlock[]): Set<string> {
  return new Set(pastes.map((p) => pasteMarker(p.name)));
}
function makeMarkerSpan(marker: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = "arc-paste-inline";
  s.contentEditable = "false";
  s.dataset.marker = marker;
  s.textContent = marker;
  return s;
}
function renderEditable(el: HTMLDivElement, value: string, markers: Set<string>) {
  el.textContent = "";
  const frag = document.createDocumentFragment();
  let last = 0;
  PASTE_MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PASTE_MARKER_RE.exec(value))) {
    if (m.index > last) frag.appendChild(document.createTextNode(value.slice(last, m.index)));
    if (markers.has(m[0])) frag.appendChild(makeMarkerSpan(m[0]));
    else frag.appendChild(document.createTextNode(m[0]));
    last = m.index + m[0].length;
  }
  if (last < value.length) frag.appendChild(document.createTextNode(value.slice(last)));
  if (!frag.textContent) frag.appendChild(document.createElement("br"));
  el.appendChild(frag);
}
function readEditable(el: HTMLDivElement): string {
  let out = "";
  el.childNodes.forEach((n) => {
    out += n.nodeName === "BR" ? "\n" : (n.textContent ?? "");
  });
  return out.replace(/\n$/, "");
}
function insertNodesAtCaret(el: HTMLDivElement, nodes: Node[]) {
  el.focus();
  const sel = window.getSelection();
  const placeEnd = () => {
    for (const n of nodes) el.appendChild(n);
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const fresh = window.getSelection();
    fresh?.removeAllRanges();
    fresh?.addRange(range);
  };
  if (!sel || !sel.rangeCount) {
    placeEnd();
    return;
  }
  const range = sel.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer)) {
    placeEnd();
    return;
  }
  range.deleteContents();
  const last = nodes[nodes.length - 1];
  for (const n of nodes) range.insertNode(n);
  range.setStartAfter(last);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}
function insertPlainAtCaret(el: HTMLDivElement, plain: string) {
  const nodes: Node[] = [];
  const parts = plain.split("\n");
  parts.forEach((part, i) => {
    if (i > 0) nodes.push(document.createElement("br"));
    if (part) nodes.push(document.createTextNode(part));
  });
  if (!nodes.length) nodes.push(document.createElement("br"));
  insertNodesAtCaret(el, nodes);
}
function AttachParent({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; inline: boolean } | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const compute = () => {
      const parent = parentRef.current;
      const menu = menuRef.current;
      if (!parent || !menu) return;
      const pr = parent.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const nestedInline = !!parent.closest(".arc-attach-submenu.is-inline");
      if (!nestedInline && pr.right + width <= vw - 8) {
        setPos({ left: pr.right, top: Math.max(8, Math.min(pr.bottom - height, vh - 8 - height)), inline: false });
        return;
      }
      if (!nestedInline && pr.left - width >= 8) {
        setPos({ left: pr.left - width, top: Math.max(8, Math.min(pr.bottom - height, vh - 8 - height)), inline: false });
        return;
      }
      setPos({ left: 0, top: 0, inline: true });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [open]);
  const inline = pos?.inline ?? false;
  return (
    <div
      className="arc-attach-parent"
      ref={parentRef}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}
    >
      <button
        className="arc-attach-item arc-attach-has-sub"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      >{label}</button>
      {open && (
        <div
          ref={menuRef}
          className={`arc-attach-submenu${inline ? " is-inline" : ""}`}
          style={inline
            ? { visibility: pos ? "visible" : "hidden" }
            : { left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
        >{children}</div>
      )}
    </div>
  );
}
type Props = {
  draft: Partial<ComposerDraft>;
  onDraft: (patch: Partial<ComposerDraft>) => void;
  onSend: (text: string, attachments?: Attachment[], images?: string[]) => void;
  onStop?: () => void;
  onGuidance?: (text: string) => void;
  streaming?: boolean;
  disabled?: boolean;
  pendingAttachment?: string | null;
  onAttach?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
  queued?: { text: string; mode: "queued" | "now"; attachmentCount: number; attachmentNames: string[] } | null;
  onCancelQueue?: () => void;
  onRevertQueue?: () => void;
  onUpdateQueue?: (text: string) => void;
  onQueueModeChange?: (mode: "queued" | "now") => void;
  prefillText?: string | null;
  prefillSeq?: number;
  prefillAttachments?: { uri: string; preview?: string }[] | null;
  prefillImages?: string[] | null;
  todos?: TodoItemUI[] | null;
  todosOpen?: boolean;
  onToggleTodos?: () => void;
  polishing?: boolean;
  polishPending?: { original: string; polished: string } | null;
  onRejectPolished?: () => void;
  polishLevel?: "off" | "basic" | "polish";
  onPolish?: (text: string) => void;
  routing?: boolean;
  routePending?: { modelLabel: string; confidence?: number } | null;
  onAcceptRouted?: () => void;
  onRejectRouted?: () => void;
  approval?: { description: string; queueCount: number } | null;
  approvalMenuOpen?: boolean;
  onToggleApprovalMenu?: () => void;
  onRespondApproval?: (allowed: boolean, rememberCommand?: string, rememberPrefix?: string) => void;
  approvalCommand?: string;
  approvalPrefix?: string;
  clarification?: { question: string; options: string[] } | null;
  onAnswerClarification?: (answer: string) => void;
  onDismissClarification?: () => void;
  suggestions?: { kind: string; id: string; label: string; detail?: string; tokens: number }[] | null;
  suggestionsOpen?: boolean;
  onToggleSuggestions?: () => void;
  onUnloadSuggestion?: (kind: string, id: string) => void;
  onDismissSuggestion?: (kind: string, id: string) => void;
  diffs?: { filePath: string; added: number; removed: number }[] | null;
  onResolveDiff?: (filePath: string, action: "accept" | "reject") => void;
  onResolveAllDiffs?: (action: "accept" | "reject") => void;
  onOpenFile?: (path: string) => void;
  variant: "sidebar" | "fullscreen";
  models: ModelDescriptor[];
  currentModelId: string;
  onSelectModel: (modelId: string) => void;
  modes: { slug: string; description: string }[];
  currentMode: string;
  onSelectMode: (mode: string) => void;
  effort: Effort;
  onSelectEffort: (effort: Effort) => void;
};
type DiffRow = { filePath: string; added: number; removed: number };
function DiffStat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="arc-composer-diffs-stat">
      <span className="is-add">+{added}</span>
      <span className="is-rem">−{removed}</span>
    </span>
  );
}
function DiffReview({ diffs, open, onToggle, onResolveDiff, onResolveAllDiffs, onOpenFile }: {
  diffs: DiffRow[];
  open: boolean;
  onToggle: () => void;
  onResolveDiff?: (filePath: string, action: "accept" | "reject") => void;
  onResolveAllDiffs?: (action: "accept" | "reject") => void;
  onOpenFile?: (path: string) => void;
}) {
  const n = diffs.length;
  return (
    <div className={`arc-composer-diffs ${open ? "is-open" : ""}`}>
      <div className="arc-composer-diffs-head">
        <button className="arc-composer-diffs-title" onClick={onToggle} aria-expanded={open}>
          Review {n} {n === 1 ? "file" : "files"}
        </button>
        <span className="arc-spacer" />
        {open ? <>
          <button
            className="arc-btn-ghost"
            onClick={() => onResolveAllDiffs?.("reject")}
            title={`Revert all ${n} ${n === 1 ? "file" : "files"}`}
          >
            {n === 1 ? "Revert" : "Revert all"}
          </button>
          <button
            className="arc-btn"
            onClick={() => onResolveAllDiffs?.("accept")}
            title={`Keep all ${n} ${n === 1 ? "file" : "files"}`}
          >
            {n === 1 ? "Keep" : "Keep all"}
          </button>
        </> : <DiffStat added={diffs.reduce((sum, d) => sum + d.added, 0)} removed={diffs.reduce((sum, d) => sum + d.removed, 0)} />}
        <button
          className="arc-iconbtn"
          onClick={onToggle}
          aria-expanded={open}
          title={open ? "Collapse" : "Expand"}
        >
          <ChevronDown size={13} className={open ? "is-open" : ""} />
        </button>
      </div>
      {open && (
        <div className="arc-composer-diffs-body">
          {diffs.map((d) => (
            <div key={d.filePath} className="arc-composer-diffs-row" tabIndex={0}>
              <button
                className="arc-composer-diffs-path"
                title={`Open ${d.filePath}`}
                onClick={() => onOpenFile?.(d.filePath)}
              >
                {d.filePath}
              </button>
              <DiffStat added={d.added} removed={d.removed} />
              <span className="arc-composer-diffs-actions">
                <button
                  className="arc-iconbtn is-reject"
                  title={`Revert the edit to ${d.filePath}`}
                  aria-label={`Revert the edit to ${d.filePath}`}
                  onClick={() => onResolveDiff?.(d.filePath, "reject")}
                >
                  <X size={13} />
                </button>
                <button
                  className="arc-iconbtn is-accept"
                  title={`Keep the edit to ${d.filePath}`}
                  aria-label={`Keep the edit to ${d.filePath}`}
                  onClick={() => onResolveDiff?.(d.filePath, "accept")}
                >
                  <Check size={13} />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export default function Composer({
  draft, onDraft,
  onSend, onStop, onGuidance, streaming, disabled, pendingAttachment, onAttach, placeholder, autoFocus = true, queued, onCancelQueue, onRevertQueue, onUpdateQueue, onQueueModeChange, prefillText, prefillSeq, prefillAttachments, prefillImages,
  todos, todosOpen, onToggleTodos, polishing, polishPending, onRejectPolished, polishLevel, onPolish,
  routing, routePending, onAcceptRouted, onRejectRouted,
  approval, approvalMenuOpen, onToggleApprovalMenu, onRespondApproval, approvalCommand, approvalPrefix,
  clarification, onAnswerClarification, onDismissClarification,
  suggestions, suggestionsOpen, onToggleSuggestions, onUnloadSuggestion, onDismissSuggestion,
  diffs, onResolveDiff, onResolveAllDiffs, onOpenFile,
  variant, models, currentModelId, onSelectModel, modes, currentMode, onSelectMode, effort, onSelectEffort,
}: Props) {
  const { text = "", attachments = [], images = [], pastes = [] } = draft;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [showDiffs, setShowDiffs] = useState<boolean>();
  const [panel, setPanel] = useState<"review" | "plan" | null>(null);
  const needsInput = !!approval || !!clarification;
  const diffsOpen = needsInput ? panel === "review" : showDiffs ?? !streaming;
  const planOpen = needsInput ? panel === "plan" : todosOpen;
  useEffect(() => { setPanel(null); }, [needsInput]);
  useEffect(() => { if (!diffs?.length) setShowDiffs(undefined); }, [diffs?.length]);
  const [editingQueue, setEditingQueue] = useState(false);
  const [queueDraft, setQueueDraft] = useState("");
  const queueLocked = !!queued;
  const ref = useRef<HTMLDivElement>(null);
  const textRef = useRef("");
  useEffect(() => { if (autoFocus && !disabled) ref.current?.focus(); }, [autoFocus, disabled]);
  const syncFromDom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const v = readEditable(el);
    textRef.current = v;
    onDraft({ text: v });
  }, [onDraft]);
  useLayoutEffect(() => {
    if (prefillText !== undefined && prefillText !== null) {
      const patch: Partial<ComposerDraft> = prefillText ? { text: prefillText } : { text: "", attachments: [], images: [], pastes: [] };
      if (prefillAttachments) {
        const uris = new Set(attachments.map((a) => a.uri));
        patch.attachments = [...attachments, ...prefillAttachments.filter((a) => !uris.has(a.uri))];
      }
      if (prefillImages) patch.images = [...new Set([...images, ...prefillImages])];
      onDraft(patch);
      ref.current?.focus();
    }
  }, [prefillText, prefillSeq]);
  useLayoutEffect(() => {
    if (polishPending) onDraft({ text: polishPending.polished });
  }, [polishPending]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (textRef.current !== text) {
      renderEditable(el, text, knownMarkers(pastes));
      textRef.current = text;
    }
  });
  useEffect(() => {
    if (pendingAttachment) {
      onDraft({ attachments: [
        ...attachments.filter((a) => a.preview !== pendingAttachment),
        { uri: pendingAttachment, preview: pendingAttachment },
      ] });
    }
  }, [pendingAttachment]);
  const routeActive = !!routing || !!routePending;
  const fullText = useCallback(() => {
    let out = text;
    for (const p of pastes) {
      const marker = pasteMarker(p.name);
      if (out.includes(marker)) out = out.split(marker).join(p.text.trim());
    }
    return out.trim();
  }, [text, pastes]);
  const removePaste = useCallback((id: number, name: string) => {
    const marker = pasteMarker(name);
    onDraft({ pastes: pastes.filter((x) => x.id !== id), text: text.split(marker).join("") });
  }, [onDraft, pastes, text]);
  const clearInputs = useCallback(() => {
    onDraft({ text: "", attachments: [], images: [], pastes: [] });
  }, [onDraft]);
  const submit = useCallback(() => {
    const t = fullText();
    if (!t || disabled) return;
    if (routeActive) return;
    if (polishLevel && polishLevel !== "off" && !polishing && !polishPending && onPolish) {
      onPolish(t);
      return;
    }
    onSend(t, attachments.length ? attachments : undefined, images.length ? images : undefined);
  }, [fullText, disabled, attachments, images, onSend, polishLevel, polishing, polishPending, onPolish, routeActive]);
  const hasAttachments = !!(attachments.length || images.length);
  const steer = () => {
    const t = fullText();
    if (!t || !onGuidance || !streaming || hasAttachments || queueLocked || routeActive || polishing) return;
    onGuidance(t);
    clearInputs();
  };
  const rejectRoute = () => {
    onRejectRouted?.();
  };
  const attach = () => {
    if (onAttach) return onAttach();
    (window as unknown as { __ARC_ATTACH?: () => void }).__ARC_ATTACH?.();
  };
  const attachFile = () => {
    (window as unknown as { __ARC_ATTACH_FILE?: () => void }).__ARC_ATTACH_FILE?.();
  };
  const attachProblems = () => {
    (window as unknown as { __ARC_ATTACH_PROBLEMS?: () => void }).__ARC_ATTACH_PROBLEMS?.();
  };
  const attachAllProblems = () => {
    (window as unknown as { __ARC_ATTACH_ALL_PROBLEMS?: () => void }).__ARC_ATTACH_ALL_PROBLEMS?.();
  };
  const attachFileProblems = () => {
    (window as unknown as { __ARC_ATTACH_FILE_PROBLEMS?: () => void }).__ARC_ATTACH_FILE_PROBLEMS?.();
  };
  const attachCurrentFile = () => {
    (window as unknown as { __ARC_ATTACH_CURRENT_FILE?: () => void }).__ARC_ATTACH_CURRENT_FILE?.();
  };
  const attachGitDiff = () => {
    (window as unknown as { __ARC_ATTACH_GIT_DIFF?: () => void }).__ARC_ATTACH_GIT_DIFF?.();
  };
  const attachGitStaged = () => {
    (window as unknown as { __ARC_ATTACH_GIT_STAGED?: () => void }).__ARC_ATTACH_GIT_STAGED?.();
  };
  const attachChangedFiles = () => {
    (window as unknown as { __ARC_ATTACH_CHANGED_FILES?: () => void }).__ARC_ATTACH_CHANGED_FILES?.();
  };
  const attachPullRequest = () => {
    (window as unknown as { __ARC_ATTACH_PR?: () => void }).__ARC_ATTACH_PR?.();
  };
  const [attachOpen, setAttachOpen] = useState(false);
  const attachRef = useRef<HTMLDivElement>(null);
  const [attachPos, setAttachPos] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (attachRef.current && !attachRef.current.contains(e.target as Node)) setAttachOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  useLayoutEffect(() => {
    if (!attachOpen) {
      setAttachPos(null);
      return;
    }
    const compute = () => {
      const wrap = attachRef.current;
      const el = wrap?.querySelector<HTMLElement>(".arc-attach-dropdown");
      if (!wrap || !el) return;
      const trigger = wrap.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const width = el.offsetWidth;
      let left = trigger.left;
      if (left + width > vw - 8) left = trigger.right - width;
      left = Math.max(8, Math.min(left, vw - 8 - width));
      setAttachPos({
        left,
        bottom: Math.max(8, vh - trigger.top + 6),
        maxHeight: Math.max(0, Math.min(vh - 16, trigger.top - 14)),
      });
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [attachOpen]);
  const todoCount = todos
    ? (() => {
      let done = 0, all = 0;
      const walk = (list: TodoItemUI[]) => {
        for (const t of list) {
          all++;
          if (t.state === "done" || t.state === "skipped") done++;
          if (t.children?.length) walk(t.children);
        }
      };
      walk(todos);
      return { done, all };
    })()
    : null;
  const currentTodo = todos
    ? (() => {
      const walk = (list: TodoItemUI[]): TodoItemUI | null => {
        for (const t of list) {
          if (t.state === "in_progress") return t;
          if (t.children?.length) {
            const c = walk(t.children);
            if (c) return c;
          }
        }
        return null;
      };
      const hit = walk(todos);
      if (hit) return hit;
      const next = (list: TodoItemUI[]): TodoItemUI | null => {
        for (const t of list) {
          if (t.state !== "done" && t.state !== "skipped") return t;
          if (t.children?.length) {
            const c = next(t.children);
            if (c) return c;
          }
        }
        return null;
      };
      return next(todos);
    })()
    : null;
  const planBodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!planOpen || !planBodyRef.current) return;
    const el = planBodyRef.current.querySelector<HTMLElement>(".arc-todo-sidebar-item-in_progress");
    el?.scrollIntoView({ block: "center" });
  }, [planOpen, todos]);
  const [approvalTitle, ...approvalDetails] = (approval?.description || "Approval required").split("\n\n");
  const commandPrompt = approvalTitle === "Run shell.run?" ? "Run this command?"
    : approvalTitle === "Run shell.backgroundRun?" ? "Run in the background?" : undefined;
  const approvalBody = commandPrompt && approvalCommand ? approvalCommand : approvalDetails.join("\n\n") || approvalCommand;
  const approvalBodyRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useLayoutEffect(() => {
    const el = approvalBodyRef.current;
    if (!el) return;
    el.scrollTop = 0;
    const measure = () => setMoreBelow(el.scrollHeight - el.scrollTop > el.clientHeight + 1);
    measure();
    window.addEventListener("resize", measure);
    el.addEventListener("scroll", measure);
    return () => { window.removeEventListener("resize", measure); el.removeEventListener("scroll", measure); };
  }, [approvalBody]);
  const queuePanel = queued ? (
    <div className="arc-composer-queue">
      <div className="arc-composer-queue-bar">
        <span className="arc-composer-queue-text" title={queued.text}><strong>Queued</strong> {queued.text}</span>
        {queued.attachmentCount > 0 && (
          <span className="arc-composer-qattach" title={queued.attachmentNames.join("\n")}>
            <Paperclip size={11} />
            <span>{queued.attachmentCount}</span>
          </span>
        )}
        <button
          className="arc-btn"
          onClick={() => onQueueModeChange?.(queued.mode === "now" ? "queued" : "now")}
          title={queued.mode === "now" ? "Keep queued: send after this turn" : "Stop the current turn and send immediately"}
        >
          {queued.mode === "now" ? "Queued" : "Send now"}
        </button>
        <button className="arc-btn-ghost" onClick={() => { setQueueDraft(queued.text); setEditingQueue(true); }} title="Edit queued message">Edit</button>
        <button className="arc-btn-ghost" onClick={onRevertQueue} title="Revert to composer">Revert</button>
        <button className="arc-iconbtn" onClick={onCancelQueue} title="Delete queued message" aria-label="Delete queued message">
          <X size={13} />
        </button>
      </div>
      {editingQueue && (
        <div className="arc-composer-qedit">
          <textarea value={queueDraft} onChange={(e) => setQueueDraft(e.target.value)} aria-label="Edit queued message" />
          <div className="arc-composer-qedit-actions">
            <button className="arc-btn-ghost" onClick={() => setEditingQueue(false)}>Cancel</button>
            <button
              className="arc-btn"
              onClick={() => { const v = queueDraft.trim(); if (!v) return; onUpdateQueue?.(v); setEditingQueue(false); }}
            >
              Requeue
            </button>
          </div>
        </div>
      )}
    </div>
  ) : null;
  return (
    <div className={`arc-composer ${disabled ? "is-disabled" : ""} ${streaming ? "is-busy" : ""} ${polishing ? "is-polishing" : ""} ${routing ? "is-routing" : ""}`}>
      {queuePanel}
      {polishPending && (
        <div className="arc-composer-polish">
          <div className="arc-composer-polish-actions">
            <button className="arc-btn-ghost" onClick={() => { onRejectPolished?.(); onDraft({ text: polishPending.original }); }}>Revert</button>
            <button className="arc-btn" onClick={submit}>Send</button>
          </div>
        </div>
      )}
      {routePending && (
        <div className="arc-composer-route">
          <div className="arc-composer-route-bar">
            <span className="arc-composer-route-label">
              Routed to <strong>{routePending.modelLabel}</strong>
            </span>
            <button className="arc-btn" onClick={onAcceptRouted}>Send</button>
            <button className="arc-btn-ghost" onClick={rejectRoute}>Reject</button>
          </div>
        </div>
      )}
      {clarification && (
        <div className="arc-composer-clar">
          <div className="arc-composer-clar-head">
            <span className="arc-composer-clar-title">Clarification needed</span>
            <span className="arc-spacer" />
            <button className="arc-iconbtn" title="Dismiss" aria-label="Dismiss clarification" onClick={() => onDismissClarification?.()}>
              <X size={13} />
            </button>
          </div>
          <div className="arc-composer-clar-q">{clarification.question}</div>
          {clarification.options.length > 0 && (
            <div className="arc-composer-clar-options">
              {clarification.options.map((opt, i) => (
                <button key={opt} className="arc-chip" onClick={() => onAnswerClarification?.(opt)}>
                  {opt}<kbd>{i + 1}</kbd>
                </button>
              ))}
            </div>
          )}
          <div className="arc-composer-clar-input">
            <input
              type="text"
              placeholder="Type your answer..."
              aria-label="Clarification answer"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const val = (e.target as HTMLInputElement).value.trim();
                  if (val) {
                    onAnswerClarification?.(val);
                    (e.target as HTMLInputElement).value = "";
                  }
                }
              }}
            />
            <button
              title="Submit answer"
              aria-label="Submit answer"
              onClick={(e) => {
                const input = (e.currentTarget.parentElement?.querySelector("input") as HTMLInputElement | null);
                const val = input?.value.trim();
                if (val) {
                  onAnswerClarification?.(val);
                  if (input) input.value = "";
                }
              }}
            ><CornerDownLeft size={13} /></button>
          </div>
        </div>
      )}
      {approval && (
        <div className="arc-composer-approval" role="group" aria-label="Approval required">
          <div className="arc-composer-approval-head">
            <span className="arc-approval-dot" />
            <span className="arc-composer-approval-q" role="status">{commandPrompt ?? approvalTitle}</span>
            {approval.queueCount > 1 && <span className="arc-composer-approval-meta">+{approval.queueCount - 1}</span>}
          </div>
          {approvalBody && (
            <div className="arc-composer-approval-body" ref={approvalBodyRef} tabIndex={0}>{approvalBody}</div>
          )}
          {approvalBody && moreBelow && <span className="arc-approval-scroll-hint">Scroll for more</span>}
          <div className="arc-composer-approval-actions">
            <div className="arc-approval-allow-group">
              <button className="arc-approval-allow" onClick={() => onRespondApproval?.(true)}>
                Allow once
              </button>
              {approvalCommand && <button
                className="arc-approval-allow-caret"
                onClick={() => onToggleApprovalMenu?.()}
                aria-expanded={approvalMenuOpen}
                aria-haspopup="menu"
                title="More approval options"
              >
                <ChevronDown size={13} />
              </button>}
              {approvalMenuOpen && (
                <div className="arc-approval-menu" role="menu">
                  <button role="menuitem" onClick={() => { if (approvalCommand) onRespondApproval?.(true, approvalCommand); }}>
                    Allow for this session
                  </button>
                  {approvalPrefix && <button role="menuitem" onClick={() => onRespondApproval?.(true, undefined, approvalPrefix)}>
                    Allow prefix: {approvalPrefix}
                  </button>}
                </div>
              )}
            </div>
            <button className="arc-approval-deny" onClick={() => { onRespondApproval?.(false); }}>
              Deny <kbd>Esc</kbd>
            </button>
          </div>
        </div>
      )}
      {diffs && diffs.length > 0 && (
        <DiffReview
          diffs={diffs}
          open={diffsOpen}
          onToggle={() => needsInput ? setPanel(diffsOpen ? null : "review") : setShowDiffs(!diffsOpen)}
          onResolveDiff={onResolveDiff}
          onResolveAllDiffs={onResolveAllDiffs}
          onOpenFile={onOpenFile}
        />
      )}
      {todos && todos.length > 0 && (
        <div className={`arc-composer-plan ${planOpen ? "is-open" : ""}`}>
          <button className="arc-composer-plan-head" aria-expanded={!!planOpen} onClick={() => needsInput ? setPanel(planOpen ? null : "plan") : onToggleTodos?.()}>
            {(planOpen || !currentTodo) && <span className="arc-composer-plan-title">Plan</span>}
            {!planOpen && currentTodo && (
              <span className={`arc-composer-plan-current ${currentTodo.state === "in_progress" ? "is-active" : ""}`}>{currentTodo.text}</span>
            )}
            {todoCount && <span className="arc-composer-plan-count">{todoCount.done}/{todoCount.all}</span>}
            <ChevronDown size={11} className={`arc-composer-plan-chevron ${planOpen ? "is-open" : ""}`} />
          </button>
          {planOpen && (
            <div className="arc-composer-plan-body" ref={planBodyRef}>
              <TodoList items={todos} level={0} />
            </div>
          )}
        </div>
      )}
      {suggestions && suggestions.length > 0 && (
        <div className={`arc-composer-suggestions ${suggestionsOpen ? "is-open" : ""}`}>
          <button className="arc-composer-plan-head" onClick={onToggleSuggestions} title="Unused context you can unload to save tokens">
            <span className="arc-composer-plan-title">Suggestions</span>
            <span className="arc-composer-suggest-save">
              save ~{(suggestions.reduce((s, x) => s + x.tokens, 0) / 1000).toFixed(1)}k
            </span>
            <span className="arc-composer-plan-count">{suggestions.length}</span>
            <ChevronDown size={11} className={`arc-composer-plan-chevron ${suggestionsOpen ? "is-open" : ""}`} />
          </button>
          {suggestionsOpen && (
            <div className="arc-composer-suggest-body">
              {suggestions.map((s) => (
                <div key={`${s.kind}:${s.id}`} className="arc-composer-suggest-row">
                  <div className="arc-composer-suggest-main">
                    <span className="arc-composer-suggest-label">{s.label}</span>
                    {s.detail && <span className="arc-composer-suggest-detail">{s.detail}</span>}
                  </div>
                  <span className="arc-composer-suggest-tokens">~{s.tokens >= 1000 ? `${(s.tokens / 1000).toFixed(1)}k` : s.tokens}</span>
                  <button
                    className="arc-btn-ghost arc-composer-suggest-unload"
                    title={s.kind === "mcp" || s.kind === "tool" ? `Unload ${s.label}` : `Dismiss suggestion`}
                    onClick={() => onUnloadSuggestion?.(s.kind, s.id)}
                  >
                    {s.kind === "mcp" || s.kind === "tool" ? "Unload" : "Dismiss"}
                  </button>
                  <button className="arc-iconbtn" title="Dismiss" aria-label={`Dismiss ${s.label}`} onClick={() => onDismissSuggestion?.(s.kind, s.id)}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="arc-composer-attachments">
          {attachments.map((a) => (
            <span key={a.uri} className="arc-attach-pill">
              <Paperclip size={11} />
              <span className="arc-attach-pill-text">{a.preview ?? a.uri}</span>
              <button className="arc-attach-pill-x" onClick={() => onDraft({ attachments: attachments.filter((x) => x.uri !== a.uri) })} aria-label="Remove">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className="arc-composer-images">
          {images.map((dataUrl, i) => (
            <span key={i} className="arc-image-chip">
              <img src={dataUrl} alt={`Pasted ${i + 1}`} onClick={() => setEnlarged(dataUrl)} />
              <button
                className="arc-image-chip-x"
                title="Remove image"
                aria-label={`Remove image ${i + 1}`}
                onClick={() => onDraft({ images: images.filter((_, j) => j !== i) })}
              ><X size={14} /></button>
            </span>
          ))}
        </div>
      )}
      {pastes.length > 0 && (
        <div className="arc-composer-pastes">
          {pastes.map((p) => {
            const lines = p.text.split("\n").length;
            return (
              <div key={p.id} className="arc-paste">
                <span className="arc-attach-pill is-paste">
                  <button className="arc-paste-pill" onClick={() => onDraft({ pastes: pastes.map((x) => x.id === p.id ? { ...x, expanded: !x.expanded } : x) })} aria-expanded={p.expanded} title={p.expanded ? "Collapse pasted content" : "Expand and edit pasted content"}>
                    <span className="arc-attach-pill-text">{p.name} | {lines} {lines === 1 ? "line" : "lines"}</span>
                    <ChevronDown size={11} className={p.expanded ? "is-open" : ""} />
                  </button>
                  <button className="arc-attach-pill-x" onClick={() => removePaste(p.id, p.name)} aria-label="Remove pasted content">
                    <X size={11} />
                  </button>
                </span>
                {p.expanded && (
                  <textarea
                    className="arc-paste-editor"
                    value={p.text}
                    onChange={(e) => onDraft({ pastes: pastes.map((x) => x.id === p.id ? { ...x, text: e.target.value } : x) })}
                    rows={Math.min(10, Math.max(3, p.text.split("\n").length))}
                    aria-label="Edit pasted content"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div
        ref={ref}
        className={`arc-composer-editable${text ? "" : " is-empty"}${disabled || polishing || routeActive || queueLocked ? " is-disabled" : ""}`}
        contentEditable={!disabled && !polishing && !routeActive && !queueLocked}
        role="textbox"
        aria-multiline="true"
        aria-disabled={!!(disabled || polishing || routeActive || queueLocked)}
        aria-label={placeholder ?? "Ask Arc anything..."}
        data-placeholder={queueLocked ? "" : placeholder ?? "Ask Arc anything..."}
        suppressContentEditableWarning
        onInput={syncFromDom}
        onPaste={(e) => {
          const items = e.clipboardData?.items;
          if (items) {
            for (let i = 0; i < items.length; i++) {
              if (items[i].type.startsWith("image/")) {
                const blob = items[i].getAsFile();
                if (!blob) continue;
                const reader = new FileReader();
                reader.onload = () => {
                  if (!ref.current || imagesRef.current.length >= 10) return;
                  imagesRef.current = [...imagesRef.current, reader.result as string];
                  onDraft({ images: imagesRef.current });
                };
                reader.readAsDataURL(blob);
                e.preventDefault();
              }
            }
          }
          const plain = e.clipboardData?.getData("text/plain") ?? "";
          if (!plain) return;
          e.preventDefault();
          const el = ref.current;
          if (!el) return;
          if (plain.length >= PASTE_COLLAPSE_CHARS) {
            const id = (pastes.at(-1)?.id ?? 0) + 1;
            const name = `Pasted content ${id}`;
            onDraft({ pastes: [...pastes, { id, name, text: plain, expanded: false }] });
            insertNodesAtCaret(el, [makeMarkerSpan(pasteMarker(name))]);
          } else {
            insertPlainAtCaret(el, plain);
          }
          syncFromDom();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || disabled || polishing || queueLocked || routeActive) return;
          if (e.key === "Enter" && e.ctrlKey && streaming && onGuidance) {
            e.preventDefault();
            steer();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault(); submit();
          }
        }}
      />
      <div className="arc-composer-bar">
        <div className="arc-composer-pickers">
          {modes.length > 0 && (
            <ModePicker modes={modes} currentMode={currentMode} onSelect={onSelectMode} compact />
          )}
          <ModelPicker models={models} currentModelId={currentModelId} onSelect={onSelectModel} compact />
          <EffortPicker effort={effort} onSelect={onSelectEffort} variant={variant} compact />
        </div>
        <span className="arc-spacer" />
        <div className="arc-attach-wrap" ref={attachRef}>
          <button className="arc-composer-tool" title="Attach" onClick={() => setAttachOpen((o) => !o)} disabled={disabled}>
            <Paperclip size={14} />
          </button>
          {attachOpen && (
            <div
              className="arc-attach-dropdown"
              style={{
                left: attachPos?.left ?? 0,
                bottom: attachPos?.bottom ?? 0,
                maxHeight: attachPos?.maxHeight,
                visibility: attachPos ? "visible" : "hidden",
              }}
            >
              <button className="arc-attach-item" onClick={() => { attach(); setAttachOpen(false); }}>Attach selection</button>
              <AttachParent label="Attach file">
                <button className="arc-attach-item" onClick={() => { attachCurrentFile(); setAttachOpen(false); }}>Current file</button>
                <button className="arc-attach-item" onClick={() => { attachFile(); setAttachOpen(false); }}>Select...</button>
              </AttachParent>
              <AttachParent label="Attach problems">
                <button className="arc-attach-item" onClick={() => { attachProblems(); setAttachOpen(false); }}>Current file</button>
                <button className="arc-attach-item" onClick={() => { attachAllProblems(); setAttachOpen(false); }}>All files</button>
                <button className="arc-attach-item" onClick={() => { attachFileProblems(); setAttachOpen(false); }}>Select...</button>
              </AttachParent>
              <AttachParent label="Attach from Git">
                <button className="arc-attach-item" onClick={() => { attachGitDiff(); setAttachOpen(false); }}>Unstaged diff</button>
                <button className="arc-attach-item" onClick={() => { attachGitStaged(); setAttachOpen(false); }}>Staged diff</button>
                <button className="arc-attach-item" onClick={() => { attachChangedFiles(); setAttachOpen(false); }}>Changed files</button>
                <div className="arc-attach-sep" />
                <AttachParent label="Pull request">
                  <button className="arc-attach-item" onClick={() => { attachPullRequest(); setAttachOpen(false); }}>Current branch</button>
                </AttachParent>
              </AttachParent>
            </div>
          )}
        </div>
        {streaming ? (
          <div className="arc-send-group">
            <button className="arc-composer-send is-stop" onClick={onStop} title="Stop">
              <Square size={12} strokeWidth={2.5} />
            </button>
            {fullText() && !queueLocked && !routeActive && !polishing && (
              <>
                {onGuidance && <button className="arc-btn-ghost" onClick={steer} disabled={hasAttachments} title={hasAttachments ? "Queue to include attachments" : "Guide the current run (Ctrl+Enter)"}>Steer</button>}
                <button className="arc-composer-send" onClick={submit} title="Queue after this run (Enter)">Queue</button>
              </>
            )}
          </div>
        ) : (
          <button className="arc-composer-send" onClick={submit} disabled={disabled || polishing || routeActive || queueLocked || !fullText()} title="Send (Enter)">
            <ArrowUp size={15} strokeWidth={2.5} />
          </button>
        )}
      </div>
      {enlarged && (
        <div className="arc-image-overlay" onClick={() => setEnlarged(null)}>
          <img src={enlarged} alt="Enlarged" />
        </div>
      )}
    </div>
  );
}