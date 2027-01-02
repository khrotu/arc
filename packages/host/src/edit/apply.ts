import { diffLines } from "./line-diff.js";
import { detectEol } from "../compress/lossless.js";
import type { LineChange as Change } from "./line-diff.js";
export type { LineChange } from "./line-diff.js";
export interface ApplyEditInput {
  before: string;
  search: string;
  replace: string;
  replaceAll?: boolean;
}
export interface ApplyEditResult {
  ok: boolean;
  after: string;
  matches: number;
  strategy: "exact" | "trim" | "blank-collapse" | "fuzzy" | "regex" | "append" | "write";
  diff: Change[];
  error?: string;
}
const NL = /\r\n?|\n/;
function normalizeLines(s: string): string {
  return s.split(NL).map((l) => l.replace(/[ \t]+$/, "")).join("\n");
}
function lineStartOffsets(s: string): { start: number; termLen: number }[] {
  const out = [{ start: 0, termLen: 0 }];
  const re = /\r\n|\r|\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    out[out.length - 1].termLen = m[0].length;
    out.push({ start: m.index + m[0].length, termLen: 0 });
  }
  return out;
}
interface MatchSpan { index: number; length: number }
function spliceSpans(before: string, spans: MatchSpan[], replace: string, strategy: ApplyEditResult["strategy"], replaceAll?: boolean): ApplyEditResult {
  if (spans.length > 1 && !replaceAll) {
    return {
      ok: false,
      after: before,
      matches: 0,
      strategy,
      diff: diffLines(before, before),
      error: "search text matches multiple locations; pass replaceAll:true to replace every occurrence",
    };
  }
  const chosen: MatchSpan[] = [];
  if (replaceAll) {
    let end = -1;
    for (const span of spans) {
      if (span.index < end) continue;
      chosen.push(span);
      end = span.index + span.length;
    }
  } else if (spans.length) {
    chosen.push(spans[0]);
  }
  let after = before;
  for (let i = chosen.length - 1; i >= 0; i--) {
    const at = chosen[i];
    after = after.slice(0, at.index) + replace + after.slice(at.index + at.length);
  }
  return { ok: true, after, matches: chosen.length, strategy, diff: diffLines(before, after) };
}
function windowedMatches(haystack: string, needle: string): MatchSpan[] {
  const needleLines = needle.split(NL);
  const nLines = needleLines.length;
  if (nLines === 0) return [];
  const hLines = haystack.split(NL);
  if (hLines.length > 20_000 || nLines > 2_000 || hLines.length * nLines > 4_000_000) return [];
  const lineStarts = lineStartOffsets(haystack);
  const out: MatchSpan[] = [];
  for (let i = 0; i <= hLines.length - nLines; i++) {
    let all = true;
    for (let j = 0; j < nLines; j++) {
      if (hLines[i + j].trim() !== needleLines[j].trim()) {
        all = false;
        break;
      }
    }
    if (all) {
      const last = lineStarts[i + nLines - 1];
      const end = (i + nLines < lineStarts.length ? lineStarts[i + nLines].start : haystack.length) - last.termLen;
      out.push({ index: lineStarts[i].start, length: end - lineStarts[i].start });
    }
  }
  return out;
}
function windowedMatchesLoose(haystack: string, needle: string): MatchSpan[] {
  const hLines = haystack.split(NL);
  const nLines = needle.split(NL);
  if (hLines.length > 20_000 || nLines.length > 2_000 || hLines.length * nLines.length > 4_000_000) return [];
  const hKept: { line: string; idx: number }[] = [];
  hLines.forEach((line, idx) => {
    if (line.trim() !== "") hKept.push({ line, idx });
  });
  const nKept = nLines.map((l) => l.trim()).filter((l) => l !== "");
  if (nKept.length === 0 || hKept.length < nKept.length) return [];
  const lineStarts = lineStartOffsets(haystack);
  const out: MatchSpan[] = [];
  for (let i = 0; i <= hKept.length - nKept.length; i++) {
    let all = true;
    for (let j = 0; j < nKept.length; j++) {
      if (hKept[i + j].line.trim() !== nKept[j]) {
        all = false;
        break;
      }
    }
    if (all) {
      const first = hKept[i].idx;
      const last = hKept[i + nKept.length - 1].idx;
      if (last - first + 1 > nKept.length * 4 + 10) continue;
      const lastStart = lineStarts[last];
      const end = (last + 1 < lineStarts.length ? lineStarts[last + 1].start : haystack.length) - lastStart.termLen;
      out.push({ index: lineStarts[first].start, length: end - lineStarts[first].start });
    }
  }
  return out;
}
export function applyEdit(input: ApplyEditInput): ApplyEditResult {
  const { before, search, replace, replaceAll } = input;
  if (!search) {
    return {
      ok: true,
      after: replace,
      matches: 1,
      strategy: "write",
      diff: diffLines(before, replace),
    };
  }
  if (before.includes(search)) {
    return finalize(before, search, replace, replaceAll, "exact");
  }
  {
    const norm = normalizeLines(before);
    const normSearch = normalizeLines(search);
    if (norm.includes(normSearch)) {
      const spans = windowedMatches(before, search);
      if (spans.length) return spliceSpans(before, spans, replace, "trim", replaceAll);
      const normResult = finalize(norm, normSearch, normalizeLines(replace), replaceAll, "trim");
      if (normResult.ok && detectEol(before) === "\r\n") {
        const after = normResult.after.replace(/\n/g, "\r\n");
        return { ...normResult, after, diff: diffLines(before, after) };
      }
      return normResult;
    }
    const looseSpans = windowedMatchesLoose(before, search);
    if (looseSpans.length) return spliceSpans(before, looseSpans, replace, "fuzzy", replaceAll);
  }
  const spans = windowedMatches(before, search);
  if (spans.length) return spliceSpans(before, spans, replace, "fuzzy", replaceAll);
  return {
    ok: false,
    after: before,
    matches: 0,
    strategy: "exact",
    diff: diffLines(before, before),
    error: "search text not found",
  };
}
function finalize(before: string, search: string, replace: string, replaceAll: boolean | undefined, strategy: ApplyEditResult["strategy"]): ApplyEditResult {
  let count = 0;
  let after = before;
  if (replaceAll) {
    const parts = before.split(search);
    count = parts.length - 1;
    after = parts.join(replace);
  } else {
    const idx = search ? before.indexOf(search) : -1;
    if (idx >= 0) {
      after = before.slice(0, idx) + replace + before.slice(idx + search.length);
      count = 1;
      if (before.indexOf(search, idx + search.length) !== -1) {
        return {
          ok: false,
          after: before,
          matches: 0,
          strategy,
          diff: diffLines(before, before),
          error: "search text matches multiple locations; pass replaceAll:true to replace every occurrence",
        };
      }
    }
  }
  return {
    ok: count > 0,
    after,
    matches: count,
    strategy,
    diff: diffLines(before, after),
  };
}