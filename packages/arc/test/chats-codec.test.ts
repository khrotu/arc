import { describe, it, expect } from "vitest";
import { deflateSync } from "node:zlib";
import {
  encryptChatSnapshot,
  decryptChatSnapshot,
  decodeSnapshot,
  encodeSnapshot,
  getLastDecodeWarnings,
} from "../src/extension/chats-codec.ts";
import { aesGcmEncrypt } from "@arc/host/util";
import type { ChatSnapshot } from "@arc/host";
const KEY = Buffer.alloc(32, 7);
function sampleSnapshot(): ChatSnapshot {
  return {
    chats: [
      { id: "chat-1", title: "Fix the bug", createdAt: 1700000000000, updatedAt: 1700000100000, cost: 0.00423 },
      { id: "chat-2", title: "Refactor", createdAt: 1700001000000, updatedAt: 1700001100000, cost: 0.12 },
    ],
    currentId: "chat-1",
    messages: {
      "chat-1": [
        { id: "m1", role: "user", content: "Fix the bug in src/index.ts", ts: 1700000000100 },
        {
          id: "m2", role: "assistant", content: "Let me look.", thinking: "need to find the bug", ts: 1700000000200,
          toolCalls: [{ id: "t1", name: "file.read", args: { path: "src/index.ts" } }],
          meta: { modelId: "krill-code-1", providerId: "krill-lm", tier: "high" },
        },
        { id: "m3", role: "tool", content: "ok", toolCallId: "t1", ts: 1700000000300 },
        {
          id: "m4", role: "assistant", content: "Found it - image attached.", ts: 1700000000400,
          images: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
          noCompact: true,
        },
      ],
      "chat-2": [
        { id: "n1", role: "assistant", content: "Refactored.", ts: 1700001000100, meta: { modelId: "krill-write-1", providerId: "krill-lm", tier: "max" } },
      ],
    },
    steps: {
      "chat-1": [
        { id: "s1", type: "tool_group", title: "Called 1 tool", status: "done", children: [], ts: 1700000000250 },
      ],
    },
    turnStats: {
      "chat-1": {
        "m1": { startTs: 1700000000100, firstTokenTs: 1700000000300, endTs: 1700000000500, prompt: 1200, completion: 800, thinking: 100, cost: 0.00423, costIn: 0.003, costOut: 0.00123 },
      },
    },
  };
}
describe("chats codec", () => {
  it("round-trips a full snapshot losslessly", () => {
    const snap = sampleSnapshot();
    const file = encryptChatSnapshot(snap, KEY);
    const out = decryptChatSnapshot(file, KEY);
    expect(out).toEqual(snap);
  });
  it("rejects a wrong key", () => {
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    const wrong = Buffer.alloc(32, 9);
    expect(() => decryptChatSnapshot(file, wrong)).toThrow();
  });
  it("rejects tampered ciphertext (GCM auth tag)", () => {
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    file[file.length - 1] ^= 0xff;
    expect(() => decryptChatSnapshot(file, KEY)).toThrow();
  });
  it("rejects a tampered header (AAD-bound)", () => {
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    file[5] ^= 0x01;
    expect(() => decryptChatSnapshot(file, KEY)).toThrow();
  });
  it("rejects appended trailing bytes", () => {
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    const grafted = Buffer.concat([file, Buffer.from("evil", "utf8")]);
    expect(() => decryptChatSnapshot(grafted, KEY)).toThrow();
  });
  it("rejects pre-AAD files with a mismatched version header", () => {
    const snap = sampleSnapshot();
    const plaintext = encodeSnapshot(snap);
    const { iv, tag, data } = aesGcmEncrypt(KEY, plaintext);
    const header = Buffer.alloc(10);
    Buffer.from("ARCX1", "ascii").copy(header, 0);
    header[5] = 4;
    header.writeUInt32BE(28 + plaintext.length, 6);
    const legacyFile = Buffer.concat([header, iv, tag, data]);
    expect(() => decryptChatSnapshot(legacyFile, KEY)).toThrow();
  });
  it("loads consistent pre-AAD files via the migration fallback", () => {
    const snap = sampleSnapshot();
    const plaintext = encodeSnapshot(snap);
    const body = deflateSync(plaintext);
    const { iv, tag, data } = aesGcmEncrypt(KEY, body);
    const header = Buffer.alloc(10);
    Buffer.from("ARCX1", "ascii").copy(header, 0);
    header[5] = 6;
    header.writeUInt32BE(28 + body.length, 6);
    const preAadFile = Buffer.concat([header, iv, tag, data]);
    expect(decryptChatSnapshot(preAadFile, KEY)).toEqual(snap);
  });
  it("decodes legacy snapshots with deflated steps", () => {
    const stepBytes = deflateSync(Buffer.from(JSON.stringify([{ id: "s1", title: "t" }]), "utf8"));
    const vlen: number[] = [];
    let v = stepBytes.length;
    while (v >= 0x80) { vlen.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    vlen.push(v);
    const buf = Buffer.concat([
      Buffer.from([5, 0, 0, 0, 1, 2]),
      Buffer.from("c1", "utf8"),
      Buffer.from(vlen),
      stepBytes,
      Buffer.from([0]),
    ]);
    const out = decodeSnapshot(buf);
    expect(out.steps["c1"]).toEqual([{ id: "s1", title: "t" }]);
    expect(out.turnStats).toEqual({});
  });
  it("round-trips compressed files smaller than plaintext", () => {
    const snap = sampleSnapshot();
    const plaintext = encodeSnapshot(snap);
    expect(plaintext[0]).toBe(6);
    const file = encryptChatSnapshot(snap, KEY);
    expect(file[5]).toBe(6);
    const bodyLen = file.readUInt32BE(6) - 28;
    expect(bodyLen).toBeLessThan(plaintext.length);
    expect(decryptChatSnapshot(file, KEY)).toEqual(snap);
  });
  it("round-trips long chats without fixed count caps", () => {
    const toolCalls = Array.from({ length: 500 }, (_, i) => ({ id: `t${i}`, name: "tool", args: { i } }));
    const images = Array.from({ length: 100 }, (_, i) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${i}` } }));
    const snap = sampleSnapshot();
    (snap.messages["chat-1"] as { toolCalls?: unknown; images?: unknown }[]).push(
      { id: "m-big", role: "assistant", content: "big", ts: 1700000000500, toolCalls, images } as never,
    );
    const file = encryptChatSnapshot(snap, KEY);
    expect(decryptChatSnapshot(file, KEY)).toEqual(snap);
  });
  it("loads v4 files without turn stats", () => {
    const minimalV4 = Buffer.from([4, 0, 0, 0, 0]);
    const out = decodeSnapshot(minimalV4);
    expect(out.chats).toEqual([]);
    expect(out.turnStats).toBeUndefined();
  });
  it("migrates main-era v4 files end to end", () => {
    const stepBytes = deflateSync(Buffer.from(JSON.stringify([{ id: "s1" }]), "utf8"));
    const vlen: number[] = [];
    let v = stepBytes.length;
    while (v >= 0x80) { vlen.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    vlen.push(v);
    const plaintext = Buffer.concat([
      Buffer.from([4, 0, 0, 0, 1, 2]),
      Buffer.from("c1", "utf8"),
      Buffer.from(vlen),
      stepBytes,
    ]);
    const { iv, tag, data } = aesGcmEncrypt(KEY, plaintext);
    const header = Buffer.alloc(10);
    Buffer.from("ARCX1", "ascii").copy(header, 0);
    header[5] = 4;
    header.writeUInt32BE(28 + plaintext.length, 6);
    const out = decryptChatSnapshot(Buffer.concat([header, iv, tag, data]), KEY);
    expect(out.steps["c1"]).toEqual([{ id: "s1" }]);
    expect(out.turnStats).toBeUndefined();
  });
  it("rejects absurd counts without hanging or huge allocation", () => {
    const evil = Buffer.from([4, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
    expect(() => decodeSnapshot(evil)).toThrow();
  });
  it("rejects garbage and truncated files", () => {
    expect(() => decryptChatSnapshot(Buffer.from("not an arcx file at all"), KEY)).toThrow();
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    expect(() => decryptChatSnapshot(file.subarray(0, 12), KEY)).toThrow();
  });
  it("is more compact than the equivalent JSON", () => {
    const snap = sampleSnapshot();
    const file = encryptChatSnapshot(snap, KEY);
    const jsonLen = Buffer.byteLength(JSON.stringify(snap), "utf8");
    expect(file.length).toBeLessThan(jsonLen);
  });
  it("recovers surviving messages when one frame is corrupt", () => {
    const snap = sampleSnapshot();
    const plain = encodeSnapshot(snap);
    const at = plain.indexOf('"path":"src/index.ts"');
    expect(at).toBeGreaterThan(0);
    plain[at] ^= 0xff;
    const out = decodeSnapshot(plain);
    const ids = ((out.messages["chat-1"] ?? []) as { id: string }[]).map((m) => m.id);
    expect(ids).toContain("m1");
    expect(ids).toContain("m3");
    expect(ids).toContain("m4");
    expect(ids).not.toContain("m2");
    expect(getLastDecodeWarnings().length).toBeGreaterThan(0);
    expect(out.messages["chat-2"].length).toBe(1);
  });
  it("round-trips optional chat metrics and omitted turn timestamps", () => {
    const snap = sampleSnapshot();
    Object.assign(snap.chats[0], {
      promptTokens: 1200,
      inputTokens: 900,
      completionTokens: 300,
      cacheRead: 100,
      cacheWrite: 50,
      cacheReadCost: 0.0001,
      costIn: 0.003,
      costOut: 0.00123,
    });
    snap.turnStats = {
      "chat-1": {
        "m1": { startTs: 100, prompt: 10, completion: 5, thinking: 0, cost: 0.25 },
        "m2": { startTs: 200, firstTokenTs: 210, prompt: 11, completion: 6, thinking: 2, cost: 0.5, costIn: 0.1, costOut: 0.2 },
      },
    };
    const out = decryptChatSnapshot(encryptChatSnapshot(snap, KEY), KEY);
    expect(out).toEqual(snap);
  });
  it("rejects keys that are not 32 bytes", () => {
    const bad = Buffer.alloc(31, 7);
    expect(() => encryptChatSnapshot(sampleSnapshot(), bad)).toThrow(/bad key length/);
    const file = encryptChatSnapshot(sampleSnapshot(), KEY);
    expect(() => decryptChatSnapshot(file, bad)).toThrow(/bad key length/);
  });
  it("rejects unsupported format versions", () => {
    expect(() => decodeSnapshot(Buffer.from([0]))).toThrow(/unsupported format version 0/);
    expect(() => decodeSnapshot(Buffer.from([7]))).toThrow(/unsupported format version 7/);
  });
  it("rejects bad flags and malformed tool-call arguments in inline v3 messages", () => {
    const header = Buffer.from([3, 0, 0, 1]);
    const badFlags = Buffer.concat([header, Buffer.from([2]), Buffer.from("c1"), Buffer.from([1]), Buffer.from([2]), Buffer.from("m1"), Buffer.from([1, 1, 2]), Buffer.from("hi"), Buffer.from([0xc0])]);
    expect(() => decodeSnapshot(badFlags)).toThrow(/bad message flags/);
    const badArgs = Buffer.concat([
      header, Buffer.from([2]), Buffer.from("c1"), Buffer.from([1]), Buffer.from([2]), Buffer.from("m1"), Buffer.from([1, 1, 2]), Buffer.from("hi"), Buffer.from([4, 1]),
      Buffer.from([2]), Buffer.from("t1"), Buffer.from([4]), Buffer.from("file"), Buffer.from([8]), Buffer.from("{notjson"),
    ]);
    expect(() => decodeSnapshot(badArgs)).toThrow(/bad tool-call args JSON/);
    const badShape = Buffer.concat([
      header, Buffer.from([2]), Buffer.from("c1"), Buffer.from([1]), Buffer.from([2]), Buffer.from("m1"), Buffer.from([1, 1, 2]), Buffer.from("hi"), Buffer.from([4, 1]),
      Buffer.from([2]), Buffer.from("t1"), Buffer.from([4]), Buffer.from("file"), Buffer.from([3]), Buffer.from("[1]"),
    ]);
    expect(() => decodeSnapshot(badShape)).toThrow(/bad tool-call args shape/);
  });
  it("drops corrupt v6 steps JSON with a warning and keeps other sections", () => {
    const plain = Buffer.concat([
      Buffer.from([6, 0, 0, 0, 1, 2]),
      Buffer.from("c1"),
      Buffer.from([8]),
      Buffer.from("not-json"),
      Buffer.from([0]),
    ]);
    const out = decodeSnapshot(plain);
    expect(out.steps).toEqual({ c1: [] });
    expect(out.turnStats).toEqual({});
    expect(getLastDecodeWarnings().join("\n")).toContain("dropped corrupt steps");
  });
  it("drops legacy steps frames that exceed the compressed block limit", () => {
    const big = Buffer.alloc(16 * 1024 * 1024 + 1);
    const len: number[] = [];
    let v = big.length;
    while (v >= 0x80) { len.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    len.push(v);
    const plain = Buffer.concat([
      Buffer.from([4, 0, 0, 0, 1, 2]),
      Buffer.from("c1"),
      Buffer.from(len),
      big,
    ]);
    const out = decodeSnapshot(plain);
    expect(out.steps).toEqual({ c1: [] });
    expect(getLastDecodeWarnings().join("\n")).toContain("dropped corrupt steps");
  });
  it("round-trips a snapshot with an empty current chat id", () => {
    const snap = { ...sampleSnapshot(), currentId: undefined };
    expect(decryptChatSnapshot(encryptChatSnapshot(snap, KEY), KEY)).toEqual(snap);
  });
});