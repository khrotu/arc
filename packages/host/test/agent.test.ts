import { describe, it, expect } from "vitest";
import { nextModelForHandoff } from "../src/routing/handoff";
import { ModelRegistry } from "../src/routing/registry";
describe("handoff policy", () => {
  it("default escalation walks max -> high -> medium -> low", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        { id: "low", label: "Low", tier: "low", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "medium", label: "Medium", tier: "medium", contextWindow: 16000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "high", label: "High", tier: "high", contextWindow: 128000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "max", label: "Max", tier: "max", contextWindow: 200000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
      ],
      providers: [],
    });
    const high = r.get("high")!;
    expect(nextModelForHandoff(r, high, "escalate")?.id).toBe("max");
    const max = r.get("max")!;
    expect(nextModelForHandoff(r, max, "escalate")).toBeUndefined();
    expect(nextModelForHandoff(r, max, "de-escalate")?.id).toBe("high");
    expect(nextModelForHandoff(r, high, "de-escalate")?.id).toBe("medium");
    expect(nextModelForHandoff(r, r.get("medium")!, "de-escalate")?.id).toBe("low");
  });
  it("selects by explicit tier and price caps, preferring the cheapest matching model", () => {
    const r = new ModelRegistry();
    r.load({
      models: [
        { id: "low", label: "Low", tier: "low", contextWindow: 8000, costPer1mIn: 0, costPer1mOut: 0, providers: [] },
        { id: "med-expensive", label: "Medium Expensive", tier: "medium", contextWindow: 16000, costPer1mIn: 2, costPer1mOut: 8, providers: [] },
        { id: "med-cheap", label: "Medium Cheap", tier: "medium", contextWindow: 16000, costPer1mIn: 0.1, costPer1mOut: 0.4, providers: [] },
        { id: "high", label: "High", tier: "high", contextWindow: 128000, costPer1mIn: 3, costPer1mOut: 15, providers: [] },
        { id: "max", label: "Max", tier: "max", contextWindow: 200000, costPer1mIn: 10, costPer1mOut: 50, providers: [] },
      ],
      providers: [],
    });
    const high = r.get("high")!;
    expect(nextModelForHandoff(r, high, "de-escalate", undefined, [], { maxCostPer1mIn: 0.5, maxCostPer1mOut: 1 })?.id).toBe("med-cheap");
    expect(nextModelForHandoff(r, r.get("low")!, "escalate", undefined, [], { tier: "max", maxCostPer1mOut: 20 })).toBeUndefined();
    expect(nextModelForHandoff(r, r.get("low")!, "escalate", undefined, [], { tier: "high", maxCostPer1mIn: 4, maxCostPer1mOut: 20 })?.id).toBe("high");
  });
});