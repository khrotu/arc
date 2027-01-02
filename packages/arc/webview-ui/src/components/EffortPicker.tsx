import { useState, useRef, useEffect } from "react";
import { ChevronDown, Info } from "./icons";
type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const EFFORTS: { value: Effort; label: string }[] = [
  { value: "none", label: "None" },
  { value: "minimal", label: "Minimal" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
];
export function isEffort(v: string): v is Effort {
  return (EFFORTS as { value: string }[]).some((e) => e.value === v);
}
type Props = {
  effort: Effort;
  onSelect: (effort: Effort) => void;
  variant: "sidebar" | "fullscreen";
  compact?: boolean;
};
export default function EffortPicker({ effort, onSelect, variant, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const isFull = variant === "fullscreen";
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);
  useEffect(() => { if (open) setActiveIdx(EFFORTS.findIndex((e) => e.value === effort)); }, [open, effort]);
  const current = EFFORTS.find((e) => e.value === effort) ?? EFFORTS[4];
  const select = (value: Effort) => { onSelect(value); setOpen(false); };
  const handleKey = (e: React.KeyboardEvent) => {
    if (!open) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % EFFORTS.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + EFFORTS.length) % EFFORTS.length);
        break;
      case "Enter":
        e.preventDefault();
        if (EFFORTS[activeIdx]) select(EFFORTS[activeIdx].value);
        break;
      case "Escape":
        e.preventDefault();
        setOpen(false);
        break;
    }
  };
  return (
    <div className="arc-effort-picker" ref={ref} onKeyDown={handleKey}>
      {compact ? (
        <button
          className={`arc-effort-trigger arc-effort-trigger-compact ${open ? "is-open" : ""}`}
          aria-label={`Reasoning effort: ${current.label}`}
          onClick={() => setOpen((o) => !o)}
          title="Reasoning effort"
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span className="arc-effort-value">{current.label}</span>
        </button>
      ) : (
        <button
          className={`arc-effort-trigger ${isFull ? "arc-effort-trigger-full" : ""}`}
          onClick={() => setOpen((o) => !o)}
          title="Reasoning effort"
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span className="arc-effort-value">{current.label}</span>
          <ChevronDown size={11} className={`arc-effort-chevron ${open ? "arc-effort-chevron-open" : ""}`} />
        </button>
      )}
      {open && (
        <div className="arc-effort-dropdown">
          <div className="arc-effort-header">
            <span>Reasoning effort</span>
            <span className="arc-info-icon" title="Some models may not support reasoning effort parameters. Unsupported values are automatically skipped.">
              <Info size={12} />
            </span>
          </div>
          <div className="arc-effort-dropdown-list" role="listbox" aria-label="Reasoning effort" onMouseLeave={() => setActiveIdx(-1)}>
            {EFFORTS.map((e, i) => (
              <button
                key={e.value}
                role="option" aria-selected={e.value === effort}
                className={`arc-effort-item ${e.value === effort ? "is-selected" : ""} ${i === activeIdx ? "is-active" : ""}`}
                onClick={() => select(e.value)}
                onMouseEnter={() => setActiveIdx(i)}
              >
                {e.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
export type { Effort };