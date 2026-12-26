import { inflate, inflateSync } from "node:zlib";
import { yieldToEventLoop } from "./sched.js";
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const MAX_PDF_TEXT_CHARS = 20_000;
const MAX_INFLATED_STREAM_BYTES = 5 * 1024 * 1024;
const MAX_STREAMS_TO_SCAN = 500;
export interface PdfExtractResult {
  text: string;
  pages: number;
  truncated: boolean;
  charsTotal: number;
}
const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\",
};
function decodePdfLiteral(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = s[i + 1];
    if (n === undefined) break;
    if (n in SIMPLE_ESCAPES) {
      out += SIMPLE_ESCAPES[n];
      i++;
    } else if (n === "\n") {
      i++;
    } else if (n === "\r") {
      i++;
      if (s[i + 1] === "\n") i++;
    } else if (n >= "0" && n <= "7") {
      let oct = n;
      for (let k = 0; k < 2; k++) {
        const d = s[i + 2 + k];
        if (d !== undefined && d >= "0" && d <= "7") oct += d;
        else break;
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      i += oct.length;
    } else {
      out += n;
      i++;
    }
  }
  return out;
}
function decodePdfHex(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean) return "";
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    const v = parseInt(clean.slice(i, i + 2).padEnd(2, "0"), 16);
    if (!Number.isNaN(v)) bytes.push(v);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return out;
  }
  return String.fromCharCode(...bytes);
}
function readParen(s: string, start: number): { raw: string; end: number } | undefined {
  let depth = 1;
  let j = start + 1;
  let raw = "";
  while (j < s.length && depth > 0) {
    const d = s[j]!;
    if (d === "\\") {
      raw += d + (s[j + 1] ?? "");
      j += 2;
      continue;
    }
    if (d === "(") depth++;
    else if (d === ")") {
      depth--;
      if (depth === 0) break;
    }
    raw += d;
    j++;
  }
  return j < s.length ? { raw, end: j } : undefined;
}
function extractTextOps(chunk: string, push: (t: string) => boolean): void {
  let i = 0;
  const n = chunk.length;
  while (i < n) {
    const c = chunk[i];
    if (c === "(") {
      const found = readParen(chunk, i);
      if (!found) return;
      const op = chunk.slice(found.end + 1, found.end + 4).trimStart();
      if (op.startsWith("Tj") || op.startsWith("TJ") || op.startsWith("'") || op.startsWith('"')) {
        if (!push(decodePdfLiteral(found.raw) + "\n")) return;
      }
      i = found.end + 1;
      continue;
    }
    if (c === "<" && chunk[i + 1] !== "<") {
      const end = chunk.indexOf(">", i + 1);
      if (end < 0) return;
      const inner = chunk.slice(i + 1, end);
      const op = chunk.slice(end + 1, end + 5).trimStart();
      if (op.startsWith("Tj") || op.startsWith("TJ") || op.startsWith("'") || op.startsWith('"')) {
        if (!push(decodePdfHex(inner) + "\n")) return;
      }
      i = end + 1;
      continue;
    }
    if (c === "[") {
      const end = chunk.indexOf("]", i + 1);
      if (end < 0 || end - i > 1_000_000) { i++; continue; }
      const arr = chunk.slice(i + 1, end);
      let k = 0;
      while (k < arr.length) {
        if (arr[k] === "(") {
          const found = readParen(arr, k);
          if (!found) break;
          if (!push(decodePdfLiteral(found.raw))) return;
          k = found.end + 1;
        } else if (arr[k] === "<" && arr[k + 1] !== "<") {
          const e = arr.indexOf(">", k + 1);
          if (e < 0) break;
          if (!push(decodePdfHex(arr.slice(k + 1, e)))) return;
          k = e + 1;
        } else {
          k++;
        }
      }
      const op = chunk.slice(end + 1, end + 5).trimStart();
      if (op.startsWith("TJ") || op.startsWith("Tj")) {
        if (!push("\n")) return;
      }
      i = end + 1;
      continue;
    }
    i++;
  }
}
function countPages(latin1: string): number {
  const m = latin1.match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 0;
}
export function inflateSyncCapped(rawStream: Buffer): Buffer | undefined {
  try {
    return inflateSync(rawStream, { maxOutputLength: MAX_INFLATED_STREAM_BYTES } as object) as Buffer;
  } catch {
    return;
  }
}
export function inflateAsyncCapped(rawStream: Buffer, timeoutMs = 5000): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(inflateSyncCapped(rawStream));
    }, Math.max(100, timeoutMs));
    try {
      (timer as unknown as { unref?: () => void }).unref?.();
    } catch { }
    try {
      inflate(rawStream, { maxOutputLength: MAX_INFLATED_STREAM_BYTES } as object, (err, result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) resolve(inflateSyncCapped(rawStream));
        else resolve(result as Buffer);
      });
    } catch {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(inflateSyncCapped(rawStream));
    }
  });
}
export function extractPdfText(buf: Buffer, maxChars = MAX_PDF_TEXT_CHARS): PdfExtractResult {
  if (buf.length > MAX_PDF_BYTES) {
    throw new Error(`PDF is ${(buf.length / 1048576).toFixed(1)}MB (>8MB)`);
  }
  if (buf.length < 5 || buf.subarray(0, 4).toString("latin1") !== "%PDF") {
    throw new Error("Not a PDF file (missing %PDF header)");
  }
  const latin1 = buf.toString("latin1");
  const pages = countPages(latin1);
  const parts: string[] = [];
  let total = 0;
  let truncated = false;
  const push = (t: string): boolean => {
    if (!t) return true;
    const clean = t.replace(/\0/g, "");
    if (!clean.trim()) return true;
    if (total + clean.length > maxChars) {
      parts.push(clean.slice(0, maxChars - total));
      total = maxChars;
      truncated = true;
      return false;
    }
    parts.push(clean);
    total += clean.length;
    return true;
  };
  let streams = 0;
  let pos = 0;
  let stopped = false;
  while (pos < latin1.length && streams < MAX_STREAMS_TO_SCAN && !stopped) {
    const sIdx = latin1.indexOf("stream", pos);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (latin1[dataStart] === "\r" && latin1[dataStart + 1] === "\n") dataStart += 2;
    else if (latin1[dataStart] === "\n" || latin1[dataStart] === "\r") dataStart += 1;
    const eIdx = latin1.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    streams++;
    const dictStart = Math.max(0, sIdx - 400);
    const dict = latin1.slice(dictStart, sIdx);
    const rawStream = buf.subarray(dataStart, Math.min(eIdx, dataStart + MAX_INFLATED_STREAM_BYTES * 2));
    let textChunk: string | undefined;
    if (/\/FlateDecode/.test(dict)) {
      const inflated = inflateSyncCapped(rawStream);
      if (inflated) textChunk = inflated.toString("latin1");
    } else {
      textChunk = rawStream.toString("latin1");
    }
    if (textChunk) {
      extractTextOps(textChunk, push);
      if (total >= maxChars) stopped = true;
    }
    pos = eIdx + 9;
  }
  if (total === 0 && !stopped) {
    extractTextOps(latin1, push);
  }
  const text = parts.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text, pages, truncated: truncated || total >= maxChars, charsTotal: total };
}
export async function extractPdfTextAsync(buf: Buffer, maxChars = MAX_PDF_TEXT_CHARS): Promise<PdfExtractResult> {
  if (buf.length > MAX_PDF_BYTES) {
    throw new Error(`PDF is ${(buf.length / 1048576).toFixed(1)}MB (>8MB)`);
  }
  if (buf.length < 5 || buf.subarray(0, 4).toString("latin1") !== "%PDF") {
    throw new Error("Not a PDF file (missing %PDF header)");
  }
  const latin1 = buf.toString("latin1");
  const pages = countPages(latin1);
  const parts: string[] = [];
  let total = 0;
  let truncated = false;
  const push = (t: string): boolean => {
    if (!t) return true;
    const clean = t.replace(/\0/g, "");
    if (!clean.trim()) return true;
    if (total + clean.length > maxChars) {
      parts.push(clean.slice(0, maxChars - total));
      total = maxChars;
      truncated = true;
      return false;
    }
    parts.push(clean);
    total += clean.length;
    return true;
  };
  let streams = 0;
  let pos = 0;
  let stopped = false;
  while (pos < latin1.length && streams < MAX_STREAMS_TO_SCAN && !stopped) {
    const sIdx = latin1.indexOf("stream", pos);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (latin1[dataStart] === "\r" && latin1[dataStart + 1] === "\n") dataStart += 2;
    else if (latin1[dataStart] === "\n" || latin1[dataStart] === "\r") dataStart += 1;
    const eIdx = latin1.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    streams++;
    const dictStart = Math.max(0, sIdx - 400);
    const dict = latin1.slice(dictStart, sIdx);
    const rawStream = buf.subarray(dataStart, Math.min(eIdx, dataStart + MAX_INFLATED_STREAM_BYTES * 2));
    let textChunk: string | undefined;
    if (/\/FlateDecode/.test(dict)) {
      const inflated = await inflateAsyncCapped(rawStream);
      if (inflated) textChunk = inflated.toString("latin1");
    } else {
      textChunk = rawStream.toString("latin1");
    }
    if (textChunk) {
      extractTextOps(textChunk, push);
      if (total >= maxChars) stopped = true;
    }
    if (streams % 16 === 0) await yieldToEventLoop();
    pos = eIdx + 9;
  }
  if (total === 0 && !stopped) {
    extractTextOps(latin1, push);
  }
  const text = parts.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text, pages, truncated: truncated || total >= maxChars, charsTotal: total };
}