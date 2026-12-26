import { describe, it, expect } from "vitest";
import { ChatHistory, stripHiddenMessages } from "../src/chat/chat";
import type { ChatMessage } from "../src/protocol/protocol";
const msg = (id: string, role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, ts: 1, ...extra,
});
describe("single-copy transcript", () => {
  it("stripHiddenMessages removes hidden and dedupes by id", () => {
    const msgs = [
      msg("a", "user", "hi"),
      msg("b", "user", "retry", { hidden: true }),
      msg("a", "user", "duplicate"),
      msg("c", "assistant", "ok"),
    ];
    const out = stripHiddenMessages(msgs);
    expect(out.map((x) => x.id)).toEqual(["a", "c"]);
    expect(out[0].content).toBe("hi");
  });
  it("returns the input array when nothing is stripped", () => {
    const msgs = [msg("a", "user", "hi")];
    expect(stripHiddenMessages(msgs)).toBe(msgs);
  });
  it("snapshot shares array references (zero-copy) and stays stable under copy-on-write", () => {
    const h = new ChatHistory();
    const id = h.create("t").id;
    h.setMessages(id, [msg("a", "user", "one"), msg("b", "assistant", "two")]);
    const snap = h.snapshot();
    expect(snap.messages[id]).toBe(h.getMessages(id) as unknown[]);
    h.setMessages(id, [msg("c", "user", "three")]);
    expect((snap.messages[id] as ChatMessage[]).map((x) => x.id)).toEqual(["a", "b"]);
    expect((h.getMessages(id) as ChatMessage[]).map((x) => x.id)).toEqual(["c"]);
  });
  it("snapshot strips hidden messages without touching the store", () => {
    const h = new ChatHistory();
    const id = h.create("t").id;
    h.setMessages(id, [msg("a", "user", "hi"), msg("b", "user", "cont", { hidden: true })]);
    const snap = h.snapshot();
    expect((snap.messages[id] as ChatMessage[]).map((x) => x.id)).toEqual(["a"]);
    expect((h.getMessages(id) as ChatMessage[])).toHaveLength(2);
  });
  it("load strips hidden messages from persisted payloads", () => {
    const h = new ChatHistory();
    h.load({
      chats: [{ id: "x", title: "X", createdAt: 1, updatedAt: 2, cost: 0 }],
      currentId: "x",
      messages: { x: [msg("a", "user", "hi"), msg("b", "user", "cont", { hidden: true })] },
    });
    expect((h.getMessages("x") as ChatMessage[]).map((x) => x.id)).toEqual(["a"]);
  });
});