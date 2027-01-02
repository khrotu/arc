import { describe, it, expect } from "vitest";
import { renderMarkdown } from "../src/util/markdown";
import { renderMath } from "../src/util/math";
describe("math renderer (mini KaTeX)", () => {
  it("renders fractions, sqrt, and greek letters", () => {
    const html = renderMath("\\frac{1}{2} + \\sqrt{x} + \\alpha");
    expect(html).toContain('class="katex"');
    expect(html).toContain("mfrac");
    expect(html).toContain("sqrt");
    expect(html).toContain("α");
  });
  it("renders superscripts and subscripts", () => {
    const html = renderMath("x^2 + y_{ij}");
    expect(html).toContain("msupsub");
    expect(html).toContain("msupsub-exp");
    expect(html).toContain("msupsub-sub");
  });
  it("renders big operators with stacked limits", () => {
    const html = renderMath("\\sum_{i=1}^n i");
    expect(html).toContain("∑");
    expect(html).toContain("mop");
    expect(html).toContain("op-limits");
  });
  it("renders text mode and escaped delimiters", () => {
    const html = renderMath("\\text{if } x \\leq 5 \\text{ then}");
    expect(html).toContain("textrm");
    expect(html).toContain("≤");
    expect(html).toContain("if");
  });
  it("renders a bmatrix", () => {
    const html = renderMath("\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}");
    expect(html).toContain("mtable");
    expect(html).toContain("mtr");
    expect(html).toContain("mtd");
    expect(html).toContain("a");
    expect(html).toContain("d");
  });
  it("wraps atoms in KaTeX classes", () => {
    const html = renderMath("a + b = c");
    expect(html).toContain('class="mord mathnormal"');
    expect(html).toContain('class="mbin"');
    expect(html).toContain('class="mrel"');
  });
  it("renders sized and escaped delimiters with \\left and \\right", () => {
    const html = renderMath("\\left( x \\right) + \\left\\{ y \\right\\}");
    expect(html).toContain('<span class="mopen delimcenter">(</span>');
    expect(html).toContain('<span class="mclose delimcenter">)</span>');
    expect(html).toContain('<span class="mopen delimcenter">{</span>');
    expect(html).toContain('<span class="mclose delimcenter">}</span>');
    const invisible = renderMath("\\left. x \\right.");
    expect(invisible).toContain("mathnormal\">x</span>");
    expect(invisible).not.toContain("delimcenter");
  });
  it("renders blackboard bold, calligraphic, and roman alphabets", () => {
    const html = renderMath("\\mathbb{R} \\mathbb{q} \\mathcal{L} \\mathscr{L} \\mathrm{abc}");
    expect(html).toContain('<span class="mord mathbb">ℝ</span>');
    expect(html).toContain('<span class="mord mathbb">q</span>');
    expect(html).toContain('<span class="mord mathcal">ℒ</span>');
    expect(html.match(/class="mord mathcal">ℒ<\/span>/g)).toHaveLength(2);
    expect(html).not.toContain("&lt;span");
    expect(html).toContain('<span class="mord mathrm">abc</span>');
  });
  it("handles unbraced single-token arguments without escaping rendered markup", () => {
    const html = renderMath("\\mathbb R \\mathcal L \\mathrm x");
    expect(html).toContain('<span class="mord mathbb">ℝ</span>');
    expect(html).toContain('<span class="mord mathcal">ℒ</span>');
    expect(html).toContain('<span class="mord mathrm">x</span>');
    expect(html).not.toContain("&lt;span");
  });
  it("escapes HTML inside blackboard bold groups", () => {
    const html = renderMath("\\mathbb{<b>}");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("&lt;span");
  });
  it("renders pmatrix, vmatrix, and matrix environment delimiters", () => {
    const html = renderMath("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}");
    expect(html).toContain("mtable");
    expect(html).toContain('<span class="mopen delimcenter is-big">(</span>');
    expect(html).toContain('<span class="mclose delimcenter is-big">)</span>');
    expect(html).toContain(">a<");
    expect(html).toContain(">d<");
    const vmatrix = renderMath("\\begin{vmatrix} 1 \\end{vmatrix}");
    expect(vmatrix).toContain('<span class="mopen delimcenter is-big">|</span>');
  });
  it("escapes HTML in text and math commands to prevent injection", () => {
    const text = renderMath("\\text{<img src=x onerror=alert(1)>}");
    expect(text).not.toContain("<img");
    expect(text).toContain("&lt;img src=x onerror=alert(1)&gt;");
    const raw = renderMath("<script>alert(1)</script>");
    expect(raw).not.toContain("<script>");
    expect(raw).toContain("&lt;");
    expect(raw).toContain("&gt;");
    const mathrm = renderMath("\\mathrm{<b>&}");
    expect(mathrm).not.toContain("<b>");
    expect(mathrm).toContain("&lt;b&gt;&amp;");
    const sqrtIndex = renderMath("\\sqrt[<b>]{x}");
    expect(sqrtIndex).not.toContain("<b>");
    expect(sqrtIndex).toContain("&lt;b&gt;");
  });
  it("renders spacing commands and accents", () => {
    const html = renderMath("a\\,b\\;c\\!d\\quad e\\qquad f\\hat{x}\\vec{v}");
    expect(html).toContain("&#8202;");
    expect(html).toContain("&#8203;&#8202;");
    expect(html).toContain("&emsp;&emsp;");
    expect(html).toContain("&emsp;&emsp;&emsp;");
    expect(html).not.toContain("\\quad");
    expect(html).toContain('<span class="accent-mark">^</span>');
    expect(html).toContain('<span class="accent-mark">→</span>');
  });
});
describe("user-reported math case", () => {
  it("renders $17802 \\times 16 + 4$ as math", () => {
    const html = renderMarkdown("which is $17802 \\times 16 + 4$), suggesting");
    expect(html).toContain('class="katex"');
    expect(html).toContain("×");
    expect(html).not.toContain("$17802");
  });
  it("renders single-line block math $$...$$ without swallowing the rest", () => {
    const md = [
      "### Calculus",
      "$$\\frac{d}{dx}\\left[\\int_{a}^{x} f(t)\\,dt\\right] = f(x)$$",
      "",
      "And then the next paragraph still renders.",
      "",
      "## Next Section",
      "More content here.",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toContain('class="katex-display"');
    expect(html).toContain("∫");
    expect(html).toContain("<p>And then the next paragraph still renders.</p>");
    expect(html).toContain("<h2>Next Section</h2>");
    expect(html).toContain("More content here.");
  });
  it("renders block math across multiple lines and trailing close", () => {
    const md = [
      "$$",
      "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
      "$$",
      "",
      "after",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toContain('class="katex-display"');
    expect(html).toContain("∑");
    expect(html).toContain("π");
    expect(html).toContain("<p>after</p>");
  });
});