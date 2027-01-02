import { describe, it, expect, vi, afterEach } from "vitest";
import { openAICompatibleTransport } from "../src/providers/openai-compatible";
import { caps } from "../src/providers/capability-tracker";
import type { ChatMessage, ModelDescriptor, ProviderConfig } from "../src/protocol/protocol";
import type { StreamEvent, StreamRequest } from "../src/providers/transport";
const msg = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 0, ...extra,
});
function reqFor(providerId: string, extra: Partial<StreamRequest> = {}, providerExtra: Partial<ProviderConfig> = {}): StreamRequest {
  const provider: ProviderConfig = {
    id: providerId, kind: "openai-compatible", label: "P", enabled: true,
    baseUrl: "https://api.example.com/v1",
    ...providerExtra,
  };
  const model: ModelDescriptor = {
    id: "test-model", label: "T", tier: "high", contextWindow: 1000,
    costPer1mIn: 0, costPer1mOut: 0,
    providers: [{ id: providerId, kind: provider.kind, priority: 0 }],
  };
  return { model, provider, messages: [msg("u1", "user", "hi")], ...extra };
}
function forceChat(providerId: string): string {
  const key = `${providerId}:test-model`;
  caps.markUnsupported(key, "responses");
  return key;
}
function sseText(events: unknown[], done = true): string {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "");
}
function sseResponse(events: unknown[]): Response {
  return new Response(sseText(events), { status: 200, headers: { "content-type": "text/event-stream" } });
}
function chatOk(text: string): Response {
  return sseResponse([
    { choices: [{ index: 0, delta: { content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);
}
async function collect(handle: { events: AsyncIterable<StreamEvent> }): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of handle.events) out.push(ev);
  return out;
}
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("openai chat completions streaming", () => {
  it("accumulates streamed tool call deltas and flushes on finish_reason tool_calls", async () => {
    const providerId = `p-chat-tools-${Date.now()}`;
    forceChat(providerId);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(sseResponse([
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "shellrun", arguments: "{\"command\"" } }] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_2", function: { name: "fileread", arguments: "{\"path\":\"b.ts\"}" } }] } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ":\"ls\"}" } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ]))));
    const req = reqFor(providerId, {
      tools: [
        { name: "shell.run", description: "Run", parameters: {} },
        { name: "file.read", description: "Read", parameters: {} },
      ],
    });
    const events = await collect(await openAICompatibleTransport.stream(req));
    const toolCalls = events.filter((e) => e.type === "tool_call") as { id: string; name: string; args: Record<string, unknown> }[];
    expect(toolCalls).toEqual([
      { type: "tool_call", id: "call_1", name: "shell.run", args: { command: "ls" } },
      { type: "tool_call", id: "call_2", name: "file.read", args: { path: "b.ts" } },
    ]);
    const deltas = events.filter((e) => e.type === "tool_call_delta") as { id: string; name: string; argsDelta: string }[];
    expect(deltas.filter((d) => d.id === "call_1").map((d) => d.argsDelta).join("")).toBe("{\"command\":\"ls\"}");
    expect(deltas.every((d) => d.name === "shell.run" || d.name === "file.read")).toBe(true);
    expect(events.filter((e) => e.type === "tool_call")).toHaveLength(2);
    expect(events.at(-1)?.type).toBe("done");
  });
  it("keeps inline think tags intact when split across deltas", async () => {
    const providerId = `p-chat-think-${Date.now()}`;
    forceChat(providerId);
    const deltas = ["Hello <thi", "nk>secret</thi", "nk> world <"];
    const sse = deltas.map((d) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: d } }] })}\n\n`).join("") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }))));
    const events = await collect(await openAICompatibleTransport.stream(reqFor(providerId)));
    expect(events.filter((e) => e.type === "thinking").map((e) => (e as { delta: string }).delta).join("")).toBe("secret");
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Hello world <");
    expect(events.at(-1)?.type).toBe("done");
  });
  it("maps chat request messages, tools, prompt_cache_key, and cached usage", async () => {
    const providerId = `p-chat-map-${Date.now()}`;
    const key = forceChat(providerId);
    let body: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(sseResponse([
        { choices: [{ index: 0, delta: { content: "done" } }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 30 } } },
      ]));
    }));
    const req = reqFor(providerId, {
      conversationId: "conv-1",
      maxTokens: 500,
      temperature: 0.3,
      tools: [{ name: "shell.run", description: "Run", parameters: { type: "object" } }],
      messages: [
        msg("s1", "system", "sys"),
        msg("u1", "user", "look", {
          images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }] as never,
        }),
        msg("a1", "assistant", "thinking...", {
          thinking: "plan",
          toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts" } }],
        }),
        msg("t1", "tool", "out", { toolCallId: "c1" }),
      ],
    }, {
      kind: "openai",
      baseUrl: "https://api.openai.com/v1",
    });
    const events = await collect(await openAICompatibleTransport.stream(req));
    expect(caps.isSupported(key, "responses")).toBe(false);
    expect(body?.model).toBe("test-model");
    expect(body?.stream).toBe(true);
    expect(body?.max_tokens).toBe(500);
    expect(body?.temperature).toBe(0.3);
    expect(body?.prompt_cache_key).toBe("conv-1");
    expect(body?.thinking).toEqual({ type: "enabled" });
    expect(body?.reasoning_effort).toBe("high");
    expect(body?.tools).toEqual([
      { type: "function", function: { name: "shellrun", description: "Run", parameters: { type: "object" } } },
    ]);
    expect(body?.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }] },
      {
        role: "assistant",
        reasoning_content: "plan",
        content: "thinking...",
        tool_calls: [{ id: "c1", type: "function", function: { name: "fileread", arguments: "{\"path\":\"a.ts\"}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: "out" },
    ]);
    const usage = events.find((e) => e.type === "usage") as { usage: { prompt: number; completion: number; cacheRead?: number } };
    expect(usage.usage.prompt).toBe(50);
    expect(usage.usage.completion).toBe(5);
    expect(usage.usage.cacheRead).toBe(30);
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("done");
    expect(events.at(-1)?.type).toBe("done");
  });
});
describe("openai chat unsupported parameter retries", () => {
  it("retries without stream_options when the provider rejects it", async () => {
    const providerId = `p-chat-so-${Date.now()}`;
    const key = forceChat(providerId);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "stream_options is not supported" } }), { status: 400 }));
      }
      return Promise.resolve(chatOk("ok"));
    }));
    const events = await collect(await openAICompatibleTransport.stream(reqFor(providerId)));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].stream_options).toEqual({ include_usage: true });
    expect(bodies[1].stream_options).toBeUndefined();
    expect(caps.isSupported(key, "stream_options")).toBe(false);
    expect(events.some((e) => e.type === "text")).toBe(true);
  });
  it("retries without max_tokens then temperature when rejected", async () => {
    const providerId = `p-chat-params-${Date.now()}`;
    forceChat(providerId);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "Unknown parameter: max_tokens" } }), { status: 400 }));
      }
      if (bodies.length === 2) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "Unsupported parameter: temperature" } }), { status: 400 }));
      }
      return Promise.resolve(chatOk("ok"));
    }));
    const events = await collect(await openAICompatibleTransport.stream(reqFor(providerId, { maxTokens: 321, temperature: 0.7 })));
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({ max_tokens: 321, temperature: 0.7 });
    expect(bodies[1].max_tokens).toBeUndefined();
    expect(bodies[1].temperature).toBe(0.7);
    expect(bodies[2].max_tokens).toBeUndefined();
    expect(bodies[2].temperature).toBeUndefined();
    expect(events.some((e) => e.type === "text")).toBe(true);
  });
  it("retries without reasoning_effort and marks the capability unsupported", async () => {
    const providerId = `p-chat-reason-${Date.now()}`;
    const key = forceChat(providerId);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }), { status: 400 }));
      }
      return Promise.resolve(chatOk("ok"));
    }));
    const events = await collect(await openAICompatibleTransport.stream(reqFor(providerId, { reasoningEffort: "high" })));
    expect(bodies[0].reasoning_effort).toBe("high");
    expect(bodies[0].thinking).toEqual({ type: "enabled" });
    expect(bodies[1].reasoning_effort).toBeUndefined();
    expect(bodies[1].thinking).toBeUndefined();
    expect(caps.isSupported(key, "reasoning_effort")).toBe(false);
    expect(events.some((e) => e.type === "text")).toBe(true);
  });
  it("retries without thinking_level for google providers", async () => {
    const providerId = `p-chat-google-${Date.now()}`;
    forceChat(providerId);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "Unsupported parameter: thinking_level" } }), { status: 400 }));
      }
      return Promise.resolve(chatOk("ok"));
    }));
    const events = await collect(await openAICompatibleTransport.stream(
      reqFor(providerId, { reasoningEffort: "high" }, { kind: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" }),
    ));
    expect(bodies[0].thinking_level).toBe("high");
    expect(bodies[0].reasoning_effort).toBeUndefined();
    expect(bodies[1].thinking_level).toBeUndefined();
    expect(bodies[1].thinking).toBeUndefined();
    expect(events.some((e) => e.type === "text")).toBe(true);
  });
});