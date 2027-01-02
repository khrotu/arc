import { useEffect, useState } from "react";
import { Section } from "./primitives";
import type { RpcClient } from "../rpc";
type DeleteTarget = { id: "chats" | "keys" | "checkpoints" | "agentState"; label: string; meta: string };
const TARGETS: DeleteTarget[] = [
  { id: "chats", label: "Chat history", meta: "all saved chats" },
  { id: "keys", label: "Provider keys", meta: "stored API keys, MCP secrets, and audit data" },
  { id: "checkpoints", label: "Checkpoints", meta: "saved file-restore points" },
  { id: "agentState", label: "Agent state", meta: "persisted agent snapshots" },
];
function DeleteDataSection({ client }: { client: RpcClient }) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<{ kind: "idle" | "working" | "done" | "error"; text?: string }>({ kind: "idle" });
  useEffect(() => {
    const off = client.onType("data/deleteResult", (e) => {
      if (e.error) setStatus({ kind: "error", text: e.error });
      else if (!e.deleted.length) setStatus({ kind: "idle" });
      else setStatus({ kind: "done", text: `Deleted: ${e.deleted.join(", ")}` });
      setConfirming(false);
    });
    return off;
  }, [client]);
  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setChecked(next);
    setConfirming(false);
  };
  const toggleAll = () => {
    setChecked((prev) => (prev.size === TARGETS.length ? new Set() : new Set(TARGETS.map((t) => t.id))));
    setConfirming(false);
  };
  const startDelete = () => {
    if (!checked.size) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setStatus({ kind: "working", text: "Deleting selected data..." });
    client.send({
      type: "data/delete",
      targets: {
        chats: checked.has("chats"),
        keys: checked.has("keys"),
        checkpoints: checked.has("checkpoints"),
        agentState: checked.has("agentState"),
      },
    });
  };
  return (
    <Section title="Delete user data" description="Permanently remove selected local Arc data." action={<button className="arc-link" disabled={status.kind === "working"} onClick={toggleAll}>{checked.size === TARGETS.length ? "Deselect all" : "Select all"}</button>}>
      <ul className="arc-rows">
        {TARGETS.map((t) => (
          <li key={t.id} className="arc-row">
            <label className="arc-row-main arc-choice">
              <span className="arc-row-label">{t.label}</span>
              <span className="arc-row-meta">{t.meta}</span>
              <span className="arc-spacer" />
              <input type="checkbox" checked={checked.has(t.id)} onChange={() => toggle(t.id)} disabled={status.kind === "working"} />
            </label>
          </li>
        ))}
      </ul>
      {status.kind === "error" && <p className="arc-section-desc" style={{ color: "var(--vscode-errorForeground)" }}>{status.text}</p>}
      {status.kind === "done" && <p className="arc-section-desc" style={{ color: "var(--vscode-charts-green, var(--vscode-descriptionForeground))" }}>{status.text}</p>}
      {status.kind === "working" && <p className="arc-section-desc">{status.text}</p>}
      {confirming && <p className="arc-section-desc" role="alert">Delete {TARGETS.filter((t) => checked.has(t.id)).map((t) => t.label).join(", ")}? This cannot be undone.</p>}
      <div className="arc-form-actions">
        <button className={confirming ? "arc-btn is-danger" : "arc-btn-ghost"} disabled={status.kind === "working" || checked.size === 0} onClick={startDelete}>{confirming ? "Confirm delete" : "Delete selected"}</button>
        {confirming && <button className="arc-btn-ghost" disabled={status.kind === "working"} onClick={() => setConfirming(false)}>Cancel</button>}
      </div>
    </Section>
  );
}
export { DeleteDataSection };