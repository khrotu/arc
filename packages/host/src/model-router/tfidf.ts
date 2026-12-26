export interface DifficultyFold {
  coef: number[];
  intercept: number;
  sigmoidA: number;
  sigmoidB: number;
}
export interface DifficultyModel {
  v?: number;
  vocab: Record<string, number>;
  idf: number[];
  folds: DifficultyFold[];
  weakScore: number;
  strongScore: number;
}
interface PreparedDifficulty {
  index: Map<string, number>;
  idf: Float64Array;
  coefs: Float64Array;
  folds: number;
  vocabSize: number;
  intercepts: Float64Array;
  sigmoidA: Float64Array;
  sigmoidB: Float64Array;
}
const preparedModels = new WeakMap<object, PreparedDifficulty>();
let lastParsedText: string | undefined;
let lastParsedModel: DifficultyModel | undefined;
let lastParsedSource: unknown;
export function clearDifficultyCache(): void {
  lastParsedText = undefined;
  lastParsedModel = undefined;
  lastParsedSource = undefined;
}
export function parseDifficultyJsonCached(text: string): DifficultyModel {
  if (lastParsedText !== undefined && text === lastParsedText && lastParsedModel) {
    return lastParsedModel;
  }
  const model = loadDifficultyModel(JSON.parse(text) as DifficultyModel);
  lastParsedText = text;
  lastParsedModel = model;
  lastParsedSource = model;
  preparedModels.set(model, prepareDifficulty(model));
  return model;
}
export function loadDifficultyModelCached(json: unknown): DifficultyModel {
  if (json !== null && typeof json === "object" && (json === lastParsedSource || json === lastParsedModel)) {
    return lastParsedModel as DifficultyModel;
  }
  const model = loadDifficultyModel(json as DifficultyModel);
  lastParsedSource = json;
  lastParsedModel = model;
  preparedModels.set(model, prepareDifficulty(model));
  return model;
}
export function prepareDifficulty(model: DifficultyModel): PreparedDifficulty {
  const existing = preparedModels.get(model);
  if (existing) return existing;
  const vocabSize = model.idf.length;
  const index = new Map<string, number>(Object.entries(model.vocab));
  const idf = Float64Array.from(model.idf);
  const folds = model.folds.length;
  const coefs = new Float64Array(folds * vocabSize);
  const intercepts = new Float64Array(folds);
  const sigmoidA = new Float64Array(folds);
  const sigmoidB = new Float64Array(folds);
  for (let f = 0; f < folds; f++) {
    const fold = model.folds[f];
    coefs.set(fold.coef, f * vocabSize);
    intercepts[f] = fold.intercept;
    sigmoidA[f] = fold.sigmoidA;
    sigmoidB[f] = fold.sigmoidB;
  }
  const prepared: PreparedDifficulty = { index, idf, coefs, folds, vocabSize, intercepts, sigmoidA, sigmoidB };
  preparedModels.set(model, prepared);
  return prepared;
}
export function loadDifficultyModel(json: DifficultyModel): DifficultyModel {
  if (!json || typeof json !== "object") throw new Error("Invalid difficulty model: not an object");
  if (!json.vocab || typeof json.vocab !== "object") throw new Error("Invalid difficulty model: bad vocab");
  if (!Array.isArray(json.idf) || json.idf.length === 0 || !json.idf.every(Number.isFinite)) {
    throw new Error("Invalid difficulty model: bad idf");
  }
  if (!Array.isArray(json.folds) || json.folds.length === 0) throw new Error("Invalid difficulty model: bad folds");
  const vocabSize = Object.keys(json.vocab).length;
  for (const [term, idx] of Object.entries(json.vocab)) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= json.idf.length) {
      throw new Error(`Invalid difficulty model: vocab index out of range for '${term}'`);
    }
  }
  if (vocabSize !== json.idf.length) throw new Error("Invalid difficulty model: vocab/idf size mismatch");
  for (const fold of json.folds) {
    if (!fold || !Array.isArray(fold.coef) || !fold.coef.every(Number.isFinite)) {
      throw new Error("Invalid difficulty model: bad fold coefficients");
    }
    if (fold.coef.length !== json.idf.length) {
      throw new Error("Invalid difficulty model: bad fold coefficients");
    }
    if (!Number.isFinite(fold.intercept) || !Number.isFinite(fold.sigmoidA) || !Number.isFinite(fold.sigmoidB)) {
      throw new Error("Invalid difficulty model: bad fold parameters");
    }
  }
  if (!Number.isFinite(json.weakScore) || !Number.isFinite(json.strongScore)) throw new Error("Invalid difficulty model: bad scores");
  return json;
}
const TOKEN_RE = /\b\w\w+\b/g;
export function tokenize(text: string): string[] {
  const t = text.toLowerCase();
  return t.match(TOKEN_RE) ?? [];
}
export function bigrams(tokens: string[]): string[] {
  const out: string[] = tokens.slice();
  for (let i = 0; i < tokens.length - 1; i++) out.push(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
}
export function estimateDifficulty(text: string, model: DifficultyModel): number {
  const prepared = preparedModels.get(model) ?? prepareDifficulty(model);
  const tokens = tokenize(text);
  const counts = new Map<number, number>();
  for (const g of bigrams(tokens)) {
    const idx = prepared.index.get(g);
    if (idx !== undefined) counts.set(idx, (counts.get(idx) ?? 0) + 1);
  }
  const pairs = [...counts];
  const weighted = new Array<number>(pairs.length);
  let normSq = 0;
  for (let k = 0; k < pairs.length; k++) {
    const [idx, count] = pairs[k];
    const w = (1.0 + Math.log(count)) * prepared.idf[idx];
    weighted[k] = w;
    normSq += w * w;
  }
  const norm = Math.sqrt(normSq) || 1;
  let sum = 0;
  const { coefs, vocabSize, folds, intercepts, sigmoidA, sigmoidB } = prepared;
  for (let f = 0; f < folds; f++) {
    const base = f * vocabSize;
    let dec = intercepts[f];
    for (let k = 0; k < pairs.length; k++) {
      dec += coefs[base + pairs[k][0]] * (weighted[k] / norm);
    }
    sum += 1.0 / (1.0 + Math.exp(sigmoidA[f] * dec + sigmoidB[f]));
  }
  return sum / folds;
}