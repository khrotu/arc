import { McpClient, type McpServerConfig, type McpTransport, type McpClientStatus, type McpServerNotification, type McpTrafficEntry, type McpTokenProvider, type McpOAuthTokens } from "./client.js";
export interface McpTool {
  server: string;
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}
export interface McpResource {
  server: string;
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}
export interface McpPrompt {
  server: string;
  name: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}
export interface McpServerInfo {
  name: string;
  enabled: boolean;
  tools: McpTool[];
  toolCount: number;
  resources: McpResource[];
  prompts: McpPrompt[];
  transport: McpTransport;
  status: McpClientStatus;
}
interface ServerEntry {
  config: McpServerConfig;
  client?: McpClient;
  tools: McpTool[];
  resources: McpResource[];
  prompts: McpPrompt[];
}
export type McpListener = () => void;
export type McpPersistence = () => void | Promise<void>;
export type McpTrafficListener = (entry: McpTrafficEntry & { server: string }) => void;
export interface McpRoot { uri: string; name?: string }
export type McpSamplingHandler = (serverName: string, params: unknown) => Promise<unknown>;
export interface McpAuthDelegate {
  tokenProvider: McpTokenProvider;
  onAuthRequired: (wwwAuthenticate?: string) => Promise<McpOAuthTokens | undefined>;
  onTokenRefreshed?: (tokens: McpOAuthTokens) => void;
}
export class McpAggregator {
  private servers = new Map<string, ServerEntry>();
  private listeners = new Set<McpListener>();
  private notificationSubs = new Set<(n: McpServerNotification) => void>();
  private persist?: McpPersistence;
  private roots: McpRoot[] = [];
  private samplingHandler?: McpSamplingHandler;
  private removeHandler?: (serverName: string) => void | Promise<void>;
  private trafficListeners = new Set<McpTrafficListener>();
  private authDelegate?: (serverName: string) => McpAuthDelegate | undefined;
  constructor(private clientOptions: import("./client.js").McpClientOptions = {}) {}
  setAuthDelegate(delegate: (serverName: string) => McpAuthDelegate | undefined): void {
    this.authDelegate = delegate;
  }
  onTraffic(fn: McpTrafficListener): () => void {
    this.trafficListeners.add(fn);
    return () => this.trafficListeners.delete(fn);
  }
  async authenticate(server: string): Promise<boolean> {
    const entry = this.resolveServer(server);
    if (!entry || !entry.client) return false;
    const delegate = this.authDelegate?.(entry.config.name);
    if (!delegate) return false;
    const tokens = await delegate.onAuthRequired(entry.client.getLastAuthChallenge());
    if (!tokens) return false;
    delegate.onTokenRefreshed?.(tokens);
    await entry.client.stop();
    entry.client = undefined;
    entry.tools = [];
    entry.resources = [];
    entry.prompts = [];
    if (entry.config.enabled) {
      try {
        await this.startServer(entry);
      } catch (e) {
        entry.config.enabled = false;
        entry.client = undefined;
        this.notify();
        await this.save();
        throw e;
      }
    }
    this.notify();
    return true;
  }
  async setTransportAuthOAuth(server: string): Promise<boolean> {
    const entry = this.resolveServer(server);
    if (!entry) return false;
    const t = entry.config.transport;
    if (t.type !== "http" && t.type !== "sse") return false;
    if (t.auth === "oauth") return true;
    entry.config.transport = { ...t, auth: "oauth" };
    this.notify();
    await this.save();
    return true;
  }
  setRoots(roots: McpRoot[]): void {
    this.roots = roots;
  }
  setSamplingHandler(handler: McpSamplingHandler): void {
    this.samplingHandler = handler;
  }
  setRemoveHandler(handler: (serverName: string) => void | Promise<void>): void {
    this.removeHandler = handler;
  }
  private async handleServerRequest(entry: ServerEntry, method: string, params: unknown): Promise<unknown> {
    if (method === "roots/list") {
      return { roots: this.roots.map((r) => ({ uri: r.uri, ...(r.name ? { name: r.name } : {}) })) };
    }
    if (method === "sampling/createMessage") {
      if (!this.samplingHandler) throw new Error("Sampling is not supported by this client");
      return this.samplingHandler(entry.config.name, params);
    }
    throw new Error(`Method not supported: ${method}`);
  }
  private resolveServer(name: string): ServerEntry | undefined {
    return this.servers.get(name) ?? [...this.servers.values()].find((e) => e.config.name.toLowerCase() === name.toLowerCase());
  }
  private keyFor(entry: ServerEntry): string | undefined {
    for (const [key, candidate] of this.servers) if (candidate === entry) return key;
    return;
  }
  setPersistence(fn: McpPersistence) {
    this.persist = fn;
  }
  private async save() {
    try {
      await this.persist?.();
    } catch { }
  }
  async addServer(config: McpServerConfig) {
    const existing = this.resolveServer(config.name);
    if (existing) {
      await existing.client?.stop();
      const key = this.keyFor(existing);
      if (key !== undefined) this.servers.delete(key);
    }
    const entry: ServerEntry = { config, tools: [], resources: [], prompts: [] };
    this.servers.set(config.name, entry);
    if (config.enabled) {
      try {
        await this.startServer(entry);
      } catch {
        entry.config.enabled = false;
      }
    }
    this.notify();
    await this.save();
  }
  async removeServer(name: string) {
    const s = this.resolveServer(name);
    if (!s) return;
    await s.client?.stop();
    const key = this.keyFor(s);
    if (key !== undefined) this.servers.delete(key);
    await this.removeHandler?.(s.config.name);
    this.notify();
    await this.save();
  }
  async enableServer(name: string, enabled: boolean) {
    const s = this.resolveServer(name);
    if (!s) return;
    if (enabled && !s.client) {
      s.config.enabled = true;
      try {
        await this.startServer(s);
      } catch (e) {
        s.config.enabled = false;
        s.client = undefined;
        s.tools = [];
        s.resources = [];
        s.prompts = [];
        this.notify();
        await this.save();
        throw e;
      }
    } else if (!enabled && s.client) {
      await s.client.stop();
      s.client = undefined;
      s.tools = [];
      s.resources = [];
      s.prompts = [];
      s.config.enabled = false;
    } else {
      s.config.enabled = enabled;
    }
    this.notify();
    await this.save();
  }
  private static copyTool(t: McpTool): McpTool {
    return { ...t, ...(t.inputSchema ? { inputSchema: structuredClone(t.inputSchema) } : {}) };
  }
  private static copyPrompt(p: McpPrompt): McpPrompt {
    return { ...p, ...(p.arguments ? { arguments: p.arguments.map((a) => ({ ...a })) } : {}) };
  }
  private static copyTransport(t: McpTransport): McpTransport {
    if (t.type === "stdio") {
      return {
        ...t,
        ...(t.args ? { args: [...t.args] } : {}),
        ...(t.env ? { env: { ...t.env } } : {}),
      };
    }
    return { ...t, ...(t.headers ? { headers: { ...t.headers } } : {}) };
  }
  listServers(): McpServerInfo[] {
    return [...this.servers.values()].map((s) => ({
      name: s.config.name,
      enabled: s.config.enabled,
      tools: s.tools.map((t) => McpAggregator.copyTool(t)),
      toolCount: s.tools.length,
      resources: s.resources.map((r) => ({ ...r })),
      prompts: s.prompts.map((p) => McpAggregator.copyPrompt(p)),
      transport: McpAggregator.copyTransport(s.config.transport),
      status: s.client?.getStatus() ?? "idle",
    }));
  }
  private sinkFor(name: string) {
    return (entry: McpTrafficEntry) => {
      for (const l of this.trafficListeners) {
        try { l({ ...entry, server: name }); } catch { }
      }
    };
  }
  private active(): ServerEntry[] {
    return [...this.servers.values()].filter((s) => s.config.enabled);
  }
  listTools(): McpTool[] {
    return this.active().flatMap((s) => s.tools.map((t) => McpAggregator.copyTool(t)));
  }
  listResources(): McpResource[] {
    return this.active().flatMap((s) => s.resources.map((r) => ({ ...r })));
  }
  listPrompts(): McpPrompt[] {
    return this.active().flatMap((s) => s.prompts.map((p) => McpAggregator.copyPrompt(p)));
  }
  private async invoke(server: string, op: (client: McpClient) => Promise<unknown>, requireEnabled = false): Promise<{ ok: boolean; output: unknown }> {
    const s = this.resolveServer(server);
    if (!s) return { ok: false, output: `Unknown MCP server '${server}'` };
    if (requireEnabled && !s.config.enabled) return { ok: false, output: `MCP server '${server}' is disabled.` };
    if (!s.client) return { ok: false, output: `MCP server '${server}' is not started.` };
    try {
      return { ok: true, output: await op(s.client) };
    } catch (e) {
      return { ok: false, output: (e as Error).message };
    }
  }
  async call(server: string, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: unknown }> {
    return this.invoke(server, (c) => c.callTool(tool, args), true);
  }
  async readResource(server: string, uri: string): Promise<{ ok: boolean; output: unknown }> {
    return this.invoke(server, (c) => c.readResource(uri));
  }
  async getPrompt(server: string, name: string, args?: Record<string, unknown>): Promise<{ ok: boolean; output: unknown }> {
    return this.invoke(server, (c) => c.getPrompt(name, args));
  }
  onChange(fn: McpListener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  onNotification(fn: (n: McpServerNotification) => void): () => void {
    this.notificationSubs.add(fn);
    for (const s of this.servers.values()) s.client?.on("notification", fn);
    return () => {
      this.notificationSubs.delete(fn);
      for (const s of this.servers.values()) s.client?.off("notification", fn);
    };
  }
  private notify() {
    for (const l of this.listeners) {
      try { l(); } catch { }
    }
  }
  private async startServer(entry: ServerEntry) {
    const delegate = this.authDelegate?.(entry.config.name);
    const client = new McpClient(entry.config, {
      ...this.clientOptions,
      trafficSink: this.sinkFor(entry.config.name),
      tokenProvider: delegate?.tokenProvider,
      onAuthRequired: delegate ? async (challenge) => {
        const tokens = await delegate.onAuthRequired(challenge);
        if (!tokens) return;
        delegate.onTokenRefreshed?.(tokens);
        return tokens.accessToken;
      } : undefined,
    });
    client.on("notification", (n) => {
      void this.handleNotification(entry, n);
    });
    for (const sub of this.notificationSubs) client.on("notification", sub);
    client.on("status", () => this.notify());
    client.on("unhealthy", () => this.notify());
    client.on("exit", () => this.notify());
    client.setRequestHandler((method, params) => this.handleServerRequest(entry, method, params));
    try {
      await client.start();
    } catch (e) {
      await client.stop().catch(() => {});
      throw e;
    }
    entry.client = client;
    const deadline = Date.now() + 10_000;
    let inFlight: Promise<boolean> | undefined;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      if (!inFlight) {
        inFlight = this.refreshEntry(entry).catch(() => false).finally(() => { inFlight = undefined; });
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let refreshed = false;
      try {
        refreshed = await Promise.race([
          inFlight,
          new Promise<boolean>((r) => { timer = setTimeout(() => r(false), remaining); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (refreshed || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  private async refreshEntry(entry: ServerEntry): Promise<boolean> {
    if (!entry.client) return false;
    let ok = true;
    const client = entry.client;
    const name = entry.config.name;
    const soft = async <T>(load: () => Promise<T[]>, set: (v: T[]) => void): Promise<void> => {
      try {
        const values = await load();
        if (entry.client === client) set(values);
      } catch (e) {
        if (entry.client !== client) return;
        if ((e as { code?: number })?.code === -32601) set([]);
        else ok = false;
      }
    };
    await soft(() => client.listTools(), (v) => { entry.tools = v.map((t) => ({ ...t, server: name })); });
    await soft(() => client.listResources(), (v) => { entry.resources = v.map((r) => ({ ...r, server: name })); });
    await soft(() => client.listPrompts(), (v) => { entry.prompts = v.map((p) => ({ ...p, server: name })); });
    return ok;
  }
  private async handleNotification(entry: ServerEntry, n: McpServerNotification): Promise<void> {
    if (n.method === "notifications/tools/list_changed" || n.method === "notifications/resources/list_changed" || n.method === "notifications/prompts/list_changed") {
      await this.refreshEntry(entry);
      this.notify();
    }
  }
  async dispose() {
    for (const s of this.servers.values()) await s.client?.stop();
    this.servers.clear();
    this.listeners.clear();
  }
}