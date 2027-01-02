import { useState, useEffect, type ReactNode, type CSSProperties } from "react";
const cssEase = "cubic-bezier(0.2, 0.8, 0.2, 1)";
export function Expand({ open, children, style }: { open: boolean; children: ReactNode; style?: CSSProperties }) {
  const [visible, setVisible] = useState(open);
  useEffect(() => {
    if (open) setVisible(true);
  }, [open]);
  if (!visible && !open) return null;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateRows: open ? "1fr" : "0fr",
        opacity: open ? 1 : 0,
        transition: `grid-template-rows var(--arc-dur) ${cssEase}, opacity 120ms ${cssEase}`,
        ...style,
      }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === "grid-template-rows" && !open) {
          setVisible(false);
        }
      }}
    >
      <div style={{ overflow: "hidden", minHeight: 0 }}>{children}</div>
    </div>
  );
}
export function FadeSlideIn({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={className}
      style={{
        animation: "arc-fade-slide-in var(--arc-dur) var(--arc-ease)",
      }}
    >
      {children}
    </div>
  );
}
export function ScaleIn({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <span
      style={{
        display: "inline-flex",
        animation: "arc-scale-in var(--arc-dur) var(--arc-ease)",
        ...style,
      }}
    >
      {children}
    </span>
  );
}
export function RotateArrow({ open, size = 13 }: { open: boolean; size?: number }) {
  const rot = open ? 90 : 0;
  return (
    <span
      className="arc-proc-chevron"
      style={{
        transform: `rotate(${rot}deg)`,
        transition: `transform var(--arc-dur) ${cssEase}`,
        display: "inline-flex",
      }}
    >
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="m9 18 6-6-6-6" />
      </svg>
    </span>
  );
}