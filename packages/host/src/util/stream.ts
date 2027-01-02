export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private closed = false;
  private waiters = new Set<() => void>();
  push(event: T): void {
    if (this.closed) return;
    this.queue.push(event);
    this.wake();
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wake();
  }
  get isClosed(): boolean {
    return this.closed;
  }
  private wake(): void {
    const pending = [...this.waiters];
    this.waiters.clear();
    for (const r of pending) r();
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.queue.length) {
          return Promise.resolve({ value: this.queue.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          const waiter = (): void => {
            this.waiters.delete(waiter);
            if (this.queue.length) {
              resolve({ value: this.queue.shift()!, done: false });
            } else if (this.closed) {
              resolve({ value: undefined as T, done: true });
            } else {
              this.waiters.add(waiter);
            }
          };
          this.waiters.add(waiter);
        });
      },
      return: (): Promise<IteratorResult<T>> => {
        this.closed = true;
        this.queue = [];
        this.wake();
        return Promise.resolve({ value: undefined as T, done: true });
      },
    };
  }
}
export interface SseBlock {
  event: string;
  data: string;
}
export interface StreamSseOptions {
  signal?: AbortSignal;
  maxBytes?: number;
}
const SSE_SEP_RE = /\r\n\r\n|\r\n\n|\r\n\r|\n\r\n|\r\r\n|\n\n|\n\r|\r\r/;
function parseSseBlockText(block: string): SseBlock[] | null {
  const out: SseBlock[] = [];
  const lines = block.split(/\r\n|\r|\n/);
  let cur = "";
  let evt = "";
  const flush = (): void => {
    if (cur) out.push({ event: evt, data: cur });
    cur = "";
    evt = "";
  };
  for (const line of lines) {
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon);
    let value = line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") {
      cur = cur ? `${cur}\n${value}` : value;
    } else if (field === "event") {
      evt = value;
    }
  }
  flush();
  return out.length ? out : null;
}
export async function* streamSSE(
  stream: ReadableStream<Uint8Array> | null | undefined,
  opts: StreamSseOptions = {},
): AsyncGenerator<SseBlock, void, void> {
  if (!stream) return;
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try {
      reader.releaseLock();
    } catch { }
  };
  const signal = opts.signal;
  const onAbort = (): void => {
    try {
      void reader.cancel();
    } catch { }
  };
  if (signal?.aborted) {
    try {
      await reader.cancel();
    } catch { }
    release();
    return;
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      if (signal?.aborted) return;
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch (e) {
        if (signal?.aborted) return;
        throw e;
      }
      if (signal?.aborted) return;
      if (read.done) {
        const rest = decoder.decode();
        if (rest) buffer += rest;
        break;
      }
      buffer += decoder.decode(read.value, { stream: true });
      if (buffer.length > maxBytes) throw new Error("SSE event exceeded 1 MiB");
      for (;;) {
        const sep = SSE_SEP_RE.exec(buffer);
        if (!sep) break;
        if (sep.index + sep[0].length === buffer.length && sep[0].endsWith("\r")) break;
        const block = buffer.slice(0, sep.index);
        buffer = buffer.slice(sep.index + sep[0].length);
        const parsed = parseSseBlockText(block);
        if (!parsed) continue;
        for (const b of parsed) yield b;
      }
    }
    if (buffer.length && !signal?.aborted) {
      const parsed = parseSseBlockText(buffer);
      if (parsed) for (const b of parsed) yield b;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      await reader.cancel();
    } catch { }
    release();
  }
}
export function readableToAsyncIterable(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let released = false;
  let finished = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try {
      reader.releaseLock();
    } catch { }
  };
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (finished) return { value: undefined as unknown as string, done: true };
          try {
            const r = await reader.read();
            if (r.done) {
              finished = true;
              release();
              const rest = decoder.decode();
              if (rest) return { value: rest, done: false };
              return { value: undefined as unknown as string, done: true };
            }
            return { value: decoder.decode(r.value, { stream: true }), done: false };
          } catch (e) {
            finished = true;
            release();
            throw e;
          }
        },
        async return() {
          finished = true;
          try { await reader.cancel(); } catch { }
          release();
          return { value: undefined as unknown as string, done: true };
        },
      };
    },
  };
}