import { describe, it, expect, vi } from "vitest";
vi.mock("vscode", () => ({}));
import { isWebviewMessage, WEBVIEW_MESSAGE_KEYS } from "../src/extension/webview-protocol.ts";
function validMessageFor(type: string): Record<string, unknown> {
  if (type === "chat/send") return { type, text: "hello" };
  if (type === "chat/queue") return { type, chatId: "a", text: "next" };
  if (type === "chat/sync") return { type, chatId: "a" };
  if (type === "chat/draft") return { type, chatId: "a", patch: { text: "draft" } };
  if (type === "chat/queueAction") return { type, id: "1", action: "cancel" };
  if (type === "config/get" || type === "config/set") return { type, key: "arc.proxy.url", ...(type === "config/set" ? { value: "https://proxy" } : { id: "r1" }) };
  if (type === "approval/response") return { type, id: "approval-1", allowed: true };
  if (type === "mcp/addServer") return { type, name: "srv", transport: { type: "stdio", command: "npx" } };
  return { type };
}
describe("isWebviewMessage", () => {
  it("accepts a minimal valid message for every declared type", () => {
    const types = Object.keys(WEBVIEW_MESSAGE_KEYS);
    expect(types.length).toBeGreaterThan(50);
    for (const type of types) {
      expect(isWebviewMessage(validMessageFor(type)), type).toBe(true);
    }
  });
  it("rejects non-objects, arrays, and unknown message types", () => {
    expect(isWebviewMessage(null)).toBe(false);
    expect(isWebviewMessage(undefined)).toBe(false);
    expect(isWebviewMessage("ready")).toBe(false);
    expect(isWebviewMessage([])).toBe(false);
    expect(isWebviewMessage({})).toBe(false);
    expect(isWebviewMessage({ type: 42 })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", extra: true })).toBe(false);
    expect(isWebviewMessage({ type: "not/a/real/type" })).toBe(false);
  });
  it("accepts only supported fullscreen destinations", () => {
    expect(isWebviewMessage({ type: "ui/openSettings", tab: "providers" })).toBe(true);
    expect(isWebviewMessage({ type: "ui/openSettings", tab: "models" })).toBe(true);
    expect(isWebviewMessage({ type: "ui/openSettings", tab: "search" })).toBe(false);
    expect(isWebviewMessage({ type: "ui/openFullscreen", show: "search" })).toBe(true);
    expect(isWebviewMessage({ type: "ui/openFullscreen", show: "providers" })).toBe(false);
  });
  it("rejects messages over the 2 MiB total size limit", () => {
    expect(isWebviewMessage({ type: "chat/polish", text: "a".repeat(2 * 1024 * 1024) })).toBe(false);
    expect(isWebviewMessage({ type: "chat/polish", text: "short" })).toBe(true);
  });
  it("validates chat/send text, image, attachment, and routing fields", () => {
    expect(isWebviewMessage({ type: "chat/send" })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: 123 })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "a".repeat(500_000) })).toBe(true);
    expect(isWebviewMessage({ type: "chat/send", text: "a".repeat(500_001) })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", autoRouted: true })).toBe(true);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", autoRouted: "yes" })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", images: Array.from({ length: 10 }, () => ({})) })).toBe(true);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", images: Array.from({ length: 11 }, () => ({})) })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", images: "nope" })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", attachments: Array.from({ length: 20 }, () => ({})) })).toBe(true);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", attachments: Array.from({ length: 21 }, () => ({})) })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", attachments: {} })).toBe(false);
    expect(isWebviewMessage({ type: "chat/send", text: "hi", modelId: "m1" })).toBe(true);
  });
  it("validates queued prompts and their edits", () => {
    expect(isWebviewMessage({ type: "chat/draft", chatId: "a", patch: { images: ["https://example.com/image"] } })).toBe(false);
    expect(isWebviewMessage({ type: "chat/draft", chatId: "a", patch: { attachments: [null] } })).toBe(false);
    expect(isWebviewMessage({ type: "chat/draft", chatId: "a", patch: { approvals: [] } })).toBe(false);
    expect(isWebviewMessage({ type: "chat/queue", text: "no chat" })).toBe(false);
    expect(isWebviewMessage({ type: "chat/queue", chatId: "a", text: "b", images: "bad" })).toBe(false);
    expect(isWebviewMessage({ type: "chat/queueAction", id: "1", action: "edit", text: " " })).toBe(false);
    expect(isWebviewMessage({ type: "chat/queueAction", id: "1", action: "edit", text: "next" })).toBe(true);
  });
  it("requires string keys for config/get and config/set", () => {
    expect(isWebviewMessage({ type: "config/get", key: 5 })).toBe(false);
    expect(isWebviewMessage({ type: "config/get" })).toBe(false);
    expect(isWebviewMessage({ type: "config/get", key: "arc.proxy.url", id: "req-1" })).toBe(true);
    expect(isWebviewMessage({ type: "config/set", key: "arc.proxy.url", value: "x" })).toBe(true);
    expect(isWebviewMessage({ type: "config/set", key: "arc.proxy.url", value: "x", extra: 1 })).toBe(false);
  });
  it("handles cyclic payload values without throwing", () => {
    const model: Record<string, unknown> = {};
    model.self = model;
    expect(() => isWebviewMessage({ type: "model/add", model })).not.toThrow();
    expect(isWebviewMessage({ type: "model/add", model })).toBe(true);
    const images: unknown[] = [];
    images.push(images);
    expect(() => isWebviewMessage({ type: "chat/send", text: "hi", images })).not.toThrow();
    expect(isWebviewMessage({ type: "chat/send", text: "hi", images })).toBe(true);
  });
  it("validates approval/response and mcp/addServer payload shapes", () => {
    expect(isWebviewMessage({ type: "approval/response", id: "a1", allowed: true, rememberCommand: true })).toBe(true);
    expect(isWebviewMessage({ type: "approval/response", id: 1, allowed: true })).toBe(false);
    expect(isWebviewMessage({ type: "approval/response", id: "a1" })).toBe(false);
    expect(isWebviewMessage({ type: "approval/response", id: "a1", allowed: "yes" })).toBe(false);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s", transport: { type: "http" } })).toBe(true);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s", transport: { type: "sse" } })).toBe(true);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s" })).toBe(false);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s", transport: { type: "stdio" } })).toBe(true);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s", transport: { type: "websocket" } })).toBe(false);
    expect(isWebviewMessage({ type: "mcp/addServer", name: "s", transport: null })).toBe(false);
  });
});