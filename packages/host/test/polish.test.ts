import { describe, it, expect, vi, beforeEach } from "vitest";
const mocks = vi.hoisted(() => ({ streamTextOnce: vi.fn() }));
vi.mock("../src/util/oneshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/util/oneshot")>();
  return { ...actual, streamTextOnce: mocks.streamTextOnce };
});
import { polishPrompt, type PolishOutcome } from "../src/util/polish";
import { ModelRegistry } from "../src/routing/registry";
import type { ChatMessage, ModelDescriptor } from "../src/protocol/protocol";
function model(id: string, tier: ModelDescriptor["tier"]): ModelDescriptor {
  return {
    id, label: id, tier, contextWindow: 32_000, costPer1mIn: 1, costPer1mOut: 1,
    providers: [{ id: "p1", kind: "openai", priority: 0 }],
  };
}
function registryWith(models: ModelDescriptor[], currentModelId?: string): ModelRegistry {
  const r = new ModelRegistry();
  r.load({
    models,
    providers: [{ id: "p1", kind: "openai", label: "Provider One", enabled: true }],
    ...(currentModelId ? { currentModelId } : {}),
  });
  return r;
}
function streamCalls(): { model: ModelDescriptor; messages: ChatMessage[] }[] {
  return (mocks.streamTextOnce.mock.calls as unknown as [ModelRegistry, ModelDescriptor, ChatMessage[]][]).map(
    ([, model, messages]) => ({ model, messages }),
  );
}
beforeEach(() => {
  mocks.streamTextOnce.mockReset();
});
describe("polishPrompt", () => {
  it("returns no-model when the registry has no usable candidate", async () => {
    const outcome = await polishPrompt(new ModelRegistry(), "helo", "basic");
    expect(outcome).toEqual({ ok: false, reason: "no-model", attempts: [] });
    expect(mocks.streamTextOnce).not.toHaveBeenCalled();
  });
  it("uses low then medium candidates and sends the basic editor prompt", async () => {
    mocks.streamTextOnce.mockResolvedValue({ text: "hello" });
    const registry = registryWith([model("low-model", "low"), model("med-model", "medium"), model("cur-model", "high")], "cur-model");
    const outcome = await polishPrompt(registry, "helo", "basic");
    expect(outcome).toEqual({
      ok: true,
      polished: "hello",
      attempts: [{ model: "low-model", provider: "Provider One" }],
    });
    const calls = streamCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].model.id).toBe("low-model");
    expect(calls[0].messages).toHaveLength(2);
    expect(calls[0].messages[0].role).toBe("system");
    expect(calls[0].messages[0].content).toContain("Fix ONLY grammar and spelling");
    expect(calls[0].messages[1]).toMatchObject({ role: "user", content: "helo" });
  });
  it("appends the current model when no tier candidate exists", async () => {
    mocks.streamTextOnce.mockResolvedValue({ text: "polished" });
    const registry = registryWith([model("cur-model", "high")], "cur-model");
    const outcome = await polishPrompt(registry, "text", "basic");
    expect(outcome).toEqual({
      ok: true,
      polished: "polished",
      attempts: [{ model: "cur-model", provider: "Provider One" }],
    });
  });
  it("falls through candidates on errors and continues after an error attempt", async () => {
    mocks.streamTextOnce
      .mockResolvedValueOnce({ text: "", error: "timeout" })
      .mockResolvedValueOnce({ text: "improved" });
    const registry = registryWith([model("med-a", "medium"), model("med-b", "medium")]);
    const outcome = await polishPrompt(registry, "rough text", "polish");
    expect(outcome).toEqual({
      ok: true,
      polished: "improved",
      attempts: [
        { model: "med-a", provider: "Provider One", error: "timeout" },
        { model: "med-b", provider: "Provider One" },
      ],
    });
    const calls = streamCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0].messages[0].content).toContain("Improve the user's prompt");
  });
  it("reports empty responses as errors and tries the next candidate", async () => {
    mocks.streamTextOnce
      .mockResolvedValueOnce({ text: "" })
      .mockResolvedValueOnce({ text: "fixed" });
    const registry = registryWith([model("low-model", "low"), model("med-model", "medium")]);
    const outcome = await polishPrompt(registry, "txt", "basic");
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.attempts).toEqual([
        { model: "low-model", provider: "Provider One", error: "empty response" },
        { model: "med-model", provider: "Provider One" },
      ]);
    }
  });
  it("stops immediately when the model returns the input unchanged", async () => {
    mocks.streamTextOnce.mockResolvedValue({ text: "same text" });
    const registry = registryWith([model("low-model", "low"), model("med-model", "medium")]);
    const outcome: PolishOutcome = await polishPrompt(registry, "same text", "basic");
    expect(outcome).toEqual({
      ok: false,
      reason: "identical",
      attempts: [{ model: "low-model", provider: "Provider One", error: "identical" }],
    });
    expect(mocks.streamTextOnce).toHaveBeenCalledTimes(1);
  });
});