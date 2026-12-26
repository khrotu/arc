export interface DomainModelJson {
  v: number;
  vocab: Record<string, number>;
  idf: string; 
  classes: string[];
  coefs: string[]; 
  intercepts: number[];
  sublinearTf?: boolean;
  norm?: string;
}
export interface DomainModel {
  vocab: Record<string, number>;
  idf: Float32Array;
  classes: string[];
  coefs: Float32Array[];
  intercepts: number[];
  tokenRe: RegExp;
}
function decodeF32(b64: string): Float32Array {
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new Error("Invalid domain model: bad base64 payload");
  }
  if (bin.length === 0 || bin.length % 4 !== 0) throw new Error("Invalid domain model: bad float payload length");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}
import { bigrams } from "./tfidf.js";
function fail(what: string): never {
  throw new Error(`Invalid domain model: ${what}`);
}
export function loadDomainModel(json: DomainModelJson): DomainModel {
  if (!json || typeof json !== "object") fail("not an object");
  if (!json.vocab || typeof json.vocab !== "object") fail("bad vocab");
  if (!Array.isArray(json.classes) || json.classes.length === 0) fail("bad classes");
  if (!Array.isArray(json.coefs) || json.coefs.length !== json.classes.length) fail("bad coefs");
  if (!Array.isArray(json.intercepts) || json.intercepts.length !== json.classes.length || !json.intercepts.every(Number.isFinite)) {
    fail("bad intercepts");
  }
  const idf = decodeF32(json.idf);
  if (idf.length === 0) fail("empty idf");
  const vocabSize = Object.keys(json.vocab).length;
  if (vocabSize !== idf.length) fail("vocab/idf size mismatch");
  for (const idx of Object.values(json.vocab)) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= idf.length) fail("vocab index out of range");
  }
  const coefs = json.coefs.map((c) => decodeF32(c));
  for (const coef of coefs) {
    if (coef.length !== idf.length) fail("coef length mismatch");
  }
  return {
    vocab: json.vocab,
    idf,
    classes: json.classes,
    coefs,
    intercepts: json.intercepts,
    tokenRe: /\b\w\w+\b/g,
  };
}
function tokenize(text: string, re: RegExp): string[] {
  return text.toLowerCase().match(re) ?? [];
}
function transform(text: string, m: DomainModel): Float64Array {
  const tokens = bigrams(tokenize(text, m.tokenRe));
  const counts = new Map<number, number>();
  for (const g of tokens) {
    const idx = m.vocab[g];
    if (idx !== undefined) counts.set(idx, (counts.get(idx) ?? 0) + 1);
  }
  const n = m.idf.length;
  const raw = new Float64Array(n);
  for (const [idx, count] of counts) {
    const tf = 1.0 + Math.log(count);
    raw[idx] = tf * m.idf[idx];
  }
  let norm = 0;
  for (let i = 0; i < n; i++) norm += raw[i] * raw[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < n; i++) raw[i] /= norm;
  return raw;
}
function scoreAll(x: Float64Array, m: DomainModel): number[] {
  const out = new Array<number>(m.classes.length);
  for (let ci = 0; ci < m.classes.length; ci++) {
    const coef = m.coefs[ci];
    let total = m.intercepts[ci] ?? 0;
    for (let i = 0; i < x.length; i++) total += coef[i] * x[i];
    out[ci] = total;
  }
  return out;
}
export function classifyDomain(text: string, m: DomainModel): string {
  const scores = scoreAll(transform(text, m), m);
  let best = 0;
  for (let c = 1; c < scores.length; c++) if (scores[c] > scores[best]) best = c;
  return m.classes[best] ?? "general";
}
export function domainScores(text: string, m: DomainModel): Record<string, number> {
  const scores = scoreAll(transform(text, m), m);
  const out: Record<string, number> = {};
  for (let c = 0; c < m.classes.length; c++) out[m.classes[c]] = scores[c];
  return out;
}