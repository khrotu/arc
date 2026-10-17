import { useState, type ReactNode } from "react";
import { Expand, RotateArrow } from "./anim";
export function slugifySectionTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
export function Section({ title, description, action, titleExtra, children, collapsible, nested, slug }: { title: string; description?: string; action?: ReactNode; titleExtra?: ReactNode; children: ReactNode; collapsible?: boolean; nested?: boolean; slug?: string }) {
  const [open, setOpen] = useState(true);
  const computedSlug = slug ?? slugifySectionTitle(title);
  if (!collapsible) {
    return (
      <section className="arc-section" data-section-slug={computedSlug}>
        <div className="arc-section-head">
          <div>
            <h2>{title}{titleExtra}</h2>
            {description && <p className="arc-section-desc">{description}</p>}
          </div>
          {action}
        </div>
        {children}
      </section>
    );
  }
  return (
    <section className={`arc-section${nested ? " arc-section-nested" : ""}`} data-section-slug={computedSlug}>
      <div className="arc-section-head">
        <button className="arc-cat-toggle" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Collapse" : "Expand"}><RotateArrow open={open} size={12} /></button>
        <div>
          <h2>{title}{titleExtra}</h2>
          {description && <p className="arc-section-desc">{description}</p>}
        </div>
        {action}
      </div>
      <Expand open={open} style={{ paddingLeft: 32 }}>{children}</Expand>
    </section>
  );
}
export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className={`arc-toggle ${checked ? "is-on" : ""}`} role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>
      <span className="arc-toggle-knob" />
    </button>
  );
}