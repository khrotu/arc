import { describe, it, expect, vi, beforeEach } from "vitest";
const h = vi.hoisted(() => ({
  errors: [] as string[],
  lines: [] as string[],
  providers: [] as { id: string; provider: { resolveWebviewView: (view: unknown) => Promise<void> }; opts: unknown }[],
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  uriHandler: undefined as undefined | { handleUri: (uri: unknown) => unknown },
  disposed: 0,
}));
const core = vi.hoisted(() => ({
  initializeCore: vi.fn(),
  resolveSidebarView: vi.fn(async () => {}),
  handleNotificationUri: vi.fn(),
  dispatchCommand: vi.fn(),
  deactivateCore: vi.fn(async () => {}),
}));
vi.mock("vscode", () => ({
  window: {
    createOutputChannel: () => ({
      appendLine: (line: string) => {
        h.lines.push(line);
      },
      dispose: () => {
        h.disposed++;
      },
    }),
    showErrorMessage: (message: string) => {
      h.errors.push(message);
      return Promise.resolve(undefined);
    },
    registerWebviewViewProvider: (id: string, provider: { resolveWebviewView: (view: unknown) => Promise<void> }, opts: unknown) => {
      h.providers.push({ id, provider, opts });
      return {
        dispose: () => {
          h.disposed++;
        },
      };
    },
    registerUriHandler: (handler: { handleUri: (uri: unknown) => unknown }) => {
      h.uriHandler = handler;
      return {
        dispose: () => {
          h.disposed++;
        },
      };
    },
  },
  commands: {
    registerCommand: (id: string, callback: (...args: unknown[]) => unknown) => {
      h.commands.set(id, callback);
      return {
        dispose: () => {
          h.disposed++;
        },
      };
    },
  },
}));
vi.mock("../src/extension/extension-core.ts", () => core);
async function loadHostEntry() {
  vi.resetModules();
  return await import("../src/extension/host-entry.ts");
}
function makeContext() {
  const subscriptions: { dispose: () => void }[] = [];
  return {
    subscriptions,
    extension: {
      packageJSON: {
        contributes: {
          commands: [{ command: "arc.one" }, { command: "arc.two" }, { command: 42 }, {}],
        },
      },
    },
  };
}
describe("host-entry", () => {
  beforeEach(() => {
    h.errors = [];
    h.lines = [];
    h.providers = [];
    h.commands = new Map();
    h.uriHandler = undefined;
    h.disposed = 0;
    core.initializeCore.mockReset();
    core.resolveSidebarView.mockReset().mockResolvedValue(undefined);
    core.handleNotificationUri.mockReset();
    core.dispatchCommand.mockReset();
    core.deactivateCore.mockReset().mockResolvedValue(undefined);
  });
  it("registers both sidebar views, the URI handler, and declared string commands", async () => {
    const { activate } = await loadHostEntry();
    const context = makeContext();
    activate(context as never);
    expect(h.providers.map((p) => p.id)).toEqual(["arc-sidebar", "arc-sidebar-pride"]);
    for (const entry of h.providers) {
      expect(entry.opts).toEqual({ webviewOptions: { retainContextWhenHidden: true } });
    }
    expect(h.providers[0].provider).toBe(h.providers[1].provider);
    expect(h.uriHandler).toBeDefined();
    expect([...h.commands.keys()]).toEqual(["arc.one", "arc.two"]);
    expect(context.subscriptions).toHaveLength(6);
    await vi.waitFor(() => {
      expect(core.initializeCore).toHaveBeenCalledTimes(1);
    });
    expect(core.initializeCore).toHaveBeenCalledWith(
      context,
      expect.objectContaining({ appendLine: expect.any(Function), dispose: expect.any(Function) }),
    );
  });
  it("routes view resolution, URI notifications, and command dispatch to the loaded core", async () => {
    const { activate } = await loadHostEntry();
    const context = makeContext();
    activate(context as never);
    await vi.waitFor(() => {
      expect(core.initializeCore).toHaveBeenCalledTimes(1);
    });
    const view = { id: "sidebar-view" };
    await h.providers[0].provider.resolveWebviewView(view);
    expect(core.resolveSidebarView).toHaveBeenCalledWith(view);
    const uri = { path: "/notify" };
    h.uriHandler?.handleUri(uri);
    await vi.waitFor(() => {
      expect(core.handleNotificationUri).toHaveBeenCalledWith(uri);
    });
    core.dispatchCommand.mockReturnValue("handled");
    const result = await h.commands.get("arc.one")?.("arg", 2);
    expect(result).toBe("handled");
    expect(core.dispatchCommand).toHaveBeenCalledWith("arc.one", "arg", 2);
  });
  it("reports activation failures and keeps commands and deactivation safe", async () => {
    core.initializeCore.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const { activate, deactivate } = await loadHostEntry();
    const context = makeContext();
    activate(context as never);
    await vi.waitFor(() => {
      expect(core.initializeCore).toHaveBeenCalledTimes(1);
    });
    expect(h.errors).toEqual(["Arc failed to activate: boom"]);
    expect(h.lines.join("\n")).toContain("CRITICAL");
    expect(h.lines.join("\n")).toContain("Activation failed: boom");
    await expect(h.commands.get("arc.one")?.()).resolves.toBeUndefined();
    expect(h.errors).toHaveLength(1);
    expect(h.lines.join("\n")).toContain("Command dispatch failed for arc.one");
    h.uriHandler?.handleUri({ path: "/notify" });
    await vi.waitFor(() => {
      expect(h.lines.join("\n")).toContain("Notification URI handling failed");
    });
    await expect(deactivate()).resolves.toBeUndefined();
    expect(h.lines.join("\n")).toContain("Deactivation failed");
  });
  it("disposes the core and is safe when deactivated before activation", async () => {
    const { activate, deactivate } = await loadHostEntry();
    await deactivate();
    expect(core.deactivateCore).not.toHaveBeenCalled();
    const context = makeContext();
    activate(context as never);
    await vi.waitFor(() => {
      expect(core.initializeCore).toHaveBeenCalledTimes(1);
    });
    await deactivate();
    expect(core.deactivateCore).toHaveBeenCalledTimes(1);
    for (const sub of context.subscriptions) sub.dispose();
    expect(h.disposed).toBe(6);
  });
});