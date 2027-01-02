import { describe, it, expect } from "vitest";
import {
  toVscodeLmMessages,
  toVscodeLmTools,
  selectorForVscodeLm,
  findVscodeLmModel,
  classifyVscodeLmError,
} from "../src/providers/vscode-lm";
import type { ChatMessage } from "../src/protocol/protocol";
function msg(role: ChatMessage["role"], content: string, extra?: Partial<ChatMessage>): ChatMessage {
  return { id: `m-${role}-${content.slice(0, 8)}`, role, content, ts: 1, ...extra };
}
describe("toVscodeLmMessages", () => {
  it("folds system prompts into user messages (no system role in the LM API)", () => {
    const out = toVscodeLmMessages([
      msg("system", "Be concise."),
      msg("user", "Hello"),
    ]);
    expect(out).toEqual([
      { role: "user", text: "Be concise." },
      { role: "user", text: "Hello" },
    ]);
  });
  it("maps assistant tool calls and groups consecutive tool results", () => {
    const out = toVscodeLmMessages([
      msg("assistant", "", {
        toolCalls: [
          { id: "c1", name: "file.read", args: { path: "a.ts" } },
          { id: "c2", name: "file.read", args: { path: "b.ts" } },
        ],
      }),
      msg("tool", "contents-a", { toolCallId: "c1" }),
      msg("tool", "contents-b", { toolCallId: "c2" }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      role: "assistant",
      text: "",
      toolCalls: [
        { id: "c1", name: "file.read", args: { path: "a.ts" } },
        { id: "c2", name: "file.read", args: { path: "b.ts" } },
      ],
    });
    expect(out[1]).toEqual({
      role: "user",
      text: "",
      toolResults: [
        { callId: "c1", content: "contents-a" },
        { callId: "c2", content: "contents-b" },
      ],
    });
  });
  it("keeps tool results separate across intervening messages", () => {
    const out = toVscodeLmMessages([
      msg("tool", "a", { toolCallId: "c1" }),
      msg("user", "follow-up"),
      msg("tool", "b", { toolCallId: "c2" }),
    ]);
    expect(out).toHaveLength(3);
    expect(out[0].toolResults).toHaveLength(1);
    expect(out[2].toolResults).toHaveLength(1);
  });
  it("renders orphan tool output as user text", () => {
    const out = toVscodeLmMessages([msg("tool", "dangling")]);
    expect(out).toEqual([{ role: "user", text: "Tool output (without tool_call_id):\ndangling" }]);
  });
  it("drops empty assistant messages but preserves embedded image payloads", () => {
    const out = toVscodeLmMessages([
      msg("assistant", ""),
      msg("user", "hi", { images: [{ type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } }] } as Partial<ChatMessage>),
    ]);
    expect(out).toEqual([{ role: "user", text: "hi", images: [{ mimeType: "image/png", base64: "aGVsbG8=" }] }]);
  });
  it("keeps image-only messages and drops remote URLs", () => {
    const out = toVscodeLmMessages([
      msg("user", "", {
        images: [
          { type: "image_url", image_url: { url: "https://example.com/pic.png" } },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/ 4AAQ" } },
        ],
      } as Partial<ChatMessage>),
    ]);
    expect(out).toEqual([{ role: "user", text: "", images: [{ mimeType: "image/jpeg", base64: "/9j/4AAQ" }] }]);
  });
});
describe("toVscodeLmTools", () => {
  it("returns undefined for empty tool lists", () => {
    expect(toVscodeLmTools(undefined)).toBeUndefined();
    expect(toVscodeLmTools([])).toBeUndefined();
  });
  it("escapes names identically to the OpenAI-compatible path", () => {
    const out = toVscodeLmTools([{ name: "file.read", description: "Read a file", parameters: { type: "object" } }]);
    expect(out).toEqual([{ name: "fileread", description: "Read a file", inputSchema: { type: "object" } }]);
  });
  it("omits empty parameter schemas", () => {
    const out = toVscodeLmTools([{ name: "x", description: "y", parameters: {} }]);
    expect(out?.[0]).not.toHaveProperty("inputSchema");
  });
});
describe("selectorForVscodeLm", () => {
  it("returns an open selector without a slug", () => {
    expect(selectorForVscodeLm(undefined)).toEqual({});
    expect(selectorForVscodeLm("  ")).toEqual({});
  });
  it("selects bare ids directly", () => {
    expect(selectorForVscodeLm("krill-code-1")).toEqual({ id: "krill-code-1" });
  });
  it("splits vendor/family slugs while keeping the full id", () => {
    expect(selectorForVscodeLm("copilot/krill-code-1")).toEqual({ id: "copilot/krill-code-1", vendor: "copilot", family: "krill-code-1" });
  });
});
describe("findVscodeLmModel", () => {
  const models = [
    { id: "copilot/krill-code-1", vendor: "copilot", family: "krill-code-1" },
    { id: "copilot/krill-write-1", vendor: "copilot", family: "krill-write-1" },
  ];
  it("prefers exact id matches", () => {
    expect(findVscodeLmModel(models, "copilot/krill-write-1")?.family).toBe("krill-write-1");
  });
  it("falls back to family matching", () => {
    expect(findVscodeLmModel(models, "krill-code-1")?.id).toBe("copilot/krill-code-1");
  });
  it("matches vendor/family slugs when the full id differs", () => {
    const aliased = [
      { id: "copilot/alias-for-code", vendor: "copilot", family: "krill-code-1" },
      { id: "copilot/alias-for-write", vendor: "copilot", family: "krill-write-1" },
    ];
    expect(findVscodeLmModel(aliased, "copilot/krill-write-1")?.id).toBe("copilot/alias-for-write");
  });
  it("returns the first model without a slug and undefined when empty", () => {
    expect(findVscodeLmModel(models)?.id).toBe("copilot/krill-code-1");
    expect(findVscodeLmModel([], "copilot/krill-code-1")).toBeUndefined();
    expect(findVscodeLmModel(models, "nope/nothing")).toBeUndefined();
  });
});
describe("classifyVscodeLmError", () => {
  it("maps documented LanguageModelError codes to guidance", () => {
    expect(classifyVscodeLmError({ code: "NoPermissions", message: "x" }).message).toContain("consent");
    expect(classifyVscodeLmError({ code: "Blocked", message: "x" }).message).toContain("quota");
    expect(classifyVscodeLmError({ code: "NotFound", message: "x" }).message).toContain("no longer exists");
  });
  it("passes unknown errors through", () => {
    expect(classifyVscodeLmError(new Error("boom"))).toEqual({ code: "Unknown", message: "boom" });
    expect(classifyVscodeLmError("raw failure")).toEqual({ code: "Unknown", message: "raw failure" });
  });
});