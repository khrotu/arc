import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { Search, ChevronDown } from "./icons";
import ModelIcon from "./ModelIcon";
import type { ModelDescriptor, ModelTier } from "@arc/host/protocol";
export const AUTO_MODEL_ID = "auto";
const TIER_ORDER: Record<ModelTier, number> = { max: 0, high: 1, medium: 2, low: 3 };
const TIER_LABELS: Record<ModelTier, string> = { max: "max", high: "high", medium: "medium", low: "low" };
type Props = {
  models: ModelDescriptor[];
  currentModelId: string;
  onSelect: (modelId: string) => void;
  compact?: boolean;
};
export default function ModelPicker({ models, currentModelId, onSelect, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<number>();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const autoSelected = currentModelId === AUTO_MODEL_ID;
  const sorted = useMemo(
    () => [...models].sort((a, b) => (TIER_ORDER[a.tier] ?? 99) - (TIER_ORDER[b.tier] ?? 99)),
    [models],
  );
  const filtered = useMemo(() => {
    if (!query.trim()) return sorted;
    const q = query.toLowerCase();
    return sorted.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.tier.toLowerCase().includes(q),
    );
  }, [sorted, query]);
  const current = models.find((m) => m.id === currentModelId);
  const activeIdx = highlighted ?? (query.trim() ? 0 : sorted.findIndex((m) => m.id === currentModelId) + 1);
  const reset = useCallback(() => {
    setOpen(false);
    setQuery("");
    setHighlighted(undefined);
  }, []);
  const toggle = () => open ? reset() : setOpen(true);
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        reset();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, reset]);
  useEffect(() => {
    if (!open || !listRef.current) return;
    const focusable = listRef.current.querySelectorAll<HTMLElement>(".arc-model-dropdown-item");
    focusable[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, open]);
  const q = query.trim().toLowerCase();
  const showAuto = !q || "auto mode".includes(q) || q.includes("auto");
  const modelStartIdx = showAuto ? 1 : 0;
  const handleKey = (e: React.KeyboardEvent) => {
    if (!open) return;
    const total = filtered.length + (showAuto ? 1 : 0);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlighted((activeIdx + 1) % Math.max(1, total));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlighted((activeIdx - 1 + total) % Math.max(1, total));
        break;
      case "Enter":
        e.preventDefault();
        if (showAuto && activeIdx === 0) selectModel(AUTO_MODEL_ID);
        else if (filtered[activeIdx - modelStartIdx]) selectModel(filtered[activeIdx - modelStartIdx].id);
        break;
      case "Escape":
        e.preventDefault();
        reset();
        break;
    }
  };
  const selectModel = (id: string) => {
    onSelect(id);
    reset();
  };
  const triggerTitle = autoSelected
    ? "Auto mode (route by difficulty)"
    : current ? `${current.label} | ${TIER_LABELS[current.tier]}` : "Select model";
  if (models.length === 0) {
    return (
      <div className="arc-model">
        <button className={`arc-model-trigger arc-model-trigger-empty${compact ? " arc-model-trigger-compact" : ""}`} disabled title="No models configured" aria-label="No models configured">
          {compact ? <ModelIcon size={15} /> : <span className="arc-model-trigger-label">No models</span>}
        </button>
      </div>
    );
  }
  return (
    <div className="arc-model" ref={containerRef} onKeyDown={handleKey}>
      {compact ? (
        <button
          className={`arc-model-trigger arc-model-trigger-compact ${open ? "is-open" : ""}`}
          aria-label={triggerTitle}
          onClick={toggle}
          title={triggerTitle}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          {autoSelected ? <ModelIcon modelId={AUTO_MODEL_ID} size={15} /> : (
            <ModelIcon
              modelId={currentModelId}
              label={current?.label}
              remoteModel={current?.providers.filter((p) => p.remoteModel).sort((a, b) => a.priority - b.priority)[0]?.remoteModel}
              size={15}
            />
          )}
        </button>
      ) : (
        <button
          className={`arc-model-trigger ${open ? "is-open" : ""}`}
          onClick={toggle}
          title={triggerTitle}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span className="arc-model-trigger-label">
            {autoSelected ? "Auto mode" : current ? current.label : "Select model"}
          </span>
          <ChevronDown size={12} className={`arc-model-trigger-chevron ${open ? "is-open" : ""}`} />
        </button>
      )}
      {open && (
        <div className="arc-model-dropdown">
          <div className="arc-model-dropdown-search">
            <Search size={13} className="arc-model-dropdown-search-icon" />
            <input
              ref={inputRef}
              className="arc-model-dropdown-search-input"
              placeholder="Search models..."
              aria-label="Search models"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setHighlighted(undefined); }}
            />
          </div>
          <div className="arc-model-dropdown-list" role="listbox" aria-label="Models" ref={listRef} onMouseLeave={() => setHighlighted(undefined)}>
            {showAuto && (
              <button
                className={`arc-model-dropdown-item ${autoSelected ? "is-selected" : ""} ${activeIdx === 0 ? "is-active" : ""}`}
                role="option" aria-selected={autoSelected}
                onClick={() => selectModel(AUTO_MODEL_ID)}
                onMouseEnter={() => setHighlighted(0)}
              >
                <span className="arc-model-dropdown-item-label">Auto mode</span>
              </button>
            )}
            {!showAuto && filtered.length === 0 ? (
              <div className="arc-model-dropdown-empty">No models match "{query}"</div>
            ) : (
              filtered.map((m, i) => {
                const idx = modelStartIdx + i;
                return (
                  <button
                    key={m.id}
                    role="option" aria-selected={m.id === currentModelId} title={m.label}
                    className={`arc-model-dropdown-item ${m.id === currentModelId ? "is-selected" : ""} ${idx === activeIdx ? "is-active" : ""}`}
                    onClick={() => selectModel(m.id)}
                    onMouseEnter={() => setHighlighted(idx)}
                  >
                    <span className="arc-model-dropdown-item-label">{m.label}</span>
                    <span className="arc-model-dropdown-item-tier">
                      {TIER_LABELS[m.tier]}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}