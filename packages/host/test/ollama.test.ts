import { describe, it, expect, vi, afterEach } from "vitest";
import { ollamaTransport } from "../src/providers/ollama";
import type { ChatMessage, ModelDescriptor, ProviderConfig } from "../src/protocol/protocol";
import type { StreamEvent, StreamRequest } from "../src/providers/transport";
const msg = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 0, ...extra,
});
function reqFor(providerId: string, extra: Partial<StreamRequest> = {}): StreamRequest {
  const model: ModelDescriptor = {
    id: "llama-test", label: "Llama", tier: "medium", contextWindow: 32_000,
    costPer1mIn: 0, costPer1mOut: 0,
    providers: [{ id: providerId, kind: "ollama", priority: 0 }],
  };
  const provider: ProviderConfig = {
    id: providerId, kind: "ollama", label: "Ollama", enabled: true,
    baseUrl: "http://127.0.0.1:11434",
  };
  return { model, provider, messages: [msg("u1", "user", "hi")], ...extra };
}
function ndjson(lines: string[]): Response {
  return new Response(lines.join("\n") + "\n", { status: 200, headers: { "content-type": "application/x-ndjson" } });
}
async function collect(handle: { events: AsyncIterable<StreamEvent> }): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of handle.events) out.push(ev);
  return out;
}
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("ollama transport request mapping", () => {
  it("maps tool chains, thinking, images, and tools", async () => {
    let init: RequestInit | undefined;
    let url = "";
    vi.stubGlobal("fetch", vi.fn((u: string | URL | RequestInfo, i?: RequestInit) => {
      url = String(u);
      init = i;
      return Promise.resolve(ndjson([JSON.stringify({ message: { role: "assistant", content: "ok" }, done: true })]));
    }));
    const req = reqFor("p-ollama-map", {
      messages: [
        msg("s1", "system", "sys"),
        msg("u1", "user", "look", {
          images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }] as never,
        }),
        msg("a1", "assistant", "thinking...", {
          thinking: "plan",
          toolCalls: [{ id: "c1", name: "file.read", args: { path: "a.ts" } }],
        }),
        msg("t1", "tool", "content", {
          toolCallId: "c1",
          images: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQ" } }] as never,
        }),
      ],
      tools: [{ name: "file.read", description: "Read", parameters: { type: "object" } }],
    });
    await collect(await ollamaTransport.stream(req));
    expect(url).toBe("http://127.0.0.1:11434/api/chat");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("llama-test");
    expect(body.stream).toBe(true);
    expect(body.options).toBeUndefined();
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "look", images: ["aGVsbG8="] },
      {
        role: "assistant",
        thinking: "plan",
        content: "thinking...",
        tool_calls: [{ function: { name: "fileread", arguments: { path: "a.ts" } } }],
      },
      { role: "tool", tool_name: "fileread", content: "content", images: ["/9j/4AAQ"] },
    ]);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "fileread", description: "Read", parameters: { type: "object" } } },
    ]);
  });
});
describe("ollama transport streaming", () => {
  it("decodes split UTF-8, parses tool calls and usage, and skips malformed lines", async () => {
    const lines = [
      JSON.stringify({ message: { role: "assistant", content: "🙂ok" }, done: false }),
      "{not json",
      JSON.stringify({
        message: { role: "assistant", tool_calls: [{ id: "c9", function: { name: "fileread", arguments: "{\"path\":\"a.ts\"}" } }] },
        done: false,
      }),
      JSON.stringify({
        message: { role: "assistant", tool_calls: [{ id: "c10", function: { name: "shellrun", arguments: { command: "ls" } } }] },
        done: false,
      }),
      JSON.stringify({
        message: { role: "assistant", tool_calls: [{ id: "c11", function: { arguments: "{}" } }, { id: "c12", function: { name: "fileread", arguments: "{bad" } }] },
        done: false,
      }),
      JSON.stringify({ message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 12, eval_count: 4 }),
    ];
    const bytes = Buffer.from(lines.join("\n") + "\n", "utf8");
    const emoji = Buffer.from("🙂", "utf8");
    const split = bytes.indexOf(emoji) + 2;
    vi.stubGlobal("fetch", vi.fn(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes.subarray(0, split)));
          controller.enqueue(new Uint8Array(bytes.subarray(split)));
          controller.close();
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } }));
    }));
    const req = reqFor("p-ollama-stream", {
      tools: [
        { name: "file.read", description: "Read", parameters: {} },
        { name: "shell.run", description: "Run", parameters: {} },
      ],
    });
    const events = await collect(await ollamaTransport.stream(req));
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("🙂ok");
    const toolCalls = events.filter((e) => e.type === "tool_call") as { id: string; name: string; args: Record<string, unknown> }[];
    expect(toolCalls).toEqual([
      { type: "tool_call", id: "c9", name: "file.read", args: { path: "a.ts" } },
      { type: "tool_call", id: "c10", name: "shell.run", args: { command: "ls" } },
      { type: "tool_call", id: "c12", name: "file.read", args: {} },
    ]);
    const usage = events.find((e) => e.type === "usage") as { usage: { prompt: number; completion: number } };
    expect(usage.usage.prompt).toBe(12);
    expect(usage.usage.completion).toBe(4);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.at(-1)?.type).toBe("done");
  });
  it("wires abort to the fetch signal", async () => {
    let seenSignal: AbortSignal | undefined;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal("fetch", vi.fn((_u: string | URL | RequestInfo, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) { controller = c; },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }));
    const handle = await ollamaTransport.stream(reqFor("p-ollama-abort"));
    handle.abort();
    expect(seenSignal?.aborted).toBe(true);
    try { controller?.close(); } catch {  }
  });
  it("surfaces non-OK responses with status and redacts the API key", async () => {
    const key = "sk-ollama-secret-123456";
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(`bad key ${key}`, { status: 401 }))));
    const req = reqFor("p-ollama-err", {
      provider: { id: "p-ollama-err", kind: "ollama", label: "Ollama", enabled: true, baseUrl: "http://127.0.0.1:11434", apiKey: key },
    });
    await expect(ollamaTransport.stream(req)).rejects.toThrow(/Ollama returned 401/);
    const err = await ollamaTransport.stream(req).catch((e) => e as Error);
    expect(err.message).not.toContain(key);
  });
});