import { describe, expect, it } from "vitest";
import { buildDifficultyRequest, decisionsEndpointUrl, filterDecisionsModels, isOpenRouterProvider, parseDifficultyAnswer } from "../src/model-router/decisions.js";
describe("decisions router", () => {
  it("detects OpenRouter-like providers by kind or base url", () => {
    expect(isOpenRouterProvider("openrouter", "https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouterProvider("openai", "https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouterProvider("openai", "https://api.openai.com/v1")).toBe(false);
    expect(isOpenRouterProvider("openrouter", undefined)).toBe(true);
  });
  it("builds the decisions endpoint url from the provider base", () => {
    expect(decisionsEndpointUrl("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai/api/alpha/decisions");
  });
  it("keeps only decisions-modality entries", () => {
    const list = [
      { id: "krill-lm/krill-decision-1", name: "Krill LM: Krill Decision 1", architecture: { output_modalities: ["decisions"] } },
      { id: "krill-lm/krill-write-1", name: "Krill LM: Krill Write 1", architecture: { output_modalities: ["text"] } },
      { id: "noarch", name: "No Arch" },
      { id: "", name: "Empty" },
    ];
    expect(filterDecisionsModels(list)).toEqual([{ id: "krill-lm/krill-decision-1", name: "Krill LM: Krill Decision 1" }]);
    expect(filterDecisionsModels(undefined)).toEqual([]);
  });
  it("builds a five-level score question and reads score/4", () => {
    const req = buildDifficultyRequest("krill-lm/krill-decision-1", "refactor auth");
    expect(req.model).toBe("krill-lm/krill-decision-1");
    expect(req.questions.difficulty.type).toBe("score");
    expect(req.questions.difficulty.criteria).toHaveLength(5);
    expect(parseDifficultyAnswer({ type: "score", score: 3 })).toBe(0.75);
    expect(parseDifficultyAnswer({ type: "score", score: 1.99 })).toBeCloseTo(0.4975);
    expect(parseDifficultyAnswer({ type: "choice", choice: "x" })).toBeUndefined();
    expect(parseDifficultyAnswer({ type: "score" })).toBeUndefined();
    expect(parseDifficultyAnswer(undefined)).toBeUndefined();
  });
});