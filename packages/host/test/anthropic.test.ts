import { describe, it, expect, vi, afterEach } from "vitest";
import { anthropicTransport } from "../src/providers/anthropic";
import type { ChatMessage, ModelDescriptor, ProviderConfig } from "../src/protocol/protocol";
import type { StreamEvent, StreamRequest } from "../src/providers/transport";
const msg = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 0, ...extra,
});
function reqFor(providerId: string, extra: Partial<StreamRequest> = {}): StreamRequest {
  const model: ModelDescriptor = {
    id: "claude-test", label: "Claude", tier: "high", contextWindow: 200_000, maxOutputTokens: 20_000,
    costPer1mIn: 0, costPer1mOut: 0,
    providers: [{ id: providerId, kind: "anthropic", priority: 0 }],
  };
  const provider: ProviderConfig = {
    id: providerId, kind: "anthropic", label: "Anthropic", enabled: true,
    baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-test-1234567890",
  };
  return { model, provider, messages: [msg("u1", "user", "hi")], ...extra };
}
function sseResponse(events: unknown[]): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}
async function collect(handle: { events: AsyncIterable<StreamEvent> }): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of handle.events) out.push(ev);
  return out;
}
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("anthropic transport request mapping", () => {
  it("maps system, images, tool results, tools, reasoning, and prompt caching", async () => {
    let url = "";
    let init: RequestInit | undefined;
    const fetchMock = vi.fn((u: string | URL | RequestInfo, i?: RequestInit) => {
      url = String(u);
      init = i;
      return Promise.resolve(sseResponse([{ type: "message_stop" }]));
    });
    vi.stubGlobal("fetch", fetchMock);
    const req = reqFor("p-anth-map", {
      provider: {
        id: "p-anth-map", kind: "anthropic", label: "Anthropic", enabled: true,
        baseUrl: "https://api.anthropic.com/v1", apiKey: "sk-ant-test-1234567890",
      },
      messages: [
        msg("s1", "system", "sys"),
        msg("s2", "system", "extra"),
        msg("u1", "user", "look", {
          images: [
            { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } } as never,
            { type: "image_url", image_url: { url: "https://remote.example/x.png" } } as never,
          ],
        }),
        msg("a1", "assistant", "running", { toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts" } }] }),
        msg("t1", "tool", "result", {
          toolCallId: "c1",
          images: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQ" } }] as never,
        }),
      ],
      tools: [
        { name: "file.read", description: "Read", parameters: { type: "object" } },
        { name: "shell.run", description: "Run", parameters: { type: "object" } },
      ],
      temperature: 0.5,
      reasoningEffort: "minimal",
    });
    await collect(await anthropicTransport.stream(req));
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-test-1234567890");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["anthropic-beta"]).toContain("prompt-caching");
    expect(headers["user-agent"]).toMatch(/^Arc\//);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("claude-test");
    expect(body.max_tokens).toBe(16384);
    expect(body.stream).toBe(true);
    expect(body.temperature).toBe(0.5);
    expect(body.system).toEqual([
      { type: "text", text: "sys\n\nextra", cache_control: { type: "ephemeral" } },
    ]);
    expect(body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "running" },
          { type: "tool_use", id: "c1", name: "fileread", input: { path: "a.ts" }, cache_control: { type: "ephemeral" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "c1", content: "result" },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQ" }, cache_control: { type: "ephemeral" } },
        ],
      },
    ]);
    const tools = body.tools as Record<string, unknown>[];
    expect(tools).toHaveLength(2);
    expect(tools[0].cache_control).toBeUndefined();
    expect(tools[1].cache_control).toEqual({ type: "ephemeral" });
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.max_tokens).not.toBe(20_000);
  });
  it("respects explicit maxTokens and disables thinking for effort none", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, i?: RequestInit) => {
      bodies.push(JSON.parse(String(i?.body)) as Record<string, unknown>);
      return Promise.resolve(sseResponse([{ type: "message_stop" }]));
    }));
    await collect(await anthropicTransport.stream(reqFor("p-anth-eff", { maxTokens: 100, reasoningEffort: "none" })));
    await collect(await anthropicTransport.stream(reqFor("p-anth-eff", { reasoningEffort: "max" })));
    expect(bodies[0].max_tokens).toBe(100);
    expect(bodies[0].thinking).toEqual({ type: "disabled" });
    expect(bodies[0].output_config).toBeUndefined();
    expect(bodies[1].output_config).toEqual({ effort: "max" });
    expect(bodies[1].thinking).toBeUndefined();
  });
  it("surfaces non-OK responses with the status and redacts the API key", async () => {
    const key = "sk-ant-test-1234567890";
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(`Invalid key ${key}`, { status: 400 }))));
    const err = await anthropicTransport.stream(reqFor("p-anth-err", {
      provider: { id: "p-anth-err", kind: "anthropic", label: "Anthropic", enabled: true, baseUrl: "https://api.anthropic.com", apiKey: key },
    })).catch((e) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("Anthropic returned 400:");
    expect(err.message).not.toContain(key);
  });
});
describe("anthropic transport streaming", () => {
  it("streams text, thinking, tool_use deltas, and cache-aware usage", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(sseResponse([
      { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 5, cache_read_input_tokens: 20 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "why" } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "fileread" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"path\":" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "\"a.ts\"}" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", usage: { output_tokens: 7 } },
      { type: "message_stop" },
    ]))));
    const req = reqFor("p-anth-stream", { tools: [{ name: "file.read", description: "Read", parameters: {} }] });
    const events = await collect(await anthropicTransport.stream(req));
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Hello");
    expect(events.filter((e) => e.type === "thinking").map((e) => (e as { delta: string }).delta).join("")).toBe("why");
    const deltas = events.filter((e) => e.type === "tool_call_delta") as { id: string; name: string; argsDelta: string }[];
    expect(deltas[0]).toMatchObject({ id: "toolu_1", name: "file.read", argsDelta: "" });
    expect(deltas.map((d) => d.argsDelta).join("")).toBe("{\"path\":\"a.ts\"}");
    const toolCall = events.find((e) => e.type === "tool_call") as { id: string; name: string; args: Record<string, unknown> };
    expect(toolCall).toMatchObject({ id: "toolu_1", name: "file.read" });
    expect(toolCall.args).toEqual({ path: "a.ts" });
    const usage = events.find((e) => e.type === "usage") as { usage: { prompt: number; completion: number; cacheRead?: number; cacheWrite?: number } };
    expect(usage.usage.prompt).toBe(35);
    expect(usage.usage.completion).toBe(7);
    expect(usage.usage.cacheRead).toBe(20);
    expect(usage.usage.cacheWrite).toBe(5);
    expect(events.at(-1)?.type).toBe("done");
  });
  it("falls back to empty args when tool JSON is malformed", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(sseResponse([
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t2", name: "shellrun" } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{not json" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_stop" },
    ]))));
    const req = reqFor("p-anth-badargs", { tools: [{ name: "shell.run", description: "Run", parameters: {} }] });
    const events = await collect(await anthropicTransport.stream(req));
    const toolCall = events.find((e) => e.type === "tool_call") as { id: string; name: string; args: Record<string, unknown> };
    expect(toolCall).toMatchObject({ id: "t2", name: "shell.run", args: {} });
    expect(events.some((e) => e.type === "error")).toBe(false);
  });
  it("flushes usage captured before message_stop without a message_delta", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(sseResponse([
      { type: "message_start", message: { usage: { input_tokens: 7, output_tokens: 0 } } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
      { type: "message_stop" },
    ]))));
    const events = await collect(await anthropicTransport.stream(reqFor("p-anth-flush")));
    const usage = events.find((e) => e.type === "usage") as { usage: { prompt: number } } | undefined;
    expect(usage?.usage.prompt).toBe(7);
    expect(events.at(-1)?.type).toBe("done");
  });
});