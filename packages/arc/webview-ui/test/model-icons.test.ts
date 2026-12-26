import { describe, it, expect } from "vitest";
import { iconForModel } from "../src/components/model-icons";

describe("iconForModel", () => {
  it("matches a single slug", () => {
    expect(iconForModel("anthropic/claude-opus-5.6")).toBe("anthropic");
    expect(iconForModel("meta/muse-ember-1.1")).toBe("meta");
    expect(iconForModel("acme/custom")).toBe("generic");
  });
  it("prefers a dedicated label match over a generic slug", () => {
    expect(iconForModel("acme/custom", "Muse Ember 1.1")).toBe("meta");
    expect(iconForModel("acme/custom", "DeepSeek V4.1 Flash")).toBe("deepseek");
  });
  it("falls back to the slug when the label has no match", () => {
    expect(iconForModel("anthropic/claude-opus-5.6", "My Model")).toBe("anthropic");
    expect(iconForModel("acme/custom", "My Model")).toBe("generic");
  });
  it("prioritises the label when slug and label conflict", () => {
    expect(iconForModel("openai/gpt-6-luna", "DeepSeek V4.1 Flash")).toBe("deepseek");
    expect(iconForModel("deepseek/deepseek-v4.1-flash", "Claude Opus 5.6")).toBe("anthropic");
  });
});
