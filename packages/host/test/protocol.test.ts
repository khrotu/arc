import { describe, it, expect } from "vitest";
import { MODEL_TIERS, normalizeModelTier, parseModelTier } from "../src/protocol/protocol";
describe("model tier parsing", () => {
  it("parses current tiers and legacy aliases", () => {
    for (const tier of MODEL_TIERS) expect(parseModelTier(tier)).toBe(tier);
    expect(parseModelTier("free")).toBe("low");
    expect(parseModelTier("light")).toBe("medium");
    expect(parseModelTier("default")).toBe("high");
    expect(parseModelTier("heavy")).toBe("max");
    expect(parseModelTier("unknown")).toBeUndefined();
    expect(parseModelTier(undefined)).toBeUndefined();
    expect(parseModelTier(42)).toBeUndefined();
    expect(normalizeModelTier("heavy")).toBe("max");
    expect(normalizeModelTier("unknown")).toBe("high");
    expect(normalizeModelTier(undefined)).toBe("high");
  });
  it("does not resolve Object.prototype keys as model tiers", () => {
    for (const key of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(parseModelTier(key)).toBeUndefined();
      expect(normalizeModelTier(key)).toBe("high");
    }
  });
});