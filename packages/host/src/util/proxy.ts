import * as net from "node:net";
import * as tls from "node:tls";
interface DispatchHandler {
  onConnect(abort: () => void): void;
  onResponseStarted(): void;
  onHeaders(statusCode: number, headers: Buffer[], resume: () => void, statusText: string): boolean;
  onData(chunk: Buffer): boolean;
  onComplete(trailers: Buffer[]): void;
  onError(err: Error): void;
}
interface DispatchOpts {
  origin?: string | URL;
  path?: string;
  method?: string;
  headers?: Record<string, string | string[]> | string[];
  body?: unknown;
  signal?: AbortSignal;
  headersTimeout?: number;
  bodyTimeout?: number;
}
function headersToPairs(headers: DispatchOpts["headers"]): [string, string][] {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    const out: [string, string][] = [];
    for (let i = 0; i + 1 < headers.length; i += 2) out.push([String(headers[i]), String(headers[i + 1])]);
    return out;
  }
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) for (const item of v) out.push([k, String(item)]);
    else if (v !== undefined) out.push([k, String(v)]);
  }
  return out;
}
function readBlock(buf: Buffer): { head: Buffer; rest: Buffer } | undefined {
  const idx = buf.indexOf("\r\n\r\n");
  if (idx === -1) return;
  return { head: buf.subarray(0, idx), rest: buf.subarray(idx + 4) };
}
function parseStatus(head: Buffer): { code: number; text: string; headers: [string, string][] } {
  const lines = head.toString("latin1").split("\r\n");
  const [version, code, ...rest] = (lines[0] ?? "").split(" ");
  void version;
  const headers: [string, string][] = [];
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(":");
    if (idx !== -1) headers.push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()]);
  }
  return { code: Number(code) || 0, text: rest.join(" "), headers };
}
function abortError(): Error {
  return new DOMException("The operation was aborted.", "AbortError");
}
function onAbort(signal: AbortSignal | undefined, cb: () => void): boolean {
  if (!signal) return false;
  if (signal.aborted) {
    cb();
    return true;
  }
  signal.addEventListener("abort", cb, { once: true });
  return false;
}
function failSocket(handler: DispatchHandler, socket: net.Socket | undefined, err: Error): void {
  try {
    socket?.destroy();
  } catch { }
  handler.onError(err);
}
interface Handshake {
  settled: boolean;
}
function watchHandshake(socket: net.Socket, opts: DispatchOpts, handler: DispatchHandler, state: Handshake): void {
  socket.setTimeout(opts.headersTimeout ?? 30_000);
  socket.on("timeout", () => {
    if (!state.settled) {
      state.settled = true;
      failSocket(handler, socket, new Error("proxy connect timed out"));
    }
  });
  socket.on("error", (err) => {
    if (!state.settled) {
      state.settled = true;
      failSocket(handler, undefined, err);
    }
  });
  let fire: (() => void) | undefined;
  if (opts.signal) {
    fire = (): void => {
      if (!state.settled) {
        state.settled = true;
        socket.destroy();
        handler.onError(abortError());
      }
    };
    if (onAbort(opts.signal, fire)) state.settled = true;
  }
  socket.on("close", () => {
    if (fire) opts.signal?.removeEventListener("abort", fire);
    if (!state.settled) {
      state.settled = true;
      handler.onError(new Error("proxy connection closed"));
    }
  });
}
const MAX_RESPONSE_HEADER_BYTES = 64 * 1024;
const MAX_CHUNK_LINE_BYTES = 4096;
const MAX_PAUSED_BUFFER_BYTES = 1024 * 1024;
function tlsServername(hostname: string): string | undefined {
  const bare = hostname.replace(/^\[|\]$/g, "");
  return net.isIP(bare) ? undefined : bare;
}
function bareHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}
function headerPairsToBuffers(headers: [string, string][]): Buffer[] {
  const out: Buffer[] = [];
  for (const [k, v] of headers) out.push(Buffer.from(k, "latin1"), Buffer.from(v, "latin1"));
  return out;
}
async function collectBody(body: unknown): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof (body as Blob).arrayBuffer === "function") return Buffer.from(await (body as Blob).arrayBuffer());
  const chunks: Buffer[] = [];
  if (typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === "function") {
    for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }
  throw new Error("proxy transport: unsupported body type");
}
class TunnelDispatcher {
  private proxy: URL | undefined;
  private destroyed = false;
  private ciphers: string | undefined;
  constructor(proxyUrl: string | undefined, options?: { ciphers?: string }) {
    this.proxy = proxyUrl ? new URL(proxyUrl) : undefined;
    this.ciphers = options?.ciphers;
  }
  get closed(): boolean {
    return this.destroyed;
  }
  close(): void {
    this.destroyed = true;
  }
  destroy(): void {
    this.close();
  }
  dispatch(opts: DispatchOpts, handler: DispatchHandler): boolean {
    if (this.destroyed) {
      handler.onError(new Error("dispatcher destroyed"));
      return false;
    }
    const origin = String(opts.origin ?? "");
    let target: URL;
    try {
      target = new URL(opts.path ?? "/", origin);
    } catch (e) {
      handler.onError(e as Error);
      return false;
    }
    handler.onConnect(() => undefined);
    const proxy = this.proxy;
    if (!proxy) {
      this.connectDirect(target, opts, handler);
      return true;
    }
    const scheme = proxy.protocol.toLowerCase();
    if (scheme === "http:" || scheme === "https:") this.connectHttp(target, opts, handler);
    else if (scheme === "socks5:" || scheme === "socks5h:") this.connectSocks(target, opts, handler);
    else handler.onError(new Error(`unsupported proxy scheme '${proxy.protocol}'`));
    return true;
  }
  private fail(handler: DispatchHandler, socket: net.Socket | undefined, err: Error): void {
    try {
      socket?.destroy();
    } catch { }
    handler.onError(err);
  }
  private proxyAuth(): [string, string] | undefined {
    const proxy = this.proxy;
    if (!proxy || !proxy.username) return;
    return [`Proxy-Authorization`, `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`];
  }
  private connectDirect(target: URL, opts: DispatchOpts, handler: DispatchHandler): void {
    const self = this;
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const host = bareHostname(target.hostname);
    const tlsName = tlsServername(target.hostname);
    let socket: net.Socket;
    try {
      socket = target.protocol === "https:"
        ? tls.connect({ host, port: targetPort, ...(tlsName ? { servername: tlsName } : {}), ...(this.ciphers ? { ciphers: this.ciphers } : {}) })
        : net.connect({ host, port: targetPort });
    } catch (e) {
      handler.onError(e as Error);
      return;
    }
    const hs: Handshake = { settled: false };
    watchHandshake(socket, opts, handler, hs);
    if (hs.settled) return;
    const onConnected = (): void => {
      if (hs.settled) return;
      hs.settled = true;
      socket.setTimeout(opts.bodyTimeout ?? 60_000);
      self.sendRequest(socket, target, opts, handler, Buffer.alloc(0));
    };
    if (target.protocol === "https:") socket.once("secureConnect", onConnected);
    else socket.once("connect", onConnected);
  }
  private connectHttp(target: URL, opts: DispatchOpts, handler: DispatchHandler): void {
    const self = this;
    const proxy = this.proxy;
    if (!proxy) {
      handler.onError(new Error("proxy not configured"));
      return;
    }
    const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
    const proxyHost = bareHostname(proxy.hostname);
    const proxyTlsName = tlsServername(proxy.hostname);
    const openSocket = (): net.Socket => {
      if (proxy.protocol === "https:") {
        return tls.connect({ host: proxyHost, port: proxyPort, ...(proxyTlsName ? { servername: proxyTlsName } : {}) });
      }
      return net.connect({ host: proxyHost, port: proxyPort });
    };
    let socket: net.Socket;
    try {
      socket = openSocket();
    } catch (e) {
      handler.onError(e as Error);
      return;
    }
    const targetHost = target.hostname;
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const auth = this.proxyAuth();
    const req = [`CONNECT ${targetHost}:${targetPort} HTTP/1.1`, `Host: ${targetHost}:${targetPort}`, ...(auth ? [`${auth[0]}: ${auth[1]}`] : []), "Connection: keep-alive", "", ""].join("\r\n");
    let buf = Buffer.alloc(0);
    const hs: Handshake = { settled: false };
    watchHandshake(socket, opts, handler, hs);
    if (hs.settled) return;
    socket.on("data", function onHandshake(chunk: Buffer) {
      if (hs.settled) return;
      buf = Buffer.concat([buf, chunk]);
      const block = readBlock(buf);
      if (!block) return;
      const { code } = parseStatus(block.head);
      if (code !== 200) {
        hs.settled = true;
        self.fail(handler, socket, new Error(`proxy CONNECT failed (${code})`));
        return;
      }
      hs.settled = true;
      socket.removeListener("data", onHandshake);
      socket.setTimeout(opts.bodyTimeout ?? 60_000);
      self.tunnel(socket, target, opts, handler, block.rest);
    });
    socket.write(req);
  }
  private connectSocks(target: URL, opts: DispatchOpts, handler: DispatchHandler): void {
    const self = this;
    const proxy = this.proxy;
    if (!proxy) {
      handler.onError(new Error("proxy not configured"));
      return;
    }
    const proxyPort = Number(proxy.port) || 1080;
    let socket: net.Socket;
    try {
      socket = net.connect({ host: bareHostname(proxy.hostname), port: proxyPort });
    } catch (e) {
      handler.onError(e as Error);
      return;
    }
    const targetHost = bareHostname(target.hostname);
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const hasAuth = !!proxy.username;
    let stage = 0;
    let buf = Buffer.alloc(0);
    const hs: Handshake = { settled: false };
    watchHandshake(socket, opts, handler, hs);
    if (hs.settled) return;
    const greet = Buffer.from([0x05, 0x01, hasAuth ? 0x02 : 0x00]);
    const fail = (err: Error): void => {
      hs.settled = true;
      self.fail(handler, socket, err);
    };
    socket.on("data", function onHandshake(chunk: Buffer) {
      if (hs.settled) return;
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05 || buf.subarray(2).length > 0) {
          fail(new Error("bad SOCKS5 greeting reply"));
          return;
        }
        if (buf[1] !== (hasAuth ? 0x02 : 0x00)) {
          fail(new Error("SOCKS5 proxy rejected authentication method"));
          return;
        }
        buf = buf.subarray(2);
        if (hasAuth) {
          const user = Buffer.from(decodeURIComponent(proxy.username));
          const pass = Buffer.from(decodeURIComponent(proxy.password));
          socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
          stage = 1;
          return;
        }
        stage = 2;
        socket.write(self.socksRequest(targetHost, targetPort));
        return;
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        if (buf[0] !== 0x01 || buf[1] !== 0x00) {
          fail(new Error("SOCKS5 auth failed"));
          return;
        }
        buf = buf.subarray(2);
        stage = 2;
        socket.write(self.socksRequest(targetHost, targetPort));
        return;
      }
      if (buf.length < 4) return;
      if (buf[0] !== 0x05 || buf[1] !== 0x00) {
        fail(new Error(`SOCKS5 connect failed (${buf[1] ?? "?"} )`));
        return;
      }
      const atyp = buf[3];
      if (atyp !== 0x01 && atyp !== 0x03 && atyp !== 0x04) {
        fail(new Error(`SOCKS5 unsupported address type (${atyp})`));
        return;
      }
      const need = atyp === 0x01 ? 10 : atyp === 0x04 ? 22 : buf.length >= 5 ? 7 + buf[4] : Number.MAX_SAFE_INTEGER;
      if (buf.length < need) return;
      const rest = buf.subarray(need);
      hs.settled = true;
      socket.removeListener("data", onHandshake);
      socket.setTimeout(opts.bodyTimeout ?? 60_000);
      self.tunnel(socket, target, opts, handler, rest);
    });
    socket.write(greet);
  }
  private tunnel(socket: net.Socket, target: URL, opts: DispatchOpts, handler: DispatchHandler, prefix: Buffer): void {
    if (target.protocol !== "https:") {
      this.sendRequest(socket, target, opts, handler, prefix);
      return;
    }
    const tlsName = tlsServername(target.hostname);
    const stream = tls.connect({ socket, ...(tlsName ? { servername: tlsName } : {}), ...(this.ciphers ? { ciphers: this.ciphers } : {}) });
    this.sendRequest(stream, target, opts, handler, prefix);
  }
  private socksRequest(host: string, port: number): Buffer {
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(port);
    if (net.isIP(host) === 4) {
      const parts = host.split(".").map(Number);
      return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01]), Buffer.from(parts), portBuf]);
    }
    if (net.isIP(host) === 6) {
      const halves = host.split("::");
      const head = halves[0] ? halves[0].split(":") : [];
      const tail = halves[1] ? halves[1].split(":") : [];
      const fill = new Array(Math.max(0, 8 - head.length - tail.length)).fill("0");
      const groups = [...head, ...fill, ...tail].slice(0, 8);
      const bytes = Buffer.alloc(16);
      groups.forEach((g, i) => bytes.writeUInt16BE(parseInt(g || "0", 16), i * 2));
      return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x04]), bytes, portBuf]);
    }
    const name = Buffer.from(host);
    return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]), name, portBuf]);
  }
  private sendRequest(stream: net.Socket | tls.TLSSocket, target: URL, opts: DispatchOpts, handler: DispatchHandler, prefix: Buffer): void {
    void (async () => {
      let earlyFailed = false;
      const onEarlyError = (err: Error): void => {
        if (earlyFailed) return;
        earlyFailed = true;
        this.fail(handler, stream as net.Socket, err);
      };
      stream.on("error", onEarlyError);
      try {
        const bodyBuf = await collectBody(opts.body);
        if (earlyFailed) return;
        stream.removeListener("error", onEarlyError);
        if (this.destroyed) {
          handler.onError(new Error("dispatcher destroyed"));
          stream.destroy();
          return;
        }
        const method = (opts.method ?? "GET").toUpperCase();
        const path = `${target.pathname || "/"}${target.search || ""}`;
        const headers = headersToPairs(opts.headers).filter(([k]) => !["host", "connection", "content-length", "transfer-encoding"].includes(k.toLowerCase()));
        const head = [`${method} ${path} HTTP/1.1`, `Host: ${target.host}`, "Connection: close", ...(bodyBuf ? [`Content-Length: ${bodyBuf.length}`] : []), ...headers.map(([k, v]) => `${k}: ${v}`), "", ""].join("\r\n");
        handler.onResponseStarted();
        this.pumpResponse(stream, opts, handler, prefix, Buffer.concat([Buffer.from(head, "latin1"), ...(bodyBuf ? [bodyBuf] : [])]), true);
      } catch (e) {
        if (!earlyFailed) this.fail(handler, stream as net.Socket, e as Error);
      }
    })();
  }
  private pumpResponse(stream: net.Socket | tls.TLSSocket, opts: DispatchOpts, handler: DispatchHandler, first: Buffer, pending?: Buffer, writeFirst?: boolean): void {
    let buf = first;
    let headersDone = false;
    let statusCode = 0;
    let statusText = "";
    let contentLength: number | undefined;
    let chunked = false;
    let noBody = false;
    let chunkLeft = -1;
    let finished = false;
    let paused = false;
    let processing = false;
    let onAbortListener: (() => void) | undefined;
    const detachSignals = (): void => {
      if (onAbortListener) opts.signal?.removeEventListener("abort", onAbortListener);
      onAbortListener = undefined;
    };
    const fail = (err: Error): void => {
      if (finished) return;
      finished = true;
      detachSignals();
      handler.onError(err);
      stream.destroy();
    };
    const complete = (): void => {
      if (finished) return;
      finished = true;
      detachSignals();
      handler.onComplete([]);
      stream.destroy();
    };
    const pauseForBackpressure = (): void => {
      paused = true;
      stream.setTimeout(0);
      stream.pause();
    };
    const resume = (): void => {
      if (finished || !paused) return;
      paused = false;
      if (!processing) processBuffer();
      if (!finished && !paused) {
        stream.setTimeout(opts.bodyTimeout ?? 60_000);
        stream.resume();
      }
    };
    if (opts.signal?.aborted) {
      fail(abortError());
      return;
    }
    function processBuffer(): void {
      if (finished || paused || processing) return;
      processing = true;
      try {
        while (true) {
          if (!headersDone) {
            if (buf.length > MAX_RESPONSE_HEADER_BYTES) {
              fail(new Error("Proxy response headers exceed size limit"));
              return;
            }
            const block = readBlock(buf);
            if (!block) return;
            const parsed = parseStatus(block.head);
            if (parsed.code >= 100 && parsed.code < 200) {
              buf = block.rest;
              continue;
            }
            statusCode = parsed.code;
            statusText = parsed.text;
            const lower = new Map(parsed.headers.map(([k, v]) => [k.toLowerCase(), v]));
            const len = lower.get("content-length");
            if (len !== undefined) {
              const trimmed = len.trim();
              const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
              if (!Number.isSafeInteger(n)) {
                fail(new Error("Invalid Content-Length header in proxy response"));
                return;
              }
              contentLength = n;
            }
            chunked = (lower.get("transfer-encoding") ?? "").toLowerCase().includes("chunked");
            noBody = statusCode === 204 || statusCode === 304 || (opts.method ?? "GET").toUpperCase() === "HEAD";
            headersDone = true;
            buf = block.rest;
            if (!handler.onHeaders(statusCode, headerPairsToBuffers(parsed.headers), resume, statusText)) {
              finished = true;
              detachSignals();
              stream.destroy();
              return;
            }
            if (noBody) {
              complete();
              return;
            }
            if (contentLength === 0 && !chunked) {
              complete();
              return;
            }
            continue;
          }
          if (chunked) {
            if (chunkLeft === -1) {
              const eol = buf.indexOf("\r\n");
              if (eol === -1) {
                if (buf.length > MAX_CHUNK_LINE_BYTES) fail(new Error("Proxy response chunk header too large"));
                return;
              }
              if (eol > MAX_CHUNK_LINE_BYTES) {
                fail(new Error("Proxy response chunk header too large"));
                return;
              }
              chunkLeft = parseInt(buf.subarray(0, eol).toString("ascii").split(";")[0].trim(), 16);
              if (!Number.isFinite(chunkLeft) || chunkLeft < 0) {
                fail(new Error("bad chunked encoding"));
                return;
              }
              buf = buf.subarray(eol + 2);
              if (chunkLeft === 0) {
                complete();
                return;
              }
            }
            if (buf.length < chunkLeft + 2) return;
            const piece = buf.subarray(0, chunkLeft);
            buf = buf.subarray(chunkLeft + 2);
            if (piece.length && !handler.onData(piece)) {
              pauseForBackpressure();
              return;
            }
            chunkLeft = -1;
            continue;
          }
          if (contentLength !== undefined) {
            if (buf.length === 0) return;
            const piece = buf.subarray(0, Math.min(contentLength, buf.length));
            contentLength -= piece.length;
            buf = buf.subarray(piece.length);
            if (piece.length && !handler.onData(piece)) {
              pauseForBackpressure();
              return;
            }
            if (contentLength <= 0) {
              complete();
              return;
            }
            continue;
          }
          if (buf.length) {
            const piece = buf;
            buf = Buffer.alloc(0);
            if (!handler.onData(piece)) {
              pauseForBackpressure();
              return;
            }
          } else {
            return;
          }
        }
      } catch (e) {
        fail(e as Error);
      } finally {
        processing = false;
      }
    }
    stream.on("data", (chunk: Buffer) => {
      if (finished) return;
      if (paused && buf.length + chunk.length > MAX_PAUSED_BUFFER_BYTES) {
        fail(new Error("Proxy response buffer limit exceeded"));
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      if (!paused) processBuffer();
    });
    stream.on("end", () => {
      if (finished) return;
      if (!headersDone) {
        fail(new Error("proxy tunnel closed before response"));
      } else if (chunked || contentLength !== undefined) {
        fail(new Error("proxy response ended before completion"));
      } else {
        complete();
      }
    });
    stream.on("error", (err) => fail(err));
    stream.setTimeout(opts.bodyTimeout ?? 60_000);
    stream.on("timeout", () => fail(new Error("proxy response timed out")));
    if (opts.signal) {
      onAbortListener = () => fail(abortError());
      opts.signal.addEventListener("abort", onAbortListener, { once: true });
    }
    if (writeFirst && pending) stream.write(pending);
    if (buf.length) processBuffer();
  }
}
export function makeProxyDispatcher(proxyUrl: string | undefined, options?: { ciphers?: string }): unknown {
  if (!proxyUrl) return new TunnelDispatcher(undefined, options);
  try {
    const scheme = new URL(proxyUrl).protocol.toLowerCase();
    if (scheme !== "http:" && scheme !== "https:" && scheme !== "socks5:" && scheme !== "socks5h:") return;
    return new TunnelDispatcher(proxyUrl, options);
  } catch {
    return;
  }
}