import { describe, it, expect } from "vitest";
import { deflateSync } from "node:zlib";
import { extractPdfText, MAX_PDF_BYTES } from "../src/util/pdf.js";
function minimalPdf(text = "Hello PDF"): Buffer {
  const content = `BT /F1 12 Tf 72 712 Td (${text}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n` +
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj\n` +
    `5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n` +
    `trailer << /Root 1 0 R >>\n%%EOF`,
    "latin1",
  );
}
function flatePdf(text = "Compressed Hello"): Buffer {
  const content = `BT /F1 12 Tf 72 712 Td (${text}) Tj ET`;
  const compressed = deflateSync(Buffer.from(content, "latin1"));
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n` +
    `4 0 obj << /Length ${compressed.length} /Filter /FlateDecode >> stream\n`,
    "latin1",
  );
  const tail = Buffer.from(`\nendstream endobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF`, "latin1");
  return Buffer.concat([head, compressed, tail]);
}
describe("pdf text extraction (OOM-safe, no base64)", () => {
  it("extracts text from uncompressed streams", () => {
    const r = extractPdfText(minimalPdf());
    expect(r.text).toContain("Hello PDF");
    expect(r.pages).toBe(1);
  });
  it("extracts text from FlateDecode streams", () => {
    const r = extractPdfText(flatePdf());
    expect(r.text).toContain("Compressed Hello");
  });
  it("extracts hex and TJ arrays", () => {
    const content = `BT <48656C6C6F> Tj ET\nBT [(Wor) 10 (ld)] TJ ET`;
    const pdf = Buffer.from(
      `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF`,
      "latin1",
    );
    const r = extractPdfText(pdf);
    expect(r.text).toContain("Hello");
    expect(r.text).toContain("Wor");
  });
  it("rejects non-PDF and oversized buffers without allocating base64", () => {
    expect(() => extractPdfText(Buffer.from("not a pdf"))).toThrow(/Not a PDF/);
    const big = Buffer.alloc(MAX_PDF_BYTES + 1, 0);
    big.write("%PDF", 0);
    expect(() => extractPdfText(big)).toThrow(/>8MB/);
  });
  it("caps output to MAX_PDF_TEXT_CHARS", () => {
    const long = "A".repeat(500);
    const reps = `BT (${long}) Tj ET\n`.repeat(200);
    const pdf = Buffer.from(
      `%PDF-1.4\n4 0 obj << /Length ${reps.length} >> stream\n${reps}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF`,
      "latin1",
    );
    const r = extractPdfText(pdf, 1000);
    expect(r.text.length).toBeLessThanOrEqual(1000);
    expect(r.truncated).toBe(true);
  });
  it("extracts very large hex strings without overflowing the stack", () => {
    const content = `<${"4142".repeat(100_000)}> Tj`;
    const pdf = Buffer.from(
      `%PDF-1.4\n4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF`,
      "latin1",
    );
    const r = extractPdfText(pdf, 100);
    expect(r.text.startsWith("ABAB")).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(100);
  });
});