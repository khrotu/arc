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
      { id: "perplexity/pplx-decider-v1.1-27b", name: "Perplexity: Decider", architecture: { output_modalities: ["decisions"] } },
      { id: "openai/gpt-5", name: "GPT-5", architecture: { output_modalities: ["text"] } },
      { id: "noarch", name: "No Arch" },
      { id: "", name: "Empty" },
    ];
    expect(filterDecisionsModels(list)).toEqual([{ id: "perplexity/pplx-decider-v1.1-27b", name: "Perplexity: Decider" }]);
    expect(filterDecisionsModels(undefined)).toEqual([]);
  });
  it("builds a five-level score question and reads score/4", () => {
    const req = buildDifficultyRequest("liquid/d1", "refactor auth");
    expect(req.model).toBe("liquid/d1");
    expect(req.questions.difficulty.type).toBe("score");
    expect(req.questions.difficulty.criteria).toHaveLength(5);
    expect(parseDifficultyAnswer({ type: "score", score: 3 })).toBe(0.75);
    expect(parseDifficultyAnswer({ type: "score", score: 1.99 })).toBeCloseTo(0.4975);
    expect(parseDifficultyAnswer({ type: "choice", choice: "x" })).toBeUndefined();
    expect(parseDifficultyAnswer({ type: "score" })).toBeUndefined();
    expect(parseDifficultyAnswer(undefined)).toBeUndefined();
  });
});