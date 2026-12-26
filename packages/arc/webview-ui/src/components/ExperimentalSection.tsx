import { useEffect, useState } from "react";
import { X } from "./icons";
import { Section, Toggle } from "./primitives";
import type { RpcClient } from "../rpc";
import type { ArcPrefs } from "@arc/host/protocol";
function ExperimentalSection({ client }: { client: RpcClient }) {
  const [enabled, setEnabled] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [agreement, setAgreement] = useState("");
  useEffect(() => {
    const off = client.onType("prefs/state", (e) => {
      if (e.prefs.backendDebugOverride === true && typeof e.prefs.backendDebugAgreedAt === "string") setEnabled(true);
      else setEnabled(false);
    });
    return off;
  }, [client]);
  useEffect(() => {
    client.send({ type: "prefs/get" });
  }, [client]);
  const flip = (next: boolean) => {
    if (next) {
      setAgreement("");
      setModalOpen(true);
    } else {
      client.send({ type: "prefs/set", prefs: { backendDebugOverride: false } satisfies ArcPrefs });
    }
  };
  const confirm = () => {
    if (agreement !== "I agree") return;
    client.send({ type: "prefs/set", prefs: { backendDebugOverride: true, backendDebugAgreedAt: new Date().toISOString() } satisfies ArcPrefs });
    setModalOpen(false);
    setAgreement("");
  };
  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModalOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen]);
  return (
    <Section title="Experimental" description="Experimental toggles that may change or break without notice.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Enable OpenCode Zen backend debugging override</span>
          <span className="arc-spacer" />
          <Toggle checked={enabled} onChange={flip} />
        </div></li>
      </ul>
      {modalOpen && (
        <div className="arc-modal-overlay" onClick={() => setModalOpen(false)}>
          <div className="arc-modal arc-modal-sm" role="dialog" aria-modal="true" aria-label="Backend debugging override" onClick={(e) => e.stopPropagation()}>
            <header className="arc-modal-head">
              <h2>Backend debugging override</h2>
              <button className="arc-iconbtn" onClick={() => setModalOpen(false)} title="Close" aria-label="Close"><X size={15} /></button>
            </header>
            <div className="arc-modal-body">
              <p className="arc-section-desc">This override is experimental and may break at any time. Responses may be rate-limited or be of lower quality than paid tiers, and behavior can break or degrade without notice.</p>
              <p className="arc-section-desc">You are responsible for complying with the terms of service that apply to your model usage. The terms of service may change at any time; if they do, turn this override off.</p>
              <p className="arc-section-desc">To continue, type <strong>I agree</strong> below.</p>
              <input className="arc-input" style={{ width: "100%", marginTop: 8 }} type="text" placeholder="I agree" value={agreement} onChange={(e) => setAgreement(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") confirm(); }} />
            </div>
            <div className="arc-modal-foot">
              <button className="arc-btn-ghost" onClick={() => setModalOpen(false)}>Cancel</button>
              <button className="arc-btn" disabled={agreement !== "I agree"} onClick={confirm}>I agree, enable</button>
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}
export { ExperimentalSection };