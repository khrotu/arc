import { describe, it, expect } from "vitest";
import { ChatHistory } from "../src/chat/chat";
describe("ChatHistory", () => {
  it("creates a chat on demand and tracks the current id", () => {
    const h = new ChatHistory();
    expect(h.list()).toEqual([]);
    expect(h.current()).toBeUndefined();
    const a = h.create("First");
    expect(a.title).toBe("First");
    expect(h.list().length).toBe(1);
    expect(h.current()).toBe(a.id);
  });
  it("switches between chats and keeps them all", () => {
    const h = new ChatHistory();
    const a = h.create("A");
    const b = h.create("B");
    expect(h.current()).toBe(b.id);
    const sw = h.switch(a.id);
    expect(sw?.id).toBe(a.id);
    expect(h.current()).toBe(a.id);
    expect(h.list().length).toBe(2);
  });
  it("renames a chat and bumps its updatedAt", () => {
    const h = new ChatHistory();
    const a = h.create("old");
    const before = a.updatedAt;
    return new Promise<void>((resolve) => setTimeout(() => {
      h.rename(a.id, "new");
      expect(h.list()[0].title).toBe("new");
      expect(h.list()[0].updatedAt).toBeGreaterThanOrEqual(before);
      resolve();
    }, 5));
  });
  it("removes a chat and re-points current to a sibling if needed", () => {
    const h = new ChatHistory();
    const a = h.create("A");
    const b = h.create("B");
    h.remove(a.id);
    expect(h.list().map((c) => c.id)).toEqual([b.id]);
    expect(h.current()).toBe(b.id);
  });
  it("accumulates cost and updatedAt on bump()", () => {
    const h = new ChatHistory();
    const a = h.create();
    h.bump(a.id, 0.01);
    h.bump(a.id, 0.005);
    expect(h.list()[0].cost).toBeCloseTo(0.015, 6);
  });
  it("survives round-trip through load()", () => {
    const a = new ChatHistory();
    const x = a.create("X");
    const y = a.create("Y");
    a.switch(x.id);
    a.rename(y.id, "Y renamed");
    a.bump(x.id, 0.10);
    const snap = { chats: a.list(), currentId: a.current() };
    const b = new ChatHistory();
    b.load(snap);
    expect(b.list().length).toBe(2);
    expect(b.current()).toBe(x.id);
    expect(b.list().find((c) => c.id === y.id)?.title).toBe("Y renamed");
    expect(b.list().find((c) => c.id === x.id)?.cost).toBeCloseTo(0.10, 6);
  });
  it("keeps steps regardless of size (no byte-based step trimming)", () => {
    const h = new ChatHistory();
    const id = h.create("big").id;
    const big = "x".repeat(256 * 1024);
    const steps = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, title: `step ${i}`, content: big, ts: i }));
    h.setSteps(id, steps);
    expect(h.getSteps(id).length).toBe(40);
  });
  it("drops orphaned leading tool messages when byte-trimming messages", () => {
    const h = new ChatHistory();
    const id = h.create("trim").id;
    const big = "x".repeat(1024 * 1024);
    const msgs = [
      { id: "u1", role: "user", content: "first", ts: 1 },
      { id: "a1", role: "assistant", content: "tool time", toolCalls: [{ id: "t1", name: "x", args: {} }], ts: 2 },
      { id: "r1", role: "tool", content: big, toolCallId: "t1", ts: 3 },
      { id: "u2", role: "user", content: "more", ts: 4 },
    ];
    h.setMessages(id, msgs);
    const kept = h.getMessages(id) as { role?: string }[];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept[0].role).not.toBe("tool");
  });
  it("searches message text, tool names, and tool args", () => {
    const h = new ChatHistory();
    const id = h.create("auth work").id;
    h.setMessages(id, [
      { id: "u1", role: "user", content: "how does login work", ts: 1 },
      { id: "a1", role: "assistant", content: "", toolCalls: [{ id: "t1", name: "file.edit", args: { path: "auth.ts" } }], ts: 2 },
      { id: "r1", role: "tool", content: "edited", toolCallId: "t1", ts: 3 },
    ]);
    const byTool = h.search("file.edit");
    expect(byTool.length).toBe(1);
    expect(byTool[0].matches.some((mm) => mm.text.includes("file.edit"))).toBe(true);
    const byArg = h.search("auth.ts");
    expect(byArg.length).toBe(1);
    const byTitle = h.search("auth work");
    expect(byTitle.length).toBe(1);
    expect(byTitle[0].matches[0]).toEqual({ index: -1, text: "auth work" });
    expect(h.search("no-such-thing-zzz")).toEqual([]);
  });
  it("importChat validates, dedups, and sanitizes metadata", () => {
    const h = new ChatHistory();
    expect(h.importChat({} as never, [])).toBe(false);
    const meta = { id: "m1", title: "T", createdAt: 100, updatedAt: 200, cost: 1.5 };
    expect(h.importChat(meta, [{ role: "user", content: "hi" }] as never)).toBe(true);
    expect(h.importChat(meta, [])).toBe(false);
    expect(h.list().find((c) => c.id === "m1")?.cost).toBe(1.5);
  });
  it("prompt token setters floor values and only raise the max", () => {
    const h = new ChatHistory();
    const id = h.create("p").id;
    h.setPromptTokens(id, 10.7);
    expect(h.list()[0].promptTokens).toBe(10);
    h.setPromptTokens(id, Number.NaN);
    expect(h.list()[0].promptTokens).toBe(10);
    h.bumpPromptTokens(id, 5);
    expect(h.list()[0].promptTokens).toBe(10);
    h.bumpPromptTokens(id, 50);
    expect(h.list()[0].promptTokens).toBe(50);
  });
});