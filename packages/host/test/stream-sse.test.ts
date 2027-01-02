import { describe, it, expect } from "vitest";
import { streamSSE, readableToAsyncIterable } from "../src/util/stream";
function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
      else controller.close();
    },
  });
}
describe("streamSSE", () => {
  it("parses events split across chunk boundaries", async () => {
    const stream = sseStream(['data: {"a"', ': 1}\n\nda', 'ta: 2\n\n']);
    const out: { event: string; data: string }[] = [];
    for await (const b of streamSSE(stream)) out.push(b);
    expect(out).toEqual([
      { event: "", data: '{"a": 1}' },
      { event: "", data: "2" },
    ]);
  });
  it("handles event fields, comments, and multi-line data", async () => {
    const raw = ": comment\n\nevent: endpoint\ndata: line1\ndata: line2\n\n";
    const out: { event: string; data: string }[] = [];
    for await (const b of streamSSE(sseStream([raw]))) out.push(b);
    expect(out).toEqual([{ event: "endpoint", data: "line1\nline2" }]);
  });
  it("aborts early and always consumes the stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const iter = streamSSE(stream)[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value).toEqual({ event: "", data: "1" });
    await iter.return?.();
    expect(cancelled).toBe(true);
  });
  it("throws when the buffer exceeds maxBytes", async () => {
    const stream = sseStream([`data: ${"x".repeat(100)}\n\n`]);
    await expect((async () => {
      for await (const _ of streamSSE(stream, { maxBytes: 10 })) {  }
    })()).rejects.toThrow(/SSE event exceeded/);
  });
  it("respects an aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const out: unknown[] = [];
    for await (const b of streamSSE(sseStream(["data: 1\n\n"]), { signal: controller.signal })) out.push(b);
    expect(out).toEqual([]);
  });
  it("parses CRLF-delimited SSE blocks split across chunks", async () => {
    const out: { event: string; data: string }[] = [];
    const stream = sseStream(["event: x\r\ndata: a\r\n\r", "\ndata: b\r\n\r\n"]);
    for await (const b of streamSSE(stream)) out.push(b);
    expect(out).toEqual([
      { event: "x", data: "a" },
      { event: "", data: "b" },
    ]);
  });
  it("applies an event field that appears after data within the same block", async () => {
    const out: { event: string; data: string }[] = [];
    for await (const b of streamSSE(sseStream(["data: a\nevent: custom\n\ndata: b\n\n"]))) out.push(b);
    expect(out).toEqual([
      { event: "custom", data: "a" },
      { event: "", data: "b" },
    ]);
  });
  it("returns trailing decoder remainder after done instead of reading a released reader", async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("a"));
        controller.enqueue(new Uint8Array([0xe2, 0x82]));
        controller.close();
      },
    });
    const iter = readableToAsyncIterable(stream)[Symbol.asyncIterator]();
    const chunks: string[] = [];
    for (;;) {
      const r = await iter.next();
      if (r.done) break;
      chunks.push(r.value);
    }
    expect(chunks.join("")).toBe("a\ufffd");
    expect((await iter.next()).done).toBe(true);
  });
});