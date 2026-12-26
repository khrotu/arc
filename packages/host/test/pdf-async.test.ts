import { describe, it, expect } from "vitest";
import { deflateSync } from "node:zlib";
import { extractPdfText, extractPdfTextAsync } from "../src/util/pdf.js";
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
describe("pdf async extraction", () => {
  it("matches sync output on flate streams", async () => {
    const pdf = flatePdf("Async parity check");
    const sync = extractPdfText(pdf);
    const asyncR = await extractPdfTextAsync(pdf);
    expect(asyncR).toEqual(sync);
  });
  it("matches sync output on corrupt flate (sync fallback)", async () => {
    const pdf = flatePdf("Hello");
    const bytes = Buffer.from(pdf);
    bytes[bytes.indexOf(Buffer.from("stream\n")) + 8] ^= 0xff;
    const sync = extractPdfText(bytes);
    const asyncR = await extractPdfTextAsync(bytes);
    expect(asyncR).toEqual(sync);
  });
  it("rejects non-PDF input", async () => {
    await expect(extractPdfTextAsync(Buffer.from("not a pdf"))).rejects.toThrow(/Not a PDF/);
  });
});