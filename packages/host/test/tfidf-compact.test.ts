import { describe, it, expect } from "vitest";
import {
  estimateDifficulty,
  loadDifficultyModel,
  loadDifficultyModelCached,
  parseDifficultyJsonCached,
  prepareDifficulty,
  clearDifficultyCache,
  type DifficultyModel,
} from "../src/model-router/tfidf";
function referenceEstimateDifficulty(text: string, model: DifficultyModel): number {
  const tokens = text.toLowerCase().match(/\b\w\w+\b/g) ?? [];
  const bigrams = [...tokens];
  for (let i = 0; i < tokens.length - 1; i++) bigrams.push(`${tokens[i]} ${tokens[i + 1]}`);
  const counts = new Map<number, number>();
  for (const g of bigrams) {
    const idx = Object.prototype.hasOwnProperty.call(model.vocab, g) ? model.vocab[g] : undefined;
    if (idx !== undefined) counts.set(idx, (counts.get(idx) ?? 0) + 1);
  }
  const idf = model.idf;
  let normSq = 0;
  const weighted = new Map<number, number>();
  for (const [idx, count] of counts) {
    const w = (1.0 + Math.log(count)) * idf[idx];
    weighted.set(idx, w);
    normSq += w * w;
  }
  const norm = Math.sqrt(normSq) || 1;
  let sum = 0;
  for (const f of model.folds) {
    let dec = f.intercept;
    for (const [idx, w] of weighted) dec += f.coef[idx] * (w / norm);
    sum += 1.0 / (1.0 + Math.exp(f.sigmoidA * dec + f.sigmoidB));
  }
  return sum / model.folds.length;
}
function toyModel(): DifficultyModel {
  const vocab: Record<string, number> = {};
  const words = ["error", "file", "code", "error file", "fix", "test", "the fix", "constructor", "toString"];
  words.forEach((w, i) => { vocab[w] = i; });
  const idf = words.map((_, i) => 1 + i * 0.1);
  const folds = [
    { coef: words.map((_, i) => 0.1 * (i + 1)), intercept: 0.2, sigmoidA: -1, sigmoidB: 0.5 },
    { coef: words.map((_, i) => -0.05 * (i + 1)), intercept: -0.1, sigmoidA: 0.8, sigmoidB: -0.2 },
  ];
  return loadDifficultyModel({ vocab, idf, folds, weakScore: 10, strongScore: 90 });
}
describe("difficulty compact path", () => {
  it("matches the reference implementation bit-for-bit", () => {
    clearDifficultyCache();
    const model = toyModel();
    prepareDifficulty(model);
    const texts = [
      "fix the error in file code",
      "totally unrelated zzz qqq words here",
      "constructor toString prototype pollution check",
      "",
      "error error error file file code test fix",
    ];
    for (const text of texts) {
      expect(estimateDifficulty(text, model)).toBe(referenceEstimateDifficulty(text, model));
    }
  });
  it("auto-prepares on first use and stays consistent", () => {
    clearDifficultyCache();
    const model = toyModel();
    const a = estimateDifficulty("fix the error", model);
    const b = estimateDifficulty("fix the error", model);
    expect(a).toBe(b);
    expect(a).toBe(referenceEstimateDifficulty("fix the error", model));
  });
});
describe("difficulty model caching and validation", () => {
  it("caches parsed JSON by text and reparses when the text changes", () => {
    clearDifficultyCache();
    const model = toyModel();
    const text = JSON.stringify(model);
    const a = parseDifficultyJsonCached(text);
    const b = parseDifficultyJsonCached(text);
    expect(a).toBe(b);
    const other = parseDifficultyJsonCached(JSON.stringify({ ...model, weakScore: 11 }));
    expect(other).not.toBe(a);
    expect(other.weakScore).toBe(11);
  });
  it("returns the cached model for repeated object inputs", () => {
    clearDifficultyCache();
    const model = toyModel();
    const a = loadDifficultyModelCached(model);
    expect(loadDifficultyModelCached(model)).toBe(a);
    expect(loadDifficultyModelCached(toyModel())).not.toBe(a);
  });
  it("rejects malformed model payloads", () => {
    const model = toyModel();
    expect(() => loadDifficultyModel(null as never)).toThrow(/not an object/);
    expect(() => loadDifficultyModel({ ...model, idf: [] })).toThrow(/bad idf/);
    expect(() => loadDifficultyModel({ ...model, vocab: { ...model.vocab, error: 999 } })).toThrow(/out of range/);
    expect(() => loadDifficultyModel({ ...model, vocab: { ...model.vocab, broken: 0 } })).toThrow(/size mismatch/);
    const shortCoef = model.folds.map((f, i) => (i === 0 ? { ...f, coef: f.coef.slice(1) } : f));
    expect(() => loadDifficultyModel({ ...model, folds: shortCoef })).toThrow(/bad fold coefficients/);
    const nanFold = model.folds.map((f, i) => (i === 0 ? { ...f, sigmoidA: Number.NaN } : f));
    expect(() => loadDifficultyModel({ ...model, folds: nanFold })).toThrow(/bad fold parameters/);
    expect(() => loadDifficultyModel({ ...model, strongScore: Number.NaN })).toThrow(/bad scores/);
  });
});