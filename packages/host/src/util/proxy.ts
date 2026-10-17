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
  if (idx === -1) return undefined;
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
function headerPairsToBuffers(headers: [string, string][]): Buffer[] {
  const out: Buffer[] = [];
  for (const [k, v] of headers) out.push(Buffer.from(k, "latin1"), Buffer.from(v, "latin1"));
  return out;
}
async function collectBody(body: unknown): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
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
  private proxy: URL;
  private destroyed = false;
  constructor(proxyUrl: string) {
    this.proxy = new URL(proxyUrl);
  }
  get closed(): boolean {
    return this.destroyed;
  }
  close(): void {
    this.destroyed = true;
  }
  destroy(): void {
    this.destroyed = true;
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
    const scheme = this.proxy.protocol.toLowerCase();
    if (scheme === "http:" || scheme === "https:") this.connectHttp(target, opts, handler);
    else if (scheme === "socks5:" || scheme === "socks5h:") this.connectSocks(target, opts, handler);
    else handler.onError(new Error(`unsupported proxy scheme '${this.proxy.protocol}'`));
    return true;
  }
  private fail(handler: DispatchHandler, socket: net.Socket | undefined, err: Error): void {
    try {
      socket?.destroy();
    } catch { }
    handler.onError(err);
  }
  private proxyAuth(): [string, string] | undefined {
    if (!this.proxy.username) return undefined;
    return [`Proxy-Authorization`, `Basic ${Buffer.from(`${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`).toString("base64")}`];
  }
  private connectHttp(target: URL, opts: DispatchOpts, handler: DispatchHandler): void {
    const self = this;
    const proxyPort = Number(this.proxy.port) || (this.proxy.protocol === "https:" ? 443 : 80);
    const openSocket = (): net.Socket => {
      if (this.proxy.protocol === "https:") {
        return tls.connect({ host: this.proxy.hostname, port: proxyPort, servername: this.proxy.hostname });
      }
      return net.connect({ host: this.proxy.hostname, port: proxyPort });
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
    let settled = false;
    const timeoutMs = opts.headersTimeout ?? 30_000;
    socket.setTimeout(timeoutMs);
    socket.on("timeout", () => {
      if (!settled) {
        settled = true;
        this.fail(handler, socket, new Error("proxy connect timed out"));
      }
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        this.fail(handler, undefined, err);
      }
    });
    if (opts.signal) {
      if (opts.signal.aborted) {
        settled = true;
        socket.destroy();
        handler.onError(new DOMException("The operation was aborted.", "AbortError"));
        return;
      }
      opts.signal.addEventListener("abort", () => {
        if (!settled) {
          settled = true;
          socket.destroy();
          handler.onError(new DOMException("The operation was aborted.", "AbortError"));
        }
      }, { once: true });
    }
    socket.on("data", function onHandshake(chunk: Buffer) {
      if (settled) return;
      buf = Buffer.concat([buf, chunk]);
      const block = readBlock(buf);
      if (!block) return;
      const { code } = parseStatus(block.head);
      if (code !== 200) {
        settled = true;
        self.fail(handler, socket, new Error(`proxy CONNECT failed (${code})`));
        return;
      }
      settled = true;
      socket.removeListener("data", onHandshake);
      socket.setTimeout(opts.bodyTimeout ?? 60_000);
      const stream = target.protocol === "https:"
        ? tls.connect({ socket, servername: targetHost })
        : socket;
      if (target.protocol === "https:") {
        stream.on("error", (err) => self.fail(handler, undefined, err));
        stream.on("timeout", () => self.fail(handler, stream as net.Socket, new Error("proxy tunnel timed out")));
      }
      self.sendRequest(stream, target, opts, handler, block.rest);
    });
    socket.on("close", () => {
      if (!settled) {
        settled = true;
        handler.onError(new Error("proxy connection closed"));
      }
    });
    socket.write(req);
  }
  private connectSocks(target: URL, opts: DispatchOpts, handler: DispatchHandler): void {
    const self = this;
    const proxyPort = Number(this.proxy.port) || 1080;
    let socket: net.Socket;
    try {
      socket = net.connect({ host: this.proxy.hostname, port: proxyPort });
    } catch (e) {
      handler.onError(e as Error);
      return;
    }
    const targetHost = target.hostname;
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
    const hasAuth = !!this.proxy.username;
    let stage = 0;
    let buf = Buffer.alloc(0);
    let settled = false;
    socket.setTimeout(opts.headersTimeout ?? 30_000);
    socket.on("timeout", () => {
      if (!settled) {
        settled = true;
        this.fail(handler, socket, new Error("proxy connect timed out"));
      }
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        this.fail(handler, undefined, err);
      }
    });
    if (opts.signal) {
      if (opts.signal.aborted) {
        settled = true;
        socket.destroy();
        handler.onError(new DOMException("The operation was aborted.", "AbortError"));
        return;
      }
      opts.signal.addEventListener("abort", () => {
        if (!settled) {
          settled = true;
          socket.destroy();
          handler.onError(new DOMException("The operation was aborted.", "AbortError"));
        }
      }, { once: true });
    }
    const greet = Buffer.from([0x05, 0x01, hasAuth ? 0x02 : 0x00]);
    socket.on("data", function onHandshake(chunk: Buffer) {
      if (settled) return;
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05) {
          settled = true;
          self.fail(handler, socket, new Error("bad SOCKS5 greeting reply"));
          return;
        }
        buf = buf.subarray(2);
        if (buf.length) {
          settled = true;
          self.fail(handler, socket, new Error("bad SOCKS5 greeting reply"));
          return;
        }
        if (hasAuth) {
          const user = Buffer.from(decodeURIComponent(self.proxy.username));
          const pass = Buffer.from(decodeURIComponent(self.proxy.password));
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
          settled = true;
          self.fail(handler, socket, new Error("SOCKS5 auth failed"));
          return;
        }
        buf = Buffer.alloc(0);
        stage = 2;
        socket.write(self.socksRequest(targetHost, targetPort));
        return;
      }
      if (buf.length < 4) return;
      if (buf[0] !== 0x05 || buf[1] !== 0x00) {
        settled = true;
        self.fail(handler, socket, new Error(`SOCKS5 connect failed (${buf[1] ?? "?"} )`));
        return;
      }
      const atyp = buf[3];
      const need = atyp === 0x01 ? 10 : atyp === 0x04 ? 22 : buf.length >= 5 ? 7 + buf[4] : Number.MAX_SAFE_INTEGER;
      if (buf.length < need) return;
      const rest = buf.subarray(need);
      settled = true;
      socket.removeListener("data", onHandshake);
      socket.setTimeout(opts.bodyTimeout ?? 60_000);
      const stream = target.protocol === "https:"
        ? tls.connect({ socket, servername: targetHost })
        : socket;
      if (target.protocol === "https:") {
        stream.on("error", (err) => self.fail(handler, undefined, err));
        stream.on("timeout", () => self.fail(handler, stream as net.Socket, new Error("proxy tunnel timed out")));
      }
      self.sendRequest(stream, target, opts, handler, rest);
    });
    socket.on("close", () => {
      if (!settled) {
        settled = true;
        handler.onError(new Error("proxy connection closed"));
      }
    });
    socket.write(greet);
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
      try {
        const bodyBuf = await collectBody(opts.body);
        if (this.destroyed) return;
        const method = (opts.method ?? "GET").toUpperCase();
        const path = `${target.pathname || "/"}${target.search || ""}`;
        const headers = headersToPairs(opts.headers).filter(([k]) => !["host", "connection", "content-length"].includes(k.toLowerCase()));
        const head = [`${method} ${path} HTTP/1.1`, `Host: ${target.host}`, "Connection: close", ...(bodyBuf ? [`Content-Length: ${bodyBuf.length}`] : []), ...headers.map(([k, v]) => `${k}: ${v}`), "", ""].join("\r\n");
        handler.onResponseStarted();
        this.pumpResponse(stream, opts, handler, prefix, Buffer.concat([Buffer.from(head, "latin1"), ...(bodyBuf ? [bodyBuf] : [])]), true);
      } catch (e) {
        this.fail(handler, stream as net.Socket, e as Error);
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
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (!headersDone) {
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
          contentLength = len !== undefined ? Number(len) : undefined;
          chunked = (lower.get("transfer-encoding") ?? "").toLowerCase().includes("chunked");
          noBody = statusCode === 204 || statusCode === 304 || (opts.method ?? "GET").toUpperCase() === "HEAD";
          headersDone = true;
          buf = block.rest;
          if (handler.onHeaders(statusCode, headerPairsToBuffers(parsed.headers), () => undefined, statusText) === false) {
            stream.destroy();
            return;
          }
          if (noBody) {
            handler.onComplete([]);
            stream.destroy();
            return;
          }
          if (contentLength === 0 && !chunked) {
            handler.onComplete([]);
            stream.destroy();
            return;
          }
          continue;
        }
        if (chunked) {
          if (chunkLeft === -1) {
            const eol = buf.indexOf("\r\n");
            if (eol === -1) return;
            chunkLeft = parseInt(buf.subarray(0, eol).toString("ascii").split(";")[0].trim(), 16);
            if (!Number.isFinite(chunkLeft) || chunkLeft < 0) {
              handler.onError(new Error("bad chunked encoding"));
              stream.destroy();
              return;
            }
            buf = buf.subarray(eol + 2);
            if (chunkLeft === 0) {
              handler.onComplete([]);
              stream.destroy();
              return;
            }
          }
          if (buf.length < chunkLeft + 2) return;
          const piece = buf.subarray(0, chunkLeft);
          buf = buf.subarray(chunkLeft + 2);
          if (piece.length && handler.onData(piece) === false) return;
          chunkLeft = -1;
          continue;
        }
        if (contentLength !== undefined) {
          if (buf.length === 0) return;
          const want = contentLength;
          const piece = buf.subarray(0, Math.min(want, buf.length));
          contentLength -= piece.length;
          buf = buf.subarray(piece.length);
          if (piece.length && handler.onData(piece) === false) return;
          if (contentLength <= 0) {
            handler.onComplete([]);
            stream.destroy();
            return;
          }
          continue;
        }
        if (buf.length) {
          const piece = buf;
          buf = Buffer.alloc(0);
          if (handler.onData(piece) === false) return;
        } else {
          return;
        }
      }
    };
    stream.on("data", onData);
    stream.on("end", () => {
      if (headersDone && !chunked && contentLength === undefined) handler.onComplete([]);
      else if (!headersDone) handler.onError(new Error("proxy tunnel closed before response"));
    });
    stream.on("error", (err) => handler.onError(err));
    if (writeFirst && pending) stream.write(pending);
    else if (buf.length) onData(Buffer.alloc(0));
  }
}
export function makeProxyDispatcher(proxyUrl: string): unknown {
  try {
    const scheme = new URL(proxyUrl).protocol.toLowerCase();
    if (scheme !== "http:" && scheme !== "https:" && scheme !== "socks5:" && scheme !== "socks5h:") return undefined;
    return new TunnelDispatcher(proxyUrl);
  } catch {
    return undefined;
  }
}