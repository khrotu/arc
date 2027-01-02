import { describe, it, expect } from "vitest";
import {
  parseNotebook, serializeNotebook, listCells, readCell, editCellSource, addCell, deleteCell, summarizeOutputs, joinSource, splitSource,
  type NotebookDocument,
} from "../src/notebook/notebook";
function sampleNotebook(): NotebookDocument {
  return {
    cells: [
      { cell_type: "markdown", source: ["# Title\n", "Some text"], metadata: {} },
      { cell_type: "code", source: ["print('hi')"], metadata: {}, execution_count: 1, outputs: [{ output_type: "stream", name: "stdout", text: ["hi\n"] }] },
    ],
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5,
  };
}
describe("notebook source join/split round-trip", () => {
  it("round-trips array-lines through join then split", () => {
    expect(splitSource(joinSource(["a\n", "b\n", "c"]))).toEqual(["a\n", "b\n", "c"]);
    expect(joinSource(["a\n", "b\n", "c"])).toBe("a\nb\nc");
    expect(joinSource(undefined)).toBe("");
    expect(splitSource("")).toEqual([]);
  });
});
describe("parseNotebook / serializeNotebook", () => {
  it("parses valid notebook JSON", () => {
    const doc = parseNotebook(JSON.stringify(sampleNotebook()));
    expect(doc.cells).toHaveLength(2);
  });
  it("throws on invalid notebook JSON", () => {
    expect(() => parseNotebook(JSON.stringify({ foo: "bar" }))).toThrow(/missing 'cells'/);
  });
  it("enforces the notebook size limit in UTF-8 bytes", () => {
    const raw = JSON.stringify({ cells: [{ cell_type: "code", source: "é".repeat(4_300_000) }] });
    expect(raw.length).toBeLessThan(8 * 1024 * 1024);
    expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(8 * 1024 * 1024);
    expect(() => parseNotebook(raw)).toThrow(/Notebook too large/);
    const small = JSON.stringify({ cells: [{ cell_type: "markdown", source: "héllo" }] });
    expect(parseNotebook(small).cells).toHaveLength(1);
  });
  it("serializes back to valid JSON parseable by parseNotebook", () => {
    const doc = sampleNotebook();
    const raw = serializeNotebook(doc);
    const reparsed = parseNotebook(raw);
    expect(reparsed.cells).toHaveLength(2);
  });
});
describe("listCells", () => {
  it("lists cell type, preview, and whether it has output", () => {
    const doc = sampleNotebook();
    const cells = listCells(doc);
    expect(cells).toEqual([
      { index: 0, cellType: "markdown", preview: "# Title\nSome text", hasOutput: false },
      { index: 1, cellType: "code", preview: "print('hi')", hasOutput: true },
    ]);
  });
  it("truncates long previews", () => {
    const doc: NotebookDocument = { cells: [{ cell_type: "code", source: "x".repeat(200) }] };
    const cells = listCells(doc);
    expect(cells[0].preview.length).toBe(122);
    expect(cells[0].preview.endsWith("...")).toBe(true);
  });
});
describe("readCell", () => {
  it("returns full source and output summary for a code cell", () => {
    const doc = sampleNotebook();
    const cell = readCell(doc, 1);
    expect(cell.source).toBe("print('hi')");
    expect(cell.output?.text).toBe("hi");
    expect(cell.output?.images).toEqual([]);
  });
  it("returns no output field for markdown cells", () => {
    const doc = sampleNotebook();
    const cell = readCell(doc, 0);
    expect(cell.output).toBeUndefined();
  });
  it("throws for an out-of-range index", () => {
    const doc = sampleNotebook();
    expect(() => readCell(doc, 99)).toThrow(/out of range/);
  });
});
describe("summarizeOutputs", () => {
  it("extracts stream text", () => {
    const s = summarizeOutputs([{ output_type: "stream", text: ["a\n", "b"] }]);
    expect(s.text).toBe("a\nb");
    expect(s.images).toEqual([]);
  });
  it("extracts image + text/plain from display_data", () => {
    const s = summarizeOutputs([{ output_type: "display_data", data: { "image/png": "AAAA", "text/plain": ["<Figure>"] } }]);
    expect(s.images).toEqual(["data:image/png;base64,AAAA"]);
    expect(s.text).toBe("<Figure>");
  });
  it("formats error outputs with traceback", () => {
    const s = summarizeOutputs([{ output_type: "error", ename: "ValueError", evalue: "bad", traceback: ["line1", "line2"] }]);
    expect(s.text).toContain("ValueError: bad");
    expect(s.text).toContain("line1");
  });
  it("returns empty summary for undefined outputs", () => {
    const s = summarizeOutputs(undefined);
    expect(s).toEqual({ text: "", images: [] });
  });
  it("truncates large text output and caps embedded images", () => {
    const images = Array.from({ length: 10 }, (_, i) => ({ output_type: "display_data", data: { "image/png": `img${i}` } }));
    const text = "x".repeat(24 * 1024 + 50);
    const s = summarizeOutputs([...images, { output_type: "stream", text }]);
    expect(s.images).toHaveLength(8);
    expect(s.images[0]).toBe("data:image/png;base64,img0");
    expect(s.text).toContain("(output truncated, 50 more chars)");
  });
});
describe("editCellSource / addCell / deleteCell (pure, immutable)", () => {
  it("editCellSource replaces a cell's source without mutating the original doc", () => {
    const doc = sampleNotebook();
    const updated = editCellSource(doc, 1, "print('bye')");
    expect(readCell(updated, 1).source).toBe("print('bye')");
    expect(readCell(doc, 1).source).toBe("print('hi')");
  });
  it("clears code cell outputs when source changes and preserves them when unchanged", () => {
    const original = sampleNotebook();
    const changed = editCellSource(original, 1, "print('bye')");
    expect(changed.cells[1].outputs).toEqual([]);
    expect(changed.cells[1].execution_count).toBeNull();
    expect(original.cells[1].outputs).toHaveLength(1);
    expect(original.cells[1].execution_count).toBe(1);
    const same = editCellSource(original, 1, "print('hi')");
    expect(same.cells[1].outputs).toHaveLength(1);
    expect(same.cells[1].execution_count).toBe(1);
    const markdown = editCellSource(original, 0, "# Changed");
    expect(markdown.cells[0].source).toEqual(["# Changed"]);
    expect("outputs" in markdown.cells[0]).toBe(false);
    expect("execution_count" in markdown.cells[0]).toBe(false);
  });
  it("addCell inserts a new cell at the given index", () => {
    const doc = sampleNotebook();
    const updated = addCell(doc, 1, "code", "x = 1");
    expect(updated.cells).toHaveLength(3);
    expect(readCell(updated, 1).source).toBe("x = 1");
    expect(readCell(updated, 2).source).toBe("print('hi')");
    expect(doc.cells).toHaveLength(2);
  });
  it("deleteCell removes a cell by index", () => {
    const doc = sampleNotebook();
    const updated = deleteCell(doc, 0);
    expect(updated.cells).toHaveLength(1);
    expect(readCell(updated, 0).source).toBe("print('hi')");
    expect(doc.cells).toHaveLength(2);
  });
  it("throws when editing or deleting an out-of-range index", () => {
    const doc = sampleNotebook();
    expect(() => editCellSource(doc, 5, "x")).toThrow(/out of range/);
    expect(() => deleteCell(doc, 5)).toThrow(/out of range/);
  });
});