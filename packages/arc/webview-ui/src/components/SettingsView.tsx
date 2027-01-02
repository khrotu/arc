import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Ref } from "react";
import { Plus, Trash2, Plug, X, Check, Info, Play, RefreshCw, CircleDot, AlertTriangle, Pencil, ChevronDown, ChevronRight } from "./icons";
import { ImportSection } from "./ImportSection";
import { DeleteDataSection } from "./DeleteDataSection";
import { ExperimentalSection } from "./ExperimentalSection";
import { Section, Toggle, slugifySectionTitle } from "./primitives";
import type { RpcClient, HostEvent } from "../rpc";
import type { ModelCatalogEntry, ModelDescriptor, ModelTier, ProviderKind, ProviderSummary, SettingsTarget } from "@arc/host/protocol";
import { UI_FONT_OPTIONS, MONO_FONT_OPTIONS, applyFonts } from "../fonts";
import { useConfig, asEnum, asBoolean, asBooleanDefaultTrue, asNumber, asString } from "../hooks/useConfig";
export const SettingsNavContext = createContext<{ slug: string; nonce: number } | null>(null);
type ProviderSpec = { kind: ProviderKind; label: string; tags: string[]; defaultBaseUrl?: string };
type ToolSpec = { name: string; category: string; description: string };
type Props = {
  client: RpcClient;
  request: { tab?: SettingsTarget };
  onClose: () => void;
  models: ModelDescriptor[];
  providers: ProviderSummary[];
  monoLogoText: string;
  version: string;
  providerCatalog: ProviderSpec[];
  toolCatalog: ToolSpec[];
  onUseChat?: (text: string) => void;
  serverStates: Record<string, { running: boolean; pid?: number; error?: string; starting?: boolean }>;
  setServerStates: React.Dispatch<React.SetStateAction<Record<string, { running: boolean; pid?: number; error?: string; starting?: boolean }>>>;
};
const TIERS: ModelTier[] = ["max", "high", "medium", "low"];
const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
const stopKbd = (e: { stopPropagation(): void }) => e.stopPropagation();
const SET = "config/set";
const MD = "model default";
const T_CACHE_R = "Cache-read (hit) price per 1M tokens; falls back to the input price when empty";
const T_CACHE_W = "Cache-write (miss) price per 1M tokens; falls back to the input price when empty";
const BTN_SM = { padding: "3px 10px", fontSize: 11 } as const;
type Tab = "models" | "providers" | "agent" | "tools" | "workspace" | "about";
const TABS: { value: Tab; label: string }[] = [
  { value: "models", label: "Models" },
  { value: "providers", label: "Providers" },
  { value: "agent", label: "Agent" },
  { value: "tools", label: "Tools" },
  { value: "workspace", label: "Workspace" },
  { value: "about", label: "About" },
];
export default function SettingsModal({ client, request, onClose, models, providers, monoLogoText, version, providerCatalog, toolCatalog, onUseChat, serverStates, setServerStates }: Props) {
  const [tab, setTab] = useState<Tab>(request.tab ?? "models");
  const [settingsQuery, setSettingsQuery] = useState("");
  const [navTarget, setNavTarget] = useState<{ slug: string; nonce: number } | null>(null);
  const navNonceRef = useRef(0);
  const modalBodyRef = useRef<HTMLElement | null>(null);
  const logoTextUri = monoLogoText;
  useEffect(() => {
    if (!request.tab) return;
    setTab(request.tab);
    setNavTarget(null);
    setSettingsQuery("");
  }, [request]);
  useEffect(() => {
    if (!navTarget) modalBodyRef.current?.scrollTo(0, 0);
  }, [tab, navTarget]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelectorAll(".arc-modal-overlay").length > 1) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const searchResults = useMemo(() => {
    const q = settingsQuery.trim();
    if (!q) return null;
    return searchSettings(q, models, providers, toolCatalog);
  }, [settingsQuery, models, providers, toolCatalog]);
  const searching = settingsQuery.trim().length > 0;
  const goToResult = (r: { tab: Tab; title: string }) => {
    const slug = slugifySectionTitle(r.title);
    setTab(r.tab);
    setSettingsQuery("");
    navNonceRef.current += 1;
    setNavTarget({ slug, nonce: navNonceRef.current });
  };
  useEffect(() => {
    if (!navTarget) return;
    const t = setTimeout(() => {
      const root = modalBodyRef.current;
      if (!root) return;
      const el = root.querySelector(`[data-section-slug="${navTarget.slug}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ block: "start" });
        el.classList.remove("arc-section-flash");
        void el.offsetWidth;
        el.classList.add("arc-section-flash");
        setTimeout(() => el.classList.remove("arc-section-flash"), 1600);
      }
    }, 80);
    return () => clearTimeout(t);
  }, [navTarget, tab]);
  return (
    <div className="arc-modal-overlay" onClick={onClose}>
      <div className="arc-modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <header className="arc-modal-head">
          <nav className="arc-settings-tabs" aria-label="Settings sections">
            {TABS.map((t) => (
              <button key={t.value} className={`arc-tab ${tab === t.value && !searching ? "is-active" : ""}`} aria-current={tab === t.value && !searching ? "page" : undefined} onClick={() => { setTab(t.value); setNavTarget(null); setSettingsQuery(""); }}>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
          <div className="arc-settings-search">
            <input
              className="arc-input arc-input-sm arc-settings-search-input"
              autoFocus
              placeholder="Search settings..."
              value={settingsQuery}
              onChange={(e) => setSettingsQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && settingsQuery) { e.stopPropagation(); setSettingsQuery(""); }
                if (e.key === "Enter" && searchResults?.length) goToResult(searchResults[0]);
              }}
              aria-label="Search settings"
            />
            {settingsQuery && (
              <button className="arc-iconbtn arc-settings-search-clear" onClick={() => setSettingsQuery("")} title="Clear search"><X size={12} /></button>
            )}
          </div>
          <button className="arc-iconbtn arc-modal-close" onClick={onClose} title="Close" style={{ marginLeft: 0 }}><X size={16} /></button>
        </header>
        <main className="arc-modal-body" ref={modalBodyRef as Ref<HTMLElement>}>
          {searching ? (
            <div className="arc-settings-inner">
              {searchResults && searchResults.length > 0 ? (
                <ul className="arc-rows arc-settings-results">
                  {searchResults.map((r) => {
                    const tabLabel = TABS.find((t) => t.value === r.tab)?.label ?? r.tab;
                    return (
                      <li key={`${r.tab}:${r.title}`} className="arc-row">
                        <button
                          className="arc-settings-result"
                          onClick={() => goToResult(r)}
                          title={`Go to ${r.title} in ${tabLabel}`}
                        >
                          <span className="arc-row-label">{r.title}</span>
                          <span className="arc-row-meta arc-settings-result-tab">{tabLabel}</span>
                          {r.snippet !== r.title && <span className="arc-settings-result-snippet">{r.snippet}</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="arc-empty">No settings match &ldquo;{settingsQuery.trim()}&rdquo;.</p>
              )}
            </div>
          ) : (
            <SettingsNavContext.Provider value={navTarget}>
              <div className="arc-settings-inner" key={`${tab}:${navTarget?.nonce ?? 0}`}>
                {tab === "models" && <ModelsTab client={client} providers={providers} models={models} providerCatalog={providerCatalog} onSwitchTab={setTab} />}
                {tab === "providers" && <ProvidersTab client={client} providers={providers} models={models} providerCatalog={providerCatalog} serverStates={serverStates} setServerStates={setServerStates} />}
                {tab === "agent" && <AgentTab client={client} models={models} />}
                {tab === "tools" && <ToolsTab client={client} toolCatalog={toolCatalog} onUseChat={onUseChat} />}
                {tab === "workspace" && <WorkspaceTab client={client} models={models} providers={providers} />}
                {tab === "about" && <AboutSection logoTextUri={logoTextUri} version={version} client={client} />}
              </div>
            </SettingsNavContext.Provider>
          )}
        </main>
      </div>
    </div>
  );
}
let multimodalIdsCache: string[] | null = null;
let multimodalIdsInFlight: Promise<string[]> | null = null;
function cachedMultimodalIds(client: RpcClient): Promise<string[]> {
  if (multimodalIdsCache) return Promise.resolve(multimodalIdsCache);
  if (!multimodalIdsInFlight) {
    multimodalIdsInFlight = client.request("arc.model.multimodalIds").then(
      (v) => {
        if (Array.isArray(v)) multimodalIdsCache = v as string[];
        return Array.isArray(v) ? v as string[] : [];
      },
      () => [] as string[],
    ).then((ids) => {
      multimodalIdsInFlight = null;
      return ids;
    });
  }
  return multimodalIdsInFlight;
}
function updateMultimodalCache(modelId: string, enabled: boolean): void {
  if (!multimodalIdsCache) return;
  const set = new Set(multimodalIdsCache);
  if (enabled) set.add(modelId); else set.delete(modelId);
  multimodalIdsCache = [...set];
}
function ModelMultimodalCheckbox({ modelId, client }: { modelId: string; client: RpcClient }) {
  const [checked, setChecked] = useState(() => multimodalIdsCache?.includes(modelId) ?? false);
  useEffect(() => {
    let live = true;
    if (multimodalIdsCache) {
      setChecked(multimodalIdsCache.includes(modelId));
      return;
    }
    void cachedMultimodalIds(client).then((ids) => {
      if (live) setChecked(ids.includes(modelId));
    });
    return () => { live = false; };
  }, [client, modelId]);
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => {
        const v = e.currentTarget.checked;
        setChecked(v);
        if (multimodalIdsCache) updateMultimodalCache(modelId, v);
        else void cachedMultimodalIds(client).then(() => updateMultimodalCache(modelId, v));
        client.send({ type: SET, key: "arc.model.multimodal.toggle", value: { modelId, enabled: v } });
      }}
    />
  );
}
function ModelsTab({ client, providers, models, providerCatalog, onSwitchTab }: { client: RpcClient; providers: ProviderSummary[]; models: ModelDescriptor[]; providerCatalog: ProviderSpec[]; onSwitchTab: (t: Tab) => void }) {
  const [adding, setAdding] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [catalog, setCatalog] = useState<ModelCatalogEntry[] | null>(null);
  const [catalogReloading, setCatalogReloading] = useState(false);
  const [catalogReloadError, setCatalogReloadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [tier, setTier] = useState<ModelTier>("high");
  const [ctx, setCtx] = useState<number | "">("");
  const [maxOut, setMaxOut] = useState<number | "">("");
  const [costIn, setCostIn] = useState<number | undefined>(undefined);
  const [costOut, setCostOut] = useState<number | undefined>(undefined);
  const [costCacheRead, setCostCacheRead] = useState<number | undefined>(undefined);
  const [costCacheWrite, setCostCacheWrite] = useState<number | undefined>(undefined);
  const [multimodal, setMultimodal] = useState(false);
  const [bindIds, setBindIds] = useState<string[]>([]);
  const [slugs, setSlugs] = useState<Record<string, string>>({});
  const [ovrs, setOvrs] = useState<Record<string, { costIn: string; costOut: string; cacheRead: string; cacheWrite: string; ctx: string; maxOut: string; image?: boolean }>>({});
  const [ovrOpen, setOvrOpen] = useState<Set<string>>(new Set());
  const [provAdding, setProvAdding] = useState(false);
  const [provSearch, setProvSearch] = useState("");
  const [provKind, setProvKind] = useState<ProviderKind>("openai");
  const [provLabel, setProvLabel] = useState("");
  const [provBaseUrl, setProvBaseUrl] = useState("");
  const [provKey, setProvKey] = useState("");
  useEffect(() => {
    if (!adding || catalog !== null) return;
    client.send({ type: "model/catalog", query: "" });
  }, [adding, catalog, client]);
  useEffect(() => {
    const off = client.onType("model/catalogResult", (e) => {
      setCatalog(e.entries);
      setCatalogReloading(false);
      setCatalogReloadError(e.reloadError ?? null);
    });
    return off;
  }, [client]);
  const reloadCatalog = () => {
    setCatalogReloading(true);
    setCatalogReloadError(null);
    client.send({ type: "model/catalog", query: "", reload: true });
  };
  const openAdd = () => {
    setSelectedKey(null); setLabel(""); setTier("high"); setCtx(""); setMaxOut(""); setCostIn(undefined); setCostOut(undefined); setCostCacheRead(undefined); setCostCacheWrite(undefined);
    setMultimodal(false); setBindIds([]); setSlugs({}); setOvrs({}); setOvrOpen(new Set());
    setQuery(""); setProvAdding(false); setAdding(true);
  };
  const toggleOvr = (key: string) => {
    setOvrOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const dedupeCatalogProviders = (list: { providerId: string; slug: string }[]) => {
    const seen = new Set<string>();
    const out: { providerId: string; slug: string }[] = [];
    for (const p of list) {
      const prov = providers.find((x) => x.id === p.providerId);
      const base = ((prov?.baseUrl || "") as string).trim().replace(/\/$/, "").toLowerCase();
      const ident = prov && base ? `${prov.kind}|${base}` : undefined;
      const key = ident ?? `id:${p.providerId}|${p.slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  };
  const selectEntry = (e: ModelCatalogEntry) => {
    setSelectedKey(e.key);
    const uniqProviders = dedupeCatalogProviders(e.providers);
    const existingModel = e.existingModelId ? models.find((m) => m.id === e.existingModelId) : undefined;
    if (existingModel) {
      setLabel(existingModel.label);
      setTier(existingModel.tier);
      setCtx(existingModel.contextWindow || e.contextLength || "");
      setMaxOut(existingModel.maxOutputTokens || e.maxOutputTokens || "");
      setCostIn(existingModel.costPer1mIn || e.priceIn);
      setCostOut(existingModel.costPer1mOut || e.priceOut);
      setCostCacheRead(existingModel.costPer1mCacheRead || e.priceCacheRead);
      setCostCacheWrite(existingModel.costPer1mCacheWrite || e.priceCacheWrite);
      void cachedMultimodalIds(client).then((ids) => {
        setMultimodal(ids.includes(existingModel.id));
      });
      const nextSlugs: Record<string, string> = {};
      const nextOvrs: Record<string, { costIn: string; costOut: string; cacheRead: string; cacheWrite: string; ctx: string; maxOut: string; image?: boolean }> = {};
      const opened = new Set<string>([`base:${existingModel.id}`]);
      for (const ref of existingModel.providers) {
        nextSlugs[ref.id] = ref.remoteModel ?? "";
        nextOvrs[ref.id] = {
          costIn: ref.costPer1mIn != null ? String(ref.costPer1mIn) : "",
          costOut: ref.costPer1mOut != null ? String(ref.costPer1mOut) : "",
          cacheRead: ref.costPer1mCacheRead != null ? String(ref.costPer1mCacheRead) : "",
          cacheWrite: ref.costPer1mCacheWrite != null ? String(ref.costPer1mCacheWrite) : "",
          ctx: ref.contextWindow != null ? String(ref.contextWindow) : "",
          maxOut: ref.maxOutputTokens != null ? String(ref.maxOutputTokens) : "",
          image: ref.imageInput ?? undefined,
        };
        if (ref.costPer1mIn != null || ref.costPer1mOut != null || ref.costPer1mCacheRead != null || ref.costPer1mCacheWrite != null || ref.contextWindow != null || ref.maxOutputTokens != null || ref.imageInput != null) opened.add(`add:${ref.id}`);
      }
      for (const p of uniqProviders) {
        if (!(p.providerId in nextSlugs)) nextSlugs[p.providerId] = p.slug;
      }
      setSlugs(nextSlugs);
      setOvrs(nextOvrs);
      const order = existingModel.providers.map((r) => r.id);
      for (const p of uniqProviders) if (!order.includes(p.providerId)) order.push(p.providerId);
      setBindIds(order);
      setOvrOpen(opened);
      setQuery("");
      return;
    }
    setLabel(e.label);
    setCtx(e.contextLength ?? "");
    setMaxOut(e.maxOutputTokens ?? "");
    setCostIn(e.priceIn);
    setCostOut(e.priceOut);
    setCostCacheRead(e.priceCacheRead);
    setCostCacheWrite(e.priceCacheWrite);
    setMultimodal(e.imageInput ?? false);
    const next: Record<string, string> = {};
    for (const p of uniqProviders) next[p.providerId] = p.slug;
    setSlugs(next);
    setBindIds(uniqProviders.map((p) => p.providerId));
    setQuery("");
  };
  const filtered = useMemo(() => searchCatalog(catalog ?? [], query), [catalog, query]);
  const selected = catalog?.find((e) => e.key === selectedKey) ?? null;
  const enabledProviders = providers.filter((p) => p.enabled);
  const availableInAdd = enabledProviders.filter((p) => !bindIds.includes(p.id)).sort(byLabel);
  const add = () => {
    const existingModel = selected?.existingModelId ? models.find((m) => m.id === selected.existingModelId) : undefined;
    if (existingModel) {
      const parseOvr = (v: string): number | undefined => (v.trim() === "" ? undefined : Number(v));
      const ovrOf = (pid: string) => {
        const o = ovrs[pid];
        if (o) return o;
        const before = existingModel.providers.find((r) => r.id === pid);
        return {
          costIn: before?.costPer1mIn != null ? String(before.costPer1mIn) : "",
          costOut: before?.costPer1mOut != null ? String(before.costPer1mOut) : "",
          cacheRead: before?.costPer1mCacheRead != null ? String(before.costPer1mCacheRead) : "",
          cacheWrite: before?.costPer1mCacheWrite != null ? String(before.costPer1mCacheWrite) : "",
          ctx: before?.contextWindow != null ? String(before.contextWindow) : "",
          maxOut: before?.maxOutputTokens != null ? String(before.maxOutputTokens) : "",
          image: before?.imageInput ?? undefined,
        };
      };
      const refs = bindIds.map((pid, i) => {
        const prov = providers.find((p) => p.id === pid);
        const before = existingModel.providers.find((r) => r.id === pid);
        const o = ovrOf(pid);
        return {
          id: pid,
          kind: prov?.kind ?? before?.kind ?? "openai-compatible",
          priority: i,
          remoteModel: slugs[pid]?.trim() || undefined,
          ...(parseOvr(o.costIn) !== undefined ? { costPer1mIn: parseOvr(o.costIn) } : {}),
          ...(parseOvr(o.costOut) !== undefined ? { costPer1mOut: parseOvr(o.costOut) } : {}),
          ...(parseOvr(o.cacheRead) !== undefined ? { costPer1mCacheRead: parseOvr(o.cacheRead) } : {}),
          ...(parseOvr(o.cacheWrite) !== undefined ? { costPer1mCacheWrite: parseOvr(o.cacheWrite) } : {}),
          ...(parseOvr(o.ctx) !== undefined ? { contextWindow: parseOvr(o.ctx) } : {}),
          ...(parseOvr(o.maxOut) !== undefined ? { maxOutputTokens: parseOvr(o.maxOut) } : {}),
          ...(o.image !== undefined ? { imageInput: o.image } : before?.imageInput !== undefined ? { imageInput: before.imageInput } : {}),
        };
      });
      client.send({ type: "model/remove", modelId: existingModel.id });
      client.send({
        type: "model/add",
        model: {
          ...existingModel,
          label: label.trim() || existingModel.label,
          tier,
          contextWindow: ctx === "" ? 0 : ctx,
          maxOutputTokens: maxOut === "" ? 0 : maxOut,
          costPer1mIn: costIn ?? 0,
          costPer1mOut: costOut ?? 0,
          costPer1mCacheRead: costCacheRead,
          costPer1mCacheWrite: costCacheWrite,
          providers: refs,
        },
      });
      void cachedMultimodalIds(client).then((ids) => {
        const has = ids.includes(existingModel.id);
        if (multimodal && !has) {
          updateMultimodalCache(existingModel.id, true);
          client.send({ type: SET, key: "arc.model.multimodal.toggle", value: { modelId: existingModel.id, enabled: true } });
        } else if (!multimodal && has) {
          updateMultimodalCache(existingModel.id, false);
          client.send({ type: SET, key: "arc.model.multimodal.toggle", value: { modelId: existingModel.id, enabled: false } });
        }
      });
      setLabel(""); setCtx(""); setMaxOut(""); setCostIn(undefined); setCostOut(undefined); setCostCacheRead(undefined); setCostCacheWrite(undefined);
      setMultimodal(false); setBindIds([]); setSlugs({}); setOvrs({}); setOvrOpen(new Set()); setSelectedKey(null); setAdding(false);
      return;
    }
    if (!label.trim()) return;
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36);
    const parseOvr = (v: string): number | undefined => (v.trim() === "" ? undefined : Number(v));
    const refs = bindIds.map((pid, i) => {
      const prov = providers.find((p) => p.id === pid);
      const o = ovrs[pid];
      return {
        id: pid,
        kind: prov?.kind ?? "openai-compatible",
        priority: i,
        remoteModel: slugs[pid]?.trim() || undefined,
        ...(o && parseOvr(o.costIn) !== undefined ? { costPer1mIn: parseOvr(o.costIn) } : {}),
        ...(o && parseOvr(o.costOut) !== undefined ? { costPer1mOut: parseOvr(o.costOut) } : {}),
        ...(o && parseOvr(o.cacheRead) !== undefined ? { costPer1mCacheRead: parseOvr(o.cacheRead) } : {}),
        ...(o && parseOvr(o.cacheWrite) !== undefined ? { costPer1mCacheWrite: parseOvr(o.cacheWrite) } : {}),
        ...(o && parseOvr(o.ctx) !== undefined ? { contextWindow: parseOvr(o.ctx) } : {}),
        ...(o && parseOvr(o.maxOut) !== undefined ? { maxOutputTokens: parseOvr(o.maxOut) } : {}),
        ...(o?.image !== undefined ? { imageInput: o.image } : {}),
      };
    });
    client.send({
      type: "model/add",
      model: {
        id,
        label,
        tier,
        contextWindow: ctx === "" ? 0 : ctx,
        maxOutputTokens: maxOut === "" ? 0 : maxOut,
        costPer1mIn: costIn ?? 0,
        costPer1mOut: costOut ?? 0,
        costPer1mCacheRead: costCacheRead,
        costPer1mCacheWrite: costCacheWrite,
        providers: refs,
      },
    });
    if (multimodal) {
      void cachedMultimodalIds(client).then((ids) => {
        if (!ids.includes(id)) {
          updateMultimodalCache(id, true);
          client.send({ type: SET, key: "arc.model.multimodal.toggle", value: { modelId: id, enabled: true } });
        }
      });
    }
    setLabel(""); setCtx(""); setMaxOut(""); setCostIn(undefined); setCostOut(undefined); setCostCacheRead(undefined); setCostCacheWrite(undefined);
    setMultimodal(false); setBindIds([]); setSlugs({}); setOvrs({}); setSelectedKey(null); setAdding(false);
  };
  const bind = (model: ModelDescriptor, providerId: string) => {
    const provider = providers.find((p) => p.id === providerId);
    const has = model.providers.some((p) => p.id === providerId);
    if (has) {
      const updated: ModelDescriptor = { ...model, providers: model.providers.filter((p) => p.id !== providerId) };
      client.send({ type: "model/remove", modelId: model.id });
      client.send({ type: "model/add", model: updated });
      return;
    }
    const updated: ModelDescriptor = {
      ...model,
      providers: [...model.providers, {
        id: providerId,
        kind: provider?.kind ?? "openai-compatible",
        priority: model.providers.length,
      }],
    };
    client.send({ type: "model/remove", modelId: model.id });
    client.send({ type: "model/add", model: updated });
  };
  const provSpec = providerCatalog.find((p) => p.kind === provKind);
  const filteredProv = provSearch
    ? providerCatalog.filter((p) => fuzzyMatch(provSearch, p.label) || fuzzyMatch(provSearch, p.kind) || (p.tags && p.tags.some((t) => fuzzyMatch(provSearch, t))))
    : providerCatalog;
  const addProviderInline = () => {
    if (!provLabel.trim()) return;
    const pid = provLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36);
    client.send({
      type: "provider/add",
      provider: { id: pid, kind: provKind, label: provLabel, baseUrl: provKind === "vscode-lm" ? undefined : (provBaseUrl || provSpec?.defaultBaseUrl || undefined), enabled: true },
      apiKey: provKind === "vscode-lm" ? undefined : (provKey.trim() || undefined),
    });
    setBindIds((prev) => [...prev, pid]);
    setProvAdding(false); setProvLabel(""); setProvBaseUrl(""); setProvKey(""); setProvSearch("");
  };
  return (
    <Section
      title="Models"
      action={!adding && <button className="arc-btn" onClick={openAdd}><Plus size={14} /> Add model</button>}
      titleExtra={
        <button
          className="arc-iconbtn"
          onClick={reloadCatalog}
          disabled={catalogReloading}
          title={catalogReloadError ? `Reload failed: ${catalogReloadError}. The cached model data is unchanged; check your network/proxy and try again.` : "Reload model data from your providers and OpenRouter (metadata)"}
          style={{ marginLeft: 4, verticalAlign: "middle", ...(catalogReloadError ? { color: "var(--arc-err, #f66)" } : {}) }}
        >
          {catalogReloadError ? <AlertTriangle size={13} /> : <RefreshCw size={13} style={catalogReloading ? { animation: "arc-spin 1.4s linear infinite" } : undefined} />}
        </button>
      }
    >
      {adding && (
        <div className="arc-form">
          <div className="arc-form-row">
            <div className="arc-catalog-search">
              <input className="arc-input" aria-label="Search models" placeholder="Find a model" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus onKeyDown={stopKbd} />
              {query && filtered.length > 0 && (
                <ul className="arc-provider-menu" style={{ maxHeight: 240 }}>
                  {filtered.slice(0, 40).map((e) => (
                    <li key={e.key} role="option" className="arc-provider-opt" onClick={() => selectEntry(e)}>{e.label}</li>
                  ))}
                </ul>
              )}
            </div>
            <input className="arc-input" aria-label="Model label" placeholder="Model label" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          </div>
          {catalog !== null && catalog.length === 0 && <p className="arc-empty">No models found on the configured providers. Enter details manually.</p>}
          <div className="arc-form-row">
            <label className="arc-field">Model tier
              <select className="arc-input" value={tier} onChange={(e) => setTier(e.target.value as ModelTier)}>
                {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="arc-check">
              <input type="checkbox" checked={multimodal} onChange={(e) => setMultimodal(e.target.checked)} />
              Image input
            </label>
          </div>
          <div className="arc-form-row">
            <label className="arc-field">Context window<input className="arc-input" type="number" placeholder="Tokens" value={ctx || ""} onChange={(e) => setCtx(Number(e.target.value))} onKeyDown={stopKbd} /></label>
            <label className="arc-field">Max output<input className="arc-input" type="number" placeholder="Tokens" value={maxOut || ""} onChange={(e) => setMaxOut(Number(e.target.value))} onKeyDown={stopKbd} /></label>
          </div>
          <div className="arc-form-row">
            <label className="arc-field">Input / 1M<input className="arc-input" type="number" step="0.0001" placeholder="USD" value={costIn ?? ""} onChange={(e) => setCostIn(e.target.value === "" ? undefined : Number(e.target.value))} onKeyDown={stopKbd} /></label>
            <label className="arc-field">Output / 1M<input className="arc-input" type="number" step="0.0001" placeholder="USD" value={costOut ?? ""} onChange={(e) => setCostOut(e.target.value === "" ? undefined : Number(e.target.value))} onKeyDown={stopKbd} /></label>
            <label className="arc-field">Cache hit / 1M<input className="arc-input" type="number" step="0.00001" placeholder="Use input price" title={T_CACHE_R} value={costCacheRead ?? ""} onChange={(e) => setCostCacheRead(e.target.value === "" ? undefined : Number(e.target.value))} onKeyDown={stopKbd} /></label>
            <label className="arc-field">Cache write / 1M<input className="arc-input" type="number" step="0.00001" placeholder="Use input price" title={T_CACHE_W} value={costCacheWrite ?? ""} onChange={(e) => setCostCacheWrite(e.target.value === "" ? undefined : Number(e.target.value))} onKeyDown={stopKbd} /></label>
          </div>
          <ul className="arc-binds">
            {bindIds.map((pid) => {
              const prov = providers.find((p) => p.id === pid);
              const o = ovrs[pid] ?? { costIn: "", costOut: "", cacheRead: "", cacheWrite: "", ctx: "", maxOut: "", image: false };
              const setOvr = (patch: Partial<typeof o>) => setOvrs((prev) => ({ ...prev, [pid]: { ...o, ...patch } }));
              return (
                <li key={pid} className="arc-bind">
                  <div className="arc-bind-line">
                    <span className="arc-bind-name">{prov?.label ?? pid}</span>
                    <span className="arc-bind-kind">{prov?.kind ?? ""}</span>
                    <input
                      className="arc-input arc-input-sm arc-bind-slug"
                      placeholder="Remote slug (e.g. gpt-4o)"
                      value={slugs[pid] ?? ""}
                      onChange={(e) => setSlugs((prev) => ({ ...prev, [pid]: e.target.value }))}
                      onKeyDown={stopKbd}
                    />
                    <button className="arc-iconbtn" onClick={() => toggleOvr(`add:${pid}`)} title={ovrOpen.has(`add:${pid}`) ? "Collapse" : "Expand"}>
                      {ovrOpen.has(`add:${pid}`) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                    <button
                      className="arc-iconbtn"
                      title="Unbind"
                      onClick={() => {
                        setBindIds((arr) => arr.filter((x) => x !== pid));
                        setSlugs((prev) => { const next = { ...prev }; delete next[pid]; return next; });
                        setOvrs((prev) => { const next = { ...prev }; delete next[pid]; return next; });
                      }}
                    ><Trash2 size={12} /></button>
                  </div>
                  {ovrOpen.has(`add:${pid}`) && (
                    <div className="arc-bind-ovrs">
                      <div className="arc-field" title="Image input for this provider">
                        <span className="arc-field-label">Modality</span>
                        <label className="arc-check">
                          <input type="checkbox" checked={o.image ?? false} onChange={(e) => setOvr({ image: e.target.checked })} />
                          <span style={{ fontSize: 12 }}>multimodal</span>
                        </label>
                      </div>
                      <label className="arc-field">
                        <span className="arc-field-label">Context window</span>
                        <input className="arc-input arc-input-sm" type="number" placeholder={MD} value={o.ctx} onChange={(e) => setOvr({ ctx: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                      <label className="arc-field">
                        <span className="arc-field-label">Max output</span>
                        <input className="arc-input arc-input-sm" type="number" placeholder={MD} value={o.maxOut} onChange={(e) => setOvr({ maxOut: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                      <label className="arc-field">
                        <span className="arc-field-label">$ / 1M in</span>
                        <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder={MD} value={o.costIn} onChange={(e) => setOvr({ costIn: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                      <label className="arc-field">
                        <span className="arc-field-label">$ / 1M out</span>
                        <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder={MD} value={o.costOut} onChange={(e) => setOvr({ costOut: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                      <label className="arc-field" title={T_CACHE_R}>
                        <span className="arc-field-label">$ / 1M cache hit</span>
                        <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder={MD} value={o.cacheRead} onChange={(e) => setOvr({ cacheRead: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                      <label className="arc-field" title={T_CACHE_W}>
                        <span className="arc-field-label">$ / 1M cache write</span>
                        <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder={MD} value={o.cacheWrite} onChange={(e) => setOvr({ cacheWrite: e.target.value })} onKeyDown={stopKbd} />
                      </label>
                    </div>
                  )}
                </li>
              );
            })}
            <li className="arc-bind arc-bind-add">
              {enabledProviders.length === 0 ? (
                <span className="arc-bind-hint">No providers yet. Add one below or from the Providers tab.</span>
              ) : availableInAdd.length === 0 ? (
                <span className="arc-bind-hint">All providers bound</span>
              ) : (
                <select className="arc-input arc-input-sm" value="" onChange={(e) => e.target.value && setBindIds((arr) => [...arr, e.target.value])}>
                  <option value="">+ Bind provider...</option>
                  {availableInAdd.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.kind})</option>)}
                </select>
              )}
            </li>
          </ul>
          {!provAdding && (
            <button className="arc-btn-ghost" style={{ alignSelf: "flex-start", padding: "3px 10px", fontSize: 11 }} onClick={() => setProvAdding(true)}><Plus size={12} /> Add provider</button>
          )}
          {provAdding && (
            <div className="arc-form" style={{ border: "1px solid var(--arc-line)", borderRadius: 6, padding: 8 }}>
              <div className="arc-form-row">
                <div style={{ position: "relative", minWidth: 200, flex: 1 }}>
                  <input className="arc-input" placeholder="Search providers..." value={provSearch} onChange={(e) => setProvSearch(e.target.value)} style={{ width: "100%" }} onKeyDown={stopKbd} />
                  {provSearch && filteredProv.length > 0 && (
                    <ul className="arc-provider-menu" style={{ maxHeight: 180 }}>
                      {filteredProv.slice(0, 30).map((p) => (
                        <li key={p.kind} role="option" className="arc-provider-opt"
                          onClick={() => { setProvKind(p.kind); setProvLabel(p.label); setProvBaseUrl(""); setProvSearch(""); }}>{p.label}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <input className="arc-input" placeholder={provSpec?.label ?? "Label"} value={provLabel} onChange={(e) => setProvLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addProviderInline()} />
              </div>
              {provKind !== "vscode-lm" && (
                <input className="arc-input" placeholder={provSpec?.defaultBaseUrl || "https://..."} value={provBaseUrl} onChange={(e) => setProvBaseUrl(e.target.value)} onKeyDown={stopKbd} />
              )}
              {provKind !== "vscode-lm" && (
                <input className="arc-input" type="password" placeholder="API key (optional)" value={provKey} onChange={(e) => setProvKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addProviderInline()} />
              )}
              {provKind === "github-copilot" && (
                <span className="arc-row-meta" style={{ fontSize: 11 }}>Paste a GitHub token with Copilot access (OAuth gho_/ghu_ or PAT with Copilot scope). It is exchanged automatically for a short-lived Copilot token.</span>
              )}
              {provKind === "vscode-lm" && (
                <span className="arc-row-meta" style={{ fontSize: 11 }}>Uses models from the VS Code Copilot extension; VS Code will ask for consent on first use.</span>
              )}
              <div className="arc-form-actions">
                <button className="arc-btn" onClick={addProviderInline}><Check size={14} /> Add</button>
                <button className="arc-btn-ghost" onClick={() => setProvAdding(false)}>Cancel</button>
              </div>
            </div>
          )}
          <div className="arc-form-actions">
            <button className="arc-btn" onClick={add} disabled={!label.trim()}><Check size={14} /> Save</button>
            <button className="arc-btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}
      {models.length === 0 && !adding && <p className="arc-empty">{providers.length ? "Choose a model from a connected provider or enter its details." : <>Start by <button className="arc-link" onClick={() => onSwitchTab("providers")}>connecting a provider</button>.</>}</p>}
      <ul className="arc-rows">
        {[...models].sort(byLabel).map((m) => {
          const available = providers.filter((p) => !m.providers.some((mp) => mp.id === p.id)).sort(byLabel);
          return (
            <li key={m.id} className="arc-row">
              <div className="arc-row-main">
                {renamingId === m.id ? (
                  <input
                    className="arc-input arc-input-sm"
                    style={{ maxWidth: 180 }}
                    value={renameValue}
                    autoFocus
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => { if (renamingId === m.id && renameValue.trim() && renameValue.trim() !== m.label) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, label: renameValue.trim() } }); } setRenamingId(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenamingId(null); e.stopPropagation(); }}
                  />
                ) : (
                  <span className="arc-row-label">{m.label}</span>
                )}
                <select className="arc-input arc-input-sm" title={`Tier for ${m.label}`} aria-label={`Tier for ${m.label}`} value={m.tier} onChange={(e) => { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, tier: e.target.value as ModelTier } }); }}>
                  {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <span className="arc-spacer" />
                <button className="arc-iconbtn" onClick={() => toggleOvr(`base:${m.id}`)} title={ovrOpen.has(`base:${m.id}`) ? "Collapse model settings" : "Expand model settings"}>
                  {ovrOpen.has(`base:${m.id}`) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <button className="arc-iconbtn" onClick={() => { setRenamingId(m.id); setRenameValue(m.label); }} title="Rename model"><Pencil size={14} /></button>
                <button className="arc-iconbtn" onClick={() => client.send({ type: "model/remove", modelId: m.id })} title="Remove model"><Trash2 size={14} /></button>
              </div>
              {ovrOpen.has(`base:${m.id}`) && (
                <div className="arc-row-sub" key={`edit-${m.id}`}>
                  <div className="arc-field arc-field-check" title="Accepts image input">
                    <span className="arc-field-label">Modality</span>
                    <label className="arc-check">
                      <ModelMultimodalCheckbox modelId={m.id} client={client} />
                      <span style={{ fontSize: 12 }}>multimodal</span>
                    </label>
                  </div>
                  <label className="arc-field">
                    <span className="arc-field-label">Context window</span>
                    <input className="arc-input arc-input-sm" type="number" placeholder="Auto" defaultValue={m.contextWindow || ""} onBlur={(e) => { const v = Number(e.target.value); if (v && v !== m.contextWindow) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, contextWindow: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                  <label className="arc-field">
                    <span className="arc-field-label">Max output</span>
                    <input className="arc-input arc-input-sm" type="number" placeholder="Auto" defaultValue={m.maxOutputTokens ?? ""} onBlur={(e) => { const v = Number(e.target.value) || undefined; if (v !== (m.maxOutputTokens ?? undefined)) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, maxOutputTokens: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                  <label className="arc-field">
                    <span className="arc-field-label">$ / 1M in</span>
                    <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder="0" defaultValue={m.costPer1mIn ?? ""} onBlur={(e) => { const v = Number(e.target.value); if (v !== m.costPer1mIn) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, costPer1mIn: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                  <label className="arc-field">
                    <span className="arc-field-label">$ / 1M out</span>
                    <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder="0" defaultValue={m.costPer1mOut ?? ""} onBlur={(e) => { const v = Number(e.target.value); if (v !== m.costPer1mOut) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, costPer1mOut: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                  <label className="arc-field" title={T_CACHE_R}>
                    <span className="arc-field-label">$ / 1M cache hit</span>
                    <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder="= in" defaultValue={m.costPer1mCacheRead ?? ""} onBlur={(e) => { const v = e.target.value === "" ? undefined : Number(e.target.value); if (v !== m.costPer1mCacheRead) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, costPer1mCacheRead: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                  <label className="arc-field" title={T_CACHE_W}>
                    <span className="arc-field-label">$ / 1M cache write</span>
                    <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder="= in" defaultValue={m.costPer1mCacheWrite ?? ""} onBlur={(e) => { const v = e.target.value === "" ? undefined : Number(e.target.value); if (v !== m.costPer1mCacheWrite) { client.send({ type: "model/remove", modelId: m.id }); client.send({ type: "model/add", model: { ...m, costPer1mCacheWrite: v } }); } }} onKeyDown={stopKbd} />
                  </label>
                </div>
              )}
              <ul className="arc-binds">
                {m.providers.map((p) => {
                  const prov = providers.find((x) => x.id === p.id);
                  const ovrKey = `${m.id}:${p.id}`;
                  return (
                    <li key={p.id} className="arc-bind">
                      <div className="arc-bind-line">
                        <span className="arc-bind-name">{prov?.label ?? p.id}</span>
                        <span className="arc-bind-kind">{prov?.kind ?? p.kind}</span>
                        <input
                          className="arc-input arc-input-sm arc-bind-slug"
                          placeholder="Remote slug (e.g. gpt-4o)"
                          value={p.remoteModel ?? ""}
                          onBlur={(e) => client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, remoteModel: e.target.value.trim() || undefined })}
                        />
                        <button className="arc-iconbtn" onClick={() => toggleOvr(ovrKey)} title={ovrOpen.has(ovrKey) ? "Collapse" : "Expand"}>
                          {ovrOpen.has(ovrKey) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        </button>
                        <button className="arc-iconbtn" onClick={() => bind(m, p.id)} title="Unbind"><Trash2 size={12} /></button>
                      </div>
                      {ovrOpen.has(ovrKey) && (
                        <div className="arc-bind-ovrs">
                          <div className="arc-field" title="Image input for this provider">
                            <span className="arc-field-label">Modality</span>
                            <label className="arc-check">
                              <input type="checkbox" defaultChecked={p.imageInput ?? false} onChange={(e) => client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, imageInput: e.target.checked })} />
                              <span style={{ fontSize: 12 }}>multimodal</span>
                            </label>
                          </div>
                          <label className="arc-field" key={`ovr-ctx-${p.id}-${p.contextWindow ?? ""}`}>
                            <span className="arc-field-label">Context window</span>
                            <input className="arc-input arc-input-sm" type="number" placeholder={MD} defaultValue={p.contextWindow ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.contextWindow ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, contextWindow: v }); }} onKeyDown={stopKbd} />
                          </label>
                          <label className="arc-field" key={`ovr-max-${p.id}-${p.maxOutputTokens ?? ""}`}>
                            <span className="arc-field-label">Max output</span>
                            <input className="arc-input arc-input-sm" type="number" placeholder={MD} defaultValue={p.maxOutputTokens ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.maxOutputTokens ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, maxOutputTokens: v }); }} onKeyDown={stopKbd} />
                          </label>
                          <label className="arc-field" key={`ovr-in-${p.id}-${p.costPer1mIn ?? ""}`}>
                            <span className="arc-field-label">$ / 1M in</span>
                            <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder={MD} defaultValue={p.costPer1mIn ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.costPer1mIn ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, costPer1mIn: v }); }} onKeyDown={stopKbd} />
                          </label>
                          <label className="arc-field" key={`ovr-out-${p.id}-${p.costPer1mOut ?? ""}`}>
                            <span className="arc-field-label">$ / 1M out</span>
                            <input className="arc-input arc-input-sm" type="number" step="0.0001" placeholder={MD} defaultValue={p.costPer1mOut ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.costPer1mOut ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, costPer1mOut: v }); }} onKeyDown={stopKbd} />
                          </label>
                          <label className="arc-field" key={`ovr-cr-${p.id}-${p.costPer1mCacheRead ?? ""}`} title={T_CACHE_R}>
                            <span className="arc-field-label">$ / 1M cache hit</span>
                            <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder={MD} defaultValue={p.costPer1mCacheRead ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.costPer1mCacheRead ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, costPer1mCacheRead: v }); }} onKeyDown={stopKbd} />
                          </label>
                          <label className="arc-field" key={`ovr-cw-${p.id}-${p.costPer1mCacheWrite ?? ""}`} title={T_CACHE_W}>
                            <span className="arc-field-label">$ / 1M cache write</span>
                            <input className="arc-input arc-input-sm" type="number" step="0.00001" placeholder={MD} defaultValue={p.costPer1mCacheWrite ?? ""} onBlur={(e) => { const v = e.target.value === "" ? 0 : Number(e.target.value); if (v !== (p.costPer1mCacheWrite ?? 0)) client.send({ type: "model/bindUpdate", modelId: m.id, providerId: p.id, costPer1mCacheWrite: v }); }} onKeyDown={stopKbd} />
                          </label>
                        </div>
                      )}
                    </li>
                  );
                })}
                <li className="arc-bind arc-bind-add">
                  {providers.length === 0 ? (
                    <button className="arc-link" onClick={() => onSwitchTab("providers")}>Add a provider first</button>
                  ) : available.length === 0 ? (
                    <span className="arc-bind-hint">All providers bound</span>
                  ) : (
                    <select className="arc-input arc-input-sm" value="" onChange={(e) => e.target.value && bind(m, e.target.value)}>
                      <option value="">+ Bind provider...</option>
                      {available.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.kind})</option>)}
                    </select>
                  )}
                </li>
              </ul>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
function ProvidersTab({ client, providers, models, providerCatalog, serverStates, setServerStates }: { client: RpcClient; providers: ProviderSummary[]; models: ModelDescriptor[]; providerCatalog: ProviderSpec[]; serverStates: Record<string, { running: boolean; pid?: number; error?: string; starting?: boolean }>; setServerStates: React.Dispatch<React.SetStateAction<Record<string, { running: boolean; pid?: number; error?: string; starting?: boolean }>>> }) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<ProviderKind>("openai");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeys, setApiKeys] = useState<string[]>([""]);
  const [startCommand, setStartCommand] = useState("");
  const [providerSearch, setProviderSearch] = useState("");
  const [modelsOpen, setModelsOpen] = useState<Set<string>>(new Set());
  const [catalog, setCatalog] = useState<ModelCatalogEntry[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  useEffect(() => {
    const off = client.onType(["model/catalogResult", "provider/serverState"], (e: HostEvent) => {
      if (e.type === "model/catalogResult") {
        setCatalog(e.entries);
        setCatalogLoading(false);
      }
      if (e.type === "provider/serverState") {
        setServerStates((prev) => ({ ...prev, [e.providerId]: { running: e.running, pid: e.pid, error: e.error, starting: false } }));
      }
    });
    client.send({ type: "provider/list" });
    return off;
  }, [client]);
  const spec = providerCatalog.find((p) => p.kind === kind);
  const toggleModels = (id: string) => {
    const next = new Set(modelsOpen);
    if (next.has(id)) next.delete(id);
    else {
      next.add(id);
      if (catalog === null && !catalogLoading) {
        setCatalogLoading(true);
        client.send({ type: "model/catalog", query: "" });
      }
    }
    setModelsOpen(next);
  };
  const add = () => {
    if (!label.trim()) return;
    const keys = kind === "vscode-lm" ? [] : apiKeys.map((k) => k.trim()).filter(Boolean);
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36);
    client.send({
      type: "provider/add",
      provider: { id, kind, label, baseUrl: kind === "vscode-lm" ? undefined : (baseUrl || spec?.defaultBaseUrl || undefined), startCommand: startCommand || undefined, enabled: true },
      apiKey: keys[0],
      apiKeys: keys.length ? keys : undefined,
    });
    setLabel(""); setBaseUrl(""); setApiKeys([""]); setStartCommand(""); setProviderSearch(""); setAdding(false);
  };
  const filteredProviders = providerSearch.length > 0
    ? providerCatalog.filter((p) => fuzzyMatch(providerSearch, p.label) || fuzzyMatch(providerSearch, p.kind) || (p.tags && p.tags.some((t) => fuzzyMatch(providerSearch, t))))
    : providerCatalog;
  return (
    <Section
      title="Providers"
      action={!adding && <button className="arc-btn" onClick={() => setAdding(true)}><Plus size={14} /> Add provider</button>}
    >
      {adding && (
        <div className="arc-form">
          <div className="arc-form-row">
            <div className="arc-catalog-search">
              <input className="arc-input" placeholder="Find a provider" aria-label="Search providers" value={providerSearch} onChange={(e) => setProviderSearch(e.target.value)} autoFocus />
              {providerSearch && filteredProviders.length > 0 && (
                <ul className="arc-provider-menu" style={{ maxHeight: 200 }}>
                  {filteredProviders.slice(0, 30).map((p) => (
                    <li key={p.kind} role="option" className="arc-provider-opt"
                      onClick={() => { setKind(p.kind); setLabel(p.label); setBaseUrl(""); setProviderSearch(""); }}>{p.label}</li>
                  ))}
                </ul>
              )}
            </div>
            <input className="arc-input" aria-label="Provider label" placeholder={spec?.label ?? "Label"} value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          {kind !== "vscode-lm" && (
            <label className="arc-field">Base URL<input className="arc-input" placeholder={spec?.defaultBaseUrl || "https://..."} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></label>
          )}
          {kind !== "vscode-lm" && apiKeys.map((k, i) => (
            <div key={i} className="arc-form-row" style={{ gap: 6 }}>
              <label className="arc-field">{i === 0 ? "API key" : `Additional key ${i}`}<input className="arc-input" type="password" autoComplete="off" value={k} onChange={(e) => setApiKeys((arr) => arr.map((x, j) => (j === i ? e.target.value : x)))} onKeyDown={(e) => e.key === "Enter" && add()} /></label>
              {i > 0 && <button className="arc-iconbtn" onClick={() => setApiKeys((arr) => arr.filter((_, j) => j !== i))} title="Discard"><X size={13} /></button>}
            </div>
          ))}
          {kind !== "vscode-lm" && (
            <button className="arc-btn-ghost" style={{ alignSelf: "flex-start", padding: "3px 10px", fontSize: 11 }} onClick={() => setApiKeys((arr) => [...arr, ""])}><Plus size={12} /> Add another key</button>
          )}
          {kind === "github-copilot" && (
            <span className="arc-row-meta" style={{ fontSize: 11 }}>Paste a GitHub token with Copilot access (OAuth gho_/ghu_ or PAT with Copilot scope). It is exchanged automatically for a short-lived Copilot token.</span>
          )}
          {kind === "vscode-lm" && (
            <span className="arc-row-meta" style={{ fontSize: 11 }}>Uses models from the VS Code Copilot extension; VS Code will ask for consent on first use.</span>
          )}
          {(baseUrl.startsWith("http://127.") || baseUrl.startsWith("http://localhost")) && (
            <input className="arc-input" placeholder="Start command (runs from ~)" value={startCommand} onChange={(e) => setStartCommand(e.target.value)} />
          )}
          <div className="arc-form-actions">
            <button className="arc-btn" onClick={add}><Check size={14} /> Save</button>
            <button className="arc-btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}
      {providers.length === 0 && !adding && <p className="arc-empty">Connect a local server, VS Code or a hosted provider to use its models.</p>}
      <ul className="arc-rows">
        {[...providers].sort(byLabel).map((p) => {
          const bound = models.filter((m) => m.providers.some((mp) => mp.id === p.id));
          if (editingId === p.id) {
            return <li key={p.id} className="arc-row"><EditProviderForm client={client} provider={p} onDone={() => setEditingId(null)} /></li>;
          }
          const ss = serverStates[p.id];
          return (
            <li key={p.id} className="arc-row">
              <div className="arc-row-main">
                <span className="arc-row-label">{p.label}</span>
                <span className="arc-row-meta">{p.kind}</span>
                {p.apiKeyCount > 0 && <span className="arc-row-meta">{p.apiKeyCount} key{p.apiKeyCount === 1 ? "" : "s"}</span>}
                {p.baseUrl && <code className="arc-row-code">{p.baseUrl}</code>}
                {p.startCommand && (
                  ss?.running
                    ? <button className="arc-btn" style={BTN_SM} onClick={() => { setServerStates((prev) => ({ ...prev, [p.id]: { running: false } })); client.send({ type: "provider/stopServer", providerId: p.id }); }}>Stop server</button>
                    : <button className="arc-btn-ghost" style={BTN_SM} onClick={() => { setServerStates((prev) => ({ ...prev, [p.id]: { running: false, starting: true } })); client.send({ type: "provider/startServer", providerId: p.id }); }}>Start server</button>
                )}
                <span className="arc-spacer" />
                <Toggle label={p.label} checked={p.enabled} onChange={(enabled) => client.send({ type: "provider/toggle", providerId: p.id, enabled })} />
                <button className="arc-iconbtn" onClick={() => toggleModels(p.id)} title={modelsOpen.has(p.id) ? "Hide provider models" : "Show provider models"} aria-expanded={modelsOpen.has(p.id)}>
                  {modelsOpen.has(p.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <button className="arc-iconbtn" onClick={() => setEditingId(p.id)} title="Edit"><Pencil size={14} /></button>
                <button className="arc-iconbtn" onClick={() => client.send({ type: "provider/remove", providerId: p.id })} title="Remove"><Trash2 size={14} /></button>
              </div>
              {modelsOpen.has(p.id) && (
                <div className="arc-provider-models">
                  <ProviderModelsExplorer provider={p} models={models} catalog={catalog} catalogLoading={catalogLoading} />
                </div>
              )}
              {ss?.error && <div className="arc-row-sub" style={{ color: "var(--vscode-errorForeground, #f48771)" }}>{ss.error}</div>}
              {ss?.starting && !ss?.error && <div className="arc-row-sub">Starting...</div>}
              {bound.length > 0 && !modelsOpen.has(p.id) && <div className="arc-section-desc">Used by {bound.map((m) => m.label).join(", ")}</div>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
type ExplorerRow = {
  key: string;
  label: string;
  tier?: string;
  context?: number;
  maxOut?: number;
  priceIn?: number;
  priceOut?: number;
  cacheRead?: number;
  cacheWrite?: number;
  remoteSlug?: string;
};
const ROW_RENDER_LIMIT = 300;
function ProviderModelsExplorer({ provider, models, catalog, catalogLoading }: { provider: ProviderSummary; models: ModelDescriptor[]; catalog: ModelCatalogEntry[] | null; catalogLoading: boolean }) {
  const [query, setQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const toggleExpanded = (key: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const rows = useMemo(() => {
    const out: ExplorerRow[] = [];
    const modelsById = new Map(models.map((m) => [m.id, m]));
    const boundModels = models.filter((m) => m.providers.some((mp) => mp.id === provider.id));
    const boundIds = new Set(boundModels.map((m) => m.id));
    if (catalog) {
      const seenModels = new Set<string>();
      for (const e of catalog) {
        const ref = e.providers.find((r) => r.providerId === provider.id);
        if (!ref) continue;
        const boundModel = e.existingModelId ? modelsById.get(e.existingModelId) : undefined;
        const isBound = !!boundModel && boundIds.has(boundModel.id);
        if (isBound && boundModel) seenModels.add(boundModel.id);
        out.push({
          key: e.key,
          label: isBound && boundModel ? boundModel.label : e.label,
          tier: isBound ? boundModel?.tier : undefined,
          context: e.contextLength ?? (isBound ? boundModel?.contextWindow : undefined) ?? undefined,
          maxOut: e.maxOutputTokens ?? (isBound ? boundModel?.maxOutputTokens : undefined),
          priceIn: e.priceIn ?? (isBound ? boundModel?.costPer1mIn : undefined),
          priceOut: e.priceOut ?? (isBound ? boundModel?.costPer1mOut : undefined),
          cacheRead: e.priceCacheRead ?? (isBound ? boundModel?.costPer1mCacheRead : undefined),
          cacheWrite: e.priceCacheWrite ?? (isBound ? boundModel?.costPer1mCacheWrite : undefined),
          remoteSlug: ref.slug,
        });
      }
      for (const m of boundModels) {
        if (seenModels.has(m.id)) continue;
        const ref = m.providers.find((mp) => mp.id === provider.id);
        out.push({
          key: `model:${m.id}`,
          label: m.label,
          tier: m.tier,
          context: m.contextWindow || undefined,
          maxOut: m.maxOutputTokens,
          priceIn: m.costPer1mIn,
          priceOut: m.costPer1mOut,
          cacheRead: m.costPer1mCacheRead,
          cacheWrite: m.costPer1mCacheWrite,
          remoteSlug: ref?.remoteModel,
        });
      }
    } else {
      for (const m of boundModels) {
        const ref = m.providers.find((mp) => mp.id === provider.id);
        out.push({
          key: m.id,
          label: m.label,
          tier: m.tier,
          context: m.contextWindow || undefined,
          maxOut: m.maxOutputTokens,
          priceIn: m.costPer1mIn,
          priceOut: m.costPer1mOut,
          cacheRead: m.costPer1mCacheRead,
          cacheWrite: m.costPer1mCacheWrite,
          remoteSlug: ref?.remoteModel,
        });
      }
    }
    out.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
    return out;
  }, [catalog, models, provider.id]);
  const q = normModelQuery(query);
  const filtered = q
    ? rows.filter((r) => fuzzyModelMatch(q, normModelQuery(r.label)) || (r.remoteSlug ? fuzzyModelMatch(q, normModelQuery(r.remoteSlug)) : false))
    : rows;
  const capped = filtered.slice(0, ROW_RENDER_LIMIT);
  return (
    <div className="arc-provider-models-body">
      <input
        className="arc-input arc-input-sm arc-provider-models-search"
        placeholder={`Search ${provider.label} models...`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={stopKbd}
        aria-label={`Search models for provider ${provider.label}`}
      />
      <div className="arc-provider-models-list" role="list">
        {catalog === null ? (
          <p className="arc-empty">{catalogLoading ? "Loading models..." : "Model catalog unavailable."}</p>
        ) : filtered.length === 0 ? (
          <p className="arc-empty">
            {rows.length === 0
              ? "No models found for this provider."
              : `No models match "${query.trim()}".`}
          </p>
        ) : (
          <>
            {filtered.length > ROW_RENDER_LIMIT && (
              <p className="arc-row-meta" style={{ padding: "0 8px 4px" }}>
                Showing first {ROW_RENDER_LIMIT} of {filtered.length}. Refine the search to narrow it down.
              </p>
            )}
            {capped.map((r) => {
              const open = expandedIds.has(r.key);
              return (
                <div key={r.key} className="arc-provider-model" role="listitem">
                  <button
                    className={`arc-provider-model-head${open ? " is-open" : ""}`}
                    onClick={() => toggleExpanded(r.key)}
                    aria-expanded={open}
                  >
                    <span className="arc-row-label" title={r.label}>{r.label}</span>
                    {r.remoteSlug && <code className="arc-row-code" title={r.remoteSlug}>{r.remoteSlug}</code>}
                    <span className="arc-spacer" />
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  {open && (
                    <dl className="arc-provider-model-details">
                      <div><dt>Label</dt><dd>{r.label}</dd></div>
                      <div><dt>Tier</dt><dd>{r.tier ?? "—"}</dd></div>
                      <div><dt>Remote model</dt><dd>{r.remoteSlug ?? "—"}</dd></div>
                      <div><dt>Context window</dt><dd>{r.context ? r.context.toLocaleString() : "—"}</dd></div>
                      <div><dt>Max output</dt><dd>{r.maxOut != null ? r.maxOut.toLocaleString() : "—"}</dd></div>
                      <div><dt>$ / 1M in</dt><dd>{r.priceIn ?? "—"}</dd></div>
                      <div><dt>$ / 1M out</dt><dd>{r.priceOut ?? "—"}</dd></div>
                      <div><dt>$ / 1M cache hit</dt><dd>{r.cacheRead ?? "—"}</dd></div>
                      <div><dt>$ / 1M cache write</dt><dd>{r.cacheWrite ?? "—"}</dd></div>
                    </dl>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
function EditProviderForm({ client, provider, onDone }: { client: RpcClient; provider: ProviderSummary; onDone: () => void }) {
  const [label, setLabel] = useState(provider.label);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [replacements, setReplacements] = useState<Record<number, string>>({});
  const [added, setAdded] = useState<string[]>([""]);
  const [removed, setRemoved] = useState<number[]>([]);
  const [startCmd, setStartCmd] = useState(provider.startCommand ?? "");
  const isLocal = (baseUrl || provider.baseUrl || "").startsWith("http://127.") || (baseUrl || provider.baseUrl || "").startsWith("http://localhost");
  const save = () => {
    if (!label.trim()) return;
    const addApiKeys = added.map((k) => k.trim()).filter(Boolean);
    const replaceApiKeys = Object.entries(replacements).filter(([, v]) => v.trim()).map(([i, v]) => ({ index: Number(i), key: v.trim() }));
    client.send({
      type: "provider/update",
      providerId: provider.id,
      changes: { label, baseUrl, startCommand: isLocal ? (startCmd || undefined) : "" },
      addApiKeys: addApiKeys.length ? addApiKeys : undefined,
      removeApiKeyIndices: removed.length ? removed : undefined,
      replaceApiKeys: replaceApiKeys.length ? replaceApiKeys : undefined,
    } as unknown as Parameters<typeof client.send>[0]);
    onDone();
  };
  const keyCount = provider.apiKeyCount ?? (provider.hasApiKey ? 1 : 0);
  return (
    <div className="arc-form" style={{ width: "100%" }}>
      <div className="arc-form-row">
        <input className="arc-input" placeholder="Provider label" value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
      </div>
      <input className="arc-input" placeholder="https://..." value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      {keyCount > 0 && Array.from({ length: keyCount }, (_, i) => {
        const isRm = removed.includes(i);
        const preview = provider.apiKeyPreviews?.[i];
        return (
          <div key={i} className="arc-form-row" style={{ gap: 6 }}>
            <input className="arc-input" type="password" placeholder={preview ?? `key ${i + 1}`} value={replacements[i] ?? ""} onChange={(e) => setReplacements((r) => ({ ...r, [i]: e.target.value }))} disabled={isRm} style={{ opacity: isRm ? 0.5 : 1 }} onKeyDown={(e) => e.key === "Enter" && save()} />
            <button className="arc-iconbtn" onClick={() => setRemoved((r) => r.includes(i) ? r.filter((x) => x !== i) : [...r, i])} title={isRm ? "Undo remove" : "Remove key"} style={{ opacity: isRm ? 1 : 0.6, color: isRm ? "var(--vscode-errorForeground)" : undefined }}><Trash2 size={13} /></button>
          </div>
        );
      })}
      {added.map((k, i) => (
        <div key={`new-${i}`} className="arc-form-row" style={{ gap: 6 }}>
          <input className="arc-input" type="password" placeholder={i === 0 && keyCount === 0 ? "api key" : "additional api key"} value={k} onChange={(e) => setAdded((arr) => arr.map((x, j) => j === i ? e.target.value : x))} onKeyDown={(e) => e.key === "Enter" && save()} />
          <button className="arc-iconbtn" onClick={() => setAdded((arr) => arr.filter((_, j) => j !== i))} title="Discard"><X size={13} /></button>
        </div>
      ))}
      <button className="arc-btn-ghost" style={{ alignSelf: "flex-start", padding: "3px 10px", fontSize: 11 }} onClick={() => setAdded((arr) => [...arr, ""])}><Plus size={12} /> Add another key</button>
      {keyCount > 1 && <span className="arc-row-meta" style={{ fontSize: 11 }}>Keys rotate across requests and retries.</span>}
      {isLocal && (
        <input className="arc-input" placeholder="Start command (runs from ~)" value={startCmd} onChange={(e) => setStartCmd(e.target.value)} />
      )}
      <div className="arc-form-actions">
        <button className="arc-btn" onClick={save}><Check size={14} /> Save</button>
        <button className="arc-btn-ghost" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
function McpCategory({ client }: { client: RpcClient }) {
  const [servers, setServers] = useState<{ name: string; enabled: boolean; transport: "stdio" | "http" | "sse"; toolCount: number; status: string; oauth?: boolean }[]>([]);
  useEffect(() => {
    const off = client.onType("mcp/list", (e) => { setServers(e.servers); });
    client.send({ type: "mcp/list" });
    return off;
  }, [client]);
  return (
    <>
      <Section collapsible title="MCP">
        <McpServersSection client={client} servers={servers} />
        <McpMarketplace client={client} existingServers={servers} />
      </Section>
    </>
  );
}
function McpServersSection({ client, servers }: { client: RpcClient; servers: { name: string; enabled: boolean; transport: "stdio" | "http" | "sse"; toolCount: number; status: string; oauth?: boolean }[] }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [transportType, setTransportType] = useState<"stdio" | "http" | "sse">("stdio");
  const [command, setCommand] = useState("npx -y @modelcontextprotocol/server-fetch");
  const [url, setUrl] = useState("https://example.com/mcp");
  const [auth, setAuth] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [envText, setEnvText] = useState("");
  const parseEnv = (text: string): Record<string, string> | undefined => {
    const env: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && value) env[key] = value;
    }
    return Object.keys(env).length ? env : undefined;
  };
  const add = () => {
    if (!name.trim()) return;
    if (transportType === "stdio") {
      const parts = command.trim().split(/\s+/);
      client.send({ type: "mcp/addServer", name, transport: { type: "stdio", command: parts[0], args: parts.slice(1), ...(parseEnv(envText) ? { env: parseEnv(envText)! } : {}) } });
    } else {
      const key = apiKey.trim();
      client.send({ type: "mcp/addServer", name, transport: { type: transportType, url, ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}), ...(auth ? { auth: "oauth" as const } : {}) } });
    }
    setName(""); setAuth(false); setApiKey(""); setEnvText(""); setAdding(false);
  };
  const toggle = (serverName: string, enabled: boolean) => {
    client.send({ type: "mcp/toggleServer", name: serverName, enabled });
  };
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, string>>({});
  const testCall = (serverName: string) => {
    setTesting(serverName); setTestResults((prev) => ({ ...prev, [serverName]: "Calling..." }));
    client.send({ type: "mcp/testCall", server: serverName, tool: "listResources" });
  };
  const authenticate = (serverName: string) => {
    setTestResults((prev) => ({ ...prev, [serverName]: "Authorizing..." }));
    client.send({ type: "mcp/authenticate", server: serverName });
  };
  const [logText, setLogText] = useState("");
  const [showDebug, setShowDebug] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const off = client.onType(["mcp/testResult", "mcp/traffic"], (e) => {
      if (e.type === "mcp/testResult") { setTestResults((prev) => ({ ...prev, [String(e.server ?? testing)]: e.output ?? "(no response)" })); setTesting(null); }
      if (e.type === "mcp/traffic") { setLogText((prev) => (prev.length > 100_000 ? prev.slice(prev.indexOf("\n") + 1) : prev) + e.line + "\n"); }
    });
    return off;
  }, [client, testing]);
  useEffect(() => {
    if (showDebug && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logText, showDebug]);
  return (
    <Section collapsible nested title="Configured servers" description="MCP servers expose tools to the agent." action={!adding && <button className="arc-btn" onClick={() => setAdding(true)}><Plus size={14} /> Add server</button>}>
      {adding && (
        <div className="arc-form">
          <div className="arc-form-row">
            <input className="arc-input" placeholder="Server name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
            <select className="arc-input" value={transportType} onChange={(e) => setTransportType(e.target.value as "stdio" | "http" | "sse")}>
              <option value="stdio">stdio</option>
              <option value="http">http</option>
              <option value="sse">sse</option>
            </select>
          </div>
          {transportType === "stdio" ? (
            <>
              <input className="arc-input" placeholder="Command and arguments" value={command} onChange={(e) => setCommand(e.target.value)} />
              <textarea className="arc-input" placeholder="Environment variables, one KEY=value per line (optional)" value={envText} onChange={(e) => setEnvText(e.target.value)} rows={2} style={{ resize: "vertical" }} />
            </>
          ) : (
            <>
              <input className="arc-input" placeholder="https://..." value={url} onChange={(e) => setUrl(e.target.value)} />
              <input className="arc-input" type="password" placeholder="API key (optional)" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              <label className="arc-check" style={{ fontSize: 12 }}>
                <input type="checkbox" checked={auth} onChange={(e) => setAuth(e.target.checked)} />
                <span>OAuth authorization (sign in via browser)</span>
              </label>
            </>
          )}
          <div className="arc-form-actions">
            <button className="arc-btn" onClick={add}><Check size={14} /> Save</button>
            <button className="arc-btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}
      {servers.length === 0 && !adding && <p className="arc-empty">No servers configured.</p>}
      <ul className="arc-rows">
        {servers.map((s) => (
          <li key={s.name} className="arc-row">
            <div className="arc-row-main">
              <Plug size={14} className="arc-row-icon" />
              <span className="arc-row-label">{s.name}</span>
              <span className="arc-row-meta">{s.transport} | {s.toolCount} tool{s.toolCount === 1 ? "" : "s"}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }} title={s.status}>
                {s.enabled ? (s.toolCount > 0 ? <CircleDot size={12} style={{ color: "var(--arc-ok)" }} /> : <RefreshCw size={11} style={{ color: "var(--vscode-descriptionForeground)", opacity: 0.6, animation: "arc-spin 1.4s linear infinite" }} />) : <AlertTriangle size={12} style={{ color: "var(--arc-err)" }} />}
                <span style={{ fontSize: 10, color: "var(--vscode-descriptionForeground)" }}>{s.enabled ? (s.toolCount > 0 ? "OK" : s.status) : "OFF"}</span>
              </span>
              <span className="arc-spacer" />
              <button className="arc-chip" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => testCall(s.name)} disabled={!s.enabled || testing === s.name}><Play size={11} /> Test</button>
              {s.transport !== "stdio" && <button className="arc-chip" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => authenticate(s.name)} disabled={!s.enabled}>Authenticate</button>}
              <Toggle label={s.name} checked={s.enabled} onChange={(enabled) => toggle(s.name, enabled)} />
              <button className="arc-iconbtn" onClick={() => client.send({ type: "mcp/removeServer", name: s.name })} title="Remove"><Trash2 size={14} /></button>
            </div>
            {testing === s.name && <p className="arc-empty">Testing {s.name}...</p>}
            {testResults[s.name] && <div className="arc-mcp-test-output">{testResults[s.name]}</div>}
          </li>
        ))}
      </ul>
      <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
        <button className="arc-chip" onClick={() => setShowDebug(!showDebug)} style={{ padding: "3px 8px", fontSize: 11 }}>
          {showDebug ? "Hide" : "Show"} traffic
        </button>
        {showDebug && <button className="arc-iconbtn" onClick={() => setLogText("")} title="Clear"><RefreshCw size={12} /></button>}
      </div>
      {showDebug && <pre className="arc-mcp-test-output" ref={logRef}>{logText || "No traffic yet. Monitoring..."}</pre>}
    </Section>
  );
}
interface MarketplaceEntry {
  server?: {
    name?: string; id?: string; title?: string; description?: string; version?: string;
    packages?: { version?: string; identifier?: string; registryType?: string }[];
    remotes?: { type?: string; url?: string }[];
  };
  name?: string; id?: string; title?: string; description?: string; version?: string;
  packages?: { version?: string; identifier?: string; registryType?: string }[];
  remotes?: { type?: string; url?: string }[];
}
function McpMarketplace({ client, existingServers }: { client: RpcClient; existingServers: { name: string }[] }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MarketplaceEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const installed = new Set(existingServers.map((s) => s.name));
  useEffect(() => {
    const off = client.onType("mcp/marketplaceResults", (e) => {
      setLoading(false);
      if (e.error) setError(e.error);
      else { setResults((e.results ?? []) as MarketplaceEntry[]); setError(null); }
    });
    setLoading(true);
    client.send({ type: "mcp/marketplaceSearch", query: "" });
    return off;
  }, [client]);
  const search = () => {
    setLoading(true); setError(null);
    client.send({ type: "mcp/marketplaceSearch", query: query.trim() });
  };
  const install = (item: MarketplaceEntry) => {
    const srv = item.server ?? item;
    const name = srv.name;
    if (!name) { setInstalling(null); return; }
    setInstalling(name);
    const pkg = srv.packages?.[0];
    const remote = srv.remotes?.[0];
    if (remote?.type === "http" && typeof remote.url === "string" && remote.url) {
      client.send({ type: "mcp/addServer", name, transport: { type: "http", url: remote.url } });
    } else if (pkg) {
      const version = pkg.version || srv.version;
      if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) { setInstalling(null); return; }
      const pinned = pkg.registryType === "pypi" ? `${pkg.identifier}==${version}` : `${pkg.identifier}@${version}`;
      const cmd = pkg.registryType === "pypi" ? `uvx ${pinned}` : `npx -y ${pinned}`;
      const parts = cmd.trim().split(/\s+/);
      client.send({ type: "mcp/addServer", name, transport: { type: "stdio", command: parts[0], args: parts.slice(1) } });
    }
    setTimeout(() => setInstalling(null), 3000);
  };
  const remoteType = (item: MarketplaceEntry) => {
    const r = item.server?.remotes?.[0];
    if (r?.type === "http") return "HTTP";
    return "stdio";
  };
  return (
    <Section collapsible nested title="Marketplace" description="Search the official MCP registry.">
      <div className="arc-form-row">
        <input className="arc-input arc-input-grow" aria-label="Server name" placeholder="Server name" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} />
        <button className="arc-btn-ghost" disabled={loading} onClick={search}>Search</button>
      </div>
      {loading && <p className="arc-empty">Loading marketplace...</p>}
      {error && <p className="arc-empty" role="alert" style={{ color: "var(--arc-err)" }}>{error}</p>}
      {!loading && !error && results.length === 0 && <p className="arc-empty">No results.</p>}
      <div className="arc-mcp-cards">
        {results.map((item) => {
          const srv = item.server ?? item;
          const isInstalled = installed.has(srv.name ?? "");
          const isInstalling = installing === srv.name;
          const pkg = srv.packages?.[0];
          return (
            <div key={srv.name} className={`arc-mcp-card ${isInstalled ? "is-installed" : ""}`}>
              <div className="arc-mcp-card-head">
                <span className="arc-mcp-card-name" title={srv.name}>{srv.title || srv.name}</span>
              </div>
              <p className="arc-mcp-card-desc">{srv.description || ""}</p>
              <div className="arc-mcp-card-foot">
                {pkg ? <code title={pkg.identifier}>{pkg.identifier}</code> : <span>{remoteType(item)}</span>}
                {isInstalled ? (
                  <span style={{ color: "var(--arc-ok)", fontSize: 11, fontWeight: 500 }}>Installed</span>
                ) : (
                  <button className="arc-btn" style={{ padding: "2px 10px", fontSize: 11 }} onClick={() => install(item)} disabled={isInstalling}>
                    {isInstalling ? "Installing..." : "Install"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
function VerificationSection({ client }: { client: RpcClient }) {
  const [verifyMode, setVerifyMode] = useConfig(client, "arc.verify.mode", "default" as "none" | "default" | "custom", asEnum(["none", "default", "custom"] as const, "default"));
  const [verifyMaxRetries, setVerifyMaxRetries, commitVerifyMaxRetries] = useConfig(client, "arc.verify.customMaxRetries", 3, asNumber(3), true);
  return (
    <Section collapsible title="Verification" description="Runs centralized ~/.arc workspace verification commands after edits and feeds failures back to the agent.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Retry strategy</span>
          <span className="arc-row-meta">how many times to retry after a failed verification</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={verifyMode} onChange={(e) => setVerifyMode(e.target.value as typeof verifyMode)}>
            <option value="none">off</option>
            <option value="default">default</option>
            <option value="custom">Custom...</option>
          </select>
        </div></li>
        {verifyMode === "custom" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Max retries</span>
            <span className="arc-spacer" />
            <input className="arc-input arc-input-sm" type="number" min={0} step={1} value={verifyMaxRetries} onChange={(e) => setVerifyMaxRetries(Number(e.target.value))} onBlur={() => commitVerifyMaxRetries()} />
          </div></li>
        )}
      </ul>
    </Section>
  );
}
function CompactionSection({ client }: { client: RpcClient }) {
  const [compactionStrategy, setCompactionStrategy] = useConfig(client, "arc.compaction.strategy", "model-aware" as "model-aware" | "fixed", asEnum(["model-aware", "fixed"] as const, "model-aware"));
  const [safetyMargin, setSafetyMargin, commitSafetyMargin] = useConfig(client, "arc.compaction.safetyMargin", 0.15, asNumber(0.15), true);
  const [fixedAtPct, setFixedAtPct, commitFixedAtPct] = useConfig(client, "arc.compaction.fixedAtPct", 75, asNumber(75), true);
  return (
    <Section collapsible title="Compaction" description="Controls when and how conversation context is summarized.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Strategy</span>
          {compactionStrategy === "model-aware" && (
            <span className="arc-info-icon" title="Learns from recent turns: reserves headroom for the model's average thinking + response length plus the safety margin below, and may compact at the cost-optimal point once pricing is known, but never before half the usable window (see the context tooltip). Falls back to a fixed output reserve when few turns have been observed.">
              <Info size={13} />
            </span>
          )}
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={compactionStrategy} onChange={(e) => setCompactionStrategy(e.target.value as typeof compactionStrategy)}>
            <option value="model-aware">model-aware</option>
            <option value="fixed">fixed</option>
          </select>
        </div></li>
        {compactionStrategy === "fixed" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Compact at</span>
            <span className="arc-row-meta">% of context window</span>
            <span className="arc-spacer" />
            <input className="arc-input arc-input-sm" type="number" min={1} max={100} step={5} value={fixedAtPct} onChange={(e) => setFixedAtPct(Number(e.target.value))} onBlur={() => commitFixedAtPct(Math.min(100, Math.max(1, fixedAtPct || 75)))} style={{ width: 72 }} />
          </div></li>
        )}
        {compactionStrategy === "model-aware" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Safety margin</span>
            <span className="arc-row-meta">extra headroom below the learned output reserve</span>
            <span className="arc-spacer" />
            <input className="arc-input arc-input-sm" type="number" min={0} max={0.5} step={0.05} value={safetyMargin} onChange={(e) => setSafetyMargin(Number(e.target.value))} onBlur={() => commitSafetyMargin()} />
          </div></li>
        )}
      </ul>
    </Section>
  );
}
function ReasoningSection({ client }: { client: RpcClient }) {
  const [reasoningEffort, setReasoningEffort] = useConfig(client, "arc.reasoning.effort", "high" as "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max", asEnum(["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const, "high"));
  return (
    <Section collapsible title="Reasoning" description="How much the model reasons before responding on new chats.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Default effort</span>
          <span className="arc-row-meta">reasoning budget for new conversations</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={reasoningEffort} onChange={(e) => setReasoningEffort(e.target.value as typeof reasoningEffort)}>
            <option value="none">none</option>
            <option value="minimal">minimal</option>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="xhigh">xhigh</option>
            <option value="max">max</option>
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
function ComposerSection({ client }: { client: RpcClient }) {
  const [polishLevel, setPolishLevel] = useConfig(client, "arc.promptPolish", "off" as "off" | "basic" | "polish", asEnum(["off", "basic", "polish"] as const, "off"));
  return (
    <Section collapsible title="Composer" description="Prompt handling before sending.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Prompt polish</span>
          <span className="arc-row-meta">rewrite prompts before sending</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={polishLevel} onChange={(e) => setPolishLevel(e.target.value as typeof polishLevel)}>
            <option value="off">off</option>
            <option value="basic">basic</option>
            <option value="polish">polish</option>
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
function AutoModeSection({ client, providers }: { client: RpcClient; providers: ProviderSummary[] }) {
  const [routerQuality, setRouterQuality] = useConfig(client, "arc.router.quality", "balanced" as "balanced" | "economy" | "power", asEnum(["balanced", "economy", "power"] as const, "balanced"));
  const [autoRoute, setAutoRoute] = useConfig(client, "arc.router.autoRoute", false, asBoolean);
  const [routerProvider, setRouterProvider] = useConfig(client, "arc.router.provider", "builtin" as "builtin" | "openrouter", (v) => (v === "openrouter" ? "openrouter" : "builtin"));
  const [decisionsModel, setDecisionsModel] = useConfig(client, "arc.router.decisionsModel", "", (v) => (typeof v === "string" ? v : ""));
  const [decisionsModels, setDecisionsModels] = useState<{ id: string; name: string }[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState("");
  const openRouterReady = providers.some((p) => p.enabled && p.hasApiKey && (p.kind === "openrouter" || (p.baseUrl ?? "").toLowerCase().includes("openrouter.ai")));
  useEffect(() => {
    const off = client.onType("router/decisionsModels", (e: HostEvent) => {
      const msg = e as unknown as { models: { id: string; name: string }[]; error?: string };
      setDecisionsModels(msg.models ?? []);
      setModelsError(msg.error ?? "");
      setLoadingModels(false);
    });
    return off;
  }, [client]);
  useEffect(() => {
    if (routerProvider === "openrouter" && openRouterReady) {
      setLoadingModels(true);
      setModelsError("");
      client.send({ type: "router/decisionsRefresh" });
    }
  }, [client, routerProvider, openRouterReady]);
  const knownModel = decisionsModel === "" || decisionsModels.some((m) => m.id === decisionsModel);
  return (
    <Section collapsible title="Auto mode" description="How Auto mode picks a model for each prompt.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Routing quality</span>
          <span className="arc-row-meta">model strength vs cost for Auto mode</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={routerQuality} onChange={(e) => setRouterQuality(e.target.value as typeof routerQuality)}>
            <option value="balanced">balanced</option>
            <option value="economy">prefer cheaper</option>
            <option value="power">prefer stronger</option>
          </select>
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Route directly</span>
          <span className="arc-row-meta">skip the routed-model confirmation and send immediately</span>
          <span className="arc-spacer" />
          <Toggle label="Route directly" checked={autoRoute} onChange={setAutoRoute} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Router provider</span>
          <span className="arc-row-meta">built-in difficulty model or OpenRouter Decisions</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={routerProvider} onChange={(e) => setRouterProvider(e.target.value as "builtin" | "openrouter")}>
            <option value="builtin">built-in</option>
            <option value="openrouter" disabled={!openRouterReady}>OpenRouter{openRouterReady ? "" : " (needs a keyed provider)"}</option>
          </select>
        </div></li>
        {routerProvider === "openrouter" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Decisions model</span>
            <span className="arc-row-meta">typed-judgment model used for routing</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" value={knownModel ? decisionsModel : ""} disabled={loadingModels} onChange={(e) => setDecisionsModel(e.target.value)} style={{ maxWidth: 260 }}>
              <option value="">Select a model</option>
              {!knownModel && decisionsModel !== "" && <option value={decisionsModel}>{decisionsModel}</option>}
              {decisionsModels.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button className="arc-btn" style={{ fontSize: 11, padding: "2px 10px", marginLeft: 6 }} disabled={loadingModels} onClick={() => { setLoadingModels(true); setModelsError(""); client.send({ type: "router/decisionsRefresh" }); }}>{loadingModels ? "Loading" : "Refresh"}</button>
          </div></li>
        )}
        {routerProvider === "openrouter" && modelsError !== "" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-meta" style={{ color: "var(--vscode-errorForeground)" }}>Could not load Decisions models: {modelsError}</span>
          </div></li>
        )}
        {routerProvider === "openrouter" && !openRouterReady && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-meta">Add an OpenRouter provider with an API key on the Providers tab to enable this.</span>
          </div></li>
        )}
      </ul>
    </Section>
  );
}
function TitlesSection({ client, models }: { client: RpcClient; models: ModelDescriptor[] }) {
  const [titleGenMethod, setTitleGenMethod] = useConfig(client, "arc.titleGeneration.method", "first-words", (v) => (typeof v === "string" && v ? v : "first-words"));
  return (
    <Section collapsible title="Titles" description="How new chat titles are generated.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Method</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={titleGenMethod} onChange={(e) => setTitleGenMethod(e.target.value)}>
            <option value="first-words">first 40 chars</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
function ImagesSection({ client, models }: { client: RpcClient; models: ModelDescriptor[] }) {
  const [describer, setDescriber] = useConfig(client, "arc.image.describeModel", "none", (v) => (typeof v === "string" && v ? v : "none"));
  const [multimodalIds, setMultimodalIds] = useState<string[]>([]);
  useEffect(() => {
    void client.request("arc.model.multimodalIds").then((v) => setMultimodalIds(Array.isArray(v) ? v as string[] : []));
  }, [client]);
  const multimodal = models.filter((m) => multimodalIds.includes(m.id));
  const known = describer === "none" || multimodal.some((m) => m.id === describer);
  return (
    <Section collapsible title="Images" description="How attached images are handled when the active model is not multimodal.">
      {multimodal.length === 0 && <p className="arc-empty">No multimodal models. Mark models as multimodal in the Models tab.</p>}
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Describe images with</span>
          <span className="arc-row-meta">model used to describe images for non-VL models</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={describer} onChange={(e) => setDescriber(e.target.value)}>
            <option value="none">none</option>
            {!known && <option value={describer}>{describer}</option>}
            {multimodal.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
function SoundsSection({ client }: { client: RpcClient }) {
  const [attentionEnabled, setAttentionEnabled] = useConfig(client, "arc.attention.enabled", false, asBoolean);
  const [notificationsEnabled, setNotificationsEnabled] = useConfig(client, "arc.notifications.enabled", true, asBooleanDefaultTrue);
  const [attentionSound, setAttentionSound] = useConfig(client, "arc.attention.sound", "beep" as "beep" | "system" | "pop", asEnum(["beep", "system", "pop"] as const, "beep"));
  const [attentionVolume, setAttentionVolume, commitAttentionVolume] = useConfig(client, "arc.attention.volume", 70, asNumber(70), true);
  const [attentionCompletion, setAttentionCompletion] = useConfig(client, "arc.attention.completion", true, asBooleanDefaultTrue);
  const [attentionApproval, setAttentionApproval] = useConfig(client, "arc.attention.approval", true, asBooleanDefaultTrue);
  const [attentionError, setAttentionError] = useConfig(client, "arc.attention.error", true, asBooleanDefaultTrue);
  return (
    <Section collapsible title="Sounds & Notifications">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">OS notifications</span>
          <span className="arc-spacer" />
          <Toggle label="OS notifications" checked={notificationsEnabled} onChange={setNotificationsEnabled} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Play sounds</span>
          <span className="arc-spacer" />
          <Toggle label="Play sounds" checked={attentionEnabled} onChange={setAttentionEnabled} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Sound</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={attentionSound} onChange={(e) => setAttentionSound(e.target.value as typeof attentionSound)}>
            <option value="beep">beep</option>
            <option value="system">system default</option>
            <option value="pop">pop</option>
          </select>
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Volume</span>
          <span className="arc-spacer" />
          <input className="arc-input arc-input-sm" type="number" min={0} max={100} step={5} value={attentionVolume} onChange={(e) => setAttentionVolume(Number(e.target.value))} onBlur={() => commitAttentionVolume()} style={{ width: 64 }} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Task complete</span>
          <span className="arc-spacer" />
          <Toggle label="Task complete" checked={attentionCompletion} onChange={setAttentionCompletion} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Approval needed</span>
          <span className="arc-spacer" />
          <Toggle label="Approval needed" checked={attentionApproval} onChange={setAttentionApproval} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Errors</span>
          <span className="arc-spacer" />
          <Toggle label="Errors" checked={attentionError} onChange={setAttentionError} />
        </div></li>
      </ul>
    </Section>
  );
}
function AgentTab({ client, models }: { client: RpcClient; models: ModelDescriptor[] }) {
  return (
    <>
      <SystemPromptsSection client={client} />
      <ModesSection client={client} models={models} />
      <SecuritySection client={client} />
      <CompactionSection client={client} />
      <MemoriesSection client={client} />
      <VerificationSection client={client} />
      <ReasoningSection client={client} />
    </>
  );
}
const GENERATE_HOOK_PROMPT = `You are helping me set up Arc hooks: short shell commands Arc runs automatically on agent lifecycle events. Work with me interactively.
What hooks can do (plain language):
- WHEN (event): session.start (a session begins), user.submit (I send a message), pre.tool / post.tool (around each tool call), pre.compact / post.compact (around context compaction), pre.handoff (before a model handoff), notification, stop (a task ends), subagent.spawn (a subagent starts), instructions.loaded (after instructions load).
- FILTER (optional, valid for pre.tool and post.tool): tool (one tool name such as shell.run), mode (one mode slug such as plan), tier (low, medium, high, or max).
- RUN: command (required; runs through my platform shell), command_windows (optional Windows-only variant), timeout (seconds, default 10).
How we proceed:
1. Show me these options and ask what I want to automate, one focused question at a time.
2. Propose hooks with a one-line explanation each. Nothing destructive or side-effect heavy without asking me first. Keep commands short; quote paths; prefer matchers so hooks only fire when relevant.
3. On my approval, create each hook with the hooks.create tool, adjust with hooks.update or hooks.delete, and finish by showing the final list with hooks.list.`;
function ProxySection({ client }: { client: RpcClient }) {
  const [proxyUrl, setProxyUrl, commitProxyUrl] = useConfig(client, "arc.proxy.url", "", asString(), true);
  const [proxyProviderUrl, setProxyProviderUrl, commitProxyProviderUrl] = useConfig(client, "arc.proxy.providerUrl", "", asString(), true);
  const [proxyWebUrl, setProxyWebUrl, commitProxyWebUrl] = useConfig(client, "arc.proxy.webUrl", "", asString(), true);
  const [proxyShellUrl, setProxyShellUrl, commitProxyShellUrl] = useConfig(client, "arc.proxy.shellUrl", "", asString(), true);
  return (
    <Section collapsible title="Proxy" description="Optional HTTP/HTTPS proxy URLs. Category settings override the fallback.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">URL</span>
          <span className="arc-row-meta">fallback for all categories</span>
          <span className="arc-spacer" />
          <input className="arc-input arc-input-sm" type="text" placeholder="http://proxy:8080" value={proxyUrl} onChange={(e) => setProxyUrl(e.target.value)} onBlur={() => commitProxyUrl(proxyUrl.trim())} style={{ width: 280 }} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Provider</span>
          <span className="arc-row-meta">model provider API calls (OpenAI, Anthropic, Ollama, etc.)</span>
          <span className="arc-spacer" />
          <input className="arc-input arc-input-sm" type="text" placeholder="http://proxy:8080" value={proxyProviderUrl} onChange={(e) => setProxyProviderUrl(e.target.value)} onBlur={() => commitProxyProviderUrl(proxyProviderUrl.trim())} style={{ width: 280 }} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Web</span>
          <span className="arc-row-meta">web.fetch and web.search tools</span>
          <span className="arc-spacer" />
          <input className="arc-input arc-input-sm" type="text" placeholder="http://proxy:8080" value={proxyWebUrl} onChange={(e) => setProxyWebUrl(e.target.value)} onBlur={() => commitProxyWebUrl(proxyWebUrl.trim())} style={{ width: 280 }} />
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Shell</span>
          <span className="arc-row-meta">sets HTTP_PROXY / HTTPS_PROXY env vars on shell commands</span>
          <span className="arc-spacer" />
          <input className="arc-input arc-input-sm" type="text" placeholder="http://proxy:8080" value={proxyShellUrl} onChange={(e) => setProxyShellUrl(e.target.value)} onBlur={() => commitProxyShellUrl(proxyShellUrl.trim())} style={{ width: 280 }} />
        </div></li>
      </ul>
    </Section>
  );
}
function ToolsTab({ client, toolCatalog, onUseChat }: { client: RpcClient; toolCatalog: ToolSpec[]; onUseChat?: (text: string) => void }) {
  return (
    <>
      <Section collapsible title="Tool calls">
        <ToolTogglesSection client={client} toolCatalog={toolCatalog} />
        <ShellSection client={client} />
        <WebSearchSection client={client} />
      </Section>
      <McpCategory client={client} />
      <HooksSection client={client} onUseChat={onUseChat} />
    </>
  );
}
interface ToolPreset {
  id: string;
  label: string;
  description: string;
  enabled: string[];
}
function ToolTogglesSection({ client, toolCatalog }: { client: RpcClient; toolCatalog: ToolSpec[] }) {
  const [disabled, setDisabled] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [presets, setPresets] = useState<ToolPreset[]>([]);
  const navTarget = useContext(SettingsNavContext);
  useEffect(() => {
    if (!navTarget) return;
    if (navTarget.slug === slugifySectionTitle("Enable/disable tool calls")) {
      const byCat = new Map<string, ToolSpec[]>();
      for (const t of toolCatalog) {
        const list = byCat.get(t.category) ?? [];
        list.push(t);
        byCat.set(t.category, list);
      }
      setExpanded(new Set(byCat.keys()));
    }
  }, [navTarget, toolCatalog]);
  useEffect(() => {
    void Promise.all([
      client.request("arc.tools.disabled").then((v) => {
        const arr = Array.isArray(v) ? v as string[] : [];
        setDisabled(new Set(arr));
      }),
      client.request("arc.tools.presets").then((v) => {
        if (Array.isArray(v)) setPresets((v as ToolPreset[]).filter((p) => p && typeof p.id === "string" && Array.isArray(p.enabled)));
      }),
    ]).then(() => setLoaded(true));
  }, [client]);
  const saveDisabled = (next: Set<string>) => {
    setDisabled(next);
    client.send({ type: SET, key: "arc.tools.disabled", value: [...next] });
  };
  const catalogNames = toolCatalog.map((t) => t.name);
  const impliedDisabled = (p: ToolPreset): Set<string> => new Set(catalogNames.filter((n) => n !== "syms.context" && !p.enabled.includes(n)));
  const comparableDisabled = new Set([...disabled].filter((n) => n !== "syms.context"));
  const setsEqual = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
  const activePreset = presets.find((p) => setsEqual(impliedDisabled(p), comparableDisabled))?.id;
  const applyPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    saveDisabled(impliedDisabled(p));
  };
  const resetToBalanced = () => applyPreset("balanced");
  const categories: { category: string; tools: ToolSpec[] }[] = [];
  const byCat = new Map<string, ToolSpec[]>();
  for (const t of toolCatalog) {
    const list = byCat.get(t.category) ?? [];
    list.push(t);
    byCat.set(t.category, list);
  }
  const CAT_ORDER = ["File", "Shell", "Browser", "Web", "MCP", "Hooks", "Memory", "Notebook", "Skills", "Code intelligence", "Session", "Communication", "Orchestration", "Other"];
  for (const cat of CAT_ORDER) {
    const tools = byCat.get(cat);
    if (tools?.length) categories.push({ category: cat, tools });
  }
  for (const [cat, tools] of byCat) {
    if (!CAT_ORDER.includes(cat)) categories.push({ category: cat, tools });
  }
  const toggleCat = (tools: ToolSpec[]) => {
    const allOn = tools.every((t) => !disabled.has(t.name));
    const next = new Set(disabled);
    if (allOn) for (const t of tools) next.add(t.name);
    else for (const t of tools) next.delete(t.name);
    saveDisabled(next);
  };
  const toggleTool = (name: string) => {
    const next = new Set(disabled);
    if (next.has(name)) next.delete(name); else next.add(name);
    saveDisabled(next);
  };
  const catCount = (tools: ToolSpec[]) => tools.filter((t) => !disabled.has(t.name)).length;
  const enabledCount = toolCatalog.filter((t) => !disabled.has(t.name)).length;
  return (
    <Section collapsible nested title="Enable/disable tool calls" titleExtra={loaded ? (
      <span style={{ display: "inline-flex", gap: 4, alignItems: "center", marginLeft: 4 }}>
        <button className="arc-iconbtn" onClick={resetToBalanced} title="Reset to Balanced (default)"><RefreshCw size={13} /></button>
        <select className="arc-input arc-input-sm" aria-label="Tool preset" value={activePreset ?? ""} onChange={(e) => { if (e.target.value) applyPreset(e.target.value); }} title={presets.find((p) => p.id === activePreset)?.description ?? "Apply a tool preset"}>
          {!activePreset && <option value="">Custom...</option>}
          {presets.map((p) => <option key={p.id} value={p.id} title={p.description}>{p.label}{p.id === "balanced" ? " (default)" : ""}</option>)}
        </select>
      </span>
    ) : undefined} description="Pick a preset or unselect tools the agent doesn't need." action={loaded ? (
      <span className="arc-row-meta">{enabledCount}/{toolCatalog.length} enabled</span>
    ) : undefined}>
      {!loaded ? <p className="arc-empty">Loading...</p> : toolCatalog.length === 0 ? <p className="arc-empty">No tools available.</p> : (
        <ul className="arc-rows">
          {categories.map(({ category, tools }) => {
            const on = catCount(tools);
            const allOn = on === tools.length;
            const someOn = on > 0 && !allOn;
            return (
              <li key={category} className="arc-row">
                <div className="arc-row-main arc-tool-cat">
                  <button className="arc-section-toggle" aria-expanded={expanded.has(category)} onClick={() => { const next = new Set(expanded); if (next.has(category)) next.delete(category); else next.add(category); setExpanded(next); }}>
                    {expanded.has(category) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {category}
                  </button>
                  <span className="arc-spacer" />
                  <span className="arc-row-meta">{on}/{tools.length}</span>
                  <input
                    type="checkbox"
                    aria-label={`Enable all ${category} tools`}
                    checked={allOn}
                    ref={(el) => { if (el) el.indeterminate = someOn; }}
                    onChange={() => toggleCat(tools)}
                    title={allOn ? "Disable all in category" : "Enable all in category"}
                  />
                </div>
                {expanded.has(category) && (
                  <ul className="arc-rows arc-tool-sublist">
                    {tools.map((t) => (
                      <li key={t.name} className="arc-row">
                        <div className="arc-row-main arc-choice">
                          <span className="arc-row-label arc-monospace">{t.name}</span>
                          <span className="arc-row-meta">{t.description}</span>
                          <span className="arc-spacer" />
                          <input
                            type="checkbox"
                            aria-label={t.name}
                            checked={!disabled.has(t.name)}
                            onChange={() => toggleTool(t.name)}
                            title={disabled.has(t.name) ? `Enable ${t.name}` : `Disable ${t.name}`}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
function ShellSection({ client }: { client: RpcClient }) {
  const [sandboxProfile, setSandboxProfile] = useConfig(client, "arc.sandbox.profile", "off" as "off" | "read-only" | "workspace" | "system", asEnum(["off", "read-only", "workspace", "system"] as const, "off"));
  const [terminal, setTerminal] = useState("default");
  const [surface, setSurface] = useConfig(client, "arc.shell.surface", "arc-handled" as "arc-handled" | "integrated", (v) => (v === "integrated" ? "integrated" : "arc-handled"));
  const [terminals, setTerminals] = useState<{ id: string; name: string }[]>([]);
  const [isWindows, setIsWindows] = useState(false);
  const preSandboxTerminal = useRef<string | undefined>(undefined);
  useEffect(() => {
    void client.request("arc.shell.terminal").then((v) => { if (typeof v === "string" && v) setTerminal(v); });
    void client.request("arc.env.platform").then((v) => { if (v === "win32") setIsWindows(true); });
    void client.request("arc.shell.detectedTerminals").then((v) => {
      if (!Array.isArray(v)) return;
      setTerminals(v.filter((t): t is { id: string; name: string } => !!t && typeof (t as { id?: unknown }).id === "string" && typeof (t as { name?: unknown }).name === "string"));
    });
  }, [client]);
  const sandboxTerminal = isWindows && sandboxProfile !== "off"
    ? (["pwsh", "powershell", "cmd"].map((id) => terminals.find((t) => t.id === id)).find(Boolean))
    : undefined;
  useEffect(() => {
    if (sandboxTerminal && terminal !== sandboxTerminal.id) {
      if (preSandboxTerminal.current === undefined) preSandboxTerminal.current = terminal;
      setTerminal(sandboxTerminal.id);
      client.send({ type: SET, key: "arc.shell.terminal", value: sandboxTerminal.id });
    } else if (!sandboxTerminal && preSandboxTerminal.current !== undefined) {
      const restore = preSandboxTerminal.current;
      preSandboxTerminal.current = undefined;
      setTerminal(restore);
      client.send({ type: SET, key: "arc.shell.terminal", value: restore });
    }
  }, [client, sandboxTerminal, terminal]);
  const knownTerminal = terminal === "default" || terminals.some((t) => t.id === terminal);
  return (
    <Section collapsible nested title="Shell" description="Approvals are in the chat top bar.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Terminal</span>
          <span className="arc-row-meta">the shell that interprets shell tool commands</span>
          {sandboxTerminal && (
            <span className="arc-info-icon" title={`Sandboxing on Windows is only supported by ${sandboxTerminal.name}`}>
              <Info size={13} />
            </span>
          )}
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={sandboxTerminal ? sandboxTerminal.id : terminal} disabled={!!sandboxTerminal} onChange={(e) => { const v = e.target.value; setTerminal(v); client.send({ type: SET, key: "arc.shell.terminal", value: v }); }}>
            <option value="default">default</option>
            {!knownTerminal && <option value={terminal}>{terminal}</option>}
            {terminals.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Run commands</span>
          <span className="arc-row-meta">hidden process streams output into chat; integrated terminal bypasses the sandbox</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={surface} onChange={(e) => setSurface(e.target.value as typeof surface)}>
            <option value="arc-handled">Hidden process</option>
            <option value="integrated">Integrated terminal</option>
          </select>
        </div></li>
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Sandbox</span>
          <span className="arc-row-meta">native OS sandboxing for hidden-process shell commands (fails closed when unavailable)</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={sandboxProfile} onChange={(e) => setSandboxProfile(e.target.value as typeof sandboxProfile)}>
            <option value="off">off</option>
            <option value="read-only">read-only</option>
            <option value="workspace">workspace</option>
            <option value="system">system</option>
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
function SecuritySection({ client }: { client: RpcClient }) {
  const [injectionPolicy, setInjectionPolicy] = useConfig(client, "arc.security.promptInjection", "balanced" as "off" | "balanced" | "strict", asEnum(["off", "balanced", "strict"] as const, "balanced"));
  return (
    <Section collapsible title="Security" description="Protection against prompt injection from untrusted content.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Prompt-injection protection</span>
          <span className="arc-row-meta">scans tool output, memory writes, skills, and repo instructions; quarantines high-confidence injections before they reach the model</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={injectionPolicy} onChange={(e) => setInjectionPolicy(e.target.value as typeof injectionPolicy)}>
            <option value="off">off (no scanning)</option>
            <option value="balanced">balanced</option>
            <option value="strict">strict</option>
          </select>
        </div></li>
      </ul>
    </Section>
  );
}
const WEB_SEARCH_BACKENDS = [
  { id: "builtin", label: "built-in (free)", keyUrl: "" },
  { id: "exa", label: "exa", keyUrl: "https://dashboard.exa.ai/api-keys" },
  { id: "firecrawl", label: "firecrawl", keyUrl: "https://www.firecrawl.dev/app/api-keys" },
  { id: "parallel", label: "parallel", keyUrl: "https://platform.parallel.ai/api-keys" },
  { id: "tavily", label: "tavily", keyUrl: "https://app.tavily.com/home" },
] as const;
type WebSearchBackendId = typeof WEB_SEARCH_BACKENDS[number]["id"];
function WebSearchSection({ client }: { client: RpcClient }) {
  const backendIds = WEB_SEARCH_BACKENDS.map((b) => b.id);
  const [backend, setBackend] = useConfig(client, "arc.websearch.backend", "builtin" as WebSearchBackendId, (v) => (backendIds as readonly string[]).includes(String(v)) ? (v as WebSearchBackendId) : "builtin");
  const [apiKey, setApiKey, commitApiKey] = useConfig(client, "arc.websearch.apiKey", "", asString(), true);
  const meta = WEB_SEARCH_BACKENDS.find((b) => b.id === backend)!;
  return (
    <Section collapsible nested title="Web search" description="API used by the web.search tool. Applies to new chats.">
      <ul className="arc-rows">
        <li className="arc-row"><div className="arc-row-main">
          <span className="arc-row-label">Backend</span>
          <span className="arc-spacer" />
          <select className="arc-input arc-input-sm" value={backend} onChange={(e) => setBackend(e.target.value as WebSearchBackendId)}>
            {WEB_SEARCH_BACKENDS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
          </select>
        </div></li>
        {backend !== "builtin" && (
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">API key</span>
            <span className="arc-row-meta">{meta.keyUrl ? <a href="#" onClick={(e) => { e.preventDefault(); client.send({ type: "ui/openExternal", url: meta.keyUrl }); }}>get a {meta.label} key</a> : "no key needed"}</span>
            <span className="arc-spacer" />
            <input className="arc-input arc-input-sm" type="password" placeholder={`${meta.label} API key`} value={apiKey} onChange={(e) => setApiKey(e.target.value)} onBlur={() => commitApiKey(apiKey.trim())} style={{ width: 280 }} />
          </div></li>
        )}
      </ul>
    </Section>
  );
}
interface CustomModeEntry { slug: string; roleDefinition: string; allowedTools: string[]; writeGlob?: string; description: string; whenToUse: string; model?: string; source: "builtin" | "workspace" | "global" }
function emptyModeEntry(): CustomModeEntry {
  return { slug: "", roleDefinition: "", allowedTools: [], writeGlob: "", description: "", whenToUse: "", model: "", source: "workspace" };
}
function ModesSection({ client, models }: { client: RpcClient; models: ModelDescriptor[] }) {
  const [modes, setModes] = useState<CustomModeEntry[]>([]);
  const [editing, setEditing] = useState<CustomModeEntry | null>(null);
  const [saving, setSaving] = useState(false);
  const [toolsText, setToolsText] = useState("");
  const [error, setError] = useState("");
  const savedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    const off = client.onType(["mode/list", "error"], (e) => {
      if (e.type === "mode/list") {
        setModes(e.modes);
        if (savedSlugRef.current && e.modes?.some((m) => m.slug === savedSlugRef.current)) {
          savedSlugRef.current = null;
          setSaving(false);
          setEditing(null);
        }
      }
      if (e.type === "error" && typeof e.message === "string" && e.message.startsWith("Failed to save mode")) {
        setSaving(false);
        setError(e.message);
      }
    });
    client.send({ type: "mode/list" });
    return off;
  }, [client]);
  const startNew = () => { setEditing(emptyModeEntry()); setToolsText(""); setError(""); };
  const startEdit = (m: CustomModeEntry) => { setEditing(m); setToolsText(m.allowedTools.join(", ")); setError(""); };
  const cancel = () => { setEditing(null); setError(""); setSaving(false); };
  const save = () => {
    if (!editing) return;
    const slug = editing.slug.trim();
    const allowedTools = toolsText.split(",").map((t) => t.trim()).filter(Boolean);
    if (!slug || !editing.roleDefinition.trim() || !allowedTools.length) { setError("Name, prompt, and at least one tool are required."); return; }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) { setError("Mode slug must be lowercase alphanumeric with hyphens only."); return; }
    savedSlugRef.current = slug;
    setSaving(true);
    setError("");
    client.send({
      type: "mode/save",
      mode: { slug, roleDefinition: editing.roleDefinition, allowedTools, writeGlob: editing.writeGlob || undefined, description: editing.description, whenToUse: editing.whenToUse, model: editing.model || undefined },
      scope: "workspace",
    });
  };
  const remove = (slug: string) => client.send({ type: "mode/delete", slug, scope: "workspace" });
  return (
    <Section collapsible title="Modes" description="Custom agent modes with their own prompt, tools, write scope, and model." action={!editing && <button className="arc-btn" onClick={startNew}><Plus size={14} /> New mode</button>}>
      {!editing && (
        <ul className="arc-rows">
          {modes.map((m) => (
            <li key={m.slug} className="arc-row"><div className="arc-row-main">
              <span className="arc-row-label">{m.slug}</span>
              <span className="arc-row-meta">{m.description || m.whenToUse || "-"} | {m.source}</span>
              <span className="arc-spacer" />
              <button className="arc-iconbtn" onClick={() => startEdit(m)} title="Edit"><Pencil size={14} /></button>
              <button className="arc-iconbtn" onClick={() => remove(m.slug)} title={m.source === "builtin" ? "Reset to default" : "Delete"}><Trash2 size={14} /></button>
            </div></li>
          ))}
        </ul>
      )}
      {editing && (
        <div className="arc-form">
          {error && <p className="arc-section-desc" style={{ color: "var(--vscode-errorForeground)" }}>{error}</p>}
          <input className="arc-input" placeholder="Name (slug, e.g. reviewer)" value={editing.slug} onChange={(e) => setEditing({ ...editing, slug: e.target.value })} />
          <textarea className="arc-input" style={{ width: "100%", resize: "vertical" }} rows={6} placeholder="Prompt (system role definition)" value={editing.roleDefinition} onChange={(e) => setEditing({ ...editing, roleDefinition: e.target.value })} />
          <input className="arc-input" placeholder="Tools (comma-separated, e.g. file.read, file.grep, lsp)" value={toolsText} onChange={(e) => setToolsText(e.target.value)} />
          <div className="arc-form-row">
            <input className="arc-input" placeholder="Write glob (optional, e.g. **/*.ts)" value={editing.writeGlob ?? ""} onChange={(e) => setEditing({ ...editing, writeGlob: e.target.value })} />
            <select className="arc-input" value={editing.model ?? ""} onChange={(e) => setEditing({ ...editing, model: e.target.value })}>
              <option value="">(use current model)</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </div>
          <input className="arc-input" placeholder="Description" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
          <input className="arc-input" placeholder="When to use" value={editing.whenToUse} onChange={(e) => setEditing({ ...editing, whenToUse: e.target.value })} />
          <div className="arc-form-actions">
            <button className="arc-btn" onClick={save} disabled={saving}>{saving ? "Saving..." : <><Check size={14} /> Save</>}</button>
            <button className="arc-btn-ghost" onClick={cancel}>Cancel</button>
          </div>
        </div>
      )}
    </Section>
  );
}
function SystemPromptsSection({ client }: { client: RpcClient }) {
  const PROMPTS = [
    { name: "Global default", meta: "built into the extension", action: null as React.ReactNode },
    { name: "~/.arc/workspaces/*/prompt.md", meta: "workspace prompt", action: <button className="arc-btn-ghost" onClick={() => client.send({ type: "ui/openPrompt" })}>Open</button> },
    { name: "AGENTS.md / CLAUDE.md | ~/.arc/workspaces/*/instructions.md", meta: "auto-loaded rules files", action: null },
    { name: "~/.arc/workspaces/*/prompts/*.md", meta: "per-mode prompt overrides", action: null },
  ];
  return (
    <Section collapsible title="System prompts" description="Available variables: {{workspace}}, {{os}}, {{date}}.">
      <ul className="arc-rows">
        {PROMPTS.map((r) => (
          <li key={r.name} className="arc-row">
            <div className="arc-row-main">
              <span className="arc-row-label">{r.name}</span>
              <span className="arc-row-meta">{r.meta}</span>
              <span className="arc-spacer" />
              {r.action}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
function MemoriesSection({ client }: { client: RpcClient }) {
  const [memories, setMemories] = useState<{ index: number; category: string; content: string; createdAt: string }[]>([]);
  const [memLoading, setMemLoading] = useState(true);
  useEffect(() => {
    const off = client.onType("memory/list", (e) => {
      setMemories(e.memories); setMemLoading(false);
    });
    client.send({ type: "memory/list" });
    return off;
  }, [client]);
  return (
    <Section collapsible title="Memories" description="Persistent facts, preferences, and gotchas saved across sessions.">
      {memLoading ? <p className="arc-empty">Loading...</p> : memories.length === 0 ? <p className="arc-empty">No memories stored.</p> : (
        <ul className="arc-rows">
          {memories.map((m) => (
            <li key={m.index} className="arc-row">
              <div className="arc-row-main">
                <span className="arc-row-label">[{m.category}] {m.content}</span>
                <span className="arc-row-meta">{m.createdAt}</span>
                <span className="arc-spacer" />
                <button className="arc-iconbtn" onClick={() => client.send({ type: "memory/delete", index: m.index })} title="Delete"><Trash2 size={14} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
function HooksSection({ client, onUseChat }: { client: RpcClient; onUseChat?: (text: string) => void }) {
  const [hooks, setHooks] = useState<{ event: string; command?: string; command_windows?: string; timeout_sec?: number; matchers?: { tool?: string; mode?: string; modelTier?: string } }[]>([]);
  useEffect(() => {
    const off = client.onType("hooks/list", (e) => {
      setHooks(Array.isArray(e.hooks) ? e.hooks : []);
    });
    client.send({ type: "hooks/list" });
    return off;
  }, [client]);
  return (
    <Section collapsible title="Hooks" description="Custom scripts on lifecycle events. Configured in ~/.arc/hooks.json or the centralized workspace hooks file.">
      {hooks.length === 0 && (
        <div className="arc-hook-empty">
          <p className="arc-empty">No hooks configured.</p>
          <p className="arc-hint-text">Add hooks to <code>~/.arc/hooks.json</code> for events like <strong>session.start</strong>, <strong>pre.tool</strong>, <strong>post.tool</strong>, or <strong>stop</strong>.</p>
        </div>
      )}
      <div className="arc-hook-panel">
        {hooks.map((h, i) => (
          <div key={i} className="arc-hook-item">
            <div className="arc-hook-item-head">
              <span className="arc-hook-item-event">{h.event}</span>
              {[h.matchers?.tool, h.matchers?.mode, h.matchers?.modelTier].filter(Boolean).length > 0 && (
                <span className="arc-row-meta">matcher: {[h.matchers?.tool, h.matchers?.mode, h.matchers?.modelTier].filter(Boolean).join(", ")}</span>
              )}
            </div>
            <div className="arc-hook-item-cmd">{h.command}</div>
          </div>
        ))}
      </div>
      <div className="arc-hook-editor-actions">
        {onUseChat && (
          <button className="arc-btn-ghost" title="Opens the chat with a ready-to-send prompt" onClick={() => onUseChat(GENERATE_HOOK_PROMPT)}>
            Generate with Arc
          </button>
        )}
      </div>
    </Section>
  );
}
function WorkspaceTab({ client, models, providers }: { client: RpcClient; models: ModelDescriptor[]; providers: ProviderSummary[] }) {
  const [logoEnabled, setLogoEnabled] = useConfig(client, "arc.appearance.logo", true, asBooleanDefaultTrue);
  const [prideLogo, setPrideLogo] = useConfig(client, "arc.appearance.prideLogo", "june" as "always" | "june" | "never", asEnum(["always", "june", "never"] as const, "june"));
  const [toolTree, setToolTree] = useConfig(client, "arc.appearance.toolTree", "auto" as "auto" | "collapsed", (v) => (v === "auto" ? "auto" : "collapsed"));
  const [groupSummary, setGroupSummary] = useConfig(client, "arc.appearance.toolGroupSummary", "count" as "count" | "tools" | "ai", (v) => (v === "tools" ? "tools" : v === "ai" ? "ai" : "count"));
  const [turnSummary, setTurnSummary] = useConfig(client, "arc.appearance.turnSummary", false, asBoolean);
  const [autoOpenDiff, setAutoOpenDiff] = useConfig(client, "arc.diffView.autoOpen", true, asBooleanDefaultTrue);
  const [fontFamily, setFontFamily] = useConfig(client, "arc.appearance.fontFamily", "atkinson", asString("atkinson"));
  const [monoFontFamily, setMonoFontFamily] = useConfig(client, "arc.appearance.monoFontFamily", "ibm-plex-mono", asString("ibm-plex-mono"));
  const [customFontFamily, setCustomFontFamily, commitCustomFontFamily] = useConfig(client, "arc.appearance.customFontFamily", "", asString(), true);
  const [customMonoFontFamily, setCustomMonoFontFamily, commitCustomMonoFontFamily] = useConfig(client, "arc.appearance.customMonoFontFamily", "", asString(), true);
  const flushTimers = useRef<{ ui?: ReturnType<typeof setTimeout>; mono?: ReturnType<typeof setTimeout> }>({});
  useEffect(() => () => {
    if (flushTimers.current.ui) clearTimeout(flushTimers.current.ui);
    if (flushTimers.current.mono) clearTimeout(flushTimers.current.mono);
  }, []);
  const queueFlush = (which: "ui" | "mono", value: string) => {
    const t = flushTimers.current;
    if (which === "ui") {
      if (t.ui) clearTimeout(t.ui);
      t.ui = setTimeout(() => commitCustomFontFamily(value.trim()), 800);
    } else {
      if (t.mono) clearTimeout(t.mono);
      t.mono = setTimeout(() => commitCustomMonoFontFamily(value.trim()), 800);
    }
  };
  return (
    <>
      <Section collapsible title="Appearance">
        <ul className="arc-rows">
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Show logo in new chats</span>
            <span className="arc-spacer" />
            <Toggle label="Show logo in new chats" checked={logoEnabled} onChange={setLogoEnabled} />
          </div></li>
          <li className="arc-row" style={!logoEnabled ? { opacity: 0.45 } : undefined}><div className="arc-row-main">
            <span className="arc-row-label">Pride logo</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" aria-label="Pride logo" value={prideLogo} disabled={!logoEnabled} onChange={(e) => setPrideLogo(e.target.value as typeof prideLogo)}>
              <option value="june">June only</option>
              <option value="always">Always</option>
              <option value="never">Never</option>
            </select>
          </div></li>
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Tool call tree</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" aria-label="Tool call tree" value={toolTree} onChange={(e) => setToolTree(e.target.value as typeof toolTree)}>
              <option value="auto">Expand active</option>
              <option value="collapsed">Keep closed</option>
            </select>
          </div></li>
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Tool run summary</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" aria-label="Tool run summary" value={groupSummary} onChange={(e) => setGroupSummary(e.target.value as typeof groupSummary)}>
              <option value="count">Call count</option>
              <option value="tools">Top tools</option>
              <option value="ai">Model summary</option>
            </select>
          </div></li>
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Turn summary</span>
            <span className="arc-row-meta">Fold the steps above each final response.</span>
            <span className="arc-spacer" />
            <Toggle label="Turn summary" checked={turnSummary} onChange={setTurnSummary} />
          </div></li>
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Auto-open diff</span>
            <span className="arc-row-meta">Show edits in VS Code as Arc makes them.</span>
            <span className="arc-spacer" />
            <Toggle label="Auto-open diff" checked={autoOpenDiff} onChange={setAutoOpenDiff} />
          </div></li>
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">UI font</span>
            <span className="arc-row-meta">Loaded from GitHub</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" value={fontFamily} onChange={(e) => { const v = e.target.value; setFontFamily(v); applyFonts(v, customFontFamily, monoFontFamily, customMonoFontFamily); }}>
              {UI_FONT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              <option value="custom">Custom...</option>
            </select>
          </div></li>
          {fontFamily === "custom" && (
            <li className="arc-row"><div className="arc-row-main">
              <span className="arc-row-label">Custom UI font</span>
              <span className="arc-row-meta">font family name installed on your system</span>
              <span className="arc-spacer" />
              <input className="arc-input arc-input-sm" type="text" placeholder="My Font" value={customFontFamily} onChange={(e) => { const v = e.target.value; setCustomFontFamily(v); applyFonts(fontFamily, v, monoFontFamily, customMonoFontFamily); queueFlush("ui", v); }} onBlur={() => client.send({ type: SET, key: "arc.appearance.customFontFamily", value: customFontFamily.trim() })} style={{ width: 200 }} />
            </div></li>
          )}
          <li className="arc-row"><div className="arc-row-main">
            <span className="arc-row-label">Mono font</span>
            <span className="arc-row-meta">Loaded from GitHub</span>
            <span className="arc-spacer" />
            <select className="arc-input arc-input-sm" value={monoFontFamily} onChange={(e) => { const v = e.target.value; setMonoFontFamily(v); applyFonts(fontFamily, customFontFamily, v, customMonoFontFamily); }}>
              {MONO_FONT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              <option value="custom">Custom...</option>
            </select>
          </div></li>
          {monoFontFamily === "custom" && (
            <li className="arc-row"><div className="arc-row-main">
              <span className="arc-row-label">Custom mono font</span>
              <span className="arc-row-meta">font family name installed on your system</span>
              <span className="arc-spacer" />
              <input className="arc-input arc-input-sm" type="text" placeholder="My Mono" value={customMonoFontFamily} onChange={(e) => { const v = e.target.value; setCustomMonoFontFamily(v); applyFonts(fontFamily, customFontFamily, monoFontFamily, v); queueFlush("mono", v); }} onBlur={() => client.send({ type: SET, key: "arc.appearance.customMonoFontFamily", value: customMonoFontFamily.trim() })} style={{ width: 200 }} />
            </div></li>
          )}
        </ul>
      </Section>
      <ComposerSection client={client} />
      <AutoModeSection client={client} providers={providers} />
      <ProxySection client={client} />
      <TitlesSection client={client} models={models} />
      <ImagesSection client={client} models={models} />
      <SoundsSection client={client} />
    </>
  );
}
function AboutSection({ logoTextUri, version, client }: { logoTextUri: string; version: string; client: RpcClient }) {
  return (
    <div className="arc-about" data-section-slug="about">
      <img className="arc-about-logo-text" src={logoTextUri} alt="Arc" />
      <p className="arc-about-version">v{version} <a href="#" onClick={(e) => { e.preventDefault(); const tag = version.replace(/[^0-9a-zA-Z.]/g, "").slice(0, 24); if (tag) client.send({ type: "ui/openExternal", url: `https://khrotu.org/arc/changelog#v${tag.replace(/\./g, "-")}` }); }}>(Update Log)</a></p>
      <p className="arc-about-alpha">
        <Info size={16} />
        <span>This extension is in <strong>beta testing</strong>. Features, APIs, and configuration formats may change without notice.</span>
      </p>
      <div className="arc-about-extras">
        <ImportSection client={client} />
        <DeleteDataSection client={client} />
        <ExperimentalSection client={client} />
      </div>
    </div>
  );
}
function normModelQuery(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_/.]+/g, "-");
}
function fuzzyModelMatch(query: string, target: string): boolean {
  if (target.includes(query)) return true;
  if (query.length < 2 || target.length < query.length) return false;
  let qi = 0;
  let first = -1;
  let last = -1;
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      if (first < 0) first = ti;
      last = ti;
      qi++;
    }
  }
  if (qi !== query.length) return false;
  return last - first + 1 - query.length <= 2;
}
function fuzzyMatch(query: string, target: string): boolean {
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (t.includes(q)) return true;
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi++;
  }
  return qi === q.length;
}
function searchCatalog(entries: ModelCatalogEntry[], query: string): ModelCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const variants = [q, q.replace(/[\s_]+/g, "-"), q.replace(/[\s_-]+/g, "")];
  const out: ModelCatalogEntry[] = [];
  for (const e of entries) {
    const hit = variants.some((v) => fuzzyMatch(v, e.label)) || e.providers.some((p) => variants.some((v) => fuzzyMatch(v, p.slug)));
    if (hit) out.push(e);
  }
  return out;
}
type SettingsSearchEntry = { tab: Tab; title: string; texts: string[] };
type SettingsSearchResult = { tab: Tab; title: string; snippet: string; score: number };
function scoreSettingsCandidate(query: string, candidate: string): number | null {
  const q = query.trim().toLowerCase();
  const c = candidate.toLowerCase();
  if (!q || !c) return null;
  const idx = c.indexOf(q);
  if (idx >= 0) return idx + c.length * 0.001;
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 0 && words.every((w) => c.includes(w))) {
    const first = c.indexOf(words[0]);
    return 1000 + (first >= 0 ? first : c.length) + c.length * 0.001;
  }
  if (words.length > 0 && words.every((w) => fuzzyMatch(w, c))) {
    return 2000 + c.length * 0.001;
  }
  return null;
}
function searchSettings(
  query: string,
  models: ModelDescriptor[],
  providers: ProviderSummary[],
  toolCatalog: ToolSpec[],
): SettingsSearchResult[] {
  const q = query.trim();
  if (!q) return [];
  const toolTexts = toolCatalog.flatMap((t) => [t.name, t.description]);
  const entries: SettingsSearchEntry[] = [
    { tab: "models", title: "Models", texts: ["Models", "Add model", "model label", "context window", "max output tokens", "multimodal", "bind provider", "remote slug", ...models.map((m) => m.label)] },
    { tab: "providers", title: "Providers", texts: ["Providers", "Add provider", ...providers.map((p) => p.label), ...providers.map((p) => p.kind)] },
    { tab: "agent", title: "System prompts", texts: ["System prompts", "Higher-precedence content overrides lower. Supports {{workspace}}, {{os}}, {{date}}.", "Global default", "built into the extension", "~/.arc/workspaces/*/prompt.md", "workspace prompt", "AGENTS.md / CLAUDE.md | ~/.arc/workspaces/*/instructions.md", "auto-loaded rules files", "~/.arc/workspaces/*/prompts/*.md", "per-mode prompt overrides"] },
    { tab: "agent", title: "Modes", texts: ["Modes", "Custom agent modes with their own prompt, tools, write scope, and model.", "New mode", "Name, prompt, and at least one tool are required.", "Mode slug must be lowercase alphanumeric with hyphens only."] },
    { tab: "agent", title: "Security", texts: ["Security", "Protection against prompt injection from untrusted content.", "Prompt-injection protection", "scans tool output, memory writes, skills, and repo instructions; quarantines high-confidence injections before they reach the model", "off (no scanning)", "balanced", "strict"] },
    { tab: "agent", title: "Compaction", texts: ["Compaction", "Controls when and how conversation context is summarized.", "Strategy", "model-aware", "fixed", "Compact at", "% of context window", "Safety margin", "extra headroom below the learned output reserve"] },
    { tab: "agent", title: "Memories", texts: ["Memories", "Persistent facts, preferences, and gotchas saved across sessions.", "No memories stored."] },
    { tab: "agent", title: "Verification", texts: ["Verification", "Runs centralized ~/.arc workspace verification commands after edits and feeds failures back to the agent.", "Retry strategy", "how many times to retry after a failed verification", "off", "default", "Custom...", "Max retries"] },
    { tab: "agent", title: "Reasoning", texts: ["Reasoning", "How much the model reasons before responding on new chats.", "Default effort", "reasoning budget for new conversations", "none", "minimal", "low", "medium", "high", "xhigh", "max"] },
    { tab: "tools", title: "Tool calls", texts: ["Tool calls"] },
    { tab: "tools", title: "Enable/disable tool calls", texts: ["Enable/disable tool calls", "Pick a preset or unselect tools the agent doesn't need.", "Balanced (default)", "Custom...", ...toolTexts] },
    { tab: "tools", title: "Shell", texts: ["Shell", "Approvals are in the chat top bar.", "Terminal", "the shell that interprets shell tool commands", "Run commands", "hidden process streams output into chat; integrated terminal bypasses the sandbox", "Sandbox", "native OS sandboxing for hidden-process shell commands (fails closed when unavailable)", "off", "read-only", "workspace", "system", "Hidden process", "Integrated terminal"] },
    { tab: "tools", title: "Web search", texts: ["Web search", "API used by the web.search tool. Applies to new chats.", "Backend", "built-in (free)", "exa", "firecrawl", "parallel", "tavily", "API key"] },
    { tab: "tools", title: "MCP", texts: ["MCP"] },
    { tab: "tools", title: "Configured servers", texts: ["Configured servers", "MCP servers expose tools to the agent.", "Add server", "server name", "stdio", "http", "sse"] },
    { tab: "tools", title: "Marketplace", texts: ["Marketplace", "Browse the official MCP registry for ready-to-install servers.", "Filter by name..."] },
    { tab: "tools", title: "Hooks", texts: ["Hooks", "Custom scripts on lifecycle events. Configured in ~/.arc/hooks.json or the centralized workspace hooks file.", "No hooks configured.", "session.start", "pre.tool", "post.tool", "stop"] },
    { tab: "workspace", title: "Appearance", texts: ["Appearance", "Visual preferences for the chat interface.", "Logo", "show the logo in a new chat", "Pride logo", "when to show the pride variant of the logo", "Tool call tree", "how tool call trees expand and collapse", "Tool run summary", "how a finished chain of tool calls is titled in the chat", "Turn summary", "collapse a finished turn into a summary, keeping only the final response visible", "Auto-open diff", "stream file-edit diffs into the main-window diff editor as they're generated", "UI font", "font for the chat interface (loaded from GitHub)", "Mono font", "monospace font for code blocks and tool output (loaded from GitHub)"] },
    { tab: "workspace", title: "Composer", texts: ["Composer", "Prompt handling before sending.", "Prompt polish", "rewrite prompts before sending", "off", "basic", "polish"] },
    { tab: "workspace", title: "Auto mode", texts: ["Auto mode", "How Auto mode picks a model for each prompt.", "Routing quality", "model strength vs cost for Auto mode", "Route directly", "skip the routed-model confirmation and send immediately", "Router provider", "built-in difficulty model or OpenRouter Decisions", "Decisions model", "typed-judgment model used for routing"] },
    { tab: "workspace", title: "Proxy", texts: ["Proxy", "Optional HTTP/HTTPS proxy URLs. Category settings override the fallback.", "URL", "fallback for all categories", "Provider", "model provider API calls (OpenAI, Anthropic, Ollama, etc.)", "Web", "web.fetch and web.search tools", "Shell", "sets HTTP_PROXY / HTTPS_PROXY env vars on shell commands"] },
    { tab: "workspace", title: "Titles", texts: ["Titles", "How new chat titles are generated.", "Method", "first 40 chars"] },
    { tab: "workspace", title: "Images", texts: ["Images", "How attached images are handled when the active model is not multimodal.", "Describe images with", "model used to describe images for non-VL models"] },
    { tab: "workspace", title: "Sounds & Notifications", texts: ["Sounds & Notifications", "Attention sounds and OS notifications for agent activity.", "OS notifications", "show system notifications on agent events", "Enabled", "play sounds on agent events", "Sound", "style of the attention sound", "Volume", "audio loudness (0-100)", "Task complete", "when a turn finishes", "Approval needed", "when Arc asks for permission", "Errors", "when a turn fails"] },
    { tab: "about", title: "About", texts: ["About", "beta testing", "Update Log", "Features, APIs, and configuration formats may change without notice."] },
    { tab: "about", title: "Import data", texts: ["Import data", "Copy chats, credentials, and settings from other agentic extensions.", "Source", "Chat history", "Select an extension"] },
    { tab: "about", title: "Delete user data", texts: ["Delete user data", "Permanently remove selected local Arc data.", "Chat history", "all saved chats", "Provider keys", "stored API keys, MCP secrets, and audit data", "Checkpoints", "saved file-restore points", "Agent state", "persisted agent snapshots"] },
    { tab: "about", title: "Experimental", texts: ["Experimental", "Experimental toggles that may change or break without notice.", "Enable OpenCode Zen backend debugging override"] },
  ];
  const results: SettingsSearchResult[] = [];
  for (const entry of entries) {
    let bestScore: number | null = null;
    let bestSnippet: string | null = null;
    for (const text of entry.texts) {
      const s = scoreSettingsCandidate(q, text);
      if (s == null) continue;
      if (bestScore == null || s < bestScore) {
        bestScore = s;
        bestSnippet = text;
      }
    }
    if (bestScore != null && bestSnippet != null) {
      results.push({ tab: entry.tab, title: entry.title, snippet: bestSnippet, score: bestScore });
    }
  }
  results.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title));
  return results;
}