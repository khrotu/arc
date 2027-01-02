import { describe, it, expect, vi, beforeEach } from "vitest";
interface FakeSentMessage { role?: unknown; content: unknown }
interface FakeSendOptions { justification?: string; tools?: unknown; [key: string]: unknown }
interface FakeChatModel {
  id: string; name: string; vendor: string; family: string; maxInputTokens: number;
  capabilities: { imageInput: boolean; toolCalling: boolean };
  countTokens: () => Promise<number>;
  sendRequest: (messages: FakeSentMessage[], options: FakeSendOptions) => Promise<{ stream: AsyncIterable<unknown> }>;
}
const store = vi.hoisted(() => ({
  models: [] as FakeChatModel[],
  sent: [] as { messages: FakeSentMessage[]; options: FakeSendOptions }[],
  sendImpl: undefined as undefined | ((messages: FakeSentMessage[], options: FakeSendOptions) => unknown),
  modelListeners: [] as (() => void)[],
  noDataPart: false,
  selectError: undefined as Error | undefined,
  ctsList: [] as { token: object; cancel: () => void; dispose: () => void }[],
}));
vi.mock("vscode", () => {
  class LanguageModelTextPart {
    constructor(public value: string) {}
  }
  class LanguageModelToolCallPart {
    constructor(
      public callId: string,
      public name: string,
      public input: object,
    ) {}
  }
  class LanguageModelToolResultPart {
    constructor(
      public callId: string,
      public content: unknown[],
    ) {}
  }
  class LanguageModelDataPartImpl {
    static image(data: unknown, mime: string) {
      return { kind: "image-data", data, mime };
    }
  }
  const LanguageModelChatMessage = {
    User: (content: unknown) => ({ role: 1, content }),
    Assistant: (content: unknown) => ({ role: 2, content }),
  };
  const mocked: Record<string, unknown> = {
    LanguageModelTextPart,
    LanguageModelToolCallPart,
    LanguageModelToolResultPart,
    LanguageModelChatMessage,
    get LanguageModelDataPart() {
      return store.noDataPart ? undefined : LanguageModelDataPartImpl;
    },
    CancellationTokenSource: class {
      token = {};
      cancel = vi.fn();
      dispose = vi.fn();
      constructor() {
        store.ctsList.push(this);
      }
    },
    lm: {
      selectChatModels: vi.fn(() => store.selectError ? Promise.reject(store.selectError) : Promise.resolve(store.models)),
      onDidChangeChatModels: vi.fn((listener: () => void) => {
        store.modelListeners.push(listener);
        return { dispose: vi.fn() };
      }),
    },
  };
  return mocked;
});
vi.mock("@arc/host", async () => {
  const lm = await import("../../host/src/providers/vscode-lm.ts");
  const t = await import("../../host/src/providers/transport.ts");
  return {
    chargeStreamContent: t.chargeStreamContent,
    createToolNameResolver: t.createToolNameResolver,
    fromApiToolName: t.fromApiToolName,
    toApiToolName: t.toApiToolName,
    toVscodeLmMessages: lm.toVscodeLmMessages,
    toVscodeLmTools: lm.toVscodeLmTools,
    selectorForVscodeLm: lm.selectorForVscodeLm,
    findVscodeLmModel: lm.findVscodeLmModel,
    classifyVscodeLmError: lm.classifyVscodeLmError,
    VSCODE_LM_JUSTIFICATION: lm.VSCODE_LM_JUSTIFICATION,
  };
});
import { createVscodeLmTransport, listVscodeLmModels, getVscodeLmVisionSupport } from "../src/extension/vscode-lm-transport.ts";
import type { ModelDescriptor, ProviderConfig, StreamEvent, ChatMessage, ToolSpec, StreamRequest } from "@arc/host";
function fakeModel(overrides: Record<string, unknown> = {}): FakeChatModel {
  return {
    id: "copilot/krill-code-1",
    name: "Krill Code 1",
    vendor: "copilot",
    family: "krill-code-1",
    maxInputTokens: 64000,
    capabilities: { imageInput: true, toolCalling: true },
    countTokens: vi.fn(async () => 7),
    sendRequest: vi.fn(async (messages: FakeSentMessage[], options: FakeSendOptions) => {
      store.sent.push({ messages, options });
      if (store.sendImpl) return store.sendImpl(messages, options);
      const { LanguageModelTextPart } = await import("vscode");
      const TextPart = LanguageModelTextPart as unknown as new (value: string) => unknown;
      return {
        stream: (async function* () {
          yield new TextPart("hello ");
          yield new TextPart("world");
        })(),
      };
    }),
    ...overrides,
  } as unknown as FakeChatModel;
}
function req(modelId = "m1", remoteModel = "copilot/krill-code-1", messages: (ChatMessage & { images?: unknown })[] = [{ id: "u1", role: "user", content: "hi", ts: 1 }], tools?: ToolSpec[]): StreamRequest {
  const model = {
    id: modelId,
    label: "Test",
    tier: "high",
    contextWindow: 64000,
    costPer1mIn: 0,
    costPer1mOut: 0,
    providers: [{ id: "p1", kind: "vscode-lm", remoteModel, priority: 0 }],
  } as ModelDescriptor;
  const provider = { id: "p1", kind: "vscode-lm", label: "VS Code", enabled: true } as ProviderConfig;
  return { model, provider, messages, ...(tools ? { tools } : {}), signal: undefined, proxyUrl: undefined };
}
async function collect(handle: { events: AsyncIterable<StreamEvent> }): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of handle.events) out.push(ev);
  return out;
}
beforeEach(() => {
  store.models = [];
  store.sent = [];
  store.sendImpl = undefined;
  store.modelListeners = [];
  store.noDataPart = false;
  store.selectError = undefined;
  store.ctsList = [];
  vi.clearAllMocks();
});
describe("listVscodeLmModels", () => {
  it("maps vscode models to id/name/vendor/family", async () => {
    store.models = [fakeModel()];
    await expect(listVscodeLmModels()).resolves.toEqual([
      { id: "copilot/krill-code-1", name: "Krill Code 1", vendor: "copilot", family: "krill-code-1", maxInputTokens: 64000 },
    ]);
  });
});
describe("createVscodeLmTransport", () => {
  it("streams text then usage and done, folding system prompts", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport();
    const events = await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [
          { id: "s1", role: "system", content: "Be concise.", ts: 1 },
          { id: "u1", role: "user", content: "hi", ts: 2 },
        ]),
      ),
    );
    expect(events.filter((e) => e.type === "text")).toHaveLength(2);
    expect(events.at(-2)?.type).toBe("usage");
    expect(events.at(-1)).toEqual({ type: "done" });
    const usage = (events.at(-2) as { usage: { prompt: number; completion: number } }).usage;
    expect(usage.prompt).toBe(14);
    expect(usage.completion).toBe(7);
    const sent = store.sent[0];
    expect(sent.options.justification).toContain("Arc");
    expect(sent.messages).toHaveLength(2);
    expect(sent.messages[0].role).toBe(1);
  });
  it("declares tools escaped and surfaces tool calls unescaped", async () => {
    const { LanguageModelToolCallPart } = await import("vscode");
    store.sendImpl = () => ({
      stream: (async function* () {
        yield new (LanguageModelToolCallPart as unknown as new (callId: string, name: string, input: object) => unknown)("c1", "fileread", { path: "a.ts" });
      })(),
    });
    store.models = [fakeModel()];
    const t = createVscodeLmTransport();
    const events = await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [{ id: "u1", role: "user", content: "read it", ts: 1 }], [
          { name: "file.read", description: "Read a file", parameters: { type: "object" } },
        ]),
      ),
    );
    const toolCall = events.find((e) => e.type === "tool_call");
    expect(toolCall).toMatchObject({ id: "c1", name: "file.read", args: { path: "a.ts" } });
    expect(store.sent[0].options.tools).toEqual([
      { name: "fileread", description: "Read a file", inputSchema: { type: "object" } },
    ]);
  });
  it("queries the full model set and matches locally instead of narrowing by selector", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await collect(await t.stream(req()));
    const { lm } = await import("vscode");
    expect(vi.mocked(lm.selectChatModels).mock.calls[0]).toEqual([]);
  });
  it("waits for late-activating providers via onDidChangeChatModels", async () => {
    store.models = [];
    const t = createVscodeLmTransport({ warmupMs: 10_000 });
    const pending = t.stream(req()).then(collect);
    for (let i = 0; i < 10 && store.modelListeners.length === 0; i++) await Promise.resolve();
    expect(store.modelListeners).toHaveLength(1);
    store.models = [fakeModel()];
    for (const l of store.modelListeners) l();
    const events = await pending;
    expect(events.filter((e) => e.type === "text")).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: "done" });
  });
  it("re-selects models when the warmup timer fires", async () => {
    vi.useFakeTimers();
    try {
      store.models = [];
      const t = createVscodeLmTransport({ warmupMs: 50 });
      const pending = t.stream(req()).then(collect);
      await Promise.resolve();
      await Promise.resolve();
      store.models = [fakeModel()];
      await vi.advanceTimersByTimeAsync(50);
      const events = await pending;
      expect(events.filter((e) => e.type === "text")).toHaveLength(2);
      expect(events.at(-1)).toEqual({ type: "done" });
    } finally {
      vi.useRealTimers();
    }
  });
  it("reports selection failures from VS Code with the underlying message", async () => {
    store.selectError = new Error("host disabled");
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await expect(t.stream(req())).rejects.toThrow(/VS Code language models are unavailable: host disabled/);
  });
  it("maps tool result and assistant tool call history into VS Code message parts", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [
          { id: "u1", role: "user", content: "read a.ts", ts: 1 },
          {
            id: "a1",
            role: "assistant",
            content: "reading",
            ts: 2,
            toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts" } }],
          },
          { id: "t1", role: "tool", content: "file body", toolCallId: "c1", ts: 3 },
        ]),
      ),
    );
    const messages = store.sent[0].messages;
    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({ role: 2 });
    const assistantParts = messages[1].content as { value?: string; callId?: string; name?: string }[];
    expect(assistantParts).toHaveLength(2);
    expect(assistantParts[0]).toMatchObject({ value: "reading" });
    expect(assistantParts[1]).toMatchObject({ callId: "c1", name: "fileread", input: { path: "a.ts" } });
    expect(messages[2]).toMatchObject({ role: 1 });
    const resultParts = messages[2].content as { callId?: string; content?: { value?: string }[] }[];
    expect(resultParts).toHaveLength(1);
    expect(resultParts[0].callId).toBe("c1");
    expect(resultParts[0].content?.[0]).toMatchObject({ value: "file body" });
  });
  it("falls back to zero usage when token counting fails", async () => {
    store.models = [
      fakeModel({
        countTokens: vi.fn(async () => {
          throw new Error("no tokenizer");
        }),
      }),
    ];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    const events = await collect(await t.stream(req()));
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(events.at(-2)).toEqual({ type: "usage", usage: { prompt: 0, completion: 0, thinking: 0, cost: 0 } });
  });
  it("emits an error event for mid-stream failures", async () => {
    const { LanguageModelTextPart } = await import("vscode");
    const TextPart = LanguageModelTextPart as unknown as new (value: string) => unknown;
    store.sendImpl = () => ({
      stream: (async function* () {
        yield new TextPart("partial");
        throw new Error("stream broke");
      })(),
    });
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    const events = await collect(await t.stream(req()));
    expect(events).toEqual([
      { type: "text", delta: "partial" },
      { type: "error", message: "stream broke" },
    ]);
  });
  it("rejects an empty message history before calling the model", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await expect(t.stream(req("m1", "copilot/krill-code-1", []))).rejects.toThrow(/message history is empty/);
    expect(store.sent).toHaveLength(0);
  });
  it("rejects immediately when the request signal is already aborted", async () => {
    store.models = [fakeModel()];
    const controller = new AbortController();
    controller.abort();
    const request = req();
    request.signal = controller.signal;
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await expect(t.stream(request)).rejects.toMatchObject({ name: "AbortError", message: "Aborted" });
  });
  it("stops emitting events and disposes the cancellation token when aborted", async () => {
    const { LanguageModelTextPart } = await import("vscode");
    const TextPart = LanguageModelTextPart as unknown as new (value: string) => unknown;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.sendImpl = () => ({
      stream: (async function* () {
        yield new TextPart("hello");
        await gate;
        yield new TextPart("ignored");
      })(),
    });
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    const handle = await t.stream(req());
    const iterator = handle.events[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "text", delta: "hello" });
    handle.abort();
    expect(store.ctsList).toHaveLength(1);
    expect(store.ctsList[0].cancel).toHaveBeenCalled();
    release();
    const rest = [];
    for (let step = await iterator.next(); !step.done; step = await iterator.next()) rest.push(step.value);
    expect(rest).toEqual([]);
    expect(store.ctsList[0].dispose).toHaveBeenCalled();
  });
  it("cancels the VS Code request when the request signal aborts mid-stream and emits nothing further", async () => {
    const { LanguageModelTextPart } = await import("vscode");
    const TextPart = LanguageModelTextPart as unknown as new (value: string) => unknown;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    store.sendImpl = () => ({
      stream: (async function* () {
        yield new TextPart("one");
        await gate;
        yield new TextPart("two");
      })(),
    });
    store.models = [fakeModel()];
    const controller = new AbortController();
    const request = req();
    request.signal = controller.signal;
    const t = createVscodeLmTransport({ warmupMs: 5 });
    const handle = await t.stream(request);
    const iterator = handle.events[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "text", delta: "one" });
    controller.abort();
    expect(store.ctsList[0].cancel).toHaveBeenCalledTimes(1);
    handle.abort();
    expect(store.ctsList[0].cancel).toHaveBeenCalledTimes(1);
    release();
    const rest = [];
    for (let step = await iterator.next(); !step.done; step = await iterator.next()) rest.push(step.value);
    expect(rest).toEqual([]);
    expect(store.ctsList[0].dispose).toHaveBeenCalled();
  });
  it("surfaces AbortError when sendRequest rejects after the request signal aborts", async () => {
    let rejectSend: (error: Error) => void = () => {};
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    store.models = [
      fakeModel({
        sendRequest: vi.fn(() => {
          markStarted();
          return new Promise((_, reject) => {
            rejectSend = reject;
          });
        }),
      }),
    ];
    const controller = new AbortController();
    const request = req();
    request.signal = controller.signal;
    const t = createVscodeLmTransport({ warmupMs: 5 });
    const pending = t.stream(request);
    await started;
    controller.abort();
    expect(store.ctsList[0].cancel).toHaveBeenCalledTimes(1);
    rejectSend(new Error("provider canceled"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError", message: "Aborted" });
    expect(store.ctsList[0].dispose).toHaveBeenCalled();
  });
  it("reports a stale binding distinctly from an empty model set", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await expect(t.stream(req("m1", "copilot/retired-model"))).rejects.toThrow(
      /'copilot\/retired-model' was not found.*copilot\/krill-code-1/,
    );
  });
  it("throws actionable guidance when no models are available", async () => {
    store.models = [];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await expect(t.stream(req())).rejects.toThrow(/No VS Code language models available.*Copilot Chat/);
  });
  it("sends embedded images as data parts to vision-capable models", async () => {
    store.models = [fakeModel()];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [
          {
            id: "u1",
            role: "user",
            content: "what is this",
            images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }],
            ts: 1,
          },
        ]),
      ),
    );
    const content: unknown = store.sent[0].messages[0].content;
    expect(Array.isArray(content)).toBe(true);
    expect(content).toHaveLength(2);
    expect(content[0]).toMatchObject({ value: "what is this" });
    expect(content[1]).toMatchObject({ kind: "image-data", mime: "image/png" });
    expect(Buffer.from(content[1].data).toString()).toBe("hello");
  });
  it("drops images when the model declares no vision support", async () => {
    store.models = [fakeModel({ capabilities: { imageInput: false } })];
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [
          {
            id: "u1",
            role: "user",
            content: "what is this",
            images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }],
            ts: 1,
          },
        ]),
      ),
    );
    expect(store.sent[0].messages[0].content).toBe("what is this");
  });
  it("drops images when the runtime has no data-part API", async () => {
    store.models = [fakeModel()];
    store.noDataPart = true;
    const t = createVscodeLmTransport({ warmupMs: 5 });
    await collect(
      await t.stream(
        req("m1", "copilot/krill-code-1", [
          {
            id: "u1",
            role: "user",
            content: "what is this",
            images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }],
            ts: 1,
          },
        ]),
      ),
    );
    expect(store.sent[0].messages[0].content).toBe("what is this");
  });
  it("reports vision support from model capabilities", async () => {
    const model = req("m1", "copilot/krill-code-1").model;
    store.models = [fakeModel()];
    await expect(getVscodeLmVisionSupport(model, "p1", { warmupMs: 5 })).resolves.toBe(true);
    store.models = [fakeModel({ capabilities: { imageInput: false } })];
    await expect(getVscodeLmVisionSupport(model, "p1", { warmupMs: 5 })).resolves.toBe(false);
    store.models = [fakeModel({ capabilities: undefined })];
    await expect(getVscodeLmVisionSupport(model, "p1", { warmupMs: 5 })).resolves.toBe(true);
    store.models = [];
    await expect(getVscodeLmVisionSupport(model, "p1", { warmupMs: 5 })).resolves.toBe(false);
  });
  it("reports no vision support without the data-part API and falls back to model.id when provider is missing", async () => {
    const model = req("m1", "copilot/krill-code-1").model;
    store.noDataPart = true;
    store.models = [fakeModel()];
    await expect(getVscodeLmVisionSupport(model, "p1", { warmupMs: 5 })).resolves.toBe(false);
    store.noDataPart = false;
    const fallbackModel = {
      ...model,
      id: "copilot/krill-code-1",
      providers: [{ id: "other", kind: "vscode-lm", remoteModel: "copilot/ignored", priority: 0 }],
    } as ModelDescriptor;
    store.models = [fakeModel()];
    await expect(getVscodeLmVisionSupport(fallbackModel, "p1", { warmupMs: 5 })).resolves.toBe(true);
  });
  it("maps sendRequest rejections to classified messages", async () => {
    store.models = [
      fakeModel({
        sendRequest: vi.fn(async () => {
          throw { code: "Blocked", message: "quota" };
        }),
      }),
    ];
    const t = createVscodeLmTransport();
    await expect(t.stream(req())).rejects.toThrow(/quota exceeded or policy/);
  });
});