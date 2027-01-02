export interface CalibrationModel {
  v: number;
  type: string;
  edges: number[];
  bars_by_q: Record<string, number[]>;
  default_q: number;
  ling_score: number;
  weak_score: number;
  strong_score: number;
}
export interface DomainBars {
  edges: number[];
  bars_by_q: Record<string, number[]>;
}
export interface CapabilityModel {
  v: number;
  domains: string[];
  default_q: number;
  anchor_scores: number[];
  bars: Record<string, DomainBars>;
}
function check(cond: unknown, prefix: string, what: string): void {
  if (!cond) throw new Error(`Invalid ${prefix} model: bad ${what}`);
}
const finite = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
export function loadCalibrationModel(json: CalibrationModel): CalibrationModel {
  check(json && typeof json === "object", "calibration", "payload");
  check(Array.isArray(json.edges) && json.edges.length > 0 && json.edges.every(Number.isFinite), "calibration", "edges");
  check(json.bars_by_q && typeof json.bars_by_q === "object", "calibration", "bars");
  for (const bars of Object.values(json.bars_by_q)) {
    check(Array.isArray(bars) && bars.length === json.edges.length && bars.every(Number.isFinite), "calibration", "bars entry");
  }
  for (const k of ["default_q", "ling_score", "weak_score", "strong_score"] as const) {
    check(finite(json[k]), "calibration", k);
  }
  return json;
}
export function loadCapabilityModel(json: CapabilityModel): CapabilityModel {
  check(json && typeof json === "object", "capability", "payload");
  check(Array.isArray(json.domains), "capability", "domains");
  check(Array.isArray(json.anchor_scores) && json.anchor_scores.every(Number.isFinite), "capability", "anchor scores");
  check(json.bars && typeof json.bars === "object", "capability", "bars");
  for (const [name, dom] of Object.entries(json.bars)) {
    check(dom && Array.isArray(dom.edges) && dom.edges.length > 0 && dom.edges.every(Number.isFinite), "capability", `edges for '${name}'`);
    check(dom.bars_by_q && typeof dom.bars_by_q === "object", "capability", `bars for '${name}'`);
    for (const [q, bars] of Object.entries(dom.bars_by_q)) {
      check(Array.isArray(bars) && bars.length === dom.edges.length && bars.every(Number.isFinite), "capability", `bars '${q}' for '${name}'`);
    }
  }
  check(finite(json.default_q), "capability", "default_q");
  return json;
}
function interp(x: number, xs: number[], ys: number[]): number {
  if (xs.length === 0 || ys.length === 0 || xs.length !== ys.length) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return ys[lo] + (ys[hi] - ys[lo]) * t;
}
function barsFor(bars: { bars_by_q: Record<string, number[]>; default_q?: number }, q?: number): number[] {
  const def = bars.default_q ?? 0.8;
  const byQ = bars.bars_by_q;
  const key = String(q ?? def);
  return byQ[key] ?? byQ[String(def)] ?? byQ["0.8"] ?? byQ["0.9"] ?? [];
}
export function requiredScore(
  d: number,
  domain: string | undefined,
  calibration: CalibrationModel | undefined,
  capability: CapabilityModel | undefined,
  q?: number,
): number {
  if (capability && domain && capability.domains.includes(domain)) {
    const dom = capability.bars[domain];
    const bars = barsFor(dom, q);
    if (bars.length) return interp(d, dom.edges, bars);
  }
  if (calibration) {
    const bars = barsFor(calibration, q);
    if (bars.length) return interp(d, calibration.edges, bars);
  }
  const lo = calibration?.ling_score ?? 14;
  const hi = calibration?.strong_score ?? 51;
  return lo + (hi - lo) * (1 - d);
}