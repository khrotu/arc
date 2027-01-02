import { useState, useRef, useEffect } from "react";
import { Search, X, History, ArrowRight } from "./icons";
import type { RpcClient } from "../rpc";
type SearchResult = { id: string; title: string; matches: string[] };
type Props = {
  client: RpcClient;
  chats: { id: string; title: string }[];
  onClose: () => void;
};
export default function ConversationSearch({ client, chats, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const latestQueryRef = useRef("");
  const term = query.trim();
  const visible: SearchResult[] = term ? results : chats.slice(0, 8).map(({ id, title }) => ({ id, title, matches: [] }));
  let status = visible.length ? "Recent conversations" : "No conversations yet";
  if (term) status = visible.length ? `${visible.length} ${visible.length === 1 ? "conversation" : "conversations"}` : `No conversations match "${term}"`;
  useEffect(() => {
    inputRef.current?.focus();
    const handler = (e: MessageEvent) => {
      if (e.data?.type === "chat/searchResults") {
        if (typeof e.data.query !== "string" || e.data.query !== latestQueryRef.current) return;
        const raw: unknown[] = Array.isArray(e.data.results) ? e.data.results : [];
        setResults(
          raw
            .filter((r: unknown): r is Record<string, unknown> => !!r && typeof r === "object" && typeof (r as Record<string, unknown>).id === "string")
            .map((r) => ({
              id: r.id as string,
              title: typeof r.title === "string" ? r.title : "(untitled)",
              matches: Array.isArray(r.matches)
                ? r.matches.map((m: unknown) => (typeof m === "string" ? m : m && typeof (m as Record<string, unknown>).text === "string" ? ((m as Record<string, unknown>).text as string) : "")).filter(Boolean)
                : [],
            })),
        );
        setLoading(false);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    latestQueryRef.current = term;
    setResults([]);
    setLoading(!!term);
    if (!term) return;
    const t = setTimeout(() => client.send({ type: "chat/search", query: term }), 160);
    return () => clearTimeout(t);
  }, [client, term]);
  useEffect(() => {
    setSelectedIdx(0);
    listRef.current?.parentElement?.scrollTo(0, 0);
  }, [results]);
  const handleKey = (e: React.KeyboardEvent) => {
    if (loading || !visible.length || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, Math.min(visible.length - 1, selectedIdx + (e.key === "ArrowDown" ? 1 : -1)));
      setSelectedIdx(next);
      listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && visible[selectedIdx]) resume(visible[selectedIdx].id);
  };
  const resume = (id: string) => {
    client.send({ type: "chat/resume", id });
    onClose();
  };
  return (
    <div className="arc-modal-overlay" onClick={onClose}>
      <div className="arc-modal arc-search" role="dialog" aria-modal="true" aria-label="Search conversations" onClick={(e) => e.stopPropagation()}>
        <header className="arc-modal-head">
          <Search size={16} />
          <div className="arc-search-input-wrap">
            <input
              ref={inputRef}
              className="arc-input"
              type="text"
              aria-label="Search past conversations"
              placeholder="Search conversations"
              role="combobox"
              aria-expanded={!!visible.length && !loading}
              aria-controls="arc-search-options"
              aria-activedescendant={visible[selectedIdx] ? `arc-match-${selectedIdx}` : undefined}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKey}
            />
          </div>
          <button className="arc-iconbtn" onClick={onClose} title="Close" aria-label="Close"><X size={15} /></button>
        </header>
        <div className="arc-modal-body">
          <div className="arc-search-status" role="status">{loading ? "Searching..." : status}</div>
          {!loading && visible.length > 0 && (
            <div className="arc-search-results" ref={listRef} id="arc-search-options" role="listbox" aria-label="Conversations">
              {visible.map((r, i) => (
                <div
                  key={r.id}
                  className={`arc-search-result ${i === selectedIdx ? "is-active" : ""}`}
                  onClick={() => resume(r.id)}
                  onMouseEnter={() => setSelectedIdx(i)}
                  id={`arc-match-${i}`}
                  role="option"
                  aria-selected={i === selectedIdx}
                >
                  <div className="arc-search-result-header">
                    <History size={13} className="arc-search-result-icon" />
                    <span className="arc-search-result-title">{r.title}</span>
                    <ArrowRight size={13} className="arc-search-result-arrow" />
                  </div>
                  {r.matches.slice(0, 3).map((m, j) => (
                    <div key={j} className="arc-search-result-match">
                      {highlight(m, term)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
function highlight(text: string, q: string): JSX.Element {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(q.toLowerCase());
  if (idx === -1) return <span>{text}</span>;
  const start = Math.max(0, idx - 30);
  const prefix = start > 0 ? "..." : "";
  const before = text.slice(start, idx);
  const match = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length, idx + q.length + 100);
  const suffix = text.length > idx + q.length + 100 ? "..." : "";
  return <span>{prefix}{before}<span className="arc-search-highlight">{match}</span>{after}{suffix}</span>;
}