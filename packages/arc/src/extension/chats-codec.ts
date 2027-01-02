import { deflateSync, inflateSync } from "node:zlib";
import { aesGcmEncrypt, aesGcmDecrypt } from "@arc/host/util/crypto";
import type { ChatMeta, ChatSnapshot, ChatMessage, Role, ModelTier, TurnStatRecord } from "@arc/host";
export const CHATS_FILE_NAME = "arc.chats.arcx";
const MAGIC = Buffer.from("ARCX1", "ascii");
const FORMAT_VERSION = 6;
const MAX_INFLATED_BYTES = 32 * 1024 * 1024;
const MAX_STRING_BYTES = 64 * 1024 * 1024;
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_INFLATED_BYTES = 512 * 1024 * 1024;
function safeInflate(compressed: Buffer): Buffer {
  if (compressed.length > 16 * 1024 * 1024) throw new Error("compressed block too large");
  const out = inflateSync(compressed, { maxOutputLength: MAX_INFLATED_BYTES } as unknown as object);
  if (out.length > MAX_INFLATED_BYTES) throw new Error("decompressed block too large");
  return out as Buffer;
}
function safeInflateGlobal(compressed: Buffer): Buffer {
  if (compressed.length > MAX_TOTAL_INFLATED_BYTES) throw new Error("compressed block too large");
  const out = inflateSync(compressed, { maxOutputLength: MAX_TOTAL_INFLATED_BYTES } as unknown as object);
  if (out.length > MAX_TOTAL_INFLATED_BYTES) throw new Error("decompressed block too large");
  return out as Buffer;
}
function assertKeyLength(key: Buffer, what: string): void {
  if (key.length !== 32) throw new Error(`${what}: bad key length (expected 32 bytes, got ${key.length})`);
}
const decodeWarnings: string[] = [];
export function getLastDecodeWarnings(): string[] {
  return [...decodeWarnings];
}
const ROLE_INDEX: Record<Role, number> = { system: 0, user: 1, assistant: 2, tool: 3, developer: 4 };
const ROLE_NAMES: Role[] = ["system", "user", "assistant", "tool", "developer"];
const TIER_INDEX: Record<ModelTier, number> = { max: 0, high: 1, medium: 2, low: 3 };
const TIER_NAMES: ModelTier[] = ["max", "high", "medium", "low"];
function varint(n: number): number[] {
  const out: number[] = [];
  let v = Math.floor(n);
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
  out.push(v);
  return out;
}
function readVarint(buf: Buffer, off: { o: number }): number {
  let result = 0;
  let mult = 1;
  for (let i = 0; i < 8; i++) {
    if (off.o >= buf.length) throw new Error("ARCX: truncated varint");
    const b = buf[off.o++]!;
    result += (b & 0x7f) * mult;
    if (result > Number.MAX_SAFE_INTEGER) throw new Error("ARCX: varint overflow");
    if (!(b & 0x80)) return result;
    mult *= 128;
  }
  throw new Error("ARCX: varint too long");
}
class Writer {
  private parts: Buffer[] = [];
  str(s: string): void {
    const b = Buffer.from(s, "utf8");
    if (b.length > MAX_STRING_BYTES) throw new Error("ARCX: string too long on encode");
    this.parts.push(Buffer.from(varint(b.length)), b);
  }
  u8(v: number): void { this.parts.push(Buffer.from([v & 0xff])); }
  varint(v: number): void {
    if (!Number.isInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) throw new Error("ARCX: bad varint on encode");
    this.parts.push(Buffer.from(varint(v)));
  }
  f64(v: number): void {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(Number.isFinite(v) ? v : 0);
    this.parts.push(b);
  }
  raw(b: Buffer): void { this.parts.push(b); }
  build(): Buffer { return Buffer.concat(this.parts); }
}
class Reader {
  constructor(private buf: Buffer, private off: { o: number }) {}
  u8(): number { if (this.off.o >= this.buf.length) throw new Error("ARCX: truncated"); return this.buf[this.off.o++]!; }
  varint(): number { return readVarint(this.buf, this.off); }
  f64(): number {
    if (this.off.o + 8 > this.buf.length) throw new Error("ARCX: truncated f64");
    const v = this.buf.readDoubleLE(this.off.o);
    this.off.o += 8;
    return v;
  }
  f64Finite(): number {
    const v = this.f64();
    if (!Number.isFinite(v)) throw new Error("ARCX: non-finite f64");
    return v;
  }
  str(): string {
    const len = this.varint();
    if (!Number.isInteger(len) || len < 0) throw new Error("ARCX: bad string length");
    if (len > MAX_STRING_BYTES) throw new Error("ARCX: string too long");
    if (this.off.o + len > this.buf.length) throw new Error("ARCX: truncated string");
    const s = this.buf.toString("utf8", this.off.o, this.off.o + len);
    this.off.o += len;
    return s;
  }
  bytes(len: number): Buffer {
    if (!Number.isInteger(len) || len < 0) throw new Error("ARCX: bad frame length");
    if (len > MAX_FRAME_BYTES) throw new Error("ARCX: frame too large");
    if (this.off.o + len > this.buf.length) throw new Error("ARCX: truncated frame");
    const b = this.buf.subarray(this.off.o, this.off.o + len);
    this.off.o += len;
    return b;
  }
  done(): void { if (this.off.o !== this.buf.length) throw new Error("ARCX: trailing bytes"); }
  remaining(): number { return this.buf.length - this.off.o; }
}
function assertPlausibleCount(n: number, remaining: number, what: string): void {
  if (!Number.isInteger(n) || n < 0) throw new Error(`ARCX: bad ${what} count`);
  if (n > remaining) throw new Error(`ARCX: corrupt ${what} count`);
}
function encodeMessage(w: Writer, m: ChatMessage): void {
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
  w.str(m.id);
  w.u8(ROLE_INDEX[m.role] ?? 1);
  w.varint(m.ts);
  w.str(content);
  let flags = 0;
  if (m.thinking !== undefined) flags |= 1;
  if (m.toolCallId !== undefined) flags |= 2;
  if (m.toolCalls?.length) flags |= 4;
  if (m.meta && typeof m.meta.modelId === "string" && typeof m.meta.providerId === "string") flags |= 8;
  if (m.images?.length) flags |= 16;
  if (m.noCompact) flags |= 32;
  w.u8(flags);
  if (flags & 1) w.str(m.thinking!);
  if (flags & 2) w.str(m.toolCallId!);
  if (flags & 4) {
    w.varint(m.toolCalls!.length);
    for (const tc of m.toolCalls!) {
      w.str(tc.id);
      w.str(tc.name);
      w.str(JSON.stringify(tc.args ?? {}));
    }
  }
  if (flags & 8) {
    w.str(m.meta!.modelId);
    w.str(m.meta!.providerId);
    w.u8(TIER_INDEX[m.meta!.tier] ?? 1);
  }
  if (flags & 16) {
    w.varint(m.images!.length);
    for (const img of m.images!) {
      w.str(img.type);
      w.str(img.image_url.url);
    }
  }
}
function decodeMessage(r: Reader): ChatMessage {
  const id = r.str();
  const role = ROLE_NAMES[r.u8()] ?? "user";
  const ts = r.varint();
  if (ts < 0) throw new Error("ARCX: bad message timestamp");
  const content = r.str();
  const flags = r.u8();
  if (flags & 0xc0) throw new Error("ARCX: bad message flags");
  const m: ChatMessage = { id, role, content, ts };
  if (flags & 1) m.thinking = r.str();
  if (flags & 2) m.toolCallId = r.str();
  if (flags & 4) {
    const n = r.varint();
    assertPlausibleCount(n, r.remaining(), "tool-call");
    m.toolCalls = [];
    for (let i = 0; i < n; i++) {
      const id = r.str();
      const name = r.str();
      const rawArgs = r.str();
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(rawArgs) as Record<string, unknown>;
      } catch {
        throw new Error("ARCX: bad tool-call args JSON");
      }
      if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("ARCX: bad tool-call args shape");
      m.toolCalls.push({ id, name, args });
    }
  }
  if (flags & 8) {
    m.meta = { modelId: r.str(), providerId: r.str(), tier: TIER_NAMES[r.u8()] ?? "high" };
  }
  if (flags & 16) {
    const n = r.varint();
    assertPlausibleCount(n, r.remaining(), "image");
    m.images = [];
    for (let i = 0; i < n; i++) m.images.push({ type: r.str(), image_url: { url: r.str() } });
  }
  if (flags & 32) m.noCompact = true;
  return m;
}
export function encodeSnapshot(snap: ChatSnapshot): Buffer {
  const w = new Writer();
  w.u8(FORMAT_VERSION);
  w.u8(snap.currentId ? 1 : 0);
  if (snap.currentId) w.str(snap.currentId);
  w.varint(snap.chats.length);
  for (const c of snap.chats) {
    w.str(c.id);
    w.str(c.title);
    w.varint(c.createdAt);
    w.varint(c.updatedAt);
    w.f64(c.cost);
    w.f64(c.promptTokens ?? 0);
    w.f64(c.inputTokens ?? 0);
    w.f64(c.completionTokens ?? 0);
    w.f64(c.cacheRead ?? 0);
    w.f64(c.cacheWrite ?? 0);
    w.f64(c.cacheReadCost ?? 0);
    w.f64(c.costIn ?? 0);
    w.f64(c.costOut ?? 0);
  }
  const msgEntries = Object.entries(snap.messages ?? {});
  w.varint(msgEntries.length);
  for (const [chatId, msgs] of msgEntries) {
    w.str(chatId);
    w.varint(msgs.length);
    for (const m of msgs as ChatMessage[]) {
      const mw = new Writer();
      encodeMessage(mw, m);
      const framed = mw.build();
      w.varint(framed.length);
      w.raw(framed);
    }
  }
  const stepEntries = Object.entries(snap.steps ?? {});
  w.varint(stepEntries.length);
  for (const [chatId, steps] of stepEntries) {
    w.str(chatId);
    const raw = Buffer.from(JSON.stringify(steps), "utf8");
    w.varint(raw.length);
    w.raw(raw);
  }
  const statEntries = Object.entries(snap.turnStats ?? {});
  w.varint(statEntries.length);
  for (const [chatId, perChat] of statEntries) {
    w.str(chatId);
    const turns = Object.entries(perChat ?? {});
    w.varint(turns.length);
    for (const [userMsgId, s] of turns) {
      const st = s as TurnStatRecord;
      w.str(userMsgId);
      w.varint(st.startTs);
      w.u8(st.firstTokenTs !== undefined ? 1 : 0);
      if (st.firstTokenTs !== undefined) w.varint(st.firstTokenTs);
      w.u8(st.endTs !== undefined ? 1 : 0);
      if (st.endTs !== undefined) w.varint(st.endTs);
      w.varint(st.prompt);
      w.varint(st.completion);
      w.varint(st.thinking);
      w.f64(st.cost);
      w.f64(st.costIn ?? 0);
      w.f64(st.costOut ?? 0);
    }
  }
  return w.build();
}
export function decodeSnapshot(buf: Buffer): ChatSnapshot {
  const r = new Reader(buf, { o: 0 });
  const version = r.u8();
  if (version < 1 || version > FORMAT_VERSION) throw new Error(`ARCX: unsupported format version ${version}`);
  decodeWarnings.length = 0;
  const warn = (msg: string): void => {
    if (decodeWarnings.length < 20) decodeWarnings.push(msg);
  };
  const snap: ChatSnapshot = { chats: [], messages: {}, steps: {} };
  if (r.u8()) snap.currentId = r.str();
  const chatCount = r.varint();
  assertPlausibleCount(chatCount, r.remaining(), "chat");
  for (let i = 0; i < chatCount; i++) {
    const id = r.str();
    const title = r.str();
    const createdAt = r.varint();
    const updatedAt = r.varint();
    if (createdAt < 0 || updatedAt < 0) throw new Error("ARCX: bad chat timestamp");
    const cost = r.f64Finite();
    const c: ChatMeta = { id, title, createdAt, updatedAt, cost };
    if (version >= 2) {
      const pt = r.f64Finite();
      if (pt > 0) c.promptTokens = pt;
    }
    if (version >= 3) {
      const it = r.f64Finite();
      if (it > 0) c.inputTokens = it;
      const ct = r.f64Finite();
      if (ct > 0) c.completionTokens = ct;
      const cr = r.f64Finite();
      if (cr > 0) c.cacheRead = cr;
      const cw = r.f64Finite();
      if (cw > 0) c.cacheWrite = cw;
      const crc = r.f64Finite();
      if (crc > 0) c.cacheReadCost = crc;
      const ci = r.f64Finite();
      if (ci > 0) c.costIn = ci;
      const co = r.f64Finite();
      if (co > 0) c.costOut = co;
    }
    snap.chats.push(c);
  }
  const msgChatCount = r.varint();
  assertPlausibleCount(msgChatCount, r.remaining(), "message-section");
  for (let i = 0; i < msgChatCount; i++) {
    const chatId = r.str();
    const n = r.varint();
    assertPlausibleCount(n, r.remaining(), "message");
    const msgs: ChatMessage[] = [];
    for (let j = 0; j < n; j++) {
      if (version >= 4) {
        const len = r.varint();
        const frame = r.bytes(len);
        try {
          const fr = new Reader(frame, { o: 0 });
          const dm = decodeMessage(fr);
          fr.done();
          msgs.push(dm);
        } catch (e) {
          warn(`chat ${chatId}: dropped corrupt message ${j} (${(e as Error)?.message ?? e})`);
        }
      } else {
        msgs.push(decodeMessage(r));
      }
    }
    snap.messages[chatId] = msgs;
  }
  const stepChatCount = r.varint();
  assertPlausibleCount(stepChatCount, r.remaining(), "step-section");
  let totalInflated = 0;
  for (let i = 0; i < stepChatCount; i++) {
    const chatId = r.str();
    const len = r.varint();
    const frame = r.bytes(len);
    let raw: Buffer;
    if (version >= 6) {
      raw = frame;
    } else {
      try {
        raw = safeInflate(frame);
      } catch (e) {
        warn(`chat ${chatId}: dropped corrupt steps (${(e as Error)?.message ?? e})`);
        snap.steps[chatId] = [];
        continue;
      }
    }
    totalInflated += raw.length;
    if (totalInflated > MAX_TOTAL_INFLATED_BYTES) throw new Error("ARCX: total steps too large");
    try {
      const parsed: unknown = JSON.parse(raw.toString("utf8"));
      if (!Array.isArray(parsed)) throw new Error("ARCX: bad steps shape");
      snap.steps[chatId] = parsed;
    } catch (e) {
      warn(`chat ${chatId}: dropped corrupt steps (${(e as Error)?.message ?? e})`);
      snap.steps[chatId] = [];
    }
  }
  if (version < 5) {
    try {
      r.done();
    } catch (e) {
      warn(`trailing bytes ignored (${(e as Error)?.message ?? e})`);
    }
    return snap;
  }
  {
    const statChatCount = r.varint();
    assertPlausibleCount(statChatCount, r.remaining(), "turn-stats-section");
    const turnStats: Record<string, Record<string, TurnStatRecord>> = {};
    for (let i = 0; i < statChatCount; i++) {
      const chatId = r.str();
      const n = r.varint();
      assertPlausibleCount(n, r.remaining(), "turn-stats");
      const perChat: Record<string, TurnStatRecord> = {};
      for (let j = 0; j < n; j++) {
        const userMsgId = r.str();
        const startTs = r.varint();
        let firstTokenTs: number | undefined;
        if (r.u8()) firstTokenTs = r.varint();
        let endTs: number | undefined;
        if (r.u8()) endTs = r.varint();
        const prompt = r.varint();
        const completion = r.varint();
        const thinking = r.varint();
        const cost = r.f64Finite();
        const costIn = r.f64Finite();
        const costOut = r.f64Finite();
        perChat[userMsgId] = {
          startTs,
          ...(firstTokenTs !== undefined ? { firstTokenTs } : {}),
          ...(endTs !== undefined ? { endTs } : {}),
          prompt,
          completion,
          thinking,
          cost,
          ...(costIn > 0 ? { costIn } : {}),
          ...(costOut > 0 ? { costOut } : {}),
        };
      }
      turnStats[chatId] = perChat;
    }
    try {
      r.done();
    } catch (e) {
      warn(`trailing bytes ignored (${(e as Error)?.message ?? e})`);
    }
    snap.turnStats = turnStats;
  }
  return snap;
}
export function encryptChatSnapshot(snap: ChatSnapshot, key: Buffer): Buffer {
  assertKeyLength(key, "ARCX encrypt");
  const plaintext = encodeSnapshot(snap);
  const body = deflateSync(plaintext);
  const header = Buffer.alloc(10);
  MAGIC.copy(header, 0);
  header[5] = FORMAT_VERSION;
  header.writeUInt32BE(28 + body.length, 6);
  const { iv, tag, data } = aesGcmEncrypt(key, body, header);
  const payload = Buffer.concat([iv, tag, data]);
  return Buffer.concat([header, payload]);
}
export function decryptChatSnapshot(fileBuf: Buffer, key: Buffer): ChatSnapshot {
  assertKeyLength(key, "ARCX decrypt");
  if (fileBuf.length < 10 || !fileBuf.subarray(0, 5).equals(MAGIC)) throw new Error("ARCX: bad magic");
  const payloadLen = fileBuf.readUInt32BE(6);
  if (payloadLen < 28) throw new Error("ARCX: bad payload length");
  if (10 + payloadLen > fileBuf.length) throw new Error("ARCX: truncated payload");
  if (10 + payloadLen < fileBuf.length) throw new Error("ARCX: trailing bytes rejected");
  const header = fileBuf.subarray(0, 10);
  const payload = fileBuf.subarray(10, 10 + payloadLen);
  const env = {
    iv: payload.subarray(0, 12),
    tag: payload.subarray(12, 28),
    data: payload.subarray(28),
  };
  let body: Buffer;
  try {
    body = aesGcmDecrypt(key, env, header);
  } catch {
    body = aesGcmDecrypt(key, env);
  }
  if (payloadLen !== 28 + body.length) throw new Error("ARCX: header/length mismatch");
  const fileVersion = header[5];
  if (fileVersion >= 6) {
    const plaintext = safeInflateGlobal(body);
    if (plaintext.length === 0 || fileVersion !== plaintext[0]) throw new Error("ARCX: header/version mismatch");
    return decodeSnapshot(plaintext);
  }
  if (fileVersion !== body[0]) throw new Error("ARCX: header/version mismatch");
  return decodeSnapshot(body);
}