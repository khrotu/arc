import { useEffect, useState } from "react";
import { Section } from "./primitives";
import type { RpcClient, HostEvent } from "../rpc";
import type { ProviderKind } from "@arc/host/protocol";
type ImportAgentSummaryPreview = {
  agent: string;
  via: string;
  chats: number;
  messages: number;
  credentials: { key: string; provider: string; label: string; baseUrl?: string; kind: ProviderKind; keyPreview: string }[];
  mcpServers: { name: string; transport: string; enabled: boolean }[];
  skills: { name: string; description: string }[];
  memories: { category: string; preview: string }[];
  rules: { name: string; preview: string }[];
  modes: { slug: string; name: string }[];
  prompts: { name: string; preview: string }[];
};
type ImportStatus = { kind: "idle" | "scanning" | "importing" | "done" | "error"; text?: string; pct?: number };
type ExtraKind = "mcp" | "skill" | "memory" | "rule" | "mode" | "prompt";
type ImportItem = { id: string; kind: "chats" | "cred" | ExtraKind; label: string; meta: string; key?: string; extraKey?: string };
function ImportSection({ client }: { client: RpcClient }) {
  const [agents, setAgents] = useState<ImportAgentSummaryPreview[] | undefined>(undefined);
  const [selected, setSelected] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [importedKeys, setImportedKeys] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<ImportStatus>({ kind: "idle" });
  useEffect(() => {
    const off = client.onType(["import/scanResult", "import/chatProgress", "import/chatDone", "import/extrasDone"], (e: HostEvent) => {
      if (e.type === "import/scanResult") {
        setAgents(e.agents as unknown as ImportAgentSummaryPreview[]);
        setStatus({ kind: "idle" });
      } else if (e.type === "import/chatProgress") {
        const pct = e.total > 0 ? Math.round((e.done / e.total) * 100) : 0;
        setStatus({ kind: "importing", text: `Importing chats: ${e.done} / ${e.total}`, pct });
      } else if (e.type === "import/chatDone") {
        setStatus(e.error
          ? { kind: "error", text: e.error }
          : { kind: "done", text: `Imported ${e.chats} chat${e.chats === 1 ? "" : "s"} (${e.messages} message${e.messages === 1 ? "" : "s"})`, pct: 100 });
      } else if ((e as { type: string }).type === "import/extrasDone") {
        const ex = e as unknown as { error?: string; kind: string; count: number };
        setStatus(ex.error
          ? { kind: "error", text: ex.error }
          : { kind: "done", text: `Imported ${ex.count} ${ex.kind}${ex.count === 1 ? "" : "s"}`, pct: 100 });
      }
    });
    return off;
  }, [client]);
  useEffect(() => {
    setStatus({ kind: "scanning" });
    client.send({ type: "import/scan" });
  }, [client]);
  const agent = agents?.find((a) => a.agent === selected);
  const shorten = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}...` : s);
  const items: ImportItem[] = agent
    ? [
      ...(agent.chats > 0 ? [{ id: `${agent.agent}|chats`, kind: "chats" as const, label: "Chat history", meta: `${agent.chats} chat${agent.chats === 1 ? "" : "s"} | ${agent.messages} message${agent.messages === 1 ? "" : "s"}` }] : []),
      ...agent.credentials.map((c) => ({ id: `${agent.agent}|${c.key}`, kind: "cred" as const, label: c.label, meta: c.keyPreview, key: c.key })),
      ...(agent.mcpServers ?? []).map((m) => ({ id: `${agent.agent}|mcp:${m.name}`, kind: "mcp" as const, label: `MCP ${m.name}`, meta: `${m.transport}${m.enabled ? "" : " | disabled"}`, extraKey: `mcp:${m.name}` })),
      ...(agent.skills ?? []).map((m) => ({ id: `${agent.agent}|skill:${m.name}`, kind: "skill" as const, label: `Skill ${m.name}`, meta: shorten(m.description), extraKey: `skill:${m.name}` })),
      ...(agent.modes ?? []).map((m) => ({ id: `${agent.agent}|mode:${m.slug}`, kind: "mode" as const, label: `Mode ${m.slug}`, meta: m.name, extraKey: `mode:${m.slug}` })),
      ...(agent.rules ?? []).map((m) => ({ id: `${agent.agent}|rule:${m.name}`, kind: "rule" as const, label: `Rule ${m.name}`, meta: shorten(m.preview), extraKey: `rule:${m.name}` })),
      ...(agent.prompts ?? []).map((m) => ({ id: `${agent.agent}|prompt:${m.name}`, kind: "prompt" as const, label: `Prompt ${m.name}`, meta: shorten(m.preview), extraKey: `prompt:${m.name}` })),
      ...(agent.memories ?? []).map((m, i) => ({ id: `${agent.agent}|memory:${i}:${m.category}`, kind: "memory" as const, label: `Memory ${m.category}`, meta: shorten(m.preview), extraKey: `memory:${i}:${m.category}` })),
    ]
    : [];
  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setChecked(next);
  };
  const importing = status.kind === "importing";
  const doImport = () => {
    if (!agent) return;
    const wantChats = checked.has(`${agent.agent}|chats`);
    const keys = agent.credentials.filter((c) => checked.has(`${agent.agent}|${c.key}`) && !importedKeys.has(`${agent.agent}|${c.key}`)).map((c) => c.key);
    const extrasByKind = new Map<ExtraKind, string[]>();
    for (const item of items) {
      if (item.kind === "chats" || item.kind === "cred" || !item.extraKey) continue;
      if (!checked.has(item.id) || importedKeys.has(item.id)) continue;
      const list = extrasByKind.get(item.kind) ?? [];
      list.push(item.extraKey);
      extrasByKind.set(item.kind, list);
    }
    let started = false;
    if (keys.length) {
      client.send({ type: "import/credentials", agent: agent.agent, keys });
      setImportedKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.add(`${agent.agent}|${k}`);
        return next;
      });
      started = true;
    }
    if (wantChats) {
      setStatus({ kind: "importing", text: "Starting chat import", pct: 0 });
      client.send({ type: "import/chats", agent: agent.agent });
      started = true;
    }
    for (const [kind, klist] of extrasByKind) {
      client.send({ type: "import/extras", agent: agent.agent, kind, keys: klist });
      setImportedKeys((prev) => {
        const next = new Set(prev);
        for (const k of klist) {
          const item = items.find((i) => i.kind === kind && i.extraKey === k);
          if (item) next.add(item.id);
        }
        return next;
      });
      started = true;
    }
    if (started && !wantChats) setStatus({ kind: "done", text: "Import requested" });
    else if (!started) return;
  };
  const pending = items.filter((i) => i.kind === "chats" || !importedKeys.has(i.id));
  const allSelected = pending.length > 0 && pending.every((i) => checked.has(i.id));
  const toggleAll = () => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const i of pending) next.delete(i.id);
      } else {
        for (const i of pending) next.add(i.id);
      }
      return next;
    });
  };
  return (
    <Section title="Import data" description="Copy chats, credentials, and settings from other agentic extensions.">
      {status.kind === "scanning" && <p className="arc-section-desc">Scanning for other agentic extensions...</p>}
      {status.kind === "error" && <p className="arc-section-desc" style={{ color: "var(--vscode-errorForeground)" }}>{status.text}</p>}
      {agents?.length === 0 && <p className="arc-section-desc">No other agentic extension data found on this machine.</p>}
      {agents !== undefined && agents.length > 0 && (
        <>
          <div className="arc-row-main" style={{ marginBottom: 8 }}>
            <span className="arc-row-label">Source</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" value={selected} onChange={(e) => { setSelected(e.target.value); setChecked(new Set()); }} disabled={importing} style={{ maxWidth: 220 }}>
              <option value="">Select an extension</option>
              {agents.map((a) => <option key={a.agent} value={a.agent}>{a.agent}</option>)}
            </select>
          </div>
          {agent && pending.length > 0 && (
            <>
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
                <button className="arc-btn" style={{ fontSize: 11, padding: "2px 10px" }} onClick={toggleAll} disabled={importing}>{allSelected ? "Deselect all" : "Select all"}</button>
              </div>
              <ul className="arc-rows">
                {pending.map((i) => (
                  <li key={i.id} className="arc-row">
                    <div className="arc-row-main">
                      <span className="arc-row-label">{i.label}</span>
                      <span className="arc-row-meta">{i.meta}</span>
                      <span className="arc-spacer" />
                      <input type="checkbox" checked={checked.has(i.id)} onChange={() => toggle(i.id)} disabled={importing} />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {agent && pending.length === 0 && <p className="arc-section-desc">Nothing left to import from {agent.agent}.</p>}
          {status.kind === "importing" && (
            <div className="arc-progress-wrap">
              <div className="arc-progress-bar"><div className="arc-progress-fill" style={{ width: `${status.pct ?? 0}%` }} /></div>
              <p className="arc-progress-text">{status.text}</p>
            </div>
          )}
          {status.kind === "done" && <p className="arc-section-desc" style={{ color: "var(--vscode-charts-green, var(--vscode-descriptionForeground))" }}>{status.text}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
            <button className="arc-btn" disabled={importing || checked.size === 0 || !agent} onClick={doImport}>Import selected</button>
          </div>
        </>
      )}
    </Section>
  );
}
export { ImportSection };