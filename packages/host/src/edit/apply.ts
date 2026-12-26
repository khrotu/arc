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
function spliceAt(before: string, at: { index: number; length: number }, replace: string, strategy: ApplyEditResult["strategy"]): ApplyEditResult {
  const after = before.slice(0, at.index) + replace + before.slice(at.index + at.length);
  return { ok: true, after, matches: 1, strategy, diff: diffLines(before, after) };
}
function windowedMatch(haystack: string, needle: string): { index: number; length: number } | null {
  const needleLines = needle.split(NL);
  const nLines = needleLines.length;
  if (nLines === 0) return null;
  const hLines = haystack.split(NL);
  if (hLines.length > 20_000 || nLines > 2_000 || hLines.length * nLines > 4_000_000) return null;
  const lineStarts = lineStartOffsets(haystack);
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
      return { index: lineStarts[i].start, length: end - lineStarts[i].start };
    }
  }
  return null;
}
function windowedMatchLoose(haystack: string, needle: string): { index: number; length: number } | null {
  const hLines = haystack.split(NL);
  const nLines = needle.split(NL);
  if (hLines.length > 20_000 || nLines.length > 2_000 || hLines.length * nLines.length > 4_000_000) return null;
  const hKept: { line: string; idx: number }[] = [];
  hLines.forEach((line, idx) => {
    if (line.trim() !== "") hKept.push({ line, idx });
  });
  const nKept = nLines.map((l) => l.trim()).filter((l) => l !== "");
  if (nKept.length === 0 || hKept.length < nKept.length) return null;
  const lineStarts = lineStartOffsets(haystack);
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
      return { index: lineStarts[first].start, length: end - lineStarts[first].start };
    }
  }
  return null;
}
const DIFF_OPEN = /^<<<<<<< SEARCH\s*$/;
const DIFF_DIVIDER = /^=======\s*$/;
const DIFF_CLOSE = /^>>>>>>> REPLACE\s*$/;
const HAS_DIFF_MARKER = /<<<<<<< SEARCH\s*(?:\r\n|\r|\n)/;
export function tryExtractDiffBlock(text: string): { search: string; replace: string } | null {
  if (!text) return null;
  if (!HAS_DIFF_MARKER.test(text) && !DIFF_OPEN.test(text)) return null;
  const lines = text.split(/\r\n?|\n/);
  let start = -1;
  let div = -1;
  let close = -1;
  for (let i = 0; i < lines.length; i++) {
    if (start < 0) {
      if (DIFF_OPEN.test(lines[i])) start = i;
    } else if (div < 0) {
      if (DIFF_DIVIDER.test(lines[i])) div = i;
    } else if (DIFF_CLOSE.test(lines[i])) {
      close = i;
      break;
    }
  }
  if (start < 0 || div < 0 || close < 0) return null;
  return { search: lines.slice(start + 1, div).join("\n"), replace: lines.slice(div + 1, close).join("\n") };
}
export function applyEdit(input: ApplyEditInput): ApplyEditResult {
  const { before, search, replace, replaceAll } = input;
  const diff = tryExtractDiffBlock(search);
  if (diff) {
    return applyEdit({ before, search: diff.search, replace: diff.replace, replaceAll });
  }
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
      const w = windowedMatch(before, search);
      if (w) return spliceAt(before, w, replace, "trim");
      const normResult = finalize(norm, normSearch, normalizeLines(replace), replaceAll, "trim");
      if (normResult.ok && detectEol(before) === "\r\n") {
        const after = normResult.after.replace(/\n/g, "\r\n");
        return { ...normResult, after, diff: diffLines(before, after) };
      }
      return normResult;
    }
    const wLoose = windowedMatchLoose(before, search);
    if (wLoose) return spliceAt(before, wLoose, replace, "fuzzy");
  }
  const w = windowedMatch(before, search);
  if (w) return spliceAt(before, w, replace, "fuzzy");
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
      if (before.split(search).length - 1 > 1) {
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