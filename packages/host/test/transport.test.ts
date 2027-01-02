import { describe, it, expect, vi, afterEach } from "vitest";
import { openAICompatibleTransport } from "../src/providers/openai-compatible";
import { anthropicTransport } from "../src/providers/anthropic";
import { ollamaTransport } from "../src/providers/ollama";
import { transportFor } from "../src/providers/transport";
import { caps } from "../src/providers/capability-tracker";
import type { ModelDescriptor, ProviderConfig, ChatMessage } from "../src/protocol/protocol";
import type { StreamEvent, StreamRequest } from "../src/providers/transport";
caps.markUnsupported("p1:m1", "responses");
function mkReq(): { model: ModelDescriptor; provider: ProviderConfig; messages: ChatMessage[] } {
  return {
    model: {
      id: "m1", label: "m1", tier: "high", contextWindow: 8000,
      costPer1mIn: 0, costPer1mOut: 0,
      providers: [{ id: "p1", kind: "openai-compatible", priority: 0 }],
    },
    provider: { id: "p1", kind: "openai-compatible", label: "p1", enabled: true, baseUrl: "https://example.invalid" },
    messages: [{ id: "u1", role: "user", content: "hi", ts: 0 }],
  };
}
function mockFetchOk(sseBody: string): typeof fetch {
  return (async () => new Response(sseBody, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })) as unknown as typeof fetch;
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
function mockFetchChunked(chunks: string[]): typeof fetch {
  return (async () => {
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (i >= chunks.length) { controller.close(); return; }
        await delay(5);
        controller.enqueue(new TextEncoder().encode(chunks[i++]));
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
}
describe("transports end the stream cleanly", () => {
  it("openai-compatible: terminates the for-await after [DONE]", async () => {
    const real = globalThis.fetch;
    const sse = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null}}]}',
      '',
      'data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}',
      '',
      'data: {"choices":[{"index":0,"delta":{"content":" world"}}]}',
      '',
      'data: [DONE]',
      '',
    ].join("\n");
    globalThis.fetch = mockFetchOk(sse) as typeof fetch;
    try {
      const handle = await openAICompatibleTransport.stream(mkReq());
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await did not terminate")), 1000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      const text = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
      expect(text).toBe("Hello world");
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openai-compatible: survives chunk boundaries that split SSE separators", async () => {
    const real = globalThis.fetch;
    const chunks = [
      'data: {"choices":[{"index":0,"delta":{"content":"Hel"}}]}\n',
      '\n',
      'data: {"choices":[{"index":0,"delta":{"content":"lo"}}]}\n',
      '\n',
      'data: {"choices":[{"index":0,"delta":{"content":',
      '" world"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    globalThis.fetch = mockFetchChunked(chunks);
    try {
      const handle = await openAICompatibleTransport.stream(mkReq());
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await hung on a split SSE separator")), 2000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      const text = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
      expect(text).toBe("Hello world");
      expect(events.at(-1)?.type).toBe("done");
      expect(events.filter((e) => e.type === "done").length).toBe(1);
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openai-compatible: terminates the for-await on mid-stream body error", async () => {
    const real = globalThis.fetch;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: "));
        controller.error(new Error("connection reset"));
      },
    });
    globalThis.fetch = (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    try {
      const handle = await openAICompatibleTransport.stream(mkReq());
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await did not terminate")), 1000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      expect(events.some((e) => e.type === "error")).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openrouter: streams reasoning_details as thinking deltas", async () => {
    const real = globalThis.fetch;
    const sse = [
      'data: {"choices":[{"index":0,"delta":{"reasoning_details":[{"type":"reasoning.text","text":"step 1"}]}}]}',
      '',
      'data: {"choices":[{"index":0,"delta":{"content":"answer"}}]}',
      '',
      "data: [DONE]",
      "",
    ].join("\n");
    globalThis.fetch = mockFetchOk(sse) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "openrouter", label: "p1", enabled: true, baseUrl: "https://openrouter.ai/api/v1" } };
      const handle = await openAICompatibleTransport.stream(req);
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await did not terminate")), 1000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      expect(events.filter((e) => e.type === "thinking").map((e) => e.delta).join("")).toContain("step 1");
      expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("answer");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openrouter: avoids duplicate thinking when multiple reasoning fields are present", async () => {
    const real = globalThis.fetch;
    const sse = [
      'data: {"choices":[{"index":0,"delta":{"reasoning":"alpha","reasoning_details":[{"id":"r1","index":0,"text":"alpha"}]}}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    globalThis.fetch = mockFetchOk(sse) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "openrouter", label: "p1", enabled: true, baseUrl: "https://openrouter.ai/api/v1" } };
      const handle = await openAICompatibleTransport.stream(req);
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      expect(events.filter((e) => e.type === "thinking").map((e) => e.delta).join("")).toBe("alpha");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openrouter: emits incremental deltas for cumulative reasoning_details text", async () => {
    const real = globalThis.fetch;
    const sse = [
      'data: {"choices":[{"index":0,"delta":{"reasoning_details":[{"id":"r1","index":0,"text":"hello"}]}}]}',
      "",
      'data: {"choices":[{"index":0,"delta":{"reasoning_details":[{"id":"r1","index":0,"text":"hello world"}]}}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    globalThis.fetch = mockFetchOk(sse) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "openrouter", label: "p1", enabled: true, baseUrl: "https://openrouter.ai/api/v1" } };
      const handle = await openAICompatibleTransport.stream(req);
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      expect(events.filter((e) => e.type === "thinking").map((e) => e.delta).join("")).toBe("hello world");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openrouter: sends reasoning object instead of reasoning_effort", async () => {
    const real = globalThis.fetch;
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") sentBody = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "openrouter", label: "p1", enabled: true, baseUrl: "https://openrouter.ai/api/v1" }, reasoningEffort: "high" };
      const handle = await openAICompatibleTransport.stream(req);
      for await (const _ev of handle.events) { }
      expect(sentBody?.reasoning).toMatchObject({ effort: "high", enabled: true, exclude: false });
      expect(sentBody?.reasoning_effort).toBeUndefined();
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openrouter: degrades tool messages without tool_call_id to user content", async () => {
    const real = globalThis.fetch;
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") sentBody = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const req: StreamRequest = {
        ...mkReq(),
        provider: { id: "p1", kind: "openrouter", label: "p1", enabled: true, baseUrl: "https://openrouter.ai/api/v1" },
        messages: [
          { id: "u1", role: "user", content: "run a tool", ts: 0 },
          { id: "t1", role: "tool", content: "{\"ok\":true}", ts: 1 },
        ],
      };
      const handle = await openAICompatibleTransport.stream(req);
      for await (const _ev of handle.events) { }
      const sentMessages = (sentBody?.messages ?? []) as Array<Record<string, unknown>>;
      expect(sentMessages[1]?.role).toBe("user");
      expect(sentMessages[1]?.tool_call_id).toBeUndefined();
    } finally {
      globalThis.fetch = real;
    }
  });
  it("drops orphaned tool messages before they reach the provider", async () => {
    const real = globalThis.fetch;
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") sentBody = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const req: StreamRequest = {
        ...mkReq(),
        provider: { id: "p1", kind: "openai", label: "p1", enabled: true, baseUrl: "https://api.openai.com/v1" },
        messages: [
          { id: "u1", role: "user", content: "hi", ts: 0 },
          { id: "orphan", role: "tool", content: "stray output", toolCallId: "gone", ts: 1 },
          { id: "a1", role: "assistant", content: "", toolCalls: [{ id: "t1", name: "x", args: {} }], ts: 2 },
          { id: "r1", role: "tool", content: "out", toolCallId: "t1", ts: 3 },
        ],
      };
      const handle = await openAICompatibleTransport.stream(req);
      for await (const _ev of handle.events) { }
      const sentMessages = (sentBody?.messages ?? []) as Array<Record<string, unknown>>;
      expect(sentMessages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
      expect(sentMessages[2]?.tool_call_id).toBe("t1");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openai-compatible: forwards maxTokens as max_tokens", async () => {
    const real = globalThis.fetch;
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") sentBody = JSON.parse(init.body);
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const handle = await openAICompatibleTransport.stream({ ...mkReq(), maxTokens: 1234 });
      for await (const _ev of handle.events) { }
      expect(sentBody?.max_tokens).toBe(1234);
    } finally {
      globalThis.fetch = real;
    }
  });
  it("ollama: forwards maxTokens as options.num_predict", async () => {
    const real = globalThis.fetch;
    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body === "string") sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ message: { role: "assistant", content: "ok" }, done: true }), { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }) as unknown as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "ollama", label: "p1", enabled: true, baseUrl: "http://127.0.0.1:11434" }, maxTokens: 321 };
      const handle = await ollamaTransport.stream!(req);
      for await (const _ev of handle.events) { }
      expect(sentBody?.options).toEqual({ num_predict: 321 });
    } finally {
      globalThis.fetch = real;
    }
  });
  it("anthropic: terminates the for-await after message_stop", async () => {
    const real = globalThis.fetch;
    const sse = [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":0}}}',
      '',
      'data: {"type":"content_block_start","content_block":{"type":"text","id":"tb1"}}',
      '',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
      '',
      'data: {"type":"content_block_stop","index":0}',
      '',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}',
      '',
      'data: {"type":"message_stop"}',
      '',
    ].join("\n");
    globalThis.fetch = mockFetchOk(sse) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "anthropic", label: "p1", enabled: true, baseUrl: "https://example.invalid" } };
      const handle = await anthropicTransport.stream!(req);
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await did not terminate")), 1000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("hi");
      const usage = events.find((e) => e.type === "usage") as { usage: { prompt: number; completion: number } } | undefined;
      expect(usage?.usage.prompt).toBe(5);
      expect(usage?.usage.completion).toBe(2);
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("ollama: terminates the for-await when j.done is true", async () => {
    const real = globalThis.fetch;
    const lines = [
      JSON.stringify({ message: { role: "assistant", content: "ok" }, done: false }),
      JSON.stringify({ message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 3, eval_count: 1 }),
    ].join("\n");
    globalThis.fetch = mockFetchOk(lines) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "ollama", label: "p1", enabled: true, baseUrl: "http://127.0.0.1:11434" } };
      const handle = await ollamaTransport.stream!(req);
      const events: StreamEvent[] = [];
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("for-await did not terminate")), 1000));
      await Promise.race([
        (async () => { for await (const ev of handle.events) events.push(ev); })(),
        timeout,
      ]);
      expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("ok");
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      globalThis.fetch = real;
    }
  });
});
describe("stream content cap", () => {
  const BIG = "x".repeat(512 * 1024);
  const reasoningChunks = (field: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < 10; i++) {
      out.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { [field]: BIG } }] })}\n\n`);
    }
    return out;
  };
  it("openai-compatible: long reasoning does not trip the stream cap", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = mockFetchChunked([...reasoningChunks("reasoning_content"), "data: [DONE]\n\n"]) as typeof fetch;
    try {
      const handle = await openAICompatibleTransport.stream(mkReq());
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      expect(events.some((e) => e.type === "error")).toBe(false);
      expect(events.at(-1)?.type).toBe("done");
      const thinking = events.filter((e) => e.type === "thinking").map((e) => e.delta).join("");
      expect(thinking.length).toBeGreaterThan(4 * 1024 * 1024);
    } finally {
      globalThis.fetch = real;
    }
  });
  it("openai-compatible: >4 MiB of actual text content trips the cap", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = mockFetchChunked([...reasoningChunks("content"), "data: [DONE]\n\n"]) as typeof fetch;
    try {
      const handle = await openAICompatibleTransport.stream(mkReq());
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      const err = events.find((e) => e.type === "error");
      expect(err).toBeTruthy();
      expect((err as { message?: string })?.message).toContain("4 MiB");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("anthropic: long thinking deltas do not trip the stream cap", async () => {
    const real = globalThis.fetch;
    const chunks: string[] = [];
    for (let i = 0; i < 10; i++) {
      chunks.push(`data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: BIG } })}\n\n`);
    }
    chunks.push(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`);
    globalThis.fetch = mockFetchChunked(chunks) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "anthropic", label: "p1", enabled: true, baseUrl: "https://example.invalid" } };
      const handle = await anthropicTransport.stream!(req);
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      expect(events.some((e) => e.type === "error")).toBe(false);
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      globalThis.fetch = real;
    }
  });
  it("ollama: long thinking does not trip the stream cap", async () => {
    const real = globalThis.fetch;
    const chunks: string[] = [];
    for (let i = 0; i < 10; i++) chunks.push(JSON.stringify({ message: { role: "assistant", thinking: BIG }, done: false }) + "\n\n");
    chunks.push(JSON.stringify({ message: { role: "assistant", content: "" }, done: true }) + "\n\n");
    globalThis.fetch = mockFetchChunked(chunks) as typeof fetch;
    try {
      const req: StreamRequest = { ...mkReq(), provider: { id: "p1", kind: "ollama", label: "p1", enabled: true, baseUrl: "http://127.0.0.1:11434" } };
      const handle = await ollamaTransport.stream!(req);
      const events: StreamEvent[] = [];
      for await (const ev of handle.events) events.push(ev);
      expect(events.some((e) => e.type === "error")).toBe(false);
      expect(events.at(-1)?.type).toBe("done");
    } finally {
      globalThis.fetch = real;
    }
  });
});
describe("API style selection and fallback", () => {
  const anthropicSse = (text = "hi") => [
    `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 0 } } })}`,
    "",
    `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", id: "tb1" } })}`,
    "",
    `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}`,
    "",
    `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
    "",
    `data: ${JSON.stringify({ type: "message_stop" })}`,
    "",
  ].join("\n");
  const responsesSse = (text = "ok") => [
    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}`,
    "",
    `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 1 } } })}`,
    "",
    "data: [DONE]",
    "",
  ].join("\n");
  function reqFor(providerId: string, kind: ProviderConfig["kind"], baseUrl: string): StreamRequest {
    const model: ModelDescriptor = {
      id: "test-model", label: "T", tier: "high", contextWindow: 1000, costPer1mIn: 0, costPer1mOut: 0,
      providers: [{ id: providerId, kind, priority: 0 }],
    };
    const provider: ProviderConfig = { id: providerId, kind, label: "P", enabled: true, baseUrl, apiKey: "k" };
    return { model, provider, messages: [{ id: "u1", role: "user", content: "hi", ts: 0 }] };
  }
  const collectText = async (req: StreamRequest): Promise<string> => {
    const events: StreamEvent[] = [];
    const handle = await transportFor(req.provider).stream(req);
    for await (const ev of handle.events) events.push(ev);
    return events.filter((e) => e.type === "text").map((e) => e.delta).join("");
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("joins Anthropic messages on a base URL that already ends in /v1", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(anthropicSse("hello"), { status: 200, headers: { "content-type": "text/event-stream" } })));
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor(`p-anth-${Date.now()}`, "anthropic", "https://api.anthropic.com/v1");
    expect(await collectText(req)).toBe("hello");
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.anthropic.com/v1/messages");
    const headers = (fetchMock.mock.calls[0] as [unknown, { headers: Record<string, string> }])[1].headers;
    expect(headers["x-api-key"]).toBe("k");
  });
  it("selects Anthropic style from an Anthropic-compatible base URL", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(anthropicSse("minimax"), { status: 200, headers: { "content-type": "text/event-stream" } })));
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor(`p-minimax-${Date.now()}`, "openai-compatible", "https://api.minimax.io/anthropic/v1");
    expect(await collectText(req)).toBe("minimax");
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.minimax.io/anthropic/v1/messages");
  });
  it("falls back from Anthropic to OpenAI Responses and remembers the choice", async () => {
    const providerId = `p-anth-fb-${Date.now()}`;
    const urls: string[] = [];
    const fetchMock = vi.fn((url: string | URL | RequestInfo) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("/messages")) return Promise.resolve(new Response("Not Found", { status: 404 }));
      return Promise.resolve(new Response(responsesSse("ok"), { status: 200, headers: { "content-type": "text/event-stream" } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor(providerId, "anthropic", "https://proxy.example/v1");
    expect(await collectText(req)).toBe("ok");
    expect(urls[0]).toContain("/v1/messages");
    expect(urls[1]).toContain("/responses");
    expect(await collectText(req)).toBe("ok");
    expect(urls.filter((u) => u.includes("/messages"))).toHaveLength(1);
    expect(urls.filter((u) => u.includes("/responses"))).toHaveLength(2);
  });
  it("falls back from OpenAI style to Anthropic when both OpenAI formats are missing", async () => {
    const providerId = `p-oai-fb-${Date.now()}`;
    const urls: string[] = [];
    const fetchMock = vi.fn((url: string | URL | RequestInfo) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("/responses") || u.includes("/chat/completions")) return Promise.resolve(new Response("Not Found", { status: 404 }));
      return Promise.resolve(new Response(anthropicSse("via-anthropic"), { status: 200, headers: { "content-type": "text/event-stream" } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor(providerId, "openai-compatible", "https://proxy.example/v1");
    expect(await collectText(req)).toBe("via-anthropic");
    expect(urls[0]).toContain("/responses");
    expect(urls[1]).toContain("/chat/completions");
    expect(urls[2]).toContain("/v1/messages");
    expect(await collectText(req)).toBe("via-anthropic");
    expect(urls.filter((u) => u.includes("/responses"))).toHaveLength(1);
    expect(urls.filter((u) => u.includes("/chat/completions"))).toHaveLength(1);
    expect(urls.filter((u) => u.includes("/messages"))).toHaveLength(2);
  });
  it("keeps the configured base when falling back between styles", async () => {
    const providerId = `p-minimax-fb-${Date.now()}`;
    const urls: string[] = [];
    const fetchMock = vi.fn((url: string | URL | RequestInfo) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("/messages")) return Promise.resolve(new Response("Not Found", { status: 404 }));
      return Promise.resolve(new Response(responsesSse("ok"), { status: 200, headers: { "content-type": "text/event-stream" } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor(providerId, "minimax-coding-plan", "https://api.minimax.io/anthropic/v1");
    expect(await collectText(req)).toBe("ok");
    expect(urls[0]).toBe("https://api.minimax.io/anthropic/v1/messages");
    expect(urls[1]).toBe("https://api.minimax.io/anthropic/v1/responses");
  });
  it("rejects missing base URLs instead of falling back to public defaults", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("unexpected", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    for (const kind of ["anthropic", "openai-compatible", "ollama"] as const) {
      const req = reqFor(`p-nobase-${kind}-${Date.now()}`, kind, "");
      const provider = { ...req.provider };
      delete provider.baseUrl;
      await expect(transportFor(provider).stream({ ...req, provider })).rejects.toThrow(/base URL is empty/i);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});