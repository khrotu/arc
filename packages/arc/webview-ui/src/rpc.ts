import type { HostMsg, WebviewMsg } from "@arc/host/protocol";
export type HostEvent = HostMsg;
type WebviewRequest = WebviewMsg;
export type Listener = (e: HostEvent) => void;
export interface RpcClient {
  send(msg: WebviewRequest): void;
  on(listener: Listener): () => void;
  onType<T extends HostEvent["type"]>(types: T | readonly T[], listener: (e: Extract<HostEvent, { type: T }>) => void): () => void;
  request<T = unknown>(key: string): Promise<T | undefined>;
  getViewState: () => Record<string, unknown>;
  setViewState: (patch: Record<string, unknown>) => void;
}
declare function acquireVsCodeApi(): {
  postMessage: (m: unknown) => void;
  getState: () => unknown;
  setState: (s: unknown) => void;
};
const vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : undefined;
export function createClient(): RpcClient {
  const listeners = new Set<Listener>();
  const pending = new Map<string, (v: unknown) => void>();
  window.addEventListener("message", (ev: MessageEvent) => {
    if (!ev.data || typeof ev.data !== "object") return;
    const msg = ev.data as HostEvent;
    if (typeof (msg as { type?: unknown }).type !== "string") return;
    if (msg && (msg as { type?: string }).type === "config/get" && (msg as { inReplyTo?: string }).inReplyTo) {
      const cb = pending.get((msg as { inReplyTo: string }).inReplyTo);
      if (cb) {
        cb((msg as { value: unknown }).value);
        pending.delete((msg as { inReplyTo: string }).inReplyTo);
        return;
      }
    }
    for (const l of listeners) l(msg);
  });
  const client: RpcClient = {
    send(msg) {
      if (vscode) vscode.postMessage(msg);
      else console.debug("%s %s", "arc.webview", "send deferred: no host");
    },
    on(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    onType<T extends HostEvent["type"]>(types: T | readonly T[], listener: (e: Extract<HostEvent, { type: T }>) => void): () => void {
      const wanted: Set<string> = new Set(Array.isArray(types) ? (types as readonly string[]) : [types as string]);
      const wrapped = (msg: HostEvent): void => {
        if (wanted.has(msg.type)) (listener as (e: HostEvent) => void)(msg);
      };
      listeners.add(wrapped);
      return () => listeners.delete(wrapped);
    },
    getViewState() {
      try {
        const s = vscode?.getState() as Record<string, unknown> | undefined;
        return s && typeof s === "object" ? s : {};
      } catch {
        return {};
      }
    },
    setViewState(patch) {
      try {
        const prev = client.getViewState();
        vscode?.setState({ ...prev, ...patch });
      } catch {
      }
    },
    request<T>(key: string): Promise<T | undefined> {
      const id = `req-${Math.random().toString(36).slice(2, 10)}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (pending.delete(id)) resolve(undefined);
        }, 10_000);
        pending.set(id, (v) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(v as T);
        });
        if (vscode) vscode.postMessage({ type: "config/get", key, id });
        else { clearTimeout(timer); pending.delete(id); resolve(undefined); }
      });
    },
  };
  const attachActions: Array<[string, string]> = [
    ["__ARC_ATTACH", "ui/attachSelection"],
    ["__ARC_ATTACH_FILE", "ui/attachFile"],
    ["__ARC_ATTACH_PROBLEMS", "ui/attachProblems"],
    ["__ARC_ATTACH_ALL_PROBLEMS", "ui/attachAllProblems"],
    ["__ARC_ATTACH_FILE_PROBLEMS", "ui/attachFileProblems"],
    ["__ARC_ATTACH_CURRENT_FILE", "ui/attachCurrentFile"],
    ["__ARC_ATTACH_GIT_DIFF", "ui/attachGitDiff"],
    ["__ARC_ATTACH_GIT_STAGED", "ui/attachGitStaged"],
    ["__ARC_ATTACH_CHANGED_FILES", "ui/attachChangedFiles"],
    ["__ARC_ATTACH_PR", "ui/attachPullRequest"],
  ];
  for (const [slot, type] of attachActions) {
    (window as unknown as Record<string, () => void>)[slot] = () => {
      vscode?.postMessage({ type });
    };
  }
  return client;
}